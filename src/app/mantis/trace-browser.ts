import { Component, computed, effect, input, signal, untracked } from '@angular/core';
import { ShotRecord, ShotTrace } from '../data/models';
import { ShotTraceView } from './shot-trace';

/**
 * Pages through a session's shot traces, newest shown first as in the MantisX app. The shot
 * before is drawn faintly behind (can be turned off). A new trace is shown when it arrives,
 * unless the archer has picked another one.
 */
@Component({
  selector: 'app-trace-browser',
  imports: [ShotTraceView],
  template: `
    @if (current(); as t) {
      <div class="nav">
        <button class="secondary" (click)="step(-1)" [disabled]="index() <= 0" aria-label="Forrige skud">‹</button>
        <strong class="grow">Skud {{ shotNumber(t) }}@if (isDiscarded(t)) {<span class="muted"> (ikke et skud)</span>}</strong>
        <label class="check small"><input type="checkbox" [checked]="showCompare()" (change)="showCompare.set($any($event.target).checked)" /> Forrige bagved</label>
        <button class="secondary" (click)="step(1)" [disabled]="index() >= ordered().length - 1" aria-label="Næste skud">›</button>
      </div>
      <app-shot-trace [trace]="t" [compare]="showCompare() ? previous() : undefined" />
    } @else {
      <p class="muted">{{ empty() }}</p>
    }
  `,
  styles: `
    .nav {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
    }
    .grow {
      flex: 1;
    }
    .small {
      font-size: 13px;
    }
    .nav button {
      padding: 4px 14px;
      font-size: 20px;
    }
  `,
})
export class TraceBrowser {
  readonly traces = input.required<ShotTrace[]>();
  readonly shots = input<ShotRecord[]>([]);
  readonly empty = input('Ingen skudspor.');

  /** Picked trace; undefined = follow the newest. */
  private readonly picked = signal<string | undefined>(undefined);
  protected readonly showCompare = signal(false);

  /** Oldest first, so ‹ goes back in time. */
  protected readonly ordered = computed(() => [...this.traces()].sort((a, b) => a.releaseTime - b.releaseTime));
  protected readonly index = computed(() => {
    const list = this.ordered();
    const id = this.picked();
    const k = id ? list.findIndex((t) => t.id === id) : -1;
    return k >= 0 ? k : list.length - 1;
  });
  protected readonly current = computed(() => this.ordered()[this.index()]);
  protected readonly previous = computed(() => this.ordered()[this.index() - 1]);

  constructor() {
    // A new shot jumps to the newest again, as the app shows each shot as it comes
    let count = 0;
    effect(() => {
      const n = this.traces().length;
      if (n > count && count > 0) untracked(() => this.picked.set(undefined));
      count = n;
    });
  }

  /** Shows the trace of this shot, if it has one. */
  show(shotId: string): void {
    const t = this.traces().find((x) => x.shotId === shotId);
    if (t) this.picked.set(t.id);
  }

  protected step(by: number): void {
    const t = this.ordered()[this.index() + by];
    if (t) this.picked.set(t.id);
  }

  protected shotNumber(t: ShotTrace): string {
    return String(this.shots().find((s) => s.id === t.shotId)?.number ?? '?');
  }

  protected isDiscarded(t: ShotTrace): boolean {
    return !!this.shots().find((s) => s.id === t.shotId)?.discarded;
  }
}
