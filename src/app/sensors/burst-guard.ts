/**
 * Tells when samples arrive in a burst, far faster than the sensor measures them. That
 * happens when the phone has held the notifications back (the screen was locked, the page
 * in the background) and then delivers them all at once: on 24 November 2026 a WitMotion's
 * 1½ minutes of data came in 0.8 s. Their times can then only be guessed, so they are left
 * out and the recording gets a gap instead (the archer's choice, 28 November 2026).
 *
 * A burst starts when more than `maxHz` arrive over the last WINDOW_MS, and ends when the
 * rate is back under half of that. In normal operation a WitMotion at 200 Hz reached at
 * most 560 Hz over 100 ms (small catch-ups), in the recordings of 23–28 November 2026.
 */
const WINDOW_MS = 100;

export class BurstGuard {
  private readonly arrivals: { time: number; n: number }[] = [];
  private count = 0;
  private bursting = false;
  /** Samples left out so far. */
  dropped = 0;

  constructor(private readonly maxHz: number) {}

  /** Notes `n` samples arriving at `arrival` (ms); true if they come in a burst and should be left out. */
  check(arrival: number, n: number): boolean {
    this.arrivals.push({ time: arrival, n });
    this.count += n;
    while (this.arrivals.length && this.arrivals[0].time <= arrival - WINDOW_MS) this.count -= this.arrivals.shift()!.n;
    const hz = (this.count * 1000) / WINDOW_MS;
    if (!this.bursting && hz > this.maxHz) this.bursting = true;
    else if (this.bursting && hz < this.maxHz / 2) this.bursting = false;
    if (this.bursting) this.dropped += n;
    return this.bursting;
  }
}
