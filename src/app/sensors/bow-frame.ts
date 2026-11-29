import { SensorData } from '../recording/recording-file';
import { MotionSample } from './sensor.model';

/**
 * The bow's frame: how the bow sensor's numbers are read everywhere after the driver. It is
 * the MantisX's own convention (see docs/mantisx-protocol.md):
 * - euler[0] (roll) = cant, + = the top of the bow tilts to the right.
 * - euler[1] (pitch) + = the bow points down (the top away from the archer).
 * - gyro x = the bow's side axis, + = the bow turns up; gyro z = the vertical axis,
 *   − = the bow turns to the right; gyro y (the arrow axis) is 0, as a MantisX does not send it.
 *
 * A WitMotion WT9011DCL on the bow is turned into this frame. It must stand "lodret": the long
 * side up along the riser, so its X axis (along the short side) points along the arrow, Y
 * points up and Z (out of the top face) to the right, seen from behind. Found against a
 * MantisX on the same bow, 29 November 2026 (recording 12:42): Wit pitch follows the MantisX pitch 0.97:1 (R² 0.92), roll − 90° follows the cant, gyro z
 * the side axis and −gyro y the MantisX's gyro z. Lying "vandret" (X up) the Wit's angles
 * lock up (roll jumps 60–105° on a still bow) and cannot be used.
 *
 * Not corrected: how the Wit is tilted on its mount. On 29 November it pointed about 4°
 * higher than the MantisX; which of the two was truly level is not known.
 */
export function hasBowFrame(kind: string | undefined): boolean {
  return kind === 'mantisx-ble' || kind === 'witmotion-ble';
}

/** Roll of a Wit standing lodret, as the bow's cant (degrees, −180 to 180). */
function witCant(roll: number): number {
  const c = roll - 90;
  return c <= -180 ? c + 360 : c;
}

/** A bow sensor's sample in the bow's frame (unchanged for a MantisX and unknown kinds). */
export function toBowSample(sample: MotionSample, kind: string | undefined): MotionSample {
  if (kind !== 'witmotion-ble') return sample;
  const { euler, gyro } = sample;
  return {
    ...sample,
    euler: euler ? [witCant(euler[0]), euler[1], euler[2]] : undefined,
    gyro: gyro ? [gyro[2], 0, -gyro[1]] : undefined,
  };
}

/** A bow sensor's recorded data in the bow's frame (the same object for a MantisX). */
export function toBowData(data: SensorData, kind: string | undefined): SensorData {
  if (kind !== 'witmotion-ble') return data;
  const n = data.t.length;
  const out: SensorData = { ...data };
  if (data.euler) {
    const e = new Float32Array(data.euler);
    for (let k = 0; k < n; k++) e[3 * k] = witCant(e[3 * k]);
    out.euler = e;
  }
  if (data.gyro) {
    const g = new Float32Array(3 * n);
    for (let k = 0; k < n; k++) {
      g[3 * k] = data.gyro[3 * k + 2];
      g[3 * k + 2] = -data.gyro[3 * k + 1];
    }
    out.gyro = g;
  }
  return out;
}
