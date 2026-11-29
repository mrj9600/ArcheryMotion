// Runs the Mantis shot model (src/app/mantis/mantis-core.ts) on ArcheryMotion recordings as
// the recorder does: the bow sensor's samples in real degrees, cut at ArcheryMotion's shots.
// Prints the calibration and each shot's phases, score and direction.
// Usage: node --no-warnings tools/mantis-check.mjs [--wit] <file or folder> [...]
// --wit: use the WitMotion on the bow when there is also a MantisX (the recorder takes the MantisX).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { analyzeShot, downsampleShot, fromArcheryMotion, MantisStream } from '../src/app/mantis/mantis-core.ts';

const MAGIC = 'AMREC1\n';
const MANTIS_FULL_SCALE = 2293.76;

function read(path) {
  const bytes = gunzipSync(readFileSync(path));
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const len = new DataView(buf).getUint32(MAGIC.length, true);
  const start = MAGIC.length + 4;
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + len)));
  const sensors = [];
  for (const s of header.streams) {
    const slice = buf.slice(start + len + s.offset, start + len + s.offset + s.byteLength);
    const data = (sensors[s.sensorIndex] ??= {});
    data[s.field] = s.type === 'f64' ? new Float64Array(slice) : new Float32Array(slice);
  }
  return { header, sensors };
}

/** Sample k in the bow's frame, as sensors/bow-frame.ts turns it (kept in step with it). */
function bowSample(d, k, kind, gyroFactor) {
  const v3 = (a) => (a ? [a[3 * k], a[3 * k + 1], a[3 * k + 2]] : undefined);
  let gyro = v3(d.gyro);
  let euler = v3(d.euler);
  if (kind === 'witmotion-ble') {
    if (euler) {
      const c = euler[0] - 90;
      euler = [c <= -180 ? c + 360 : c, euler[1], euler[2]];
    }
    if (gyro) gyro = [gyro[2], 0, -gyro[1]];
  }
  return fromArcheryMotion({ accMagnitude: d.accMagnitude?.[k], acc: v3(d.acc), gyro, euler }, gyroFactor);
}

const args = process.argv.slice(2);
const preferWit = args.includes('--wit');
const files = args.filter((a) => a !== '--wit').flatMap((p) =>
  statSync(p).isDirectory()
    ? readdirSync(p)
        .filter((f) => f.includes('.amrec'))
        .sort()
        .map((f) => join(p, f))
    : [p],
);

const f1 = (x) => (x === undefined ? '–' : x.toFixed(1));

for (const file of files) {
  const { header, sensors } = read(file);
  console.log(`\n== ${file.split(/[\\/]/).pop()}`);
  // The recorder's main bow sensor: a MantisX first
  const bows = header.session.sensors.filter((s) => s.role === 'bow' && (s.kind === 'mantisx-ble' || s.kind === 'witmotion-ble'));
  const info = bows.find((s) => s.kind === (preferWit ? 'witmotion-ble' : 'mantisx-ble')) ?? bows[0];
  const d = info && sensors[info.index];
  if (!d?.t?.length) {
    console.log('   ingen buesensor med data');
    continue;
  }
  // Old MantisX recordings were saved with too small a gyro scale
  const gyroFactor = info.kind === 'mantisx-ble' ? MANTIS_FULL_SCALE / (info.gyroFullScale ?? 1000) : 1;
  const stream = new MantisStream();
  const shots = [...header.shots].sort((a, b) => a.releaseTime - b.releaseTime);
  const found = [];
  let next = 0;
  let calibratedAt;
  const n = d.t.length;
  for (let k = 0; k < n; k++) {
    const s = bowSample(d, k, info.kind, gyroFactor);
    if (!s) continue;
    const done = stream.push(s, d.t[k]);
    if (done) found.push(done);
    while (next < shots.length && shots[next].releaseTime <= d.t[k]) {
      const before = stream.release(shots[next++].releaseTime);
      if (before) found.push(before);
    }
    if (calibratedAt === undefined && stream.calibrator.calibrated) calibratedAt = d.t[k];
  }
  const last = stream.flush();
  if (last) found.push(last);
  const bias = stream.calibrator.bias;
  const secs = (d.t[n - 1] - d.t[0]) / 1000;
  console.log(
    `   ${info.kind}, ${n} samples, ${secs.toFixed(0)} s, ${(n / secs).toFixed(0)} Hz.` +
      ` Kalibreret: ${calibratedAt === undefined ? 'aldrig' : `${(calibratedAt / 1000).toFixed(1)} s`}, bias gx ${bias[0].toFixed(2)} gz ${bias[2].toFixed(2)} °/s`,
  );
  console.log(`   ${shots.length} skud, ${found.length} skudspor`);
  for (const raw of found) {
    const shot = shots.find((s) => Math.abs(s.releaseTime - raw.time) < 50);
    const a = analyzeShot(downsampleShot(raw)).analysis;
    console.log(
      `   skud ${String(shot?.number ?? '?').padStart(2)}${shot?.discarded ? ' (kasseret)' : ''}` +
        `  score ${f1(a.score)} (op/ned ${f1(a.pitchScore)}, h/v ${f1(a.yawScore)})` +
        `  faser s/d/t/h ${(a.setupTime / 100).toFixed(1)}/${(a.drawTime / 100).toFixed(1)}/${(a.targetTime / 100).toFixed(1)}/${(a.holdTime / 100).toFixed(1)} s` +
        `  ${a.problem ? `${a.problem.direction} ${a.problem.distance.toFixed(2)}°` : ''}`,
    );
  }
}
