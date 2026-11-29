import { describe, expect, it } from 'vitest';
import {
  analyzeShot,
  analyzedPoints,
  downsampleShot,
  fromArcheryMotion,
  GyroCalibrator,
  LiveAngles,
  MANTIS_GYRO_FACTOR,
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
  it('turns an ArcheryMotion MantisX sample into the app units and signs', () => {
    const s = fromArcheryMotion({ accMagnitude: 0.2, gyro: [10, 0, -5], euler: [3, 12, 0] })!;
    expect(s.jm).toBe(0.2);
    expect(s.gx).toBeCloseTo(10 * MANTIS_GYRO_FACTOR);
    expect(s.gz).toBeCloseTo(-5 * MANTIS_GYRO_FACTOR);
    // Pointing 12° down is −12 in the app, and its cant has the roll's sign turned
    expect(s.absPitch).toBe(-12);
    expect(s.cant).toBe(-3);
    expect(MANTIS_GYRO_FACTOR).toBeCloseTo(0.8719, 3);
  });

  it('needs the acceleration size, gyro and angles', () => {
    expect(fromArcheryMotion({ gyro: [0, 0, 0], euler: [0, 0, 0] })).toBeUndefined();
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
  it('finds a release, and hands the shot out 1 s later with its follow-through', () => {
    const m = new MantisStream();
    const shots: MantisRawShot[] = [];
    const release = 3000;
    for (let k = 0; k < release + 500; k++) {
      // Still for the calibration, then the bow turns up slowly until the release
      const gx = k > 2000 && k < release ? 0.4 : 0;
      const shot = m.push(still({ gx: gx + 0.2, jm: jolt(release, k) }));
      if (shot) shots.push(shot);
    }
    expect(m.calibrator.calibrated).toBe(true);
    expect(shots).toHaveLength(1);
    const s = shots[0];
    expect(s.sample).toBeGreaterThanOrEqual(release - 2);
    expect(s.sample).toBeLessThanOrEqual(release + 3);
    // Everything from the start (less than 15 s), and up to 1 s after
    expect(s.pitch.length).toBe(s.sample + 400);
    expect(s.shotIndex).toBe(s.sample);
    expect(s.holdIndex).toBe(s.shotIndex - 300);
    expect(s.pullIndex).toBe(s.shotIndex - 60);
    // The trace is the gyro (less its bias) times 1/400 s
    expect(s.pitch[2900] - s.pitch[2500]).toBeCloseTo((400 * 0.4) / 400, 1);
  });

  it('takes no new release within 2 s, and none while the bow leans more than 50°', () => {
    const m = new MantisStream();
    const shots: MantisRawShot[] = [];
    const jolts = [1000, 1600, 3000];
    for (let k = 0; k < 4000; k++) {
      const at = jolts.find((j) => k >= j && k < j + 8);
      const shot = m.push(still({ jm: at === undefined ? 0.05 : jolt(at, k), cant: k > 2500 ? 60 : 0 }));
      if (shot) shots.push(shot);
    }
    const last = m.flush();
    if (last) shots.push(last);
    expect(shots.map((s) => Math.round(s.sample / 100))).toEqual([10]);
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

  it('gives 88 for steps of 0.01° all through the hold', () => {
    const points = line(Array.from({ length: 201 }, () => [0.01, 0.01] as [number, number]));
    // Weighted towards the release: the largest quarter sits at weights 0.75–1
    const score = stabilityScore(points, 1, 200, 'pitch');
    expect(score).toBeGreaterThan(100 - 1200 * 0.01);
    expect(score).toBeLessThan(100 - 1200 * 0.01 * 0.75);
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
