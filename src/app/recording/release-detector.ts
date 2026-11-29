import { MotionSample } from '../sensors/sensor.model';
import { hasBowFrame } from '../sensors/bow-frame';
import { HOLD_LIMITS, HoldDetector, HoldLimits } from '../training/hold-detector';

/**
 * Default release threshold (g). In the field recordings (MantisX on a 42 lb barebow,
 * 2026-11-23/24) every shot gave 9.1–16 g, while swinging and lowering the bow after a
 * shot gave up to 1.8 g, and a knock on the bow between shots 4.5 g, which the old 4 g
 * counted as a shot.
 */
export const RELEASE_G = 6;

/**
 * Default release threshold for a WitMotion on the bow (g). It sits lower on the riser and
 * measures at 200 Hz, so it sees much less of the jolt: 2.3–3.3 g against the MantisX's
 * 13–16 g on the same shots (29 November 2026). Within holds every one of 20 shots was found
 * from 0.75 to 2.5 g with no false shots; 3 g lost 7, 0.5 g gave 2 false ones.
 */
export const WIT_RELEASE_G = 1.5;

/** The default release threshold for a bow sensor of this kind (g). */
export function releaseThreshold(kind: string | undefined): number {
  return kind === 'witmotion-ble' ? WIT_RELEASE_G : RELEASE_G;
}

/**
 * A jolt counts as a release only while the bow is held at full draw: during a hold found
 * by the hold detection (the bow raised onto the target and held still), or within this
 * long (ms) after one ended (the bow may start to move in the release itself). A knock on
 * the bow while it is carried, set up or taken down is then not a shot. In the recordings
 * of 23–28 November 2026 every real shot came after at least 2.7 s of hold, the two false
 * shots of 28 November (6.6–7.2 g while the bow was turned) in none.
 */
export const HOLD_GRACE_MS = 500;

/** Minimum time between two detected releases (ms). */
const COOLDOWN_MS = 3000;
/** Time constant of the running mean the release is detected against (s). */
const BASELINE_TAU = 0.3;

/**
 * Finds the release in the bow sensor's samples. While aiming, the measured acceleration
 * is almost constant (gravity in the sensor frame). The release is the first sample whose
 * acceleration differs from the running mean by more than the threshold (g), which
 * catches a jolt in any direction. Sensors that only send the size of the dynamic
 * acceleration (MantisX) are compared directly.
 */
export class ReleaseDetector {
  private lastRelease = -Infinity;
  private baseline?: { acc: [number, number, number]; time: number };
  /** Follows the holds; a jolt outside one is not a release. */
  private readonly hold: HoldDetector;
  private holdEnded = -Infinity;

  /**
   * `kind`: the bow sensor's kind. With a known bow frame (see bow-frame.ts) its pitch lets
   * the hold detection check the raise; the samples must then be in the bow's frame.
   */
  constructor(
    public threshold = RELEASE_G,
    kind?: string,
    limits: HoldLimits = HOLD_LIMITS,
  ) {
    this.hold = new HoldDetector(limits, hasBowFrame(kind));
  }

  /** A jolt now would count as a shot: the bow is held (or the hold just ended). Updated by feed(). */
  open = false;

  /** Returns true if this sample is a release. */
  feed(sample: MotionSample): boolean {
    const held = this.hold.state === 'holding' || sample.time - this.holdEnded <= HOLD_GRACE_MS;
    const ready = sample.time - this.lastRelease > COOLDOWN_MS && held;
    const shot = this.jolt(sample, ready);
    if (shot) {
      this.hold.release(sample.time);
      this.hold.arm();
      this.holdEnded = -Infinity;
    } else {
      for (const e of this.hold.feed(sample)) {
        if (e.type === 'end') {
          this.holdEnded = e.time;
          this.hold.arm();
        }
      }
    }
    this.open = this.hold.state === 'holding' || sample.time - this.holdEnded <= HOLD_GRACE_MS;
    return shot;
  }

  private jolt(sample: MotionSample, ready: boolean): boolean {
    if (!sample.acc) {
      if (sample.accMagnitude !== undefined && ready && sample.accMagnitude > this.threshold) {
        this.lastRelease = sample.time;
        return true;
      }
      return false;
    }
    const acc = sample.acc;
    const base = this.baseline;
    if (!base || sample.time - base.time > 1000) {
      this.baseline = { acc: [...acc], time: sample.time };
      return false;
    }
    const deviation = Math.hypot(acc[0] - base.acc[0], acc[1] - base.acc[1], acc[2] - base.acc[2]);
    const alpha = 1 - Math.exp(-(sample.time - base.time) / 1000 / BASELINE_TAU);
    for (let i = 0; i < 3; i++) base.acc[i] += alpha * (acc[i] - base.acc[i]);
    base.time = sample.time;
    if (ready && deviation > this.threshold) {
      this.lastRelease = sample.time;
      return true;
    }
    return false;
  }
}
