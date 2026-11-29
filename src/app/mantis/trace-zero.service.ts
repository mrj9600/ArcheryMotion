import { Injectable, signal } from '@angular/core';
import { ZeroAdjust } from './mantis-core';

const KEY = 'archerymotion.traceZero';

/**
 * The Zero points (cant and elevation), kept on the device as the MantisX app keeps them
 * (CANT_ADJUST and PITCH_ADJUST): one pair for all shots, added only when values are shown.
 */
@Injectable({ providedIn: 'root' })
export class TraceZero {
  readonly zero = signal<ZeroAdjust>(load());

  set(zero: ZeroAdjust): void {
    this.zero.set(zero);
    try {
      localStorage.setItem(KEY, JSON.stringify(zero));
    } catch {
      // Not remembered
    }
  }

  clear(): void {
    this.set({ cant: 0, pitch: 0 });
  }
}

function load(): ZeroAdjust {
  try {
    const z = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<ZeroAdjust> | null;
    return { cant: Number(z?.cant) || 0, pitch: Number(z?.pitch) || 0 };
  } catch {
    return { cant: 0, pitch: 0 };
  }
}
