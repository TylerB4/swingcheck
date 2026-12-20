import type { Frame } from "../buffer";
import type { SwingEvents } from "../detect";
import type { Landmarks } from "../pose";

export interface Pt {
  x: number;
  y: number;
}

export type View = "dtl" | "faceon";
export type Club = "driver" | "wood" | "longIron" | "shortIron" | "wedge";
export type Handed = "right" | "left";

export interface SwingSetup {
  view: View;
  club: Club;
  handed: Handed;
  /** Normalized (0–1) image coords of the ball, tapped by the user. */
  ball: Pt | null;
}

export type PlaneVerdict = "on" | "steep" | "flat";

export interface PlaneResult {
  verdict: PlaneVerdict;
  /** Median hand position halfway down: 0 = shaft line, 1 = shoulder line. */
  downswing: number;
  /** Same measure halfway back, or null if too few frames. */
  backswing: number | null;
  /** Normalized image coords at address (for drawing the lines). */
  ball: Pt;
  addressHands: Pt;
  leadShoulder: Pt;
  /** Allowed range of the 0–1 plane position for this club. */
  under: number;
  over: number;
}

/**
 * How far outside the two lines still counts as on plane, by club. Longer
 * clubs swing flatter, so they get more room under the shaft line; wedges are
 * upright and get less.
 */
const CLUB_TOLERANCE: Record<Club, { under: number; over: number }> = {
  driver: { under: -0.45, over: 1.15 },
  wood: { under: -0.4, over: 1.12 },
  longIron: { under: -0.35, over: 1.1 },
  shortIron: { under: -0.3, over: 1.08 },
  wedge: { under: -0.25, over: 1.05 },
};

export const CLUB_LABEL: Record<Club, string> = {
  driver: "Driver",
  wood: "Fairway wood",
  longIron: "Long iron",
  shortIron: "Short iron",
  wedge: "Wedge",
};

const wristMid = (lm: Landmarks): Pt => ({ x: (lm[15].x + lm[16].x) / 2, y: (lm[15].y + lm[16].y) / 2 });

/**
 * Plane geometry in aspect-corrected space. Angles are measured at the ball,
 * from horizontal toward the golfer (0°) up to vertical (90°), which also makes
 * left-handed swings work without mirroring.
 */
export class PlaneGeometry {
  private side: number;
  private shaftAngle: number;
  private shoulderAngle: number;

  constructor(private r: Pick<PlaneResult, "ball" | "addressHands" | "leadShoulder">, private aspect: number) {
    this.side = Math.sign(r.ball.x - r.addressHands.x) || 1;
    this.shaftAngle = this.angle(r.addressHands);
    this.shoulderAngle = this.angle(r.leadShoulder);
  }

  angle(p: Pt): number {
    const dx = (this.r.ball.x - p.x) * this.aspect * this.side;
    const dy = this.r.ball.y - p.y;
    return (Math.atan2(dy, dx) * 180) / Math.PI;
  }

  /** 0 on the shaft line, 1 on the shoulder line, <0 under, >1 above. */
  position(p: Pt): number {
    const span = this.shoulderAngle - this.shaftAngle;
    return span > 1 ? (this.angle(p) - this.shaftAngle) / span : 0.5;
  }
}

export function analyzePlane(frames: Frame[], events: SwingEvents, setup: SwingSetup, aspect: number): PlaneResult | null {
  if (setup.view !== "dtl" || !setup.ball) return null;

  // Address pose: average of the still frames before the takeaway.
  const before = frames.filter((f) => f.landmarks && f.t < events.takeawayT);
  if (!before.length) return null;
  const lead = setup.handed === "right" ? 11 : 12;
  const avg = (pick: (lm: Landmarks) => Pt): Pt => {
    const pts = before.map((f) => pick(f.landmarks!));
    return { x: mean(pts.map((p) => p.x)), y: mean(pts.map((p) => p.y)) };
  };
  const addressHands = avg(wristMid);
  const leadShoulder = avg((lm) => lm[lead]);
  const geo = new PlaneGeometry({ ball: setup.ball, addressHands, leadShoulder }, aspect);

  // Top of swing hand height, to pick the "halfway" part of each half.
  const topFrame = frames.reduce((best, f) =>
    f.landmarks && Math.abs(f.t - events.topT) < Math.abs(best.t - events.topT) ? f : best,
  );
  if (!topFrame.landmarks) return null;
  const topY = wristMid(topFrame.landmarks).y;
  const rise = addressHands.y - topY;
  if (rise <= 0) return null;

  const midPositions = (from: number, to: number) => {
    const span = frames.filter((f) => f.landmarks && f.t > from && f.t < to);
    const mid = span.filter((f) => {
      const h = (addressHands.y - wristMid(f.landmarks!).y) / rise;
      return h >= 0.2 && h <= 0.8;
    });
    // Low frame rates may leave few frames in the middle band; fall back to the whole half.
    return (mid.length >= 2 ? mid : span).map((f) => geo.position(wristMid(f.landmarks!)));
  };

  const down = midPositions(events.topT, events.impactT);
  if (!down.length) return null;
  const back = midPositions(events.takeawayT, events.topT);
  const { under, over } = CLUB_TOLERANCE[setup.club];
  const downswing = median(down);

  return {
    verdict: downswing > over ? "steep" : downswing < under ? "flat" : "on",
    downswing,
    backswing: back.length ? median(back) : null,
    ball: setup.ball,
    addressHands,
    leadShoulder,
    under,
    over,
  };
}

export const VERDICT_LABEL: Record<PlaneVerdict, string> = {
  on: "ON PLANE ✓",
  steep: "OVER THE TOP ✗",
  flat: "UNDER PLANE ✗",
};

export const VERDICT_SPOKEN: Record<PlaneVerdict, string> = {
  on: "On plane.",
  steep: "Over the top.",
  flat: "Under plane.",
};

/** One or two sentences of coaching for the result screen. */
export function planeAdvice(r: PlaneResult): string {
  const tips: string[] = [];
  if (r.verdict === "on") {
    tips.push("Hands came down between the lines. Nice.");
  } else if (r.verdict === "steep") {
    tips.push(
      "Hands went above the shoulder line coming down, which tends to cause pulls and slices.",
      "Feel: start down with your hips and let your trail elbow drop toward your trail hip before you turn.",
    );
  } else {
    tips.push(
      "Hands dropped under the shaft line coming down (stuck), which tends to cause blocks and hooks.",
      "Feel: keep your chest turning through impact and your hands more in front of you.",
    );
  }
  if (r.backswing !== null) {
    if (r.backswing > r.over) tips.push("Backswing: hands went outside and steep early. Try a wider, lower takeaway.");
    else if (r.backswing < r.under) tips.push("Backswing: takeaway went too far inside. Keep the hands in front of your chest.");
  }
  return tips.join(" ");
}

function mean(xs: number[]) {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
