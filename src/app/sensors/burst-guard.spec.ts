import { describe, expect, it } from 'vitest';
import { BurstGuard } from './burst-guard';

describe('BurstGuard', () => {
  it('lets a steady 200 Hz through, also when notifications come in bunches', () => {
    const g = new BurstGuard(800);
    for (let t = 0; t < 5000; t += 40) expect(g.check(t, 8)).toBe(false); // 8 samples every 40 ms
    for (let t = 5000; t < 5300; t += 10) expect(g.check(t, 5)).toBe(false); // a short catch-up at 500 Hz
  });

  it('leaves out a burst after the screen was locked, then lets real time through again', () => {
    const g = new BurstGuard(800);
    for (let t = 0; t < 1000; t += 5) g.check(t, 1);
    // 20 s of data in 0.5 s
    let kept = 0;
    for (let t = 31000; t < 31500; t += 0.125) if (!g.check(t, 1)) kept++;
    expect(kept).toBeLessThan(100);
    let after = 0;
    for (let t = 31500; t < 32500; t += 5) if (!g.check(t, 1)) after++;
    expect(after).toBeGreaterThan(170);
    expect(g.dropped).toBeGreaterThan(3800);
  });
});
