import { toBowSample } from '../sensors/bow-frame';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { BUILD_INFO } from '../build-info';
import { Db, newId } from '../data/db';
import { RecordingDropout, SampleChunk, Session, ShotRecord, ShotTrace, TargetElevation } from '../data/models';
import { analyzeShot, downsampleShot, fromArcheryMotion, MantisRawShot, MantisStream } from '../mantis/mantis-core';
import { MANTIS_GYRO_FULL_SCALE } from '../sensors/mantisx/mantisx-protocol';
import { MotionSample } from '../sensors/sensor.model';
import { SensorManager, SensorSlot } from '../sensors/sensor-manager.service';
import { ChunkBuffer } from './chunk-buffer';
import { alarm, beep, ScreenWakeLock, vibrate } from './cues';
import { DataWatch } from './data-watch';
import { targetFromElevation } from '../workbench/bow-motion';
import { LiveMotion } from './live-motion';
import { PauseDetector } from './pause-detector';
import { ReleaseDetector, releaseThreshold } from './release-detector';

interface Track {
  index: number;
  buffer: ChunkBuffer;
  /** While paused: the last couple of seconds, saved when recording resumes. */
  recent: { t: number; sample: Parameters<ChunkBuffer['add']>[1] }[];
}

/** Data kept from just before a resume, so the start of the movement is not lost (ms). */
const PRE_RESUME_MS = 2000;
/** A Mantis-model shot belongs to ArcheryMotion's shot when the releases are this close (ms). */
const SAME_SHOT_MS = 400;
const SAVE_RAW_KEY = 'archerymotion.saveRaw';

/**
 * Records a session: every sample from every connected sensor is written to IndexedDB
 * in chunks (unless "Gem rå målinger" is off), and releases detected on the bow sensor
 * become shots. Each shot gets the current tags (target elevation, distance, crawl), which
 * can be corrected afterwards. A MantisX on the bow also runs the MantisX app's shot model
 * (docs/mantis-skudmodel.md), and each shot it finds is kept as a shot trace.
 */
@Injectable({ providedIn: 'root' })
export class Recorder {
  private readonly db = inject(Db);
  private readonly manager = inject(SensorManager);
  private readonly live = inject(LiveMotion);

  readonly session = signal<Session | undefined>(undefined);
  /** Shots of the running session, newest first. */
  readonly shots = signal<ShotRecord[]>([]);
  /** Shot traces of the running session (Mantis model), newest first. */
  readonly traces = signal<ShotTrace[]>([]);
  /** Save every sample for the workbench (remembered); the shot traces are always saved. */
  readonly saveRaw = signal(loadSaveRaw());
  readonly error = signal<string | undefined>(undefined);

  /** Tags given to the next shot. */
  readonly target = signal<TargetElevation>('level');
  readonly distance = signal<number | undefined>(undefined);
  readonly crawl = signal<string>('');
  /** Release thresholds chosen by hand, per bow sensor kind (g). */
  private readonly chosenThreshold = signal<Record<string, number>>({});
  /** Release threshold in g for the main bow sensor: chosen by hand, or its kind's default. */
  readonly threshold = computed(() => {
    const kind = this.mainBow()?.sensor.kind ?? '';
    return this.chosenThreshold()[kind] ?? releaseThreshold(kind);
  });
  readonly sound = signal(true);
  /** Set while paused: saving stops, and so does the release detection. */
  readonly paused = signal<'auto' | 'manual' | undefined>(undefined);
  /** The bow is held after a raise onto the target, so a jolt now counts as a shot. */
  readonly shotOpen = signal(false);

  private t0 = 0;
  /** Whether this session saves the raw samples (fixed when it starts). */
  private rawOn = true;
  /** The Mantis model on the main bow MantisX. */
  private mantis?: { slot: SensorSlot; index: number; stream: MantisStream; gyroFactor: number };
  private tracks = new Map<SensorSlot, Track>();
  private detector = new ReleaseDetector();
  /** The bow sensor the release detector follows (it needs to know the sensor's kind). */
  private detectorSlot?: SensorSlot;
  private pauseDetector = new PauseDetector();
  private subscription?: Subscription;
  private readonly wakeLock = new ScreenWakeLock();
  private writes: Promise<unknown> = Promise.resolve();
  /** Open dropouts by sensor. */
  private readonly lost = new Map<SensorSlot, RecordingDropout>();
  /** Dropouts that have ended, waiting for the sensor's first sample. */
  private readonly back = new Map<SensorSlot, RecordingDropout>();
  /** Sensors connected again on purpose, and by whom. */
  private readonly restarting = new Map<SensorSlot, 'manual' | 'auto'>();
  /** When the connection first came back after a sensor's last sample (performance.now()). */
  private readonly backSince = new Map<SensorSlot, number>();
  private watch = new DataWatch();
  private watchTimer?: ReturnType<typeof setInterval>;
  private lastAlarm = 0;
  /** Sensors that send no data although they should (see DataWatch); sounds the alarm. */
  readonly alarm = signal<SensorSlot[]>([]);

  constructor() {
    // Notes when a sensor loses the connection and when it is back
    effect(() => {
      if (!this.session()) return;
      for (const slot of this.manager.slots()) {
        const lost = slot.status() === 'reconnecting';
        untracked(() => this.noteConnection(slot, lost));
      }
    });
  }

  async start(archerId: string, setupId: string | undefined, place?: string): Promise<void> {
    if (this.session()) return;
    void this.db.requestPersistence();
    beep(660, 60); // unlocks audio from the user's tap
    const session: Session = {
      id: newId(),
      archerId,
      setupId,
      startedAt: Date.now(),
      place: place || undefined,
      sensors: [],
      shotCount: 0,
      sampleCount: 0,
      app: BUILD_INFO,
      ...(this.saveRaw() ? {} : { rawSaved: false }),
    };
    this.rawOn = this.saveRaw();
    this.mantis = undefined;
    this.traces.set([]);
    this.t0 = performance.now();
    this.tracks.clear();
    this.lost.clear();
    this.back.clear();
    this.restarting.clear();
    this.backSince.clear();
    this.watch = new DataWatch();
    this.alarm.set([]);
    clearInterval(this.watchTimer);
    this.watchTimer = setInterval(() => this.checkData(), 1000);
    this.detector = new ReleaseDetector(this.threshold());
    this.detectorSlot = undefined;
    this.shotOpen.set(false);
    this.pauseDetector = new PauseDetector();
    this.paused.set(undefined);
    this.shots.set([]);
    this.error.set(undefined);
    this.live.reset();
    this.session.set(session);
    await this.db.saveSession(session);
    this.subscription = this.manager.sampleEvents.subscribe(({ slot, sample }) => this.onSample(slot, sample));
    await this.wakeLock.enable();
  }

  async stop(): Promise<void> {
    const session = this.session();
    if (!session) return;
    this.subscription?.unsubscribe();
    clearInterval(this.watchTimer);
    this.alarm.set([]);
    this.paused.set(undefined);
    for (const track of this.tracks.values()) this.write(track.buffer.flush());
    const last = this.mantis?.stream.flush();
    if (last) await this.addTrace(last);
    await this.writes;
    // Roles may have been changed during the session
    for (const [slot, track] of this.tracks) {
      session.sensors[track.index].role = slot.role();
      const placement = slot.placement();
      if (placement) session.sensors[track.index].placement = placement;
      else delete session.sensors[track.index].placement;
    }
    session.endedAt = Date.now();
    await this.db.saveSession(session);
    await this.wakeLock.disable();
    this.session.set(undefined);
  }

  setSaveRaw(on: boolean): void {
    this.saveRaw.set(on);
    try {
      localStorage.setItem(SAVE_RAW_KEY, on ? '1' : '0');
    } catch {
      // Not remembered
    }
  }

  async updateShot(shot: ShotRecord, changes: Partial<ShotRecord>): Promise<void> {
    // On top of the newest version: two quick changes must not undo each other
    const current = this.shots().find((s) => s.id === shot.id) ?? shot;
    const updated = { ...current, ...changes };
    this.shots.update((list) => list.map((s) => (s.id === shot.id ? updated : s)));
    await this.db.saveShot(updated);
  }

  /** Converts a sample time (performance.now()) to session time (ms since start). */
  sessionTime(time: number): number {
    return time - this.t0;
  }

  /** Saves changes made to the running session object (e.g. drill results). */
  async saveSession(): Promise<void> {
    const session = this.session();
    if (session) await this.db.saveSession(session);
  }

  /** The bow sensor used for release detection, if any (a MantisX first). */
  mainBow(): SensorSlot | undefined {
    // With two sensors on the bow (e.g. a MantisX and a WitMotion for comparison) the MantisX
    // leads: its axes on the bow are known, so the live view and the analysis can use it
    const bows = this.manager.slots().filter((s) => s.role() === 'bow');
    return bows.find((s) => s.sensor.kind === 'mantisx-ble') ?? bows[0];
  }

  /** Connects a sensor again that sends no data (noted in the recording's dropouts). */
  async reconnect(slot: SensorSlot, by: 'manual' | 'auto' = 'manual'): Promise<void> {
    if (this.session()) this.restarting.set(slot, by);
    await this.manager.restart(slot);
  }

  /** The archer heard the alarm: quiet until those sensors send data again. */
  dismissAlarm(): void {
    for (const slot of this.alarm()) this.watch.dismiss(slot.sensor.id, slot.latest()?.time);
    this.alarm.set([]);
  }

  /** Once a second: restarts or warns about sensors that send no data (see DataWatch). */
  private checkData(): void {
    if (!this.session()) return;
    const now = performance.now();
    const slots = this.manager.slots().filter((s) => s.status() !== 'disconnected');
    const result = this.watch.check(
      now,
      this.t0,
      !!this.paused(),
      slots.map((s) => ({ id: s.sensor.id, lastData: s.latest()?.time, backSince: this.backSince.get(s) })),
    );
    for (const id of result.restart) {
      const slot = slots.find((s) => s.sensor.id === id);
      if (slot) void this.reconnect(slot, 'auto');
    }
    const alarmed = slots.filter((s) => result.alarm.includes(s.sensor.id));
    const before = this.alarm();
    if (alarmed.length !== before.length || alarmed.some((s, i) => s !== before[i])) this.alarm.set(alarmed);
    // Every 4 s while it lasts
    if (alarmed.length && now - this.lastAlarm >= 4000) {
      this.lastAlarm = now;
      alarm();
    }
  }

  /** Pauses by hand; only the button resumes it (the bow may move while walking). */
  pause(): void {
    if (!this.session() || this.paused()) return;
    this.beginPause('manual', performance.now() - this.t0);
  }

  resume(): void {
    if (!this.paused()) return;
    this.endPause(performance.now() - this.t0);
    this.pauseDetector.reset();
  }

  private beginPause(by: 'auto' | 'manual', time: number): void {
    const session = this.session()!;
    this.paused.set(by);
    (session.pauses ??= []).push({ start: time, by });
    for (const track of this.tracks.values()) {
      this.write(track.buffer.flush());
      track.recent = [];
    }
    void this.db.saveSession(session);
    beep(440, 120);
  }

  private endPause(time: number): void {
    const session = this.session()!;
    this.paused.set(undefined);
    const pause = session.pauses?.at(-1);
    // The kept seconds before the resume are saved, so the pause ends where they start
    let from = time;
    for (const track of this.tracks.values()) {
      if (track.recent.length) from = Math.min(from, track.recent[0].t);
      for (const r of track.recent) this.write(track.buffer.add(r.t, r.sample));
      session.sampleCount += track.recent.length;
      track.recent = [];
    }
    if (pause && pause.end === undefined) pause.end = Math.max(pause.start, from);
    void this.db.saveSession(session);
    beep(880, 80);
  }

  private noteConnection(slot: SensorSlot, lost: boolean): void {
    const session = this.session();
    const track = this.tracks.get(slot);
    if (!session || !track) return;
    const open = this.lost.get(slot);
    const now = performance.now() - this.t0;
    if (lost && !open) {
      const by = this.restarting.get(slot);
      this.restarting.delete(slot);
      const dropout: RecordingDropout = { sensorIndex: track.index, start: now, ...(by ? { by } : {}) };
      (session.dropouts ??= []).push(dropout);
      this.lost.set(slot, dropout);
    } else if (!lost && open) {
      open.end = now;
      this.lost.delete(slot);
      this.back.set(slot, open);
      if (!this.backSince.has(slot)) this.backSince.set(slot, performance.now());
      if (this.sound()) beep(990, 60);
    } else {
      return;
    }
    void this.db.saveSession(session);
  }

  setThreshold(g: number): void {
    const kind = this.mainBow()?.sensor.kind ?? '';
    this.chosenThreshold.update((m) => ({ ...m, [kind]: g }));
    this.detector.threshold = g;
  }

  private onSample(slot: SensorSlot, sample: Parameters<ChunkBuffer['add']>[1]): void {
    const session = this.session()!;
    let track = this.tracks.get(slot);
    if (!track) {
      const index = session.sensors.length;
      const fullScale = slot.sensor.gyroFullScale;
      const placement = slot.placement();
      session.sensors.push({
        index,
        name: slot.sensor.name,
        kind: slot.sensor.kind,
        role: slot.role(),
        ...(placement ? { placement } : {}),
        ...(fullScale ? { gyroFullScale: fullScale } : {}),
      });
      track = { index, buffer: new ChunkBuffer(session.id, index), recent: [] };
      this.tracks.set(slot, track);
      void this.db.saveSession(session);
    }
    const t = sample.time - this.t0;
    this.backSince.delete(slot);
    const back = this.back.get(slot);
    if (back) {
      // Logged so a connection that comes back without data can be told apart
      back.firstData = t;
      this.back.delete(slot);
      void this.db.saveSession(session);
    }
    const mainBow = slot.role() === 'bow' && this.isMainBow(slot);
    if (mainBow && this.detectorSlot !== slot) {
      this.detector = new ReleaseDetector(this.threshold(), slot.sensor.kind);
      this.detectorSlot = slot;
    }
    // The main bow sensor's sample in the bow's frame (a WitMotion is turned; see bow-frame.ts)
    const bowSample = mainBow ? toBowSample(sample, slot.sensor.kind) : sample;
    if (mainBow) {
      const change = this.pauseDetector.feed(bowSample);
      if (change === 'pause' && !this.paused()) this.beginPause('auto', t);
      else if (change === 'resume' && this.paused() === 'auto') this.endPause(t);
    }
    // The live view shows the movement also during a pause, and the Mantis model keeps its trace
    this.live.add(slot, t, bowSample, mainBow);
    if (mainBow && slot.sensor.kind === 'mantisx-ble') this.feedMantis(slot, track.index, t, bowSample);
    if (this.paused()) {
      if (mainBow) this.shotOpen.set(false);
      track.recent.push({ t, sample });
      while (track.recent.length && t - track.recent[0].t > PRE_RESUME_MS) track.recent.shift();
      return;
    }
    session.sampleCount++;
    this.write(track.buffer.add(t, sample));
    if (mainBow && this.detector.feed(bowSample)) {
      void this.addShot(t, 'auto');
    }
    if (mainBow && this.detector.open !== this.shotOpen()) {
      // A soft, short tick when the hold starts: a shot can come now
      if (this.detector.open && this.sound()) beep(600, 40, 0.15);
      this.shotOpen.set(this.detector.open);
    }
  }

  /** Only the first bow sensor detects releases. */
  private isMainBow(slot: SensorSlot): boolean {
    return this.mainBow() === slot;
  }

  private async addShot(releaseTime: number, trigger: ShotRecord['trigger']): Promise<void> {
    const session = this.session();
    if (!session) return;
    session.shotCount++;
    const shot: ShotRecord = {
      id: newId(),
      sessionId: session.id,
      number: session.shotCount,
      releaseTime,
      trigger,
      ...measuredTarget(this.live.elevation(releaseTime), this.target()),
      distance: this.distance(),
      crawl: this.crawl() || undefined,
    };
    this.shots.update((list) => [shot, ...list]);
    this.live.shot(releaseTime);
    if (this.sound()) beep();
    vibrate();
    try {
      await this.db.saveShot(shot);
      await this.db.saveSession(session);
    } catch (e) {
      this.error.set(`Kunne ikke gemme skud: ${e}`);
    }
  }

  private feedMantis(slot: SensorSlot, index: number, t: number, sample: MotionSample): void {
    if (this.mantis?.slot !== slot) {
      // The model's units: the gyro as the MantisX app scales it (see mantis-core.ts)
      this.mantis = { slot, index, stream: new MantisStream(), gyroFactor: 2000 / (slot.sensor.gyroFullScale ?? MANTIS_GYRO_FULL_SCALE) };
    }
    const s = fromArcheryMotion(sample, this.mantis.gyroFactor);
    const raw = s && this.mantis.stream.push(s, t);
    if (raw) void this.addTrace(raw);
  }

  private async addTrace(raw: MantisRawShot): Promise<void> {
    const session = this.session();
    const mantis = this.mantis;
    if (!session || !mantis || raw.time === undefined) return;
    const releaseTime = raw.time;
    const shot = this.shots().find((s) => Math.abs(s.releaseTime - releaseTime) < SAME_SHOT_MS);
    const trace: ShotTrace = {
      id: newId(),
      sessionId: session.id,
      ...(shot ? { shotId: shot.id } : {}),
      releaseTime,
      sensorIndex: mantis.index,
      calibrated: mantis.stream.calibrator.calibrated,
      shot: analyzeShot(downsampleShot(raw)),
    };
    this.traces.update((list) => [trace, ...list]);
    try {
      await this.db.saveTrace(trace);
    } catch (e) {
      this.error.set(`Kunne ikke gemme skudspor: ${e}`);
    }
  }

  private write(chunk: SampleChunk | undefined): void {
    if (!chunk || !this.rawOn) return;
    this.writes = this.writes
      .then(() => this.db.addChunk(chunk))
      .catch((e) => this.error.set(`Kunne ikke gemme data: ${e}`));
  }
}

/** The measured angle (rounded to 0.1°) and up/level/down from it, or the archer's pick. */
function measuredTarget(elevation: number | undefined, picked: TargetElevation): Pick<ShotRecord, 'target' | 'elevation'> {
  if (elevation === undefined) return { target: picked };
  return { target: targetFromElevation(elevation), elevation: Math.round(elevation * 10) / 10 };
}

function loadSaveRaw(): boolean {
  try {
    return localStorage.getItem(SAVE_RAW_KEY) !== '0';
  } catch {
    return true;
  }
}
