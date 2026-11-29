import { SensorData } from '../recording/recording-file';
import { hasBowFrame } from '../sensors/bow-frame';

const DEG = Math.PI / 180;

/**
 * How a MantisX on the bow is turned, found from the field recordings of 23–24 November
 * 2026 (see docs/mantisx-protocol.md):
 * - gyro x is the bow's side axis; positive = the bow turns up (as for an uphill shot: the top toward the archer).
 * - gyro z is the bow's vertical axis; positive = the bow turns to the right, as the
 *   archer sees it.
 * - gyro y is the arrow axis and is not sent.
 * - roll positive = the top of the bow tilts to the right, pitch positive = the bow points
 *   down, the top away from the archer (checked against a WitMotion's gravity, 25 November 2026).
 */
export const MANTIS_BOW_AXES = { side: { axis: 0, sign: 1 }, vertical: { axis: 2, sign: -1 } } as const;

/** The bow's angular speed in its own directions (deg/s), one value per sample. */
export interface BowMotion {
  /** Positive = the bow turns up (aims higher). */
  up: Float32Array;
  /** Positive = the bow turns to the right, as the archer sees it. */
  right: Float32Array;
}

/**
 * The bow's turning up/down and left/right, for a bow sensor (in the bow's frame). The sensor's
 * rotation is split using its cant and pitch, so a canted bow still shows "left" as left.
 * Turning about the arrow axis (not measured) is left out, which only matters when the bow
 * points far up or down (the left/right part is good within about ±30°).
 * `data` must be in the bow's frame (see bow-frame.ts); undefined for sensors without one.
 */
export function bowMotion(data: SensorData, kind: string): BowMotion | undefined {
  if (!hasBowFrame(kind) || !data.gyro || !data.euler) return undefined;
  const n = data.t.length;
  const up = new Float32Array(n);
  const right = new Float32Array(n);
  const { side, vertical } = MANTIS_BOW_AXES;
  for (let k = 0; k < n; k++) {
    // Rotation about the bow's right and up axes (right-hand rule): + = nose up, + = nose left
    const wRight = side.sign * data.gyro[3 * k + side.axis];
    const wUp = vertical.sign * data.gyro[3 * k + vertical.axis];
    const roll = data.euler[3 * k] * DEG;
    const pitch = data.euler[3 * k + 1] * DEG;
    // The world's up direction in the bow's (right, forward, up) frame
    const ux = -Math.sin(roll) * Math.cos(pitch);
    const uz = Math.cos(roll) * Math.cos(pitch);
    up[k] = (wRight * uz - wUp * ux) / Math.max(0.2, Math.cos(pitch));
    right[k] = -(wRight * ux + wUp * uz);
  }
  return { up, right };
}

/** How far the bow turned in the release, in degrees. */
export interface ReleaseTurn {
  up: number;
  right: number;
}

/**
 * The aim: 400 to 300 ms before the release (ms). Directions, angles and zero points are
 * taken here, where the bow points where the archer means it to. Right around the release
 * a lot can happen (nerves, a collapse, the bow arm moving), and that is what is measured
 * against this point, not part of it (the archer's judgement, 28 November 2026).
 */
export const AIM_WINDOW: [number, number] = [-400, -300];
/** The middle of the aim (ms before the release): the start of "the release". */
export const AIM_AT = (AIM_WINDOW[0] + AIM_WINDOW[1]) / 2;

/** From the aim (ms) to the end of the window, the first follow-through. */
export const RELEASE_TURN_WINDOW: [number, number] = [AIM_AT, 250];

/** Index of the first sample at or after `time`. */
function firstAt(t: Float64Array, time: number): number {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Adds up how far the bow turned around a release (degrees). */
export function releaseTurn(t: Float64Array, motion: BowMotion, releaseTime: number, window = RELEASE_TURN_WINDOW): ReleaseTurn | undefined {
  const from = firstAt(t, releaseTime + window[0]);
  const to = firstAt(t, releaseTime + window[1]);
  if (to - from < 2) return undefined;
  let up = 0;
  let right = 0;
  for (let k = from + 1; k < to; k++) {
    const dt = (t[k] - t[k - 1]) / 1000;
    if (dt > 0.05) return undefined; // a gap in the data
    up += ((motion.up[k] + motion.up[k - 1]) / 2) * dt;
    right += ((motion.right[k] + motion.right[k - 1]) / 2) * dt;
  }
  return { up, right };
}

/**
 * The set-up before the raise: the bow points at least this much further down than at full
 * draw (degrees) for at least SETUP_STILL_MS. Usually 15–22°; one shot on 25 November 2026
 * (the first after a long pause) was set up only 9° down.
 */
const SETUP_DROP = 7;
const SETUP_STILL_MS = 500;
/** Taken down after the shot: the bow points this much further down than in the follow-through (degrees). */
const LETDOWN_DROP = 12;

/** Median of the pitch (bow frame) between two times, or undefined without data. */
function medianPitch(t: Float64Array, euler: Float32Array, from: number, to: number): number | undefined {
  const v: number[] = [];
  for (let k = firstAt(t, from); k < t.length && t[k] < to; k++) if (Number.isFinite(euler[3 * k + 1])) v.push(euler[3 * k + 1]);
  if (!v.length) return undefined;
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}

/** Within this many degrees of level a target counts as "Lige" (level). */
export const LEVEL_DEG = 5;

/**
 * Where the bow pointed at the aim, in degrees above level (+ up, − down): the median
 * pitch over AIM_WINDOW (400 to 300 ms before the release).
 * Needs a bow frame (see bow-frame.ts). This measures the target's angle better than a button
 * pressed in the field.
 */
export function elevationAt(data: SensorData, kind: string, releaseTime: number): number | undefined {
  if (!hasBowFrame(kind) || !data.euler) return undefined;
  const pitch = medianPitch(data.t, data.euler, releaseTime + AIM_WINDOW[0], releaseTime + AIM_WINDOW[1]);
  return pitch === undefined ? undefined : -pitch;
}

/** Up, level or down from a measured elevation. */
export function targetFromElevation(elevation: number): 'up' | 'level' | 'down' {
  return elevation >= LEVEL_DEG ? 'up' : elevation <= -LEVEL_DEG ? 'down' : 'level';
}

/** E.g. "12° op", "3° ned", "0°". */
export function elevationLabel(elevation: number): string {
  const d = Math.round(elevation);
  return d === 0 ? '0°' : `${Math.abs(d)}° ${d > 0 ? 'op' : 'ned'}`;
}

/**
 * The whole shot: from when the bow starts to be raised from the set-up (pointing down) to
 * when it starts to be taken down after the release. Needs data in the bow's frame (pitch
 * + = pointing down). Returns undefined when the raise or the let-down is not found within 15 s / 10 s.
 */
export function shotSpan(data: SensorData, kind: string, releaseTime: number): [number, number] | undefined {
  if (!hasBowFrame(kind) || !data.euler) return undefined;
  const { t, euler } = data;
  const pitch = (k: number) => euler[3 * k + 1];
  // Raise: the last set-up sample before the release, then back to where the bow was still
  // at the set-up level
  const hold = medianPitch(t, euler, releaseTime - 1500, releaseTime - 300);
  if (hold === undefined) return undefined;
  // Going back from the release: the first sample of a stretch of SETUP_STILL_MS that is all
  // at least SETUP_DROP lower than the hold (a short dip while aiming does not count)
  let cross = -1;
  let low = -1;
  for (let k = firstAt(t, releaseTime - 500) - 1; k >= 0 && t[k] > releaseTime - 15000; k--) {
    if (pitch(k) > hold + SETUP_DROP) {
      if (low < 0) low = k;
      if (t[low] - t[k] >= SETUP_STILL_MS) {
        cross = low;
        break;
      }
    } else low = -1;
  }
  if (cross < 0) return undefined;
  // The set-up level, from before the bow has come far up the raise
  const setup = medianPitch(t, euler, t[cross] - 1500, t[cross] - 300);
  if (setup === undefined) return undefined;
  let start = cross;
  while (start > 0 && t[start - 1] > t[cross] - 3000 && pitch(start) < setup - 2) start--;
  // Let-down: the first sample 12° lower than the follow-through, then back to where the bow
  // was still at the follow-through level
  const after = medianPitch(t, euler, releaseTime + 300, releaseTime + 1000);
  if (after === undefined) return undefined;
  let down = -1;
  for (let k = firstAt(t, releaseTime + 300); k < t.length && t[k] < releaseTime + 10000; k++) {
    if (pitch(k) > after + LETDOWN_DROP) {
      down = k;
      break;
    }
  }
  if (down < 0) return undefined;
  let end = down;
  while (end > 0 && t[end] > releaseTime + 300 && pitch(end) > after + 2) end--;
  return [t[start], t[end]];
}
