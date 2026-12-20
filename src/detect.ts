import type { Landmarks } from "./pose";

export interface SwingEvents {
  addressT: number;
  takeawayT: number;
  topT: number;
  impactT: number;
  finishT: number;
}

export type DetectorState = "idle" | "address" | "backswing" | "downswing" | "follow";

interface Pt {
  x: number;
  y: number;
}

/**
 * Tunable thresholds. Distances are in torso lengths (shoulder-mid to hip-mid),
 * so they hold whether you stand near or far from the camera.
 */
export const DETECT = {
  stillMs: 800, // how long the hands must hold still at address
  stillTol: 0.1, // max hand drift while "still"
  handsTogether: 0.45, // max gap between wrists at address
  takeawayStart: 0.12, // hand travel that marks the start of the takeaway
  takeawayConfirm: 0.35, // hand travel that commits to a backswing
  topAboveHip: 0.6, // hands must rise at least this far above the hips
  topConfirmDrop: 0.2, // drop from the highest point that confirms the top
  impactNear: 0.45, // hands back within this height of address = impact
  followMs: 1500, // keep recording this long after impact
  maxBackswingMs: 2500,
  maxDownswingMs: 1000,
  lostPoseMs: 600,
};

/**
 * Address → takeaway → top → impact → finish state machine driven by wrist
 * position. Practice waggles never reach the top height, so they fall back to
 * address instead of triggering a capture.
 */
export class SwingDetector {
  state: DetectorState = "idle";
  onStateChange?: (state: DetectorState) => void;

  private aspect = 1;
  private hist: { t: number; w: Pt }[] = [];
  private address: Pt = { x: 0, y: 0 };
  private torso = 1;
  private addressT = 0;
  private takeawayT = 0;
  private topT = 0;
  private topY = Infinity;
  private impactT = 0;
  private lastPoseT = 0;

  /** Width / height of the video, so x and y distances are comparable. */
  setAspect(aspect: number) {
    this.aspect = aspect;
  }

  reset() {
    this.hist = [];
    this.takeawayT = 0;
    this.set("idle");
  }

  /** Feed one frame. Returns the swing's key times once the follow-through has been recorded. */
  update(t: number, lm: Landmarks | null): SwingEvents | null {
    const pose = lm ? this.read(lm) : null;

    if (!pose) {
      this.hist = [];
      if (this.state === "follow") return t - this.impactT >= DETECT.followMs ? this.finish(t) : null;
      if (this.state !== "idle" && t - this.lastPoseT > DETECT.lostPoseMs) this.reset();
      return null;
    }
    this.lastPoseT = t;
    const { w, hip, torso, spread } = pose;

    this.hist.push({ t, w });
    while (this.hist.length && t - this.hist[0].t > DETECT.stillMs) this.hist.shift();

    const fromAddress = dist(w, this.address) / this.torso;

    switch (this.state) {
      case "idle":
        if (this.isAddress(t, w, hip, torso, spread)) this.setAddress(t, w, torso);
        break;

      case "address":
        if (this.isAddress(t, w, hip, torso, spread)) {
          this.setAddress(t, w, torso);
        } else if (fromAddress < DETECT.takeawayStart) {
          this.takeawayT = 0;
        } else {
          if (!this.takeawayT) this.takeawayT = t;
          if (fromAddress > DETECT.takeawayConfirm) {
            this.topY = w.y;
            this.topT = t;
            this.set("backswing");
          }
        }
        break;

      case "backswing": {
        if (w.y < this.topY) {
          this.topY = w.y;
          this.topT = t;
        }
        const reachedTop = (hip.y - this.topY) / torso > DETECT.topAboveHip;
        if (reachedTop && w.y > this.topY + DETECT.topConfirmDrop * torso) {
          this.set("downswing");
        } else if (!reachedTop && fromAddress < DETECT.takeawayStart) {
          // Waggle: hands came back without a full backswing.
          this.takeawayT = 0;
          this.set("address");
        } else if (t - this.takeawayT > DETECT.maxBackswingMs) {
          this.reset();
        }
        break;
      }

      case "downswing":
        if (w.y >= this.address.y - DETECT.impactNear * this.torso) {
          this.impactT = t;
          this.set("follow");
        } else if (t - this.topT > DETECT.maxDownswingMs) {
          this.reset();
        }
        break;

      case "follow":
        if (t - this.impactT >= DETECT.followMs) return this.finish(t);
        break;
    }
    return null;
  }

  private finish(t: number): SwingEvents {
    const events = {
      addressT: this.addressT,
      takeawayT: this.takeawayT,
      topT: this.topT,
      impactT: this.impactT,
      finishT: t,
    };
    this.reset();
    return events;
  }

  private isAddress(t: number, w: Pt, hip: Pt, torso: number, spread: number) {
    if (spread > DETECT.handsTogether * torso) return false;
    if (w.y < hip.y - 0.1 * torso) return false; // hands must hang at or below the hips
    if (!this.hist.length || t - this.hist[0].t < DETECT.stillMs * 0.85) return false;
    return this.hist.every((h) => dist(h.w, w) < DETECT.stillTol * torso);
  }

  private setAddress(t: number, w: Pt, torso: number) {
    this.address = w;
    this.torso = torso;
    this.addressT = t;
    this.takeawayT = 0;
    this.set("address");
  }

  private set(state: DetectorState) {
    if (state === this.state) return;
    this.state = state;
    this.onStateChange?.(state);
  }

  private read(lm: Landmarks) {
    const p = (i: number): Pt => ({ x: lm[i].x * this.aspect, y: lm[i].y });
    const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const lw = p(15), rw = p(16);
    const hip = mid(p(23), p(24));
    const torso = dist(mid(p(11), p(12)), hip);
    if (torso < 0.05) return null; // too small / bad detection
    return { w: mid(lw, rw), hip, torso, spread: dist(lw, rw) };
  }
}

function dist(a: Pt, b: Pt) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Backswing ÷ downswing duration. Tour average is about 3:1. */
export function tempo(e: SwingEvents): number | null {
  const back = e.topT - e.takeawayT;
  const down = e.impactT - e.topT;
  return back > 0 && down > 0 ? back / down : null;
}
