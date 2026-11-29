// Runs the Mantis shot model (src/app/mantis/mantis-core.ts) on ArcheryMotion recordings
// and compares its shots with the ones ArcheryMotion found.
// Usage: node tools/mantis-check.mjs <file or folder> [...]
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { analyzeShot, downsampleShot, MantisStream } from '../src/app/mantis/mantis-core.ts';

const MAGIC = 'AMREC1\n';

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

const files = process.argv.slice(2).flatMap((p) =>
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
  const info = header.session.sensors.find((s) => s.kind === 'mantisx-ble');
  console.log(`\n== ${file.split(/[\\/]/).pop()}`);
  if (!info) {
    console.log('   ingen MantisX');
    continue;
  }
  const d = sensors[info.index];
  // Back to the app's units: the file's gyro was made with this full scale
  const factor = 2000 / (info.gyroFullScale ?? 1000);
  const stream = new MantisStream();
  const found = [];
  let calibratedAt;
  const n = d.t.length;
  for (let k = 0; k < n; k++) {
    const s = { jm: d.accMagnitude[k], gx: d.gyro[3 * k] * factor, gz: d.gyro[3 * k + 2] * factor, absPitch: -d.euler[3 * k + 1], cant: -d.euler[3 * k] };
    const shot = stream.push(s);
    if (calibratedAt === undefined && stream.calibrator.calibrated) calibratedAt = d.t[k];
    if (shot) found.push(shot);
  }
  const last = stream.flush();
  if (last) found.push(last);
  const amShots = header.shots.filter((s) => !s.discarded);
  const bias = stream.calibrator.bias;
  console.log(
    `   ${n} samples, ${((d.t[n - 1] - d.t[0]) / 1000).toFixed(0)} s, ${(n / ((d.t[n - 1] - d.t[0]) / 1000)).toFixed(0)} Hz.` +
      ` Kalibreret: ${calibratedAt === undefined ? 'aldrig' : `${(calibratedAt / 1000).toFixed(1)} s`}, bias gx ${bias[0].toFixed(2)} gz ${bias[2].toFixed(2)} °/s`,
  );
  console.log(`   ArcheryMotion: ${amShots.length} skud, Mantis-model: ${found.length} skud`);
  const tOf = (sample) => d.t[Math.min(n - 1, sample)];
  const matched = new Set();
  for (const raw of found) {
    const t = tOf(raw.sample);
    const am = amShots.find((s) => Math.abs(s.releaseTime - t) < 400);
    if (am) matched.add(am.number);
    const a = analyzeShot(downsampleShot(raw)).analysis;
    console.log(
      `   ${(t / 1000).toFixed(1).padStart(7)} s  ${am ? `skud ${String(am.number).padStart(2)} (${(t - am.releaseTime).toFixed(0).padStart(4)} ms)` : 'intet AM-skud      '}` +
        `  score ${f1(a.score)} (op/ned ${f1(a.pitchScore)}, h/v ${f1(a.yawScore)})` +
        `  faser s/d/t/h ${(a.setupTime / 100).toFixed(1)}/${(a.drawTime / 100).toFixed(1)}/${(a.targetTime / 100).toFixed(1)}/${(a.holdTime / 100).toFixed(1)} s` +
        `  ${a.problem ? `${a.problem.direction} ${a.problem.distance.toFixed(2)}°` : ''}`,
    );
  }
  const missed = amShots.filter((s) => !matched.has(s.number)).map((s) => s.number);
  if (missed.length) console.log(`   Ikke fundet af Mantis-modellen: skud ${missed.join(', ')}`);
}
