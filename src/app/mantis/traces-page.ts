import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Db } from '../data/db';
import { Session, ShotRecord, ShotTrace } from '../data/models';
import { loadStoredRecording } from '../recording/export';
import { tracesFromRecording } from './replay';
import { TraceBrowser } from './trace-browser';

/** A stored session's shot traces (/spor?session=…). */
@Component({
  selector: 'app-traces-page',
  imports: [DatePipe, RouterLink, TraceBrowser],
  template: `
    <div class="page">
      <section class="card">
        <div class="card-head">
          <h2>Skudspor</h2>
          <a class="button-link" routerLink="/optagelser">Optagelser</a>
        </div>
        @if (session(); as s) {
          <p class="muted">{{ s.startedAt | date: 'd. MMM y, HH:mm' }}, {{ traces().length }} skudspor</p>
          <app-trace-browser [traces]="traces()" [shots]="shots()" empty="Optagelsen har ingen skudspor. De gemmes fra 29. november 2026, når der sidder en MantisX eller WitMotion på buen." />
          @if (!traces().length && s.rawSaved !== false && shots().length) {
            <button (click)="build(s)" [disabled]="building()">{{ building() ? 'Laver skudspor…' : 'Lav skudspor fra optagelsen' }}</button>
            <p class="muted small">Kører de gemte målinger igennem skudmodellen, som optageren gør under skydningen.</p>
          }
          @if (message(); as m) {
            <p class="muted">{{ m }}</p>
          }
        } @else if (loaded()) {
          <p class="muted">Optagelsen findes ikke.</p>
        }
      </section>
    </div>
  `,
})
export class TracesPage {
  private readonly db = inject(Db);

  readonly session = signal<Session | undefined>(undefined);
  readonly shots = signal<ShotRecord[]>([]);
  readonly traces = signal<ShotTrace[]>([]);
  readonly loaded = signal(false);
  readonly building = signal(false);
  readonly message = signal<string | undefined>(undefined);

  constructor() {
    const id = inject(ActivatedRoute).snapshot.queryParamMap.get('session');
    void this.load(id);
  }

  async build(session: Session): Promise<void> {
    this.building.set(true);
    this.message.set(undefined);
    try {
      const traces = tracesFromRecording(await loadStoredRecording(this.db, session));
      for (const t of traces) await this.db.saveTrace(t);
      this.traces.set(traces);
      if (!traces.length) this.message.set('Der var ingen buesensor med målinger at lave skudspor fra.');
    } catch (e) {
      this.message.set(`Kunne ikke lave skudspor: ${e}`);
    } finally {
      this.building.set(false);
    }
  }

  private async load(id: string | null): Promise<void> {
    const session = id ? await this.db.db.sessions.get(id) : undefined;
    if (session) {
      const [shots, traces] = await Promise.all([this.db.shots(session.id), this.db.traces(session.id)]);
      this.shots.set(shots);
      this.traces.set(traces);
    }
    this.session.set(session);
    this.loaded.set(true);
  }
}
