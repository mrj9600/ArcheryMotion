import { Component, ElementRef, effect, inject, Injectable, signal, viewChild } from '@angular/core';

export interface ConfirmOptions {
  /** Short question, e.g. "Stop optagelsen?". */
  title: string;
  /** More about what happens, if needed. */
  message?: string;
  /** The button that goes ahead, e.g. "Stop". */
  ok: string;
  /** The button that changes nothing, e.g. "Fortsæt optagelsen". */
  cancel?: string;
  /** Red go-ahead button, for something that cannot be undone. */
  danger?: boolean;
}

/**
 * The app's own yes/no question. The browser's confirm() always shows the site's address
 * ("mrj9600.github.io siger") above the question, which cannot be changed.
 */
@Injectable({ providedIn: 'root' })
export class Confirm {
  readonly open = signal<(ConfirmOptions & { answer: (yes: boolean) => void }) | undefined>(undefined);

  ask(options: ConfirmOptions): Promise<boolean> {
    this.open()?.answer(false);
    return new Promise((resolve) => {
      this.open.set({
        ...options,
        answer: (yes) => {
          this.open.set(undefined);
          resolve(yes);
        },
      });
    });
  }
}

/** Shows the question from Confirm. Placed once, in the app's root. */
@Component({
  selector: 'app-confirm-dialog',
  template: `
    <dialog #dialog (cancel)="$event.preventDefault(); answer(false)" (click)="onBackdrop($event)">
      @if (confirm.open(); as q) {
        <h2>{{ q.title }}</h2>
        @if (q.message) {
          <p>{{ q.message }}</p>
        }
        <div class="buttons">
          <button class="secondary" (click)="answer(false)">{{ q.cancel ?? 'Annullér' }}</button>
          <button [class.danger]="q.danger" (click)="answer(true)">{{ q.ok }}</button>
        </div>
      }
    </dialog>
  `,
  styles: `
    dialog {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 20px;
      width: min(420px, calc(100vw - 32px));
    }
    dialog::backdrop {
      background: rgba(0, 0, 0, 0.6);
    }
    h2 {
      margin: 0 0 8px;
      font-size: 18px;
    }
    p {
      margin: 0 0 8px;
      color: var(--muted);
    }
    .buttons {
      display: flex;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 16px;
    }
    .buttons button {
      min-height: 44px;
      padding: 0 16px;
    }
  `,
})
export class ConfirmDialog {
  readonly confirm = inject(Confirm);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    effect(() => {
      const el = this.dialog().nativeElement;
      if (this.confirm.open() && !el.open) el.showModal();
      else if (!this.confirm.open() && el.open) el.close();
    });
  }

  answer(yes: boolean): void {
    this.confirm.open()?.answer(yes);
  }

  /** A tap outside the box is "no". */
  onBackdrop(event: MouseEvent): void {
    if (event.target === this.dialog().nativeElement) this.answer(false);
  }
}
