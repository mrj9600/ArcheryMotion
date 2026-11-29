import { Session, ShotTrace } from '../data/models';
import { downsampleShot } from '../mantis/mantis-core';
import { MotionSample } from '../sensors/sensor.model';
import { ChunkBuffer } from './chunk-buffer';
import { joinChunks, packRecording, unpackRecording } from './recording-file';
import { ReleaseDetector } from './release-detector';

function sample(time: number, acc: [number, number, number] = [0, 0, 1]): MotionSample {
  return { time, acc, gyro: [1, 2, 3], euler: [4, 5, 6] };
}

describe('ChunkBuffer', () => {
  it('writes a chunk every 2 seconds and keeps the columns aligned', () => {
    const buf = new ChunkBuffer('s', 0);
    const chunks = [];
    for (let i = 0; i <= 500; i++) {
      const c = buf.add(i * 10, sample(i * 10));
      if (c) chunks.push(c);
    }
    expect(chunks.length).toBe(2);
    expect(chunks[0].t.length).toBe(201);
    expect(chunks[0].seq).toBe(0);
    expect(chunks[1].seq).toBe(1);
    expect(chunks[0].gyro!.length).toBe(201 * 3);
    expect(chunks[0].quat).toBeUndefined();
    expect(Array.from(chunks[0].euler!.slice(0, 3))).toEqual([4, 5, 6]);
  });

  it('fills fields a sample lacks with NaN', () => {
    const buf = new ChunkBuffer('s', 1);
    buf.add(0, { time: 0, accMagnitude: 0.2 });
    buf.add(1, { time: 1, gyro: [1, 1, 1] });
    const c = buf.flush()!;
    expect(c.accMagnitude![0]).toBeCloseTo(0.2);
    expect(Number.isNaN(c.accMagnitude![1])).toBe(true);
    expect(Number.isNaN(c.gyro![0])).toBe(true);
    expect(c.gyro![3]).toBe(1);
    expect(buf.flush()).toBeUndefined();
  });
});

describe('ReleaseDetector', () => {
  /** 100 Hz: the bow moved (raised and drawn) for 1 s from `from`, then held still. */
  const gyroAt = (t: number, from: number) => (t >= from && t < from + 1000 ? [40, 0, 0] : [1, 0, 0]) as [number, number, number];

  it('finds a jolt in a hold and ignores the next one within the cooldown', () => {
    const d = new ReleaseDetector(0.5);
    const hits: number[] = [];
    for (let t = 0; t < 20000; t += 10) {
      const jolt = t === 3000 || t === 4000 || t === 14000;
      const from = t < 10000 ? 0 : 11000; // a new raise and hold for the second shot
      if (d.feed({ ...sample(t, jolt ? [2, 0, 1] : [0, 0, 1]), gyro: gyroAt(t, from) })) hits.push(t);
    }
    expect(hits).toEqual([3000, 14000]);
  });

  it('uses the acceleration size for sensors without a vector', () => {
    const d = new ReleaseDetector(0.5);
    for (let t = 0; t < 3000; t += 10) expect(d.feed({ time: t, gyro: gyroAt(t, 0), accMagnitude: 0.1 })).toBe(false);
    expect(d.feed({ time: 3000, gyro: [1, 0, 0], accMagnitude: 1.5 })).toBe(true);
  });

  it('ignores a jolt outside a hold (a knock while the bow is moved or put down)', () => {
    // MantisX at 100 Hz: swung at 40 deg/s with a 7 g knock, then raised, held still and shot
    const d = new ReleaseDetector(6, 'mantisx-ble');
    const hits: number[] = [];
    for (let t = 0; t < 12000; t += 10) {
      const swinging = t < 4000 || (t >= 6000 && t < 7000);
      const pitch = t < 6000 ? 20 : t < 7000 ? 20 - (20 * (t - 6000)) / 1000 : 0; // set-up 20° down, raised to level
      const jolt = t === 3000 || t === 10000;
      if (d.feed({ time: t, gyro: [swinging ? 40 : 1, 0, 0], euler: [0, pitch, 0], accMagnitude: jolt ? 7 : 0.1 })) hits.push(t);
    }
    expect(hits).toEqual([10000]);
  });

  it('ignores a knock on the bow held still in the set-up (nothing raised)', () => {
    const d = new ReleaseDetector(6, 'mantisx-ble');
    let hit = false;
    for (let t = 0; t < 8000; t += 10) {
      hit ||= d.feed({ time: t, gyro: gyroAt(t, 0), euler: [0, 20, 0], accMagnitude: t === 5000 ? 7 : 0.1 });
    }
    expect(hit).toBe(false);
  });
});

describe('recording file', () => {
  it('survives a round trip', () => {
    const buf = new ChunkBuffer('s', 0);
    const chunks = [];
    for (let i = 0; i < 450; i++) {
      const c = buf.add(i * 5, sample(i * 5));
      if (c) chunks.push(c);
    }
    chunks.push(buf.flush()!);
    const data = joinChunks(chunks);
    expect(data.t.length).toBe(450);

    const session: Session = {
      id: 's',
      archerId: 'a',
      startedAt: 1000,
      sensors: [{ index: 0, name: 'WT', kind: 'witmotion-ble', role: 'bow' }],
      shotCount: 1,
      sampleCount: 450,
    };
    const shots = [{ id: 'x', sessionId: 's', number: 1, releaseTime: 1200, trigger: 'auto' as const, target: 'up' as const }];
    // An odd header length would misalign the arrays if they were read in place
    const bytes = packRecording({ session: { ...session, note: 'æøå x' }, shots }, [data]);
    const rec = unpackRecording(bytes);

    expect(rec.header.session.note).toBe('æøå x');
    expect(rec.header.shots[0].target).toBe('up');
    expect(Array.from(rec.sensors[0].t)).toEqual(Array.from(data.t));
    expect(Array.from(rec.sensors[0].gyro!)).toEqual(Array.from(data.gyro!));
    expect(rec.sensors[0].quat).toBeUndefined();
  });

  it('keeps the shot traces, also when the raw samples were not saved', () => {
    const session: Session = {
      id: 's',
      archerId: 'a',
      startedAt: 1000,
      sensors: [{ index: 0, name: 'MantisX', kind: 'mantisx-ble', role: 'bow', gyroFullScale: 2293.76 }],
      shotCount: 1,
      sampleCount: 0,
      rawSaved: false,
    };
    const n = 600;
    const line = Array.from({ length: n }, (_, k) => k / 100);
    const shot = downsampleShot({ pitch: line, yaw: line, absPitch: line, cant: line, shotIndex: 500, holdIndex: 200, pullIndex: 440, triggerHold: 0, triggerPull: 0, sample: 500 });
    const traces: ShotTrace[] = [{ id: 't', sessionId: 's', shotId: 'x', releaseTime: 1250, sensorIndex: 0, calibrated: true, shot }];
    const rec = unpackRecording(packRecording({ session, shots: [], traces }, [joinChunks([])]));
    expect(rec.header.session.rawSaved).toBe(false);
    expect(rec.sensors[0].t.length).toBe(0);
    expect(rec.header.traces).toEqual(traces);
  });

  it('scales the gyro of MantisX recordings made with an old scale up, once', () => {
    const data = { t: Float64Array.from([0, 3]), gyro: Float32Array.from([1, 0, -2, 3, 0, 4]) };
    const session: Session = {
      id: 's',
      archerId: 'a',
      startedAt: 1000,
      sensors: [{ index: 0, name: 'mantis', kind: 'mantisx-ble', role: 'bow' }],
      shotCount: 0,
      sampleCount: 2,
    };
    const f = 2293.76 / 1000;
    const old = unpackRecording(packRecording({ session, shots: [] }, [data]));
    expect(old.sensors[0].gyro![0]).toBeCloseTo(f, 4);
    expect(old.sensors[0].gyro![5]).toBeCloseTo(4 * f, 4);
    expect(old.header.session.sensors[0].gyroFullScale).toBeCloseTo(2293.76, 6);
    // Saved again (now marked as corrected), it is not scaled a second time
    const again = unpackRecording(packRecording({ session: old.header.session, shots: [] }, old.sensors));
    expect(again.sensors[0].gyro![0]).toBeCloseTo(f, 4);
    // Recorded with 2000 (24–25 November 2026)
    const mid = { ...session, sensors: [{ ...session.sensors[0], gyroFullScale: 2000 }] };
    const fixed = unpackRecording(packRecording({ session: mid, shots: [] }, [{ t: data.t, gyro: Float32Array.from([1, 0, 0, 0, 0, 0]) }]));
    expect(fixed.sensors[0].gyro![0]).toBeCloseTo(2293.76 / 2000, 4);
  });
});

describe('splitSensor', () => {
  it('splits continuous arrays into chunks that join back to the same data', async () => {
    const { splitSensor } = await import('./import');
    const n = 2500;
    const data = {
      t: Float64Array.from({ length: n }, (_, i) => i * 3),
      gyro: Float32Array.from({ length: n * 3 }, (_, i) => i),
      accMagnitude: Float32Array.from({ length: n }, (_, i) => i / 10),
    };
    const chunks = splitSensor('s', 2, data);
    expect(chunks.map((c) => c.t.length)).toEqual([1000, 1000, 500]);
    expect(chunks.map((c) => c.seq)).toEqual([0, 1, 2]);
    expect(chunks[1].sensorIndex).toBe(2);
    const back = joinChunks(chunks);
    expect(Array.from(back.t)).toEqual(Array.from(data.t));
    expect(Array.from(back.gyro!)).toEqual(Array.from(data.gyro));
    expect(back.euler).toBeUndefined();
  });
});
