import { Injectable, computed, signal } from '@angular/core';
import { Recording } from '../recording/recording-file';
import { HOLD_LIMITS, HoldLimits } from '../training/hold-detector';
import { RELEASE_G, releaseThreshold } from '../recording/release-detector';
import { hasBowFrame, toBowData } from '../sensors/bow-frame';
import { SENSOR_PLACEMENTS, SENSOR_ROLES } from '../sensors/sensor.model';
import { Channel, channelsOf, detectHolds, detectReleases } from './analysis';
import { Marker, Span } from './signal-plot';
import { bowMotion, elevationAt, releaseTurn, ReleaseTurn, shotSpan } from './bow-motion';
import { ArmAxes, armShot, ArmShot, findArmAxes, hasMantisTimeBug, pairReleases } from './arm-motion';
import { buildReplay, ReplayTrace } from './shot-replay';

export interface SensorView {
  index: number;
  name: string;
  role: string;
  kind: string;
  t: Float64Array;
  channels: Channel[];
}

/** One arm sensor's movement in each shot, with the axes found for it. */
export interface ArmView {
  sensor: number;
  /** Role, e.g. 'bowArm'. */
  role: string;
  /** Role label, e.g. "Buearm". */
  label: string;
  /** Where on the arm it sat, e.g. "Underarmen, lige bag urskiven", or undefined if not given. */
  placement?: string;
  axes: ArmAxes;
  /** By shot id. */
  shots: Map<string, ArmShot>;
  /** Each shot's release in the arm sensor's own time, by shot id. */
  releases: Map<string, number>;
  /** The shots were paired by the release jolt because of the MantisX time bug. */
  paired: boolean;
}

/** How far a detected release may be from a recorded shot and still count as the same (ms). */
const MATCH_MS = 400;

/**
 * State of the analysis workbench. Kept in a service so the loaded recording survives
 * navigating to other pages.
 */
@Injectable({ providedIn: 'root' })
export class Workbench {
  readonly recording = signal<Recording | undefined>(undefined);
  readonly source = signal('');

  /** Visible time range (ms since session start). */
  readonly range = signal<[number, number]>([0, 1]);
  /** Shown plots, as "sensorIndex:channelKey". */
  readonly shown = signal<Set<string>>(new Set());
  /** Sensor the detection runs on. */
  readonly detectSensor = signal(0);

  readonly threshold = signal(RELEASE_G);

  /** The detection sensor's data in the bow's frame (a WitMotion is turned; see bow-frame.ts). */
  readonly bowData = computed(() => {
    const data = this.recording()?.sensors[this.detectSensor()];
    return data && toBowData(data, this.sensors()[this.detectSensor()]?.kind);
  });
  readonly limits = signal<HoldLimits>({ ...HOLD_LIMITS });

  readonly sensors = computed<SensorView[]>(() => {
    const rec = this.recording();
    if (!rec) return [];
    return rec.sensors.map((data, index) => {
      const info = rec.header.session.sensors[index];
      return {
        index,
        name: info?.name ?? `Sensor ${index + 1}`,
        role: [SENSOR_ROLES.find((r) => r.value === info?.role)?.label, SENSOR_PLACEMENTS.find((p) => p.value === info?.placement)?.label.toLowerCase()]
          .filter(Boolean)
          .join(', '),
        t: data.t,
        kind: info?.kind ?? '',
        channels: channelsOf(data, info?.kind),
      };
    });
  });

  /** Whole recording. */
  readonly fullRange = computed<[number, number]>(() => {
    let end = 1000;
    for (const s of this.sensors()) if (s.t.length) end = Math.max(end, s.t[s.t.length - 1]);
    return [0, end];
  });

  readonly shots = computed(() => this.recording()?.header.shots.slice().sort((a, b) => a.releaseTime - b.releaseTime) ?? []);
  readonly drill = computed(() => this.recording()?.header.session.drill);

  readonly releases = computed(() => {
    const data = this.bowData();
    return data ? detectReleases(data, this.threshold(), this.sensors()[this.detectSensor()]?.kind, this.limits()) : [];
  });

  readonly holds = computed(() => {
    const data = this.bowData();
    return data ? detectHolds(data, this.limits(), this.threshold(), this.sensors()[this.detectSensor()]?.kind) : [];
  });

  /** Recorded shots compared with the releases found now. */
  readonly shotMatches = computed(() => {
    const releases = this.releases();
    return this.shots().map((shot) => ({
      shot,
      found: releases.some((r) => Math.abs(r - shot.releaseTime) <= MATCH_MS),
    }));
  });

  /** How far the bow turned in each shot's release (the detection sensor, in the bow's frame). */
  readonly releaseTurns = computed(() => {
    const data = this.bowData();
    const view = this.sensors()[this.detectSensor()];
    const out = new Map<string, ReleaseTurn>();
    const motion = data && view ? bowMotion(data, view.kind) : undefined;
    if (!motion || !data) return out;
    for (const shot of this.shots()) {
      const turn = releaseTurn(data.t, motion, shot.releaseTime);
      if (turn) out.set(shot.id, turn);
    }
    return out;
  });

  /**
   * Each arm sensor's up/down and left/right in the hold and release. The directions are
   * found from the raises in the recording (see arm-motion.ts); needs a bow sensor with a bow frame.
   */
  readonly arms = computed<ArmView[]>(() => {
    const rec = this.recording();
    const bowIndex = this.detectSensor();
    const bow = this.bowData();
    if (!rec || !bow || !hasBowFrame(this.sensors()[bowIndex]?.kind)) return [];
    const shots = this.shots().filter((s) => !s.discarded);
    const timeBug = hasMantisTimeBug(rec.header.session.app?.build);
    const out: ArmView[] = [];
    rec.header.session.sensors.forEach((info, index) => {
      const arm = rec.sensors[index];
      if (index === bowIndex || (info.role !== 'bowArm' && info.role !== 'drawArm') || !arm?.acc || !arm.gyro) return;
      const releases = pairReleases(bow, arm, shots, timeBug);
      const axes = findArmAxes(bow, arm, shots, releases);
      if (!axes) return;
      const perShot = new Map<string, ArmShot>();
      for (const [id, time] of releases) perShot.set(id, armShot(arm, axes, time));
      out.push({
        sensor: index,
        role: info.role,
        label: SENSOR_ROLES.find((r) => r.value === info.role)?.label ?? '',
        placement: SENSOR_PLACEMENTS.find((p) => p.value === info.placement)?.label,
        axes,
        shots: perShot,
        releases,
        paired: timeBug,
      });
    });
    return out;
  });

  /**
   * Where the bow pointed at each shot's release (degrees above level): saved with the shot
   * since build 74, otherwise measured from the bow's data (MantisX).
   */
  readonly elevations = computed(() => {
    const out = new Map<string, number>();
    const rec = this.recording();
    const index = this.detectSensor();
    const bow = this.bowData();
    const kind = this.sensors()[index]?.kind ?? '';
    for (const shot of this.shots()) {
      const e = shot.elevation ?? (bow ? elevationAt(bow, kind, shot.releaseTime) : undefined);
      if (e !== undefined) out.set(shot.id, e);
    }
    return out;
  });

  /** The shot being played back (id). */
  readonly replayShotId = signal<string | undefined>(undefined);

  /**
   * Every shot ready to be played back, by shot id: the bow sensor and the arm sensors,
   * from the raise to the let-down. Shots where the raise or let-down is not found are left out.
   */
  readonly replays = computed(() => {
    const out = new Map<string, ReplayTrace>();
    const rec = this.recording();
    const bowIndex = this.detectSensor();
    const bow = this.bowData();
    const kind = this.sensors()[bowIndex]?.kind ?? '';
    const motion = bow ? bowMotion(bow, kind) : undefined;
    if (!bow || !motion) return out;
    const arms = this.arms();
    for (const shot of this.shots()) {
      if (shot.discarded) continue;
      const span = shotSpan(bow, kind, shot.releaseTime);
      if (!span) continue;
      const trace = buildReplay({
        shot,
        span,
        bow,
        motion,
        arms: arms
          .filter((a) => a.releases.has(shot.id))
          .map((a) => ({
            label: [a.label, a.placement?.toLowerCase()].filter(Boolean).join(', '),
            role: a.role,
            data: rec!.sensors[a.sensor],
            axes: a.axes,
            release: a.releases.get(shot.id)!,
          })),
      });
      if (trace) out.set(shot.id, trace);
    }
    return out;
  });

  /**
   * The whole shot around a release: from when the bow starts to be raised to when it starts
   * to be taken down (a bow sensor with a bow frame), or 4 s before to 2 s after when that is not found.
   */
  shotSpan(releaseTime: number): [number, number] {
    const data = this.bowData();
    const kind = this.sensors()[this.detectSensor()]?.kind ?? '';
    return (data && shotSpan(data, kind, releaseTime)) ?? [releaseTime - 4000, releaseTime + 2000];
  }

  /** Releases found now that are not recorded shots. */
  readonly extraReleases = computed(() => {
    const shots = this.shots();
    return this.releases().filter((r) => !shots.some((s) => Math.abs(r - s.releaseTime) <= MATCH_MS));
  });

  readonly markers = computed<Marker[]>(() => [
    ...this.shots()
      .filter((s) => !s.discarded)
      .map((s) => ({ time: s.releaseTime, kind: 'shot' as const })),
    ...this.releases().map((time) => ({ time, kind: 'release' as const })),
    ...(this.drill()?.results.flatMap((r) => r.warnings.map((time) => ({ time, kind: 'warning' as const }))) ?? []),
  ]);

  readonly spans = computed<Span[]>(() => [
    ...(this.recording()?.header.session.dropouts ?? []).map((d) => ({ start: d.start, end: d.end ?? this.fullRange()[1], kind: 'lost' as const })),
    ...(this.recording()?.header.session.pauses ?? []).map((p) => ({ start: p.start, end: p.end ?? this.fullRange()[1], kind: 'pause' as const })),
    ...(this.drill()?.results.map((r) => ({ start: r.start, end: r.end, kind: 'hold' as const })) ?? []),
    ...this.holds().map((h) => ({ start: h.start, end: h.end ?? h.start + h.heldMs, kind: 'detected' as const })),
  ]);

  open(recording: Recording, source: string): void {
    this.recording.set(recording);
    this.source.set(source);
    // A MantisX first when there are two bow sensors (as in the recorder)
    const sensors = recording.header.session.sensors;
    const mantis = sensors.findIndex((s) => s.role === 'bow' && s.kind === 'mantisx-ble');
    const bow = mantis >= 0 ? mantis : sensors.findIndex((s) => s.role === 'bow');
    this.detectSensor.set(Math.max(0, bow));
    this.threshold.set(releaseThreshold(sensors[Math.max(0, bow)]?.kind));
    const shown = new Set<string>();
    this.sensors().forEach((s) => {
      const main = s.channels.some((c) => c.key === 'bow') ? ['bow', 'euler'] : ['gyro', 'euler'];
      for (const c of s.channels) if (main.includes(c.key)) shown.add(`${s.index}:${c.key}`);
    });
    this.shown.set(shown);
    this.range.set(this.fullRange());
  }

  toggleShown(key: string): void {
    const next = new Set(this.shown());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.shown.set(next);
  }

  /** Sets the visible range, kept inside the recording and at least 50 ms wide. */
  setRange([t0, t1]: [number, number]): void {
    const [f0, f1] = this.fullRange();
    const width = Math.min(Math.max(50, t1 - t0), f1 - f0);
    let start = Math.max(f0, Math.min(t0, f1 - width));
    if (!Number.isFinite(start)) start = f0;
    this.range.set([start, start + width]);
  }

  /** Shows `width` ms with `time` in the middle (or the whole recording). */
  show(time: number, width: number): void {
    this.setRange([time - width / 2, time + width / 2]);
  }

  setWidth(width: number | 'all'): void {
    if (width === 'all') this.range.set(this.fullRange());
    else {
      const [t0, t1] = this.range();
      this.show((t0 + t1) / 2, width);
    }
  }

  pan(fraction: number): void {
    const [t0, t1] = this.range();
    const d = (t1 - t0) * fraction;
    this.setRange([t0 + d, t1 + d]);
  }

  setLimit(key: keyof HoldLimits, value: number): void {
    if (Number.isFinite(value) && value > 0) this.limits.update((l) => ({ ...l, [key]: value }));
  }

  resetDetection(): void {
    this.threshold.set(releaseThreshold(this.sensors()[this.detectSensor()]?.kind));
    this.limits.set({ ...HOLD_LIMITS });
  }
}
