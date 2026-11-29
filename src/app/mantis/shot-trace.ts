import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { ShotTrace } from '../data/models';
import { MantisPhase, MantisProblem, zeroFrom } from './mantis-core';
import { compareLines, TRACE_SIZE, traceDrawing, TraceZoom } from './trace-geometry';
import { TraceZero } from './trace-zero.service';

const PHASE_LABEL: Record<MantisPhase, string> = {
  SETUP: 'Opsætning',
  DRAW: 'Træk',
  TARGET: 'Sigte',
  HOLD: 'Hold',
  RELEASE: 'Efter slip',
};

const DIRECTION_LABEL: Record<MantisProblem['direction'], string> = {
  Left: 'til venstre',
  Right: 'til højre',
  Top: 'op',
  Bottom: 'ned',
  'Top Left': 'op og til venstre',
  'Top Right': 'op og til højre',
  'Bottom Left': 'ned og til venstre',
  'Bottom Right': 'ned og til højre',
};

/**
 * One shot as the MantisX app shows it (docs/mantis-skudmodel.md, section 8): the aim's
 * trace in degrees around the release, coloured by phase, with the ring grid, markers for
 * the draw, the hold and the release, two cant ticks, and the shot's score and times.
 */
@Component({
  selector: 'app-shot-trace',
  imports: [DecimalPipe],
  templateUrl: './shot-trace.html',
  styleUrl: './shot-trace.scss',
})
export class ShotTraceView {
  private readonly zeroStore = inject(TraceZero);

  readonly trace = input.required<ShotTrace>();
  /** Drawn faintly behind, aligned at the release (e.g. the shot before). */
  readonly compare = input<ShotTrace>();

  protected readonly size = TRACE_SIZE;
  protected readonly zoom = signal<TraceZoom>('all');
  protected readonly zero = this.zeroStore.zero;
  protected readonly phaseLabel = PHASE_LABEL;

  /** Cant and elevation at the release, as shown (with Zero). */
  protected readonly atRelease = computed(() => {
    const s = this.trace().shot;
    const i = s.analysis?.releaseIndex || s.shotIndex;
    const z = this.zero();
    return { cant: (s.cant[i] ?? 0) + z.cant, pitch: (s.absPitch[i] ?? 0) + z.pitch, rawCant: s.cant[i] ?? 0, rawPitch: s.absPitch[i] ?? 0 };
  });

  protected readonly drawing = computed(() => traceDrawing(this.trace().shot, this.zoom(), this.atRelease().cant));
  protected readonly compareDrawing = computed(() => {
    const c = this.compare();
    return c ? compareLines(c.shot, this.drawing().frame) : [];
  });

  protected readonly analysis = computed(() => this.trace().shot.analysis);
  protected readonly times = computed(() => {
    const a = this.analysis();
    if (!a) return [];
    // Points are 1/100 s
    return [
      { phase: 'SETUP' as const, s: a.setupTime / 100 },
      { phase: 'DRAW' as const, s: a.drawTime / 100 },
      { phase: 'TARGET' as const, s: a.targetTime / 100 },
      { phase: 'HOLD' as const, s: a.holdTime / 100 },
    ];
  });
  protected readonly problem = computed(() => {
    const p = this.analysis()?.problem;
    return p ? { text: DIRECTION_LABEL[p.direction], distance: p.distance } : undefined;
  });

  /** Zero from this shot: the shown cant (and elevation, when asked) at its release become 0. */
  protected setZero(withPitch: boolean): void {
    const r = this.atRelease();
    this.zeroStore.set(zeroFrom({ cant: r.rawCant, pitch: r.rawPitch }, withPitch));
  }

  protected clearZero(): void {
    this.zeroStore.clear();
  }

  protected abs(v: number): number {
    return Math.abs(v);
  }
}
