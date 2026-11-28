import { describe, expect, it } from 'vitest';
import { MotionSample, Vec3 } from '../sensors/sensor.model';
import { HoldDetector, HoldEvent } from './hold-detector';
import { isFalseStart } from './hold-drill.service';

/** Feeds `seconds` of 100 Hz samples whose gyro is given by `gyro(t)` (t in s since t0). */
function run(d: HoldDetector, from: number, seconds: number, gyro: (t: number) => Vec3, pitch = () => 0): HoldEvent[] {
  const events: HoldEvent[] = [];
  for (let i = 0; i < seconds * 100; i++) {
    const t = from + i / 100;
    const sample: MotionSample = { time: t * 1000, gyro: gyro(t), euler: [0, pitch(), 0] };
    events.push(...d.feed(sample));
  }
  return events;
}

const sway = (amp: number) => (t: number): Vec3 => [amp * Math.sin(t * 3), amp * Math.cos(t * 2), 0];

describe('HoldDetector', () => {
  it('does not start without a draw movement first', () => {
    const d = new HoldDetector();
    expect(run(d, 0, 3, sway(1))).toEqual([]);
    expect(d.state).toBe('waiting');
  });

  it('finds the start and end of a hold and keeps the let-down out of it', () => {
    const d = new HoldDetector();
    run(d, 0, 1, () => [40, 0, 0]); // raising and drawing
    const events = [...run(d, 1, 10, sway(1.5)), ...run(d, 11, 1, () => [80, 0, 0])];
    const start = events.find((e) => e.type === 'start')!;
    const end = events.find((e) => e.type === 'end')!;
    expect(start.time).toBeGreaterThan(1000);
    expect(start.time).toBeLessThan(1600);
    expect(end.time).toBeGreaterThan(10900);
    expect(end.time).toBeLessThan(11100);
    const stats = d.stats();
    expect(stats.heldMs).toBeGreaterThan(9000);
    expect(stats.goodFormMs).toBe(stats.heldMs);
    expect(stats.warnings).toEqual([]);
    expect(stats.sway).toBeGreaterThan(0.5);
    expect(stats.sway).toBeLessThan(2);
    expect(stats.drift).toBeLessThan(0.1);
  });

  it('warns when the sway grows to well above the first seconds', () => {
    const d = new HoldDetector();
    run(d, 0, 1, () => [40, 0, 0]);
    const events = [...run(d, 1, 6, sway(2)), ...run(d, 7, 5, sway(10))];
    const warnings = events.filter((e) => e.type === 'warning');
    expect(warnings.length).toBe(1);
    const stats = d.stats();
    expect(stats.goodFormMs).toBeGreaterThan(4500);
    expect(stats.goodFormMs).toBeLessThan(7000);
  });

  it('warns on tremor (fast shaking)', () => {
    const d = new HoldDetector();
    run(d, 0, 1, () => [40, 0, 0]);
    const shake = (t: number): Vec3 => [8 * Math.sin(t * 2 * Math.PI * 12), 0, 0];
    const events = [...run(d, 1, 6, sway(2)), ...run(d, 7, 4, (t) => sway(2)(t).map((v, i) => v + shake(t)[i]) as Vec3)];
    expect(events.some((e) => e.type === 'warning')).toBe(true);
    expect(d.stats().tremor).toBeGreaterThan(1);
  });

  it('measures drift of the bow angle', () => {
    const d = new HoldDetector();
    run(d, 0, 1, () => [40, 0, 0]);
    run(d, 1, 8, sway(0.5), () => 0);
    run(d, 9, 2, sway(0.5), () => 3); // bow dropped 3°
    run(d, 11, 1, () => [80, 0, 0]);
    expect(d.stats().drift).toBeGreaterThan(2.5);
  });

  it('ends the hold at a shot and ignores the bow settling after it', () => {
    const d = new HoldDetector();
    run(d, 0, 1, () => [40, 0, 0]);
    run(d, 1, 5, sway(1));
    const end = d.release(6000);
    expect(end).toEqual({ type: 'end', time: 6000, by: 'shot' });
    expect(d.stats().heldMs).toBeGreaterThan(4500);
    d.arm();
    // The bow swings in the sling and comes to rest: no new hold
    const after = [...run(d, 6, 1, () => [60, 0, 0]), ...run(d, 7, 4, sway(0.5))];
    expect(after.some((e) => e.type === 'start')).toBe(false);
  });

  it('ends a hold when the bow slowly moves far from where it started', () => {
    const d = new HoldDetector();
    run(d, 0, 1, () => [40, 0, 0]);
    const events = run(d, 1, 12, sway(1), () => 0);
    expect(events.some((e) => e.type === 'start')).toBe(true);
    // Moved 15° over 3 s, slower than the end speed
    const drift = run(d, 13, 3, sway(1), () => 0).concat(run(d, 16, 3, sway(1), () => 15));
    expect(drift.some((e) => e.type === 'end')).toBe(true);
  });

  it('uses a given holding level from the start', () => {
    const d = new HoldDetector();
    d.setReference([0, 0, 0]);
    run(d, 0, 1, () => [40, 0, 0], () => 30);
    expect(run(d, 1, 3, sway(1), () => 30)).toEqual([]); // bow resting 30° lower (positive pitch = front down)
    run(d, 4, 1, () => [40, 0, 0], () => 5);
    expect(run(d, 5, 2, sway(1), () => 5).some((e) => e.type === 'start')).toBe(true);
  });

  it('does not keep the pose of one shot for the next (the next target may be higher or lower)', () => {
    const d = new HoldDetector();
    run(d, 0, 1, () => [40, 0, 0]);
    run(d, 1, 5, sway(1), () => 0);
    d.release(6000);
    d.arm();
    run(d, 6, 10, sway(0.5), () => 40); // the bow lowered and resting
    run(d, 16, 1, () => [40, 0, 0], () => 25);
    expect(run(d, 17, 2, sway(1), () => 25).some((e) => e.type === 'start')).toBe(true); // 25° further down
  });

  it('starts a hold not before 8 s after a shot (watching the arrow)', () => {
    const d = new HoldDetector();
    d.release(0);
    d.arm();
    run(d, 0, 1, () => [40, 0, 0]);
    expect(run(d, 1, 5, sway(1)).some((e) => e.type === 'start')).toBe(false);
  });

  it('does not take the set-up (bow lower than full draw) for a hold', () => {
    const d = new HoldDetector();
    d.setReference([0, 0, 0]);
    d.arm();
    run(d, 0, 1, () => [40, 0, 0]);
    expect(run(d, 1, 3, sway(1), () => 18)).toEqual([]); // set-up, 18° below
    const events = run(d, 4, 3, sway(1), () => -15); // higher than the level step's pose is fine
    expect(events.some((e) => e.type === 'start')).toBe(true);
  });
});

describe('HoldDetector with a MantisX (raise onto the target)', () => {
  /** Pitch + = pointing down. */
  const mantis = () => new HoldDetector(undefined, true);

  it('takes the bow still after a raise from the set-up for a hold', () => {
    const d = mantis();
    run(d, 0, 2, sway(0.5), () => 20); // set-up, 20° down
    run(d, 2, 1.5, () => [35, 0, 0], () => 5); // raise and draw
    expect(run(d, 3.5, 3, sway(1), () => 0).some((e) => e.type === 'start')).toBe(true);
  });

  it('does not take the set-up for a hold (nothing raised onto it)', () => {
    const d = mantis();
    run(d, 0, 4, sway(0.5), () => 20);
    run(d, 4, 0.5, () => [35, 0, 0], () => 20); // fidgeting at the same height
    expect(run(d, 4.5, 4, sway(1), () => 20).some((e) => e.type === 'start')).toBe(false);
  });

  it('does not take lifting the bow from the side for a raise', () => {
    const d = mantis();
    run(d, 0, 2, sway(0.5), () => 80); // hanging by the side
    run(d, 2, 1, () => [60, 0, 0], () => 50);
    expect(run(d, 3, 4, sway(1), () => 20).some((e) => e.type === 'start')).toBe(false);
  });
});

describe('isFalseStart', () => {
  it('drops short holds that ended by themselves, not shots or manual starts', () => {
    expect(isFalseStart('auto', 'auto', 1500, 5000)).toBe(true);
    expect(isFalseStart('auto', 'auto', 3000, 5000)).toBe(false);
    expect(isFalseStart('auto', 'auto', 2000, 3000)).toBe(false); // at most half the target
    expect(isFalseStart('shot', 'auto', 1500, 5000)).toBe(false);
    expect(isFalseStart('auto', 'manual', 1500, 5000)).toBe(false);
  });
});
