/**
 * The MantisX Archery app's shot model, re-implemented from its description in
 * docs/mantis-skudmodel.md (own code; nothing is copied from the app). Everything here runs
 * in the app's own units and sample steps, so the numbers match what that app shows:
 * gyro at 2000/32768 °/s per unit and a fixed 1/400 s per sample (see the doc for why these
 * are not true degrees).
 *
 * No imports: this file is also run directly by Node (tools/mantis-check.mjs).
 */

/** The app counts every sample as 1/400 s. */
export const MANTIS_RATE = 400;
export const MANTIS_DT = 1 / MANTIS_RATE;
/** ArcheryMotion's MantisX gyro (0.07 °/s per unit) to the app's (2000/32768). */
export const MANTIS_GYRO_FACTOR = 2000 / 32768 / 0.07;

/** One sample as the app sees it (section 1 of the doc). */
export interface MantisSample {
  /** Size of the acceleration without gravity (g). */
  jm: number;
  /** Gyro about the bow's side axis, + = the bow turns up (app units, °/s). */
  gx: number;
  /** Gyro about the bow's vertical axis, + = the bow turns right (app units, °/s). */
  gz: number;
  /** + = the bow points up (degrees). */
  absPitch: number;
  /** The app's cant: ArcheryMotion's roll with the sign turned (degrees). */
  cant: number;
}

/**
 * A MantisX sample from ArcheryMotion (`gyro` = [x, 0, z] at 0.07 °/s, `euler` = [roll,
 * pitch + = down, 0]). `gyroFactor` turns the gyro into app units; for recordings made
 * with another full scale it is 2000 / that scale.
 */
export function fromArcheryMotion(
  s: { accMagnitude?: number; gyro?: readonly number[]; euler?: readonly number[] },
  gyroFactor = MANTIS_GYRO_FACTOR,
): MantisSample | undefined {
  if (s.accMagnitude === undefined || !s.gyro || !s.euler) return undefined;
  return { jm: s.accMagnitude, gx: s.gyro[0] * gyroFactor, gz: s.gyro[2] * gyroFactor, absPitch: -s.euler[1], cant: -s.euler[0] };
}

// ---------------------------------------------------------------------------------------
// Section 2: gyro bias at the start

/** A running mean that starts over when a sample leaves its band (one of the two meters). */
class StillMeter {
  // Starts as if one sample of 0 had been seen, as the app's meter does
  private sum = [0, 0, 0];
  private n = 1;
  private readonly band: number;
  readonly need: number;

  constructor(band: number, need: number) {
    this.band = band;
    this.need = need;
  }

  /** Adds a sample; false when it was outside the band and the meter started over. */
  push(gx: number, gy: number, gz: number): boolean {
    const mx = this.sum[0] / this.n;
    const mz = this.sum[2] / this.n;
    if (gx > mx + this.band || gx < mx - this.band || gz > mz + this.band || gz < mz - this.band) {
      this.sum = [gx, gy, gz];
      this.n = 1;
      return false;
    }
    this.sum[0] += gx;
    this.sum[1] += gy;
    this.sum[2] += gz;
    this.n++;
    return true;
  }

  get done(): boolean {
    return this.n >= this.need;
  }

  /** How far the meter is (0–1). */
  get progress(): number {
    return Math.min(1, this.n / this.need);
  }

  get mean(): [number, number, number] {
    return [this.sum[0] / this.n, this.sum[1] / this.n, this.sum[2] / this.n];
  }
}

/**
 * Finds the gyro's bias once, the first time the sensor lies still (fine: ±0.4 °/s for 600
 * samples; rough: ±0.8 °/s for 850), and subtracts it from then on.
 */
export class GyroCalibrator {
  private readonly fine = new StillMeter(0.4, 600);
  private readonly rough = new StillMeter(0.8, 850);
  /** Subtracted from gx, (gy,) gz; 0 until calibrated. */
  bias: [number, number, number] = [0, 0, 0];
  calibrated = false;

  /** The sample with the bias taken off. */
  apply(s: MantisSample): MantisSample {
    if (!this.calibrated) {
      this.fine.push(s.gx, 0, s.gz);
      this.rough.push(s.gx, 0, s.gz);
      const meter = this.fine.done ? this.fine : this.rough.done ? this.rough : undefined;
      if (meter) {
        this.bias = meter.mean;
        this.calibrated = true;
      }
    }
    return { ...s, gx: s.gx - this.bias[0], gz: s.gz - this.bias[2] };
  }

  /** How far the calibration is (0–1), for a progress bar. */
  get progress(): number {
    return this.calibrated ? 1 : Math.max(this.fine.progress, this.rough.progress);
  }
}

// ---------------------------------------------------------------------------------------
// Section 3: live values

/** The live cant (mean of the last 21 samples) and elevation (5 % new per sample). */
export class LiveAngles {
  private readonly cants: number[] = [];
  private count = 0;
  cant = 0;
  pitch = 0;

  push(absPitch: number, cant: number): void {
    this.cants.push(cant);
    if (this.cants.length > 21) this.cants.shift();
    this.cant = this.cants.reduce((a, b) => a + b, 0) / this.cants.length;
    // The app's filter starts at 0 and takes 5 % of each new value from the second sample on
    if (++this.count > 1) this.pitch = this.pitch * 0.95 + absPitch * 0.05;
  }
}

/** Zero points as the app sets them; added to cant and elevation when they are shown. */
export interface ZeroAdjust {
  cant: number;
  pitch: number;
}

/** "Zero": the shown values become 0 (elevation only when asked). */
export function zeroFrom(live: { cant: number; pitch: number }, adjustPitch: boolean): ZeroAdjust {
  return { cant: -live.cant, pitch: adjustPitch ? -live.pitch : 0 };
}

// ---------------------------------------------------------------------------------------
// Sections 4–5: the stream, release detection and the shot as cut out

/** A shot as cut out of the stream, at full rate (before it is stored). */
export interface MantisRawShot {
  pitch: number[];
  yaw: number[];
  absPitch: number[];
  cant: number[];
  /** Index of the release in the arrays. */
  shotIndex: number;
  /** 0.75 s and 0.15 s before the release. */
  holdIndex: number;
  pullIndex: number;
  /** Half the diagonal of the trace's spread from hold to pull, and from pull to the release. */
  triggerHold: number;
  triggerPull: number;
  /** Count of the release among all samples since the stream started. */
  sample: number;
  /** The caller's time of the release sample, when times were given to `push`. */
  time?: number;
}

const SHOT_JM = 7;
const START_JM = 1;
/** Checked this many samples behind the newest. */
const CHECK_LAG = 12;
/** At least this many samples between two shots (2 s). */
const MIN_SPACING = 800;
/** The bow may not lean or point more than this (degrees) just before a release. */
const POSE_LIMIT = 50;
const BEFORE = 15 * MANTIS_RATE;
const AFTER = 5;
const FOLLOW = MANTIS_RATE;
/** The stream keeps 18 s. */
const KEEP = 18 * MANTIS_RATE;

function mean(v: number[], from: number, to: number): number {
  let s = 0;
  let n = 0;
  for (let k = Math.max(0, from); k < to && k < v.length; k++) {
    s += v[k];
    n++;
  }
  return s / n;
}

function halfDiagonal(pitch: number[], yaw: number[], from: number, to: number): number {
  if (from >= to) return 0;
  const p = pitch.slice(from, to);
  const y = yaw.slice(from, to);
  const dp = Math.max(...p) - Math.min(...p);
  const dy = Math.max(...y) - Math.min(...y);
  return Math.sqrt(dp * dp + dy * dy) / 2;
}

/**
 * Moves the release to where the trace's speed or direction suddenly changes (step 6 of
 * section 4). The app's loop end could not be read with certainty: without a change the
 * last place looked at is used.
 */
export function refineRelease(pitch: number[], yaw: number[], i: number): number {
  const angles = [0];
  const speeds = [0, 0];
  for (let j = i - 10; j < i + 4; j++) {
    const a = j - 2;
    if (a < 0 || j >= yaw.length) continue;
    const b = j - 1;
    const d1x = yaw[b] - yaw[a];
    const d1y = pitch[b] - pitch[a];
    const d2x = yaw[j] - yaw[b];
    const d2y = pitch[j] - pitch[b];
    const n2 = d2x * d2x + d2y * d2y;
    const cos = Math.min(1, Math.max(-1, (d1x * d2x + d1y * d2y) / (Math.sqrt(d1x * d1x + d1y * d1y) * Math.sqrt(n2))));
    speeds.push(Math.sqrt(n2) * 1000);
    angles.push((Math.acos(cos) * 180) / Math.PI);
  }
  const diff = (v: number[]) => v.slice(1).map((x, k) => x - v[k]);
  const turn = diff(angles);
  const jerk = diff(diff(speeds));
  // The full window gives 14 values; nearer the start of the stream there are too few
  const first = 7;
  const last = 13;
  if (jerk.length <= last || turn.length <= last) return i;
  let k = first;
  for (; k < last; k++) {
    const window = jerk.slice(k - 6, k);
    const range = Math.max(...window) - Math.min(...window);
    if (jerk[k] > jerk[k - 1] + 2 * range || (turn[k] > 20 && turn[k - 1] < 20)) break;
  }
  return i + (k - 11);
}

/**
 * The live stream: takes samples one at a time (in the bow's frame, app units), keeps the
 * calibration, the trace and the last 18 s, finds releases and hands out each shot 1 s
 * after its release, with the follow-through.
 */
export class MantisStream {
  readonly calibrator = new GyroCalibrator();
  readonly live = new LiveAngles();
  /** The trace now (app units). */
  yawNow = 0;
  pitchNow = 0;

  private readonly jm: number[] = [];
  private readonly yaw: number[] = [];
  private readonly pitch: number[] = [];
  private readonly absPitch: number[] = [];
  private readonly cant: number[] = [];
  private readonly times: number[] = [];
  /** Count of the first sample in the arrays among all samples. */
  private base = 0;
  private sinceShot = 3 * MANTIS_RATE;
  private waiting?: MantisRawShot;

  /** Samples seen. */
  get count(): number {
    return this.base + this.jm.length;
  }

  /**
   * Adds a sample (with the caller's time, e.g. session ms, to know when a shot was);
   * returns a shot whose follow-through is now complete.
   */
  push(raw: MantisSample, time = NaN): MantisRawShot | undefined {
    const s = this.calibrator.apply(raw);
    this.live.push(s.absPitch, s.cant);
    if (this.jm.length) {
      this.yawNow += s.gz * MANTIS_DT;
      this.pitchNow += s.gx * MANTIS_DT;
    }
    this.jm.push(s.jm);
    this.yaw.push(this.yawNow);
    this.pitch.push(this.pitchNow);
    this.absPitch.push(s.absPitch);
    this.cant.push(s.cant);
    this.times.push(time);

    this.detect();
    this.sinceShot++;
    const done = this.follow(false);

    if (this.jm.length > 2 * KEEP) {
      const drop = this.jm.length - KEEP;
      for (const v of [this.jm, this.yaw, this.pitch, this.absPitch, this.cant, this.times]) v.splice(0, drop);
      this.base += drop;
    }
    return done;
  }

  /** The shot still waiting for its follow-through, with what there is (when the recording stops). */
  flush(): MantisRawShot | undefined {
    return this.follow(true);
  }

  private detect(): void {
    const n = this.jm.length;
    const i = n - CHECK_LAG;
    if (n < MANTIS_RATE / 4 || i < 1 || this.sinceShot <= MIN_SPACING) return;
    const pitchMean = mean(this.absPitch, i - 40, i - 10);
    const cantMean = mean(this.cant, i - 40, i - 10);
    if (Math.abs(pitchMean) > POSE_LIMIT || Math.abs(cantMean) > POSE_LIMIT) return;
    if (!(this.jm[i] < SHOT_JM && this.jm[i + 1] > SHOT_JM)) return;
    let start = i;
    for (let k = i - 20; k < i; k++) {
      if (k >= 0 && this.jm[k] < START_JM && this.jm[k + 1] > START_JM) {
        start = k;
        break;
      }
    }
    const at = refineRelease(this.pitch, this.yaw, start);
    const shot = this.cut(at);
    if (shot) {
      this.waiting = shot;
      this.sinceShot = 0;
    }
  }

  private cut(at: number): MantisRawShot | undefined {
    const from = Math.max(0, at - BEFORE);
    const to = Math.min(this.jm.length, at + AFTER);
    const shotIndex = at - from;
    if (to - from - AFTER <= AFTER) return undefined;
    const pitch = this.pitch.slice(from, to);
    const yaw = this.yaw.slice(from, to);
    const holdIndex = Math.max(0, shotIndex - Math.round(0.75 * MANTIS_RATE));
    const pullIndex = Math.max(0, shotIndex - Math.round(0.15 * MANTIS_RATE));
    return {
      pitch,
      yaw,
      absPitch: this.absPitch.slice(from, to),
      cant: this.cant.slice(from, to),
      shotIndex,
      holdIndex,
      pullIndex,
      triggerHold: halfDiagonal(pitch, yaw, holdIndex, pullIndex),
      triggerPull: halfDiagonal(pitch, yaw, pullIndex, shotIndex),
      sample: this.base + at,
      ...(Number.isNaN(this.times[at]) ? {} : { time: this.times[at] }),
    };
  }

  /** Adds the follow-through (release + 5 samples to 1 s after) once 1 s has gone. */
  private follow(force: boolean): MantisRawShot | undefined {
    const w = this.waiting;
    if (!w || (!force && this.count < w.sample + FOLLOW)) return undefined;
    this.waiting = undefined;
    const from = w.sample + AFTER - this.base;
    const to = Math.min(this.jm.length, w.sample + FOLLOW - this.base);
    for (let k = Math.max(0, from); k < to; k++) {
      w.pitch.push(this.pitch[k]);
      w.yaw.push(this.yaw[k]);
      w.absPitch.push(this.absPitch[k]);
      w.cant.push(this.cant[k]);
    }
    return w;
  }
}

// ---------------------------------------------------------------------------------------
// Section 5: the shot as stored

export interface MantisStoredShot {
  version: 2;
  sampleRate: number;
  /** Every 4th sample, all from `before` samples before to `after` after the release. */
  downsample: 4;
  before: 20;
  after: 50;
  pitch: number[];
  yaw: number[];
  absPitch: number[];
  cant: number[];
  shotIndex: number;
  holdIndex: number;
  pullIndex: number;
  triggerHold: number;
  triggerPull: number;
  /** Filled in by analyzeShot (section 6). */
  analysis?: MantisAnalysis;
}

/** Keeps every 4th sample, and all near the release. */
export function downsampleShot(raw: MantisRawShot): MantisStoredShot {
  const keep: number[] = [];
  for (let k = raw.shotIndex % 4; k < raw.pitch.length; k++) {
    if ((k >= raw.shotIndex - 20 && k <= raw.shotIndex + 50) || k % 4 === 0) keep.push(k);
  }
  const at = (index: number) => keep.filter((k) => k < index).length;
  return {
    version: 2,
    sampleRate: MANTIS_RATE,
    downsample: 4,
    before: 20,
    after: 50,
    pitch: keep.map((k) => raw.pitch[k]),
    yaw: keep.map((k) => raw.yaw[k]),
    absPitch: keep.map((k) => raw.absPitch[k]),
    cant: keep.map((k) => raw.cant[k]),
    shotIndex: at(raw.shotIndex),
    holdIndex: at(raw.holdIndex),
    pullIndex: at(raw.pullIndex),
    triggerHold: raw.triggerHold,
    triggerPull: raw.triggerPull,
  };
}

// ---------------------------------------------------------------------------------------
// Section 6: analysis

export type MantisPhase = 'SETUP' | 'DRAW' | 'TARGET' | 'HOLD' | 'RELEASE';

export interface MantisPoint {
  /** Degrees from the release point (app units): + right, + up. */
  x: number;
  y: number;
  absPitch: number;
  cant: number;
  /** Extra full-rate point near the release: drawn, but left out of score and times. */
  hidden: boolean;
  /** After the release. */
  after: boolean;
  release: boolean;
  phase: MantisPhase;
  /** Step from the point before (x, y). */
  dx?: number;
  dy?: number;
}

export interface MantisProblem {
  /** Direction the aim moved into the release, 0–360° (0 = right, 90 = up). */
  degrees: number;
  distance: number;
  direction: 'Left' | 'Right' | 'Top' | 'Bottom' | 'Top Left' | 'Top Right' | 'Bottom Left' | 'Bottom Right';
}

export interface MantisAnalysis {
  /** Point indices (0 when not found, as in the app). */
  drawIndex: number;
  targetIndex: number;
  holdIndex: number;
  releaseIndex: number;
  /** Visible points (1/100 s each) in each phase up to the release. */
  setupTime: number;
  drawTime: number;
  targetTime: number;
  holdTime: number;
  /** Stability Score for up/down and right/left, and the shot's (mean of those above 0). */
  pitchScore: number;
  yawScore: number;
  score: number;
  problem?: MantisProblem;
  /** Samples cut off the start (bow pointing more than 25° down in the set-up). */
  trimmed: number;
}

const HOLD_DEG = 2;
const TARGET_DEG = 5;
const DRAW_BELOW = 30;
const SETUP_DOWN = -25;
const AFTER_POINTS = 100;

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** The points of a stored shot (relative to its release), before phases are set. */
export function shotPoints(shot: MantisStoredShot): MantisPoint[] {
  const { shotIndex: s } = shot;
  const x0 = shot.yaw[s];
  const y0 = shot.pitch[s];
  const out: MantisPoint[] = [];
  let after = false;
  let afterCount = 0;
  let lastVisible: MantisPoint | undefined;
  for (let k = 0; k < shot.pitch.length; k++) {
    const near = k >= s - shot.before && k <= s + shot.after;
    const p: MantisPoint = {
      x: shot.yaw[k] - x0,
      y: shot.pitch[k] - y0,
      absPitch: shot.absPitch[k],
      cant: shot.cant[k],
      hidden: near && k % 4 !== 0,
      after,
      release: false,
      phase: 'SETUP',
    };
    if (k === s) {
      p.release = true;
      p.hidden = false;
      after = true;
    }
    if (!p.hidden || !lastVisible) {
      const prev = out[out.length - 1];
      if (prev) {
        p.dx = p.x - prev.x;
        p.dy = p.y - prev.y;
      }
      lastVisible = p;
    } else {
      p.dx = lastVisible.dx;
      p.dy = lastVisible.dy;
    }
    out.push(p);
    if (after && ++afterCount > AFTER_POINTS) break;
  }
  return out;
}

/**
 * Moves the release mark to the last still moment before it: going back at most 49 points,
 * the first place where 5 points in a row lie within 0.025 square degrees. (The app's own
 * loop is hard to read after unpacking; this is how it is understood.)
 */
function moveToStill(points: MantisPoint[]): void {
  const r = points.findIndex((p) => p.release);
  if (r < 0) return;
  for (let k = r; k >= Math.max(0, r - 49) + 4; k--) {
    const w = points.slice(k - 4, k + 1);
    const xs = w.map((p) => p.x);
    const ys = w.map((p) => p.y);
    if ((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) < 0.025) {
      const still = k - 4;
      for (let j = still; j < points.length; j++) {
        points[j].release = j === still;
        points[j].after = j > still;
        if (j === still) points[j].hidden = false;
      }
      return;
    }
  }
}

function setPhases(points: MantisPoint[]): number | undefined {
  const r = points.findIndex((p) => p.release);
  if (r < 0) return undefined;
  const rel = points[r];
  let inHold = false;
  let stillHolding = true;
  let edge: number | undefined;
  for (let k = r; k >= 0; k--) {
    const p = points[k];
    const d = dist(p, rel);
    if (d < HOLD_DEG) inHold = true;
    else if (inHold) stillHolding = false;
    if (inHold && stillHolding) p.phase = 'HOLD';
    else if (d >= TARGET_DEG) {
      edge = k;
      break;
    } else p.phase = 'TARGET';
  }
  if (edge === undefined) return undefined;
  let top: number | undefined;
  let topY: number | undefined;
  let n = 0;
  for (let k = edge; k >= 0; k--) {
    const p = points[k];
    p.phase = 'SETUP';
    if (p.y < rel.y - DRAW_BELOW) break;
    if (topY === undefined || topY < p.y) {
      topY = p.y;
      top = k;
    }
    if (++n > 500) break;
  }
  if (top !== undefined) for (let k = top; k <= edge; k++) points[k].phase = 'DRAW';
  return edge;
}

/** Where the set-up pointed more than 25° down: the shot starts there (0 = nothing to cut). */
function trimIndex(points: MantisPoint[], shotIndex: number): number {
  let passed = false;
  for (let k = Math.min(shotIndex, points.length - 1); k >= 0; k--) {
    const p = points[k];
    if (p.release) passed = true;
    if (passed && (p.phase === 'SETUP' || p.phase === 'DRAW') && p.absPitch < SETUP_DOWN) return k;
  }
  return 0;
}

const firstFrom = (points: MantisPoint[], from: number, test: (p: MantisPoint) => boolean) => {
  for (let k = from; k < points.length; k++) if (test(points[k])) return k;
  return 0;
};

function indices(points: MantisPoint[]): { draw: number; target: number; hold: number; release: number } {
  const draw = firstFrom(points, 0, (p) => p.phase.includes('DRAW'));
  const target = firstFrom(points, draw, (p) => p.phase === 'TARGET');
  const hold = firstFrom(points, target, (p) => p.phase === 'HOLD');
  const release = firstFrom(points, hold, (p) => p.release);
  return { draw, target, hold, release };
}

/** Stability Score for one axis (see the doc, section 6). */
export function stabilityScore(points: MantisPoint[], hold: number, release: number, axis: 'pitch' | 'yaw'): number {
  if (release <= 0 || hold <= 0) return 0;
  const from = release - hold > 300 ? release - 300 : hold;
  let limit = 0.1;
  let steps: { v: number; k: number }[] = [];
  for (let attempt = 0; attempt <= 10 && !steps.length; attempt++, limit *= 2) {
    for (let k = from; k < release; k++) {
      const p = points[k];
      if (p.hidden) continue;
      const v = Math.abs((axis === 'pitch' ? p.dy : p.dx) ?? 0);
      if (v < limit) steps.push({ v, k });
    }
  }
  if (!steps.length) return 0;
  steps = steps.sort((a, b) => a.v - b.v);
  const start = steps.length > 10 ? Math.floor(steps.length * 0.75) : 0;
  let sum = 0;
  let n = 0;
  for (let j = start; j < steps.length; j++) {
    sum += steps[j].v * ((steps[j].k - from) / (release - from));
    n++;
  }
  const score = 100 - 1200 * (sum / n);
  return score < 10 ? (score + 50) / 6 : score;
}

/** The direction from 50 visible points before the release to the release point. */
export function problemDirection(points: MantisPoint[], release: number): MantisProblem | undefined {
  if (release <= 0) return undefined;
  let k = release;
  let back = release;
  let n = 0;
  while (k >= 0) {
    back--;
    if (!points[k].hidden && ++n >= 50) break;
    k--;
  }
  const start = points[Math.max(0, back)];
  const end = points[release];
  let degrees = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
  while (degrees < 0) degrees += 360;
  const dx = Math.abs(end.x - start.x);
  const dy = Math.abs(end.y - start.y);
  let direction: MantisProblem['direction'];
  if (degrees >= 90 && degrees <= 270) {
    if (dy <= 0.2) direction = 'Left';
    else if (degrees > 180) direction = dx <= 0.2 ? 'Bottom' : 'Bottom Left';
    else direction = dx <= 0.2 ? 'Top' : 'Top Left';
  } else if (dy <= 0.2) direction = 'Right';
  else if (degrees > 90) direction = dx > 0.2 ? 'Bottom Right' : 'Bottom';
  else direction = dx > 0.2 ? 'Top Right' : 'Top';
  return { degrees, distance: dist(start, end), direction };
}

/** Phases, start cut, times, score and direction for a stored shot; returns the shot as kept. */
export function analyzeShot(stored: MantisStoredShot): MantisStoredShot {
  let shot = stored;
  let points = shotPoints(shot);
  moveToStill(points);
  // The app only cuts the start when it found where the aim came within 5°
  const edge = setPhases(points);
  const cut = edge === undefined ? 0 : trimIndex(points, shot.shotIndex);
  if (cut > 0 && cut < shot.pitch.length) {
    const slice = (v: number[]) => v.slice(cut);
    shot = {
      ...shot,
      pitch: slice(shot.pitch),
      yaw: slice(shot.yaw),
      absPitch: slice(shot.absPitch),
      cant: slice(shot.cant),
      shotIndex: shot.shotIndex - cut,
      holdIndex: Math.max(0, shot.holdIndex - cut),
      pullIndex: Math.max(0, shot.pullIndex - cut),
    };
    points = points.slice(cut);
  }
  const at = indices(points);
  const times = { SETUP: 0, DRAW: 0, TARGET: 0, HOLD: 0, RELEASE: 0 };
  for (const p of points) {
    if (p.release) break;
    if (!p.hidden) times[p.phase]++;
  }
  const yawScore = stabilityScore(points, at.hold, at.release, 'yaw');
  const pitchScore = stabilityScore(points, at.hold, at.release, 'pitch');
  const scores = [yawScore, pitchScore].filter((v) => v > 0);
  return {
    ...shot,
    analysis: {
      drawIndex: at.draw,
      targetIndex: at.target,
      holdIndex: at.hold,
      releaseIndex: at.release,
      setupTime: times.SETUP,
      drawTime: times.DRAW,
      targetTime: times.TARGET,
      holdTime: times.HOLD,
      pitchScore,
      yawScore,
      score: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0,
      problem: problemDirection(points, at.release),
      trimmed: cut,
    },
  };
}

/** The points of a shot with its stored phases (for drawing). */
export function analyzedPoints(shot: MantisStoredShot): MantisPoint[] {
  const points = shotPoints(shot);
  const a = shot.analysis;
  if (!a) return points;
  points.forEach((p, k) => {
    p.release = k === a.releaseIndex;
    p.after = k > a.releaseIndex;
    p.phase = k < a.drawIndex ? 'SETUP' : k < a.targetIndex ? 'DRAW' : k < a.holdIndex ? 'TARGET' : k <= a.releaseIndex ? 'HOLD' : 'RELEASE';
    if (p.release) p.hidden = false;
  });
  return points;
}
