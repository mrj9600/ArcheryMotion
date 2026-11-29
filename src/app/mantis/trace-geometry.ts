import { analyzedPoints, MantisPhase, MantisPoint, MantisStoredShot } from './mantis-core';

/**
 * Where a shot trace goes on screen, as the MantisX app draws it (docs/mantis-skudmodel.md,
 * section 8): in degrees around the release point, scaled so the trace fits, with a ring
 * grid behind it and two cant ticks at the release. Pure geometry, so it can be tested.
 */

/** Side of the square drawing (SVG units). */
export const TRACE_SIZE = 300;
const MARGIN = 0.1;
/** Smallest span shown (degrees), so a very still hold is not blown up to nothing. */
const MIN_SPAN = 1;
/** Grey rings (degrees) and how strong each is; red rings every 5°. */
const GREY_RINGS = [0.2, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5];
/** The cant ticks start and end this far above and below the release point (SVG units). */
const TICK_FROM = 30;
const TICK_TO = 42;

/**
 * 'release': ±5° around the release, as the app shows a shot (its trace view frames the
 * release ±5°, and the point where the arrow left ±1°, which is not measured here); the
 * set-up mostly lies outside. 'aim': from the aim on the target to the release. 'all': the
 * whole shot. The rest runs off the edge.
 */
export type TraceZoom = 'release' | 'aim' | 'all';
/** Half the side of the app's frame around the release (degrees). */
const RELEASE_BOX = 5;

export interface TraceLine {
  phase: MantisPhase;
  /** SVG points attribute. */
  points: string;
}

export interface TraceRing {
  r: number;
  red: boolean;
  opacity: number;
}

export interface TraceMarker {
  kind: 'draw' | 'hold' | 'release';
  x: number;
  y: number;
}

export interface TraceDrawing {
  /** The release point on screen: centre of the rings. */
  cx: number;
  cy: number;
  /** Where the cant ticks sit: the release, or the point played now. */
  tx: number;
  ty: number;
  /** Seconds from the release of that point. */
  time: number;
  /** The frame (centre and units per degree), for drawing another shot over it. */
  frame: TraceFrame;
  rings: TraceRing[];
  lines: TraceLine[];
  markers: TraceMarker[];
  /** Rotation of the cant ticks (SVG degrees, clockwise), and their two ends above and below. */
  tickAngle: number;
  ticks: { y1: number; y2: number }[];
}

/** Where the drawing's degrees go: centre of the shown part and units per degree. */
export interface TraceFrame {
  bx: number;
  by: number;
  scale: number;
}

/**
 * The playback as the app's archery screen sets it (its trace view's defaults, 4 points per
 * 70 ms and 100 points shown, are overridden there): 1 point (1/100 s) every 35 ms, about
 * 0.3 × real time, showing the last 25 points (0.25 s) up to where it has come.
 */
export const PLAY_TAIL = 25;
export const PLAY_STEP = 1;
export const PLAY_MS = 35;

/** The frame for a zoom, or one that fits points `from`–`to` into the drawing. */
export function traceFrame(points: MantisPoint[], shot: MantisStoredShot, zoom: TraceZoom, range?: [number, number]): TraceFrame {
  const a = shot.analysis;
  if (!range && zoom === 'release') {
    const r = points[releasePoint(shot)] ?? { x: 0, y: 0 };
    return { bx: r.x, by: r.y, scale: (TRACE_SIZE * (1 - 2 * MARGIN)) / (2 * RELEASE_BOX) };
  }
  const [from, to] = range ?? [zoom === 'aim' && a ? a.targetIndex || a.holdIndex : 0, zoom === 'aim' && a?.releaseIndex ? a.releaseIndex + 1 : points.length];
  const shown = points.slice(Math.max(0, from), to);
  const xs = shown.map((p) => p.x);
  const ys = shown.map((p) => p.y);
  const [x0, x1, y0, y1] = xs.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, 0, 0, 0];
  const span = Math.max(MIN_SPAN, x1 - x0, y1 - y0);
  return { bx: (x0 + x1) / 2, by: (y0 + y1) / 2, scale: (TRACE_SIZE * (1 - 2 * MARGIN)) / span };
}

/** A point in degrees on screen (y up in degrees is up on screen). */
export function toScreen(f: TraceFrame, x: number, y: number): [number, number] {
  return [TRACE_SIZE / 2 + (x - f.bx) * f.scale, TRACE_SIZE / 2 - (y - f.by) * f.scale];
}

/** The lines of a trace, one per run of points in the same phase (joined at the change). */
export function traceLines(points: MantisPoint[], f: TraceFrame): TraceLine[] {
  const lines: TraceLine[] = [];
  let run: string[] = [];
  let phase: MantisPhase | undefined;
  for (const p of points) {
    const [sx, sy] = toScreen(f, p.x, p.y);
    const xy = `${sx.toFixed(1)},${sy.toFixed(1)}`;
    if (phase !== undefined && p.phase !== phase) {
      lines.push({ phase, points: [...run, xy].join(' ') });
      run = [];
    }
    phase = p.phase;
    run.push(xy);
  }
  if (phase !== undefined && run.length) lines.push({ phase, points: run.join(' ') });
  return lines;
}

/** Index of the release among the drawn points. */
export function releasePoint(shot: MantisStoredShot): number {
  return shot.analysis?.releaseIndex || shot.shotIndex;
}

/**
 * Seconds from point `from` to point `to` of a stored shot: points are every 4th sample
 * (1/100 s), but all samples (1/400 s) from `before` before to `after` after the release.
 */
export function pointSeconds(shot: MantisStoredShot, from: number, to: number): number {
  const full = (k: number) => k >= shot.shotIndex - shot.before && k <= shot.shotIndex + shot.after;
  const [a, b, sign] = from <= to ? [from, to, 1] : [to, from, -1];
  let samples = 0;
  for (let k = a; k < b; k++) samples += full(k) && full(k + 1) ? 1 : shot.downsample;
  return (sign * samples) / shot.sampleRate;
}

/**
 * Seconds of setup a playback shows before the draw. Our own limit, not the app's: the
 * app plays all the setup it kept (up to 15 s), which is long when the bow was never
 * lowered past −25° before the draw.
 */
export const PLAY_SETUP_S = 2;

/** The point a playback starts at: at most PLAY_SETUP_S before the draw. */
export function playStart(shot: MantisStoredShot): number {
  const draw = shot.analysis?.drawIndex ?? 0;
  let k = draw;
  while (k > 0 && pointSeconds(shot, k - 1, draw) <= PLAY_SETUP_S) k--;
  return k;
}

/** Number of points a playback runs through. */
export function playLength(shot: MantisStoredShot): number {
  return analyzedPoints(shot).length;
}

/**
 * Everything to draw for one shot. `zeroCant` is added to the cant the ticks show. With
 * `at` (a point index) it is the playback: only the last 0.25 s up to that point, framed
 * on it, with the cant ticks on the point and turned by its cant.
 */
export function traceDrawing(shot: MantisStoredShot, zoom: TraceZoom, zeroCant: number, at?: number): TraceDrawing {
  const all = analyzedPoints(shot);
  const playing = at !== undefined;
  const end = playing ? Math.min(at, all.length - 1) : all.length - 1;
  const start = playing ? Math.max(playStart(shot), end - PLAY_TAIL) : 0;
  const f = playing ? traceFrame(all, shot, zoom, [start, end + 1]) : traceFrame(all, shot, zoom);
  const a = shot.analysis;
  const markers: TraceMarker[] = [];
  const mark = (kind: TraceMarker['kind'], index: number | undefined) => {
    const p = index ? all[index] : undefined;
    if (!p || index! < start || index! > end) return;
    const [x, y] = toScreen(f, p.x, p.y);
    markers.push({ kind, x, y });
  };
  mark('draw', a?.drawIndex);
  mark('hold', a?.holdIndex);
  const rel = releasePoint(shot);
  mark('release', rel);
  // Rings sit on the release as the analysis placed it (the last still moment)
  const [cx, cy] = toScreen(f, all[rel]?.x ?? 0, all[rel]?.y ?? 0);
  // The ticks too, or on the point played now
  const tick = playing ? end : rel;
  const [tx, ty] = toScreen(f, all[tick]?.x ?? 0, all[tick]?.y ?? 0);
  // Grey rings stay full up to 2°, then fade; the red ones take the last grey's strength
  const rings: TraceRing[] = GREY_RINGS.map((deg, i) => ({ r: deg * f.scale, red: false, opacity: Math.min(1, ((10 - i) * 245) / 5 / 255) }));
  const last = rings[rings.length - 1].opacity;
  for (let deg = 5; deg <= 55; deg += 5) rings.push({ r: deg * f.scale, red: true, opacity: last });
  return {
    cx,
    cy,
    tx,
    ty,
    frame: f,
    rings: rings.filter((r) => r.r < TRACE_SIZE * 1.5),
    lines: traceLines(all.slice(start, end + 1), f),
    markers,
    // The app turns the ticks the other way of its cant (+ = the top tilts left)
    tickAngle: -((all[tick]?.cant ?? 0) + zeroCant),
    ticks: [
      { y1: -TICK_FROM, y2: -TICK_TO },
      { y1: TICK_FROM, y2: TICK_TO },
    ],
    time: pointSeconds(shot, rel, tick),
  };
}

/**
 * Another shot's lines in the same frame, aligned at the release (the app's default). In
 * a playback, the same stretch around its own release.
 */
export function compareLines(shot: MantisStoredShot, frame: TraceFrame, playing?: { at: number; release: number }): TraceLine[] {
  const all = analyzedPoints(shot);
  if (!playing) return traceLines(all, frame);
  const end = releasePoint(shot) + (playing.at - playing.release);
  return traceLines(all.slice(Math.max(0, end - PLAY_TAIL), Math.max(0, end + 1)), frame);
}
