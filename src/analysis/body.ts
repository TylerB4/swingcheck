import type { Frame } from "../buffer";
import type { SwingEvents } from "../detect";
import { handPath, type Pt } from "./handpath";
import type { Handed, SwingSetup } from "./plane";

/**
 * Setup and posture checks from the down-the-line view. Distances are in torso
 * lengths (hip-mid to shoulder-mid) so they don't depend on camera distance.
 * Thresholds are first estimates; tune them against real swings.
 */
export const BODY = {
  spineTiltMin: 25, // degrees forward from vertical at address
  spineTiltMax: 50,
  kneeFlexMin: 10, // degrees of bend at address
  kneeFlexMax: 40,
  reachMax: 0.5, // hands this far out past the shoulders = reaching
  reachMin: -0.05, // hands behind the shoulders = crowded
  earlyExtHip: 0.12, // hips moving toward the ball by impact
  earlyExtSpine: 10, // or spine standing up by this many degrees
  headLift: 0.12,
  headToward: 0.15,
};

export type BodyFlag =
  | "upright"
  | "hunched"
  | "straightLegs"
  | "squat"
  | "reaching"
  | "crowded"
  | "earlyExt"
  | "headLift"
  | "headDip"
  | "headToward";

export interface BodyResult {
  spineTilt: number;
  kneeFlex: number;
  reach: number;
  /** Hip movement toward the ball, address → impact. */
  hipToward: number;
  /** Degrees the spine stood up by impact (+ = more upright). */
  spineChange: number;
  /** Head movement address → impact: + = up / toward the ball. */
  headUp: number;
  headToward: number;
  flags: BodyFlag[];
}

const SETUP_FLAGS: BodyFlag[] = ["upright", "hunched", "straightLegs", "squat", "reaching", "crowded"];
const HEAD_FLAGS: BodyFlag[] = ["headLift", "headDip", "headToward"];

export function analyzeBody(frames: Frame[], events: SwingEvents, setup: SwingSetup, aspect: number): BodyResult | null {
  if (setup.view !== "dtl") return null;
  const hands = handPath(frames);
  const address = frames.map((f, i) => ({ f, h: hands[i] })).filter(({ f }) => f.landmarks && f.t < events.takeawayT);
  const impact = framesNear(frames, events.impactT, 50);
  if (!address.length || !impact.length) return null;

  const A = (i: number) => avgPt(address.map(({ f }) => f.landmarks![i]));
  const I = (i: number) => avgPt(impact.map((f) => f.landmarks![i]));
  const X = (p: Pt): Pt => ({ x: p.x * aspect, y: p.y }); // aspect-corrected

  const hipA = X(mid(A(23), A(24)));
  const shA = X(mid(A(11), A(12)));
  const torso = dist(hipA, shA);
  if (torso < 0.05) return null;
  // Golfer leans toward the ball, so shoulders sit ball-side of the hips.
  const side = Math.sign(shA.x - hipA.x) || 1;

  const spineTilt = tilt(hipA, shA);
  const kneeFlex = (flex(X(A(23)), X(A(25)), X(A(27))) + flex(X(A(24)), X(A(26)), X(A(28)))) / 2;
  const handsA = address.map(({ h }) => h).filter((h): h is Pt => !!h);
  const reach = handsA.length ? (side * (X(avgPt(handsA)).x - shA.x)) / torso : 0;

  const hipI = X(mid(I(23), I(24)));
  const shI = X(mid(I(11), I(12)));
  const hipToward = (side * (hipI.x - hipA.x)) / torso;
  const spineChange = spineTilt - tilt(hipI, shI);

  const noseA = X(A(0));
  const noseI = X(I(0));
  const headUp = (noseA.y - noseI.y) / torso;
  const headToward = (side * (noseI.x - noseA.x)) / torso;

  const flags: BodyFlag[] = [];
  if (spineTilt < BODY.spineTiltMin) flags.push("upright");
  if (spineTilt > BODY.spineTiltMax) flags.push("hunched");
  if (kneeFlex < BODY.kneeFlexMin) flags.push("straightLegs");
  if (kneeFlex > BODY.kneeFlexMax) flags.push("squat");
  if (reach > BODY.reachMax) flags.push("reaching");
  if (reach < BODY.reachMin) flags.push("crowded");
  if (hipToward > BODY.earlyExtHip || spineChange > BODY.earlyExtSpine) flags.push("earlyExt");
  if (headUp > BODY.headLift) flags.push("headLift");
  if (headUp < -BODY.headLift) flags.push("headDip");
  if (headToward > BODY.headToward) flags.push("headToward");

  return { spineTilt, kneeFlex, reach, hipToward, spineChange, headUp, headToward, flags };
}

/** Pass/fail chips for the result card. */
export function bodyChecks(b: BodyResult): { label: string; ok: boolean }[] {
  return [
    { label: "Setup", ok: !b.flags.some((f) => SETUP_FLAGS.includes(f)) },
    { label: "Posture held", ok: !b.flags.includes("earlyExt") },
    { label: "Head steady", ok: !b.flags.some((f) => HEAD_FLAGS.includes(f)) },
  ];
}

export const FLAG_LABEL: Record<BodyFlag, string> = {
  upright: "Too upright",
  hunched: "Too bent over",
  straightLegs: "Legs too straight",
  squat: "Too much knee bend",
  reaching: "Reaching for the ball",
  crowded: "Too close to the ball",
  earlyExt: "Early extension",
  headLift: "Head lifted",
  headDip: "Head dipped",
  headToward: "Head moved toward ball",
};

/** Most important first: early extension blocks an in-to-out path, so it leads. */
const FLAG_ORDER: BodyFlag[] = [
  "earlyExt", "reaching", "crowded", "upright", "hunched", "headToward", "headLift", "headDip", "straightLegs", "squat",
];

export function bodyAdvice(b: BodyResult, handed: Handed = "right"): string[] {
  const trail = handed === "right" ? "right" : "left";
  const tip: Record<BodyFlag, string> = {
    earlyExt: `Early extension: your hips moved toward the ball and you stood up through impact. It makes in-to-out hard. Drill: set up with your butt touching a chair or bag and keep it touching through impact.`,
    reaching: "Setup: you're reaching. Let your arms hang straight down from your shoulders and move the ball closer.",
    crowded: "Setup: too close to the ball. Your hands are tucked behind your shoulders; back up a little so your arms hang freely.",
    upright: "Setup: too upright. Bend more from the hips (push your butt back) so your arms hang in front of you.",
    hunched: "Setup: too bent over. Stand a bit taller from the hips with a flat back.",
    headToward: "Head moved toward the ball in the downswing. Keep your head back and let your chest turn.",
    headLift: "Head lifted before impact. Keep your chest down and look at the ball until it's gone.",
    headDip: "Head dipped in the downswing. Keep your knee flex steady instead of squatting into the ball.",
    straightLegs: "Setup: legs too straight. Add a little knee flex, like you're about to sit on a high stool.",
    squat: `Setup: too much knee bend. Stand a bit taller; feel your weight in the balls of your feet, with the ${trail} knee slightly flexed.`,
  };
  return FLAG_ORDER.filter((f) => b.flags.includes(f)).map((f) => tip[f]);
}

function framesNear(frames: Frame[], t: number, windowMs: number): Frame[] {
  const near = frames.filter((f) => f.landmarks && Math.abs(f.t - t) <= windowMs);
  if (near.length) return near;
  const withPose = frames.filter((f) => f.landmarks);
  if (!withPose.length) return [];
  return [withPose.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))];
}

function avgPt(pts: { x: number; y: number }[]): Pt {
  return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
}

const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** Degrees the hip→shoulder line leans from vertical. */
function tilt(hip: Pt, sh: Pt) {
  return (Math.atan2(Math.abs(sh.x - hip.x), Math.abs(hip.y - sh.y)) * 180) / Math.PI;
}

/** Knee bend in degrees (0 = straight leg). */
function flex(hip: Pt, knee: Pt, ankle: Pt) {
  const a = Math.atan2(hip.y - knee.y, hip.x - knee.x);
  const b = Math.atan2(ankle.y - knee.y, ankle.x - knee.x);
  let deg = Math.abs(((a - b) * 180) / Math.PI);
  if (deg > 180) deg = 360 - deg;
  return 180 - deg;
}

