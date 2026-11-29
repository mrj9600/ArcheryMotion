import { describe, expect, it } from 'vitest';
import { hasBowFrame, toBowData, toBowSample } from './bow-frame';

describe('bow frame', () => {
  it('knows the MantisX and a WitMotion standing lodret', () => {
    expect(hasBowFrame('mantisx-ble')).toBe(true);
    expect(hasBowFrame('witmotion-ble')).toBe(true);
    expect(hasBowFrame('simulated')).toBe(false);
  });

  it('turns a WitMotion sample: roll − 90° is the cant, gyro z the side axis, −gyro y the vertical', () => {
    const s = toBowSample({ time: 0, euler: [93, -4, 10], gyro: [1, 2, 3], acc: [0, 1, 0] }, 'witmotion-ble');
    expect(s.euler).toEqual([3, -4, 10]);
    expect(s.gyro).toEqual([3, 0, -2]);
    expect(s.acc).toEqual([0, 1, 0]);
  });

  it('keeps the cant within ±180° and leaves a MantisX alone', () => {
    expect(toBowSample({ time: 0, euler: [-95, 0, 0] }, 'witmotion-ble').euler![0]).toBe(175);
    const m = { time: 0, euler: [1, 2, 0] as [number, number, number], gyro: [4, 0, 5] as [number, number, number] };
    expect(toBowSample(m, 'mantisx-ble')).toBe(m);
  });

  it('turns recorded WitMotion data the same way', () => {
    const d = toBowData({ t: new Float64Array([0]), euler: new Float32Array([88, 5, 0]), gyro: new Float32Array([1, 2, 3]) }, 'witmotion-ble');
    expect(Array.from(d.euler!)).toEqual([-2, 5, 0]);
    expect(Array.from(d.gyro!)).toEqual([3, 0, -2]);
  });
});
