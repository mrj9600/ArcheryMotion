import { newId } from '../data/db';
import { ShotTrace } from '../data/models';
import { Recording } from '../recording/recording-file';
import { hasBowFrame, toBowData } from '../sensors/bow-frame';
import { analyzeShot, downsampleShot, fromArcheryMotion, MantisRawShot, MantisStream } from './mantis-core';

/**
 * Shot traces made afterwards from a recording's raw samples, as the recorder makes them
 * live: the main bow sensor (a MantisX first) in the bow's frame, cut at each shot's
 * release. For recordings from before the traces were saved. The gyro must already have
 * the right scale (loadStoredRecording corrects old MantisX recordings).
 */
export function tracesFromRecording(rec: Recording): ShotTrace[] {
  const { session, shots } = rec.header;
  const bows = session.sensors.filter((s) => s.role === 'bow' && hasBowFrame(s.kind) && rec.sensors[s.index]?.t.length);
  const info = bows.find((s) => s.kind === 'mantisx-ble') ?? bows[0];
  if (!info) return [];
  const d = toBowData(rec.sensors[info.index], info.kind);
  const ordered = [...shots].sort((a, b) => a.releaseTime - b.releaseTime);
  const stream = new MantisStream();
  const out: ShotTrace[] = [];
  const keep = (raw: MantisRawShot | undefined) => {
    if (!raw || raw.time === undefined) return;
    const shot = ordered.find((s) => Math.abs(s.releaseTime - raw.time!) < 50);
    out.push({
      id: newId(),
      sessionId: session.id,
      ...(shot ? { shotId: shot.id } : {}),
      releaseTime: raw.time,
      sensorIndex: info.index,
      calibrated: stream.calibrator.calibrated,
      shot: analyzeShot(downsampleShot(raw)),
    });
  };
  const v3 = (a: Float32Array | undefined, k: number) => (a ? [a[3 * k], a[3 * k + 1], a[3 * k + 2]] : undefined);
  let next = 0;
  for (let k = 0; k < d.t.length; k++) {
    const s = fromArcheryMotion({ accMagnitude: d.accMagnitude?.[k], acc: v3(d.acc, k), gyro: v3(d.gyro, k), euler: v3(d.euler, k) });
    if (!s || [s.gx, s.gz, s.absPitch, s.cant].some(Number.isNaN)) continue;
    keep(stream.push(s, d.t[k]));
    while (next < ordered.length && ordered[next].releaseTime <= d.t[k]) keep(stream.release(ordered[next++].releaseTime));
  }
  keep(stream.flush());
  return out;
}
