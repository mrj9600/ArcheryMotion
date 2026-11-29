import { describe, expect, it } from 'vitest';
import { Session, ShotRecord } from '../data/models';
import { analyzeShot, downsampleShot, MantisRawShot } from './mantis-core';
import { tracesFromRecording } from './replay';
import { PLAY_SETUP_S, PLAY_TAIL, playStart, pointSeconds, releasePoint, TRACE_SIZE, traceDrawing } from './trace-geometry';

/** Up from 10° below, down onto the target, held, released at 2800 (400 Hz), followed through. */
function shot(): MantisRawShot {
  const pitch: number[] = [];
  const yaw: number[] = [];
  for (let k = 0; k < 3200; k++) {
    const y = k < 1200 ? -10 + (20 * k) / 1200 : k < 2000 ? 10 - (10 * (k - 1200)) / 800 : k <= 2800 ? 0.02 * Math.sin(k / 9) : (k - 2800) / 100;
    pitch.push(y);
    yaw.push(k > 2000 && k <= 2800 ? 0.02 * Math.cos(k / 11) : 0);
  }
  return { pitch, yaw, absPitch: pitch, cant: pitch.map(() => 2), shotIndex: 2800, holdIndex: 2500, pullIndex: 2740, triggerHold: 0, triggerPull: 0, sample: 2800 };
}

describe('trace drawing', () => {
  const stored = analyzeShot(downsampleShot(shot()));

  it('fits the whole shot into the drawing, with the release in the ring centre', () => {
    const d = traceDrawing(stored, 'all', 0);
    const coords = d.lines.flatMap((l) => l.points.split(' ').map((p) => p.split(',').map(Number)));
    for (const [x, y] of coords) {
      expect(x).toBeGreaterThanOrEqual(TRACE_SIZE * 0.1 - 0.1);
      expect(x).toBeLessThanOrEqual(TRACE_SIZE * 0.9 + 0.1);
      expect(y).toBeGreaterThanOrEqual(TRACE_SIZE * 0.1 - 0.1);
      expect(y).toBeLessThanOrEqual(TRACE_SIZE * 0.9 + 0.1);
    }
    const release = d.markers.find((m) => m.kind === 'release')!;
    expect(release.x).toBeCloseTo(d.cx, 0);
    expect(release.y).toBeCloseTo(d.cy, 0);
    // About 20° of travel (−10° to +10°) in 240 units
    expect(d.frame.scale).toBeGreaterThan(10);
    expect(d.frame.scale).toBeLessThan(13);
  });

  it('shows ±5° around the release by default, as the app does', () => {
    const d = traceDrawing(stored, 'release', 0);
    expect(d.frame.scale).toBeCloseTo((TRACE_SIZE * 0.8) / 10);
    expect([d.cx, d.cy].map(Math.round)).toEqual([TRACE_SIZE / 2, TRACE_SIZE / 2]);
  });

  it('zooms in on the aim, and splits the trace into one line per phase', () => {
    const all = traceDrawing(stored, 'all', 0);
    const aim = traceDrawing(stored, 'aim', 0);
    expect(aim.frame.scale).toBeGreaterThan(all.frame.scale * 1.5);
    const phases = all.lines.map((l) => l.phase);
    expect(phases).toContain('HOLD');
    expect(phases[phases.length - 1]).toBe('RELEASE');
    for (let k = 1; k < phases.length; k++) expect(phases[k]).not.toBe(phases[k - 1]);
  });

  it('turns the cant ticks against the cant (with Zero), and draws grey rings within 5° and red from 5°', () => {
    // The shot's cant is 2°, Zero adds 3°
    const d = traceDrawing(stored, 'aim', 3);
    expect(d.tickAngle).toBe(-5);
    expect(d.rings[0]).toMatchObject({ red: false, opacity: 1 });
    expect(d.rings.find((r) => r.red)!.r).toBeCloseTo(5 * d.frame.scale);
  });
});

describe('trace playback', () => {
  const stored = analyzeShot(downsampleShot(shot()));

  it('shows the last second up to the point played, with the ticks and the clock on it', () => {
    const rel = releasePoint(stored);
    const before = traceDrawing(stored, 'all', 0, rel - 50);
    const points = before.lines.reduce((n, l) => n + l.points.split(' ').length, 0) - (before.lines.length - 1);
    expect(points).toBe(PLAY_TAIL + 1);
    // 50 points back: about 20 full-rate samples near the release, the rest 1/100 s each
    expect(before.time).toBeLessThan(-0.3);
    expect(before.time).toBeGreaterThan(-0.5);
    // No release marker yet; framed on the tail, so tighter than the whole shot
    expect(before.markers.some((m) => m.kind === 'release')).toBe(false);
    expect(before.frame.scale).toBeGreaterThan(traceDrawing(stored, 'all', 0).frame.scale);
    const at = traceDrawing(stored, 'all', 0, rel);
    expect(at.markers.some((m) => m.kind === 'release')).toBe(true);
    expect([at.tx, at.ty]).toEqual([at.cx, at.cy]);
  });
});

describe('playback start', () => {
  it('starts at most 2 s before the draw, with an empty tail', () => {
    // 10 s of still setup before the shot
    const raw = shot();
    const pad = 4000;
    const pre = (v: number[]) => [...Array<number>(pad).fill(v[0]), ...v];
    const long = analyzeShot(
      downsampleShot({
        ...raw,
        pitch: pre(raw.pitch),
        yaw: pre(raw.yaw),
        absPitch: pre(raw.absPitch),
        cant: pre(raw.cant),
        shotIndex: raw.shotIndex + pad,
        holdIndex: raw.holdIndex + pad,
        pullIndex: raw.pullIndex + pad,
        sample: raw.sample + pad,
      }),
    );
    const draw = long.analysis!.drawIndex;
    const from = playStart(long);
    expect(from).toBeGreaterThan(0);
    expect(pointSeconds(long, from, draw)).toBeCloseTo(PLAY_SETUP_S, 1);
    const first = traceDrawing(long, 'all', 0, from);
    expect(first.lines.reduce((n, l) => n + l.points.split(' ').length, 0)).toBe(1);
  });
});

describe('shot traces from a recording', () => {
  it('cuts a trace at each shot from the bow sensor, a MantisX first', () => {
    const n = 4000;
    const t = Float64Array.from({ length: n }, (_, k) => k * 2.5);
    const gyro = new Float32Array(3 * n);
    const euler = new Float32Array(3 * n);
    const accMagnitude = new Float32Array(n).fill(0.05);
    const session: Session = {
      id: 's',
      archerId: 'a',
      startedAt: 0,
      sensors: [
        { index: 0, name: 'Wit', kind: 'witmotion-ble', role: 'bow' },
        { index: 1, name: 'MantisX', kind: 'mantisx-ble', role: 'bow' },
      ],
      shotCount: 1,
      sampleCount: n,
    };
    const shots: ShotRecord[] = [{ id: 'x', sessionId: 's', number: 1, releaseTime: 7000, trigger: 'auto' }];
    const traces = tracesFromRecording({
      header: { format: 'archery-motion-recording', version: 1, exportedAt: 0, session, shots, streams: [] },
      sensors: [{ t: new Float64Array(0) }, { t, gyro, euler, accMagnitude }],
    });
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({ shotId: 'x', sensorIndex: 1, releaseTime: 7000, calibrated: true });
    expect(traces[0].shot.analysis).toBeDefined();
  });
});
