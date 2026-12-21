import type { Frame } from "../buffer";
import type { SwingEvents } from "../detect";
import type { Landmarks } from "../pose";
import { handPath, type Pt } from "./handpath";

export type { Pt };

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
  /** Swing path estimate (missing on swings saved before it existed). */
  path?: SwingPath;
  /** Late-downswing plane position, and how far outside (+) / inside (-) the backswing path it came down. */
  approach?: number;
  loop?: number | null;
}

export type SwingPath = "outToIn" | "square" | "inToOut";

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
  const hands = handPath(frames);

  // Address pose: average of the still frames before the takeaway.
  const before = frames.map((f, i) => ({ f, h: hands[i] })).filter(({ f, h }) => h && f.landmarks && f.t < events.takeawayT);
  if (!before.length) return null;
  const lead = setup.handed === "right" ? 11 : 12;
  const addressHands = meanPt(before.map(({ h }) => h!));
  const leadShoulder = meanPt(before.map(({ f }) => (f.landmarks as Landmarks)[lead]));
  const geo = new PlaneGeometry({ ball: setup.ball, addressHands, leadShoulder }, aspect);

  // Highest hand point = top of swing; hand height 0 (address) .. 1 (top).
  const topY = Math.min(...hands.filter((h): h is Pt => !!h).map((h) => h.y));
  const rise = addressHands.y - topY;
  if (rise <= 0) return null;

  /** Plane positions of hands between two times, within a band of hand height. */
  const positions = (from: number, to: number, lo: number, hi: number) => {
    const span: Pt[] = [];
    frames.forEach((f, i) => {
      const h = hands[i];
      if (h && f.t > from && f.t < to) span.push(h);
    });
    const band = span.filter((h) => {
      const height = (addressHands.y - h.y) / rise;
      return height >= lo && height <= hi;
    });
    // Low frame rates may leave few frames in the band; fall back to the whole span.
    return (band.length >= 2 ? band : span).map((h) => geo.position(h));
  };

  const down = positions(events.topT, events.impactT, 0.2, 0.8);
  if (!down.length) return null;
  const back = positions(events.takeawayT, events.topT, 0.2, 0.8);
  const { under, over } = CLUB_TOLERANCE[setup.club];
  const downswing = median(down);

  // Swing path: where the hands approach the ball from in the late downswing,
  // compared with the plane lines and with their own backswing path.
  const lateDown = positions(events.topT, events.impactT + 1, 0.05, 0.5);
  const lateBack = positions(events.takeawayT, events.topT, 0.05, 0.5);
  const approach = lateDown.length ? median(lateDown) : downswing;
  const loop = lateBack.length ? approach - median(lateBack) : null;

  return {
    verdict: downswing > over ? "steep" : downswing < under ? "flat" : "on",
    downswing,
    backswing: back.length ? median(back) : null,
    ball: setup.ball,
    addressHands,
    leadShoulder,
    under,
    over,
    path: classifyPath(approach, loop),
    approach,
    loop,
  };
}

/**
 * Out-to-in when the hands come down well above the shaft line, or clearly
 * outside (above) their own backswing path; in-to-out for the mirror case.
 */
export const PATH_LIMITS = {
  outToIn: 0.6, // approach above this = out-to-in
  inToOut: -0.1, // approach below this = in-to-out
  loop: 0.25, // came down this far outside/inside the backswing...
  loopApproach: 0.3, // ...with the approach on that side of this
};

function classifyPath(approach: number, loop: number | null): SwingPath {
  const l = loop ?? 0;
  const P = PATH_LIMITS;
  if (approach > P.outToIn || (l > P.loop && approach > P.loopApproach)) return "outToIn";
  if (approach < P.inToOut || (l < -P.loop && approach < P.loopApproach)) return "inToOut";
  return "square";
}

export const PATH_LABEL: Record<SwingPath, string> = {
  outToIn: "Path: OUT-TO-IN ✗",
  square: "Path: NEUTRAL",
  inToOut: "Path: IN-TO-OUT ✓",
};

export const PATH_SPOKEN: Record<SwingPath, string> = {
  outToIn: "Path out to in.",
  square: "Path neutral.",
  inToOut: "Path in to out.",
};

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

/** Short coaching points for the result screen, most important first. */
export function planeAdvice(r: PlaneResult, handed: Handed = "right"): string[] {
  // "Out to right field" for a right-hander is left field for a lefty.
  const field = handed === "right" ? "right field" : "left field";
  const tips: string[] = [];
  if (r.verdict === "on") {
    tips.push("Hands came down between the lines. Nice.");
  } else if (r.verdict === "steep") {
    tips.push(
      "Hands went above the shoulder line coming down (over the top).",
      "Feel: start down with your hips and let your trail elbow drop toward your trail hip before you turn.",
    );
  } else {
    tips.push(
      "Hands dropped under the shaft line coming down (stuck), which tends to cause blocks and hooks.",
      "Feel: keep your chest turning through impact and your hands more in front of you.",
    );
  }
  if (r.path === "outToIn") {
    tips.push(
      "Path is out-to-in: the pull-slice pattern. The path left starts the ball left, and a face open to that path curves it right.",
      `Drill: put a headcover just outside and behind the ball, and swing out toward ${field} without hitting it.`,
    );
  } else if (r.path === "inToOut") {
    tips.push(
      "In-to-out: that's the move you're working on.",
      "If the ball starts out and stays out (push), the face is open; let your forearms rotate through impact.",
    );
  } else if (r.path === "square") {
    tips.push(`Neutral path: better than out-to-in. Keep feeling the hands drop and the swing go out toward ${field}.`);
  }
  if (r.backswing !== null) {
    if (r.backswing > r.over) tips.push("Backswing: hands went outside and steep early. Try a wider, lower takeaway.");
    else if (r.backswing < r.under) tips.push("Backswing: takeaway went too far inside. Keep the hands in front of your chest.");
  }
  return tips;
}

function meanPt(pts: Pt[]): Pt {
  return { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
