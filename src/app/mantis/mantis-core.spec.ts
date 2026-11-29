import { describe, expect, it } from 'vitest';
import {
  analyzeShot,
  analyzedPoints,
  downsampleShot,
  fromArcheryMotion,
  GyroCalibrator,
  LiveAngles,
  MANTIS_STEP_SCALE,
  MANTIS_TRACE_SCALE,
  MantisPoint,
  MantisRawShot,
  MantisSample,
  MantisStream,
  problemDirection,
  stabilityScore,
  zeroFrom,
} from './mantis-core';

const still = (over: Partial<MantisSample> = {}): MantisSample => ({ jm: 0.05, gx: 0, gz: 0, absPitch: 0, cant: 0, ...over });

describe('Mantis model: input', () => {
  it('takes an ArcheryMotion bow sample in real °/s, with the app\'s signs', () => {
    const s = fromArcheryMotion({ accMagnitude: 0.2, gyro: [10, 0, -5], euler: [3, 12, 0] })!;
    expect(s.jm).toBe(0.2);
    expect(s.gx).toBe(10);
    expect(s.gz).toBe(-5);
    // Pointing 12° down is −12 in the app, and its cant has the roll's sign turned
    expect(s.absPitch).toBe(-12);
    expect(s.cant).toBe(-3);
    // The app shows about 74 % of a movement, and 87 % of a step between points
    expect(MANTIS_TRACE_SCALE).toBeCloseTo(0.741, 2);
    expect(MANTIS_STEP_SCALE).toBeCloseTo(0.8719, 3);
  });

  it('takes the acceleration size from the vector for a WitMotion, and needs gyro and angles', () => {
    expect(fromArcheryMotion({ acc: [0, 0, 1.5], gyro: [0, 0, 0], euler: [0, 0, 0] })!.jm).toBeCloseTo(0.5);
    expect(fromArcheryMotion({ accMagnitude: 0.1, euler: [0, 0, 0] })).toBeUndefined();
  });
});

describe('Mantis model: gyro bias', () => {
  it('takes the bias once the sensor has been still for 600 samples, and subtracts it', () => {
    const c = new GyroCalibrator();
    let out = still();
    for (let k = 0; k < 598; k++) out = c.apply(still({ gx: 0.1, gz: -0.3 }));
    expect(c.calibrated).toBe(false);
    expect(out.gz).toBeCloseTo(-0.3);
    out = c.apply(still({ gx: 0.1, gz: -0.3 }));
    expect(c.calibrated).toBe(true);
    // The meter starts as if one sample of 0 had been seen
    expect(c.bias[2]).toBeCloseTo((-0.3 * 599) / 600);
    expect(out.gz).toBeCloseTo(-0.3 / 600);
    // Not measured again
    c.apply(still({ gz: 5 }));
    expect(c.bias[2]).toBeCloseTo((-0.3 * 599) / 600);
  });

  it('starts over when the sensor moves', () => {
    const c = new GyroCalibrator();
    for (let k = 0; k < 500; k++) c.apply(still({ gz: -0.3 }));
    c.apply(still({ gz: 3 }));
    for (let k = 0; k < 500; k++) c.apply(still({ gz: -0.3 }));
    expect(c.calibrated).toBe(false);
    for (let k = 0; k < 120; k++) c.apply(still({ gz: -0.3 }));
    expect(c.calibrated).toBe(true);
    expect(c.bias[2]).toBeCloseTo(-0.3);
  });

  it('uses the rough meter when the gyro wobbles a little', () => {
    const c = new GyroCalibrator();
    for (let k = 0; k < 900 && !c.calibrated; k++) c.apply(still({ gz: k % 2 ? 0.55 : 0 }));
    expect(c.calibrated).toBe(true);
    expect(c.bias[2]).toBeGreaterThan(0.2);
  });
});

describe('Mantis model: live values and zero', () => {
  it('shows the cant as the mean of the last 21 samples and smooths the elevation', () => {
    const l = new LiveAngles();
    for (let k = 0; k < 30; k++) l.push(10, k < 9 ? 100 : 1);
    expect(l.cant).toBe(1);
    // 29 steps of 5 % towards 10, starting at 0
    expect(l.pitch).toBeCloseTo(10 * (1 - 0.95 ** 29));
  });

  it('zeroes the shown values, the elevation only when asked', () => {
    expect(zeroFrom({ cant: 2.5, pitch: -1 }, false)).toEqual({ cant: -2.5, pitch: 0 });
    expect(zeroFrom({ cant: 2.5, pitch: -1 }, true)).toEqual({ cant: -2.5, pitch: 1 });
  });
});

/** A jolt like a release, with its rise starting at `at`. */
function jolt(at: number, k: number): number {
  return [0.5, 2, 5, 9, 12, 8, 4, 2][k - at] ?? 0.05;
}

describe('Mantis model: the stream', () => {
  it('cuts the shot at the release it is told of, and hands it out 1 s later with its follow-through', () => {
    const m = new MantisStream();
    const shots: MantisRawShot[] = [];
    const release = 3000;
    for (let k = 0; k < release + 500; k++) {
      // Still for the calibration, then the bow turns up 0.4 °/s until the release
      const gx = k > 2000 && k < release ? 0.4 : 0;
      const shot = m.push(still({ gx: gx + 0.2 }), k * 2.5);
      if (shot) shots.push(shot);
      if (k === release) expect(m.release(k * 2.5)).toBeUndefined();
    }
    expect(m.calibrator.calibrated).toBe(true);
    expect(shots).toHaveLength(1);
    const s = shots[0];
    expect(s.sample).toBe(release);
    expect(s.time).toBe(release * 2.5);
    // Everything from the start (less than 15 s), and up to 1 s after
    expect(s.pitch.length).toBe(s.sample + 400);
    expect(s.shotIndex).toBe(s.sample);
    expect(s.holdIndex).toBe(s.shotIndex - 300);
    expect(s.pullIndex).toBe(s.shotIndex - 60);
    // The trace is the gyro (less its bias) times 1/400 s: 1 s at 0.4 °/s
    expect(s.pitch[2900] - s.pitch[2500]).toBeCloseTo(0.4, 2);
  });

  it('resamples to 400 Hz, so the trace is in real degrees at any rate', () => {
    const m = new MantisStream();
    // 2 s still, then 1 s turning up at 10 °/s, sent at 340 Hz
    const dt = 1000 / 340;
    for (let k = 0; k * dt <= 3000; k++) m.push(still({ gx: k * dt > 2000 ? 10 : 0 }), k * dt);
    expect(m.count).toBeGreaterThan(1195);
    expect(m.count).toBeLessThanOrEqual(1201);
    expect(m.pitchNow).toBeCloseTo(10, 0);
  });

  it('hands out a shot still waiting when the next release comes, and leaves gaps unfilled', () => {
    const m = new MantisStream();
    m.push(still(), 0);
    m.push(still(), 1000);
    expect(m.count).toBe(2);
    for (let k = 1; k <= 400; k++) m.push(still(), 1000 + k * 2.5);
    m.release(1500);
    for (let k = 401; k <= 500; k++) m.push(still(), 1000 + k * 2.5);
    const first = m.release(2200)!;
    expect(first.time).toBe(1500);
    // Its follow-through is what came until the newest sample (0.75 s)
    expect(first.pitch.length - first.shotIndex).toBe(301);
    expect(m.flush()!.time).toBe(2200);
  });
});

/**
 * A shot as the archer shoots it (400 Hz): pointing 35° down in the set-up, raised to 10°
 * above the target, down onto it, held, released at sample 2800, and 1 s of follow-through.
 */
function exampleShot(): MantisRawShot {
  const pitch: number[] = [];
  const yaw: number[] = [];
  const absPitch: number[] = [];
  const lerp = (a: number, b: number, k: number, from: number, to: number) => a + ((b - a) * (k - from)) / (to - from);
  for (let k = 0; k < 3200; k++) {
    let y: number;
    if (k < 400) y = -35;
    else if (k < 1200) y = lerp(-35, 10, k, 400, 1200);
    else if (k < 1600) y = lerp(10, 3, k, 1200, 1600);
    else if (k < 2000) y = lerp(3, 1, k, 1600, 2000);
    else if (k <= 2800) y = lerp(1, 0, k, 2000, 2800) + 0.01 * Math.sin(k / 7);
    else y = lerp(0, 4, k, 2800, 3200);
    pitch.push(y);
    yaw.push(k > 2000 && k <= 2800 ? 0.01 * Math.cos(k / 5) : 0);
    absPitch.push(y);
  }
  return {
    pitch,
    yaw,
    absPitch,
    cant: pitch.map(() => 1),
    shotIndex: 2800,
    holdIndex: 2500,
    pullIndex: 2740,
    triggerHold: 0,
    triggerPull: 0,
    sample: 2800,
  };
}

describe('Mantis model: the stored shot', () => {
  it('keeps every 4th sample, and all from 20 before to 50 after the release', () => {
    const d = downsampleShot(exampleShot());
    // 0, 4, … 2776; all of 2780–2850; 2852, … 3196
    expect(d.pitch.length).toBe(695 + 71 + 87);
    expect(d.shotIndex).toBe(695 + 20);
    expect(d.pitch[d.shotIndex]).toBe(exampleShot().pitch[2800]);
    expect(d.holdIndex).toBe(2500 / 4);
  });

  it('finds the phases, cuts the set-up pointing down and scores the hold', () => {
    const a = analyzeShot(downsampleShot(exampleShot()));
    const r = a.analysis!;
    // Cut where the raise passed 25° down (sample ~578, every 4th kept)
    expect(r.trimmed).toBeGreaterThan(130);
    expect(r.trimmed).toBeLessThan(150);
    expect(a.absPitch[0]).toBeGreaterThanOrEqual(-25.5);
    expect(0 < r.drawIndex && r.drawIndex < r.targetIndex && r.targetIndex < r.holdIndex && r.holdIndex < r.releaseIndex).toBe(true);
    // Draw: from the top (10° up) down to 5°; hold: the last part within 2° of the release
    expect(r.drawTime).toBeGreaterThan(20);
    expect(r.holdTime).toBeGreaterThan(200);
    expect(r.score).toBeGreaterThan(50);
    expect(r.score).toBeLessThanOrEqual(100);
    const points = analyzedPoints(a);
    expect(points[r.releaseIndex].release).toBe(true);
    expect(points[r.releaseIndex + 1].phase).toBe('RELEASE');
    expect(points[r.holdIndex].phase).toBe('HOLD');
  });
});

describe('Mantis model: score and direction', () => {
  const line = (steps: [number, number][]): MantisPoint[] => {
    let x = 0;
    let y = 0;
    return steps.map(([dx, dy], k) => {
      x += dx;
      y += dy;
      return { x, y, dx, dy, absPitch: 0, cant: 0, hidden: false, after: false, release: k === steps.length - 1, phase: 'HOLD' };
    });
  };

  it('scores steps of 0.01° all through the hold as the app scores its 0.0087', () => {
    const points = line(Array.from({ length: 201 }, () => [0.01, 0.01] as [number, number]));
    // Weighted towards the release: the largest quarter sits at weights 0.75–1
    const score = stabilityScore(points, 1, 200, 'pitch');
    const step = 0.01 * MANTIS_STEP_SCALE;
    expect(score).toBeGreaterThan(100 - 1200 * step);
    expect(score).toBeLessThan(100 - 1200 * step * 0.75);
  });

  it('names the direction the aim moved into the release', () => {
    const into = (dx: number, dy: number) => problemDirection(line(Array.from({ length: 60 }, () => [dx, dy] as [number, number])), 59)!.direction;
    expect(into(0.01, 0)).toBe('Right');
    expect(into(-0.01, 0)).toBe('Left');
    expect(into(0, 0.01)).toBe('Top');
    expect(into(0.01, -0.01)).toBe('Bottom Right');
    expect(into(-0.01, 0.01)).toBe('Top Left');
  });
});
