import { elevationLabel } from './bow-motion';
import { BuildInfo, versionLabel } from '../build-info.model';
import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Db } from '../data/db';
import { Session, TARGET_ELEVATIONS } from '../data/models';
import { loadStoredRecording } from '../recording/export';
import { decodeRecording } from '../recording/recording-file';
import { HoldLimits } from '../training/hold-detector';
import { formatTime } from './analysis';
import { SignalPlot } from './signal-plot';
import { ShotReplay } from './shot-replay-panel';
import { Workbench } from './workbench.service';

/** Visible widths to jump between (ms). */
const WIDTHS: { label: string; value: number | 'all' }[] = [
  { label: 'Alt', value: 'all' },
  { label: '60 s', value: 60000 },
  { label: '20 s', value: 20000 },
  { label: '6 s', value: 6000 },
  { label: '2 s', value: 2000 },
  { label: '0,5 s', value: 500 },
];

/**
 * Analysis workbench: open a recording (stored on this device or an .amrec file), see
 * every sensor's signals on one time axis, jump to shots and holds, and run the release
 * and hold detection again with other limits to see what they catch.
 */
@Component({
  selector: 'app-workbench-page',
  imports: [FormsModule, DatePipe, DecimalPipe, SignalPlot, ShotReplay],
  templateUrl: './workbench-page.html',
  styleUrl: './workbench-page.scss',
})
export class WorkbenchPage {
  private readonly db = inject(Db);
  readonly wb = inject(Workbench);

  /** Session id from the route (?session=…), opened when given. */
  readonly session = input<string>();

  readonly widths = WIDTHS;
  readonly thresholds = [0.5, 1, 2, 3, 4, 6, 8];
  readonly targets = TARGET_ELEVATIONS;
  readonly stored = signal<Session[]>([]);
  readonly pickedId = signal<string | undefined>(undefined);
  readonly busy = signal(false);
  /** The timeline and the raw signal plots, closed by default (for troubleshooting). */
  readonly showRaw = signal(false);
  readonly error = signal<string | undefined>(undefined);

  readonly limitFields: { key: keyof HoldLimits; label: string }[] = [
    { key: 'move', label: 'Bevægelse før hold (°/s)' },
    { key: 'still', label: 'Roligt under (°/s)' },
    { key: 'end', label: 'Slut over (°/s)' },
    { key: 'settleMs', label: 'Roligt i (ms)' },
    { key: 'driftLimit', label: 'Flyt under hold (°)' },
    { key: 'raiseDeg', label: 'Løftet op på målet (°, MantisX)' },
  ];

  readonly header = computed(() => this.wb.recording()?.header);
  /** The detection sensor's angular speed, for the overview. */
  readonly overview = computed(() => {
    const s = this.wb.sensors()[this.wb.detectSensor()] ?? this.wb.sensors()[0];
    const ch = s?.channels.find((c) => c.key === 'gyro') ?? s?.channels[0];
    if (!s || !ch) return undefined;
    const mag = ch.series.find((x) => x.label === '|ω|' || x.label === '|a|') ?? ch.series[0];
    return { t: s.t, channel: { ...ch, series: [mag] } };
  });
  readonly overviewSpans = computed(() => [...this.wb.spans(), { start: this.wb.range()[0], end: this.wb.range()[1], kind: 'window' as const }]);
  readonly found = computed(() => this.wb.shotMatches().filter((m) => m.found && !m.shot.discarded).length);
  readonly realShots = computed(() => this.wb.shots().filter((s) => !s.discarded).length);
  /** The archer's own rating of the session's focus. */
  readonly rated = computed(() => {
    const shots = this.wb.shots().filter((s) => !s.discarded);
    return { good: shots.filter((s) => s.selfRating === 'good').length, bad: shots.filter((s) => s.selfRating === 'bad').length };
  });

  readonly version = (app: BuildInfo | undefined) => versionLabel(app);

  constructor() {
    void this.loadStored();
  }

  async loadStored(): Promise<void> {
    const sessions = await this.db.sessions();
    this.stored.set(sessions);
    const wanted = this.session();
    if (wanted && this.wb.recording()?.header.session.id !== wanted) {
      const s = sessions.find((x) => x.id === wanted);
      if (s) await this.openStored(s);
    }
    this.pickedId.set(wanted ?? sessions[0]?.id);
  }

  async openPicked(): Promise<void> {
    const s = this.stored().find((x) => x.id === this.pickedId());
    if (s) await this.openStored(s);
  }

  async openStored(session: Session): Promise<void> {
    await this.run(async () => {
      const rec = await loadStoredRecording(this.db, session);
      this.wb.open(rec, 'Gemt på enheden');
    });
  }

  async openFile(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    await this.run(async () => this.wb.open(await decodeRecording(file), file.name));
    (event.target as HTMLInputElement).value = '';
  }

  private async run(task: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(undefined);
    try {
      await task();
    } catch (e) {
      this.error.set(`Kunne ikke åbne optagelsen: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy.set(false);
    }
  }

  /** Shows a shot: 4 s before the release (aiming) to 2 s after (follow-through). */
  /** The shot being played back and the other shots to compare with. */
  /** The shot played back: the one clicked, or the first shot. */
  readonly shownShotId = computed(() => this.wb.replayShotId() ?? this.wb.shots().find((s) => !s.discarded && this.wb.replays().has(s.id))?.id);
  readonly replay = computed(() => {
    const id = this.shownShotId();
    return id ? this.wb.replays().get(id) : undefined;
  });
  readonly otherReplays = computed(() => [...this.wb.replays().values()]);

  /** Opens a shot: shows it in the plots and plays it back. */
  openShot(shot: { id: string; releaseTime: number }): void {
    this.showShot(shot.releaseTime);
    this.wb.replayShotId.set(shot.id);
    // The playback is above the table
    document.getElementById('afspilning')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** Shows the whole shot, from the raise to the let-down, with a little room on both sides. */
  showShot(time: number): void {
    const [start, end] = this.wb.shotSpan(time);
    this.wb.setRange([start - 500, end + 500]);
  }

  showHold(start: number, end: number): void {
    const pad = Math.max(1000, (end - start) * 0.1);
    this.wb.setRange([start - pad, end + pad]);
    this.showRaw.set(true);
  }

  sessionLabel(s: Session): string {
    const d = new Date(s.startedAt).toLocaleString('da-DK', { dateStyle: 'short', timeStyle: 'short' });
    return `${d}, ${s.drill ? 'holdeøvelse' : `${s.shotCount} skud`}`;
  }

  time(ms: number): string {
    return formatTime(ms);
  }

  seconds(ms: number): string {
    return (ms / 1000).toLocaleString('da-DK', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  }

  targetLabel(value: string | undefined): string {
    return this.targets.find((t) => t.value === value)?.label ?? '';
  }

  /** The bow's measured angle at the release (e.g. "12° op"), or else the archer's up/level/down. */
  shotTarget(shot: { id: string; target?: string }): string {
    const e = this.wb.elevations().get(shot.id);
    return e !== undefined ? elevationLabel(e) : this.targetLabel(shot.target);
  }

  /** E.g. "↓ 9,2° ← 4,1°" for how the bow turned in a shot's release. */
  turnLabel(shotId: string): string {
    const turn = this.wb.releaseTurns().get(shotId);
    if (!turn) return '–';
    const deg = (v: number) => Math.abs(v).toLocaleString('da-DK', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + '°';
    return `${turn.up >= 0 ? '↑' : '↓'} ${deg(turn.up)} ${turn.right >= 0 ? '→' : '←'} ${deg(turn.right)}`;
  }

  /** E.g. "↓ 4,3° → 2,0°" for how an arm moved, or "–". */
  armLabel(turn: { up: number; right: number } | null | undefined): string {
    if (!turn || !Number.isFinite(turn.up) || !Number.isFinite(turn.right)) return '–';
    const deg = (v: number) => Math.abs(v).toLocaleString('da-DK', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + '°';
    return `${turn.up >= 0 ? '↑' : '↓'} ${deg(turn.up)} ${turn.right >= 0 ? '→' : '←'} ${deg(turn.right)}`;
  }

  /** E.g. "1,8 s" until the arm was taken down after the release. */
  /** `?.` in a template gives null, not undefined, when the shot has no arm data. */
  downLabel(seconds: number | null | undefined): string {
    return seconds == null || !Number.isFinite(seconds) ? '–' : seconds.toLocaleString('da-DK', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + ' s';
  }

  setLimit(key: keyof HoldLimits, value: string): void {
    this.wb.setLimit(key, parseFloat(String(value).replace(',', '.')));
  }
}
