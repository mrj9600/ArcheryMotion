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

/** 'all': the whole shot, as the app opens it. 'aim': from the aim on the target to the release (the rest runs off the edge). */
export type TraceZoom = 'all' | 'aim';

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
  /** The release point on screen: centre of the rings and the cant ticks. */
  cx: number;
  cy: number;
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

/** The frame that fits the shot's points (all, or from the aim on) into the drawing. */
export function traceFrame(points: MantisPoint[], shot: MantisStoredShot, zoom: TraceZoom): TraceFrame {
  const a = shot.analysis;
  const from = zoom === 'aim' && a ? a.targetIndex || a.holdIndex : 0;
  const to = zoom === 'aim' && a?.releaseIndex ? a.releaseIndex + 1 : points.length;
  const shown = points.slice(from, to);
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

/** Everything to draw for one shot; `cant` is the shown cant at the release (with Zero). */
export function traceDrawing(shot: MantisStoredShot, zoom: TraceZoom, cant: number): TraceDrawing {
  const points = analyzedPoints(shot);
  const f = traceFrame(points, shot, zoom);
  const a = shot.analysis;
  const markers: TraceMarker[] = [];
  const mark = (kind: TraceMarker['kind'], index: number | undefined) => {
    const p = index ? points[index] : undefined;
    if (!p) return;
    const [x, y] = toScreen(f, p.x, p.y);
    markers.push({ kind, x, y });
  };
  mark('draw', a?.drawIndex);
  mark('hold', a?.holdIndex);
  mark('release', a?.releaseIndex || shot.shotIndex);
  // Rings and ticks sit on the release as the analysis placed it (the last still moment)
  const release = markers.find((m) => m.kind === 'release');
  const [cx, cy] = release ? [release.x, release.y] : toScreen(f, 0, 0);
  // Grey rings stay full up to 2°, then fade; the red ones take the last grey's strength
  const rings: TraceRing[] = GREY_RINGS.map((deg, i) => ({ r: deg * f.scale, red: false, opacity: Math.min(1, ((10 - i) * 245) / 5 / 255) }));
  const last = rings[rings.length - 1].opacity;
  for (let deg = 5; deg <= 55; deg += 5) rings.push({ r: deg * f.scale, red: true, opacity: last });
  return {
    cx,
    cy,
    frame: f,
    rings: rings.filter((r) => r.r < TRACE_SIZE * 1.5),
    lines: traceLines(points, f),
    markers,
    // The app turns the ticks the other way of its cant (+ = the top tilts left)
    tickAngle: -cant,
    ticks: [
      { y1: -TICK_FROM, y2: -TICK_TO },
      { y1: TICK_FROM, y2: TICK_TO },
    ],
  };
}

/** Another shot's lines in the same frame, aligned at the release (the app's default). */
export function compareLines(shot: MantisStoredShot, frame: TraceFrame): TraceLine[] {
  return traceLines(analyzedPoints(shot), frame);
}
