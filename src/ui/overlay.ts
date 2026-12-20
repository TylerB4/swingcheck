import type { Frame } from "../buffer";
import type { SwingEvents } from "../detect";
import type { Landmarks } from "../pose";
import { PlaneGeometry, type PlaneResult, type Pt } from "../analysis/plane";

const SHAFT_COLOR = "rgba(250, 204, 21, 0.9)";
const SHOULDER_COLOR = "rgba(96, 165, 250, 0.9)";

/** Draws a line from the ball through `through`, extended past the frame edge. */
function rayFromBall(ctx: CanvasRenderingContext2D, ball: Pt, through: Pt, w: number, h: number, color: string) {
  const dx = (through.x - ball.x) * w;
  const dy = (through.y - ball.y) * h;
  const k = (Math.max(w, h) * 2) / Math.hypot(dx, dy || 1);
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(ball.x * w, ball.y * h);
  ctx.lineTo(ball.x * w + dx * k, ball.y * h + dy * k);
  ctx.stroke();
}

export function drawBall(ctx: CanvasRenderingContext2D, ball: Pt, w: number, h: number) {
  const scale = Math.max(w, h) / 640;
  ctx.save();
  ctx.lineWidth = 2.5 * scale;
  ctx.strokeStyle = "#fff";
  ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
  ctx.beginPath();
  ctx.arc(ball.x * w, ball.y * h, 9 * scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Live setup aid: shaft line from the ball through the current hand position. */
export function drawSetupLine(ctx: CanvasRenderingContext2D, ball: Pt, lm: Landmarks | null, w: number, h: number) {
  drawBall(ctx, ball, w, h);
  if (!lm) return;
  ctx.save();
  ctx.lineWidth = 2 * (Math.max(w, h) / 640);
  ctx.setLineDash([10, 8]);
  rayFromBall(ctx, ball, { x: (lm[15].x + lm[16].x) / 2, y: (lm[15].y + lm[16].y) / 2 }, w, h, SHAFT_COLOR);
  ctx.restore();
}

/**
 * Plane lines plus the hand path up to frame `upTo`. Backswing is drawn white;
 * downswing is green on plane, red above the shoulder line, amber under the shaft line.
 * `hands` is the cleaned path from handPath(), one entry per frame.
 */
export function drawPlane(
  ctx: CanvasRenderingContext2D,
  plane: PlaneResult,
  frames: Frame[],
  hands: (Pt | null)[],
  upTo: number,
  events: SwingEvents | null,
  w: number,
  h: number,
) {
  const scale = Math.max(w, h) / 640;
  const geo = new PlaneGeometry(plane, w / h);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineWidth = 2.5 * scale;
  rayFromBall(ctx, plane.ball, plane.addressHands, w, h, SHAFT_COLOR);
  rayFromBall(ctx, plane.ball, plane.leadShoulder, w, h, SHOULDER_COLOR);
  drawBall(ctx, plane.ball, w, h);

  ctx.lineWidth = 4 * scale;
  let prev: Pt | null = null;
  for (let i = 0; i <= upTo && i < frames.length; i++) {
    const p = hands[i];
    if (!p) continue;
    if (prev) {
      const downswing = events && frames[i].t > events.topT && frames[i].t <= events.impactT;
      let color = "rgba(255, 255, 255, 0.75)";
      if (downswing) {
        const pos = geo.position(p);
        color = pos > plane.over ? "#f87171" : pos < plane.under ? "#fbbf24" : "#4ade80";
      }
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(prev.x * w, prev.y * h);
      ctx.lineTo(p.x * w, p.y * h);
      ctx.stroke();
    }
    prev = p;
  }
  ctx.restore();
}

// MediaPipe pose connections for the body (face points skipped except the nose).
const CONNECTIONS: [number, number][] = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 31], [28, 32], [27, 29], [28, 30],
];
const POINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const WRISTS = new Set([15, 16]);
const MIN_VISIBILITY = 0.4;

export function drawSkeleton(ctx: CanvasRenderingContext2D, lm: Landmarks, w: number, h: number) {
  const scale = Math.max(w, h) / 640;
  const visible = (i: number) => (lm[i]?.visibility ?? 1) >= MIN_VISIBILITY;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineWidth = 3 * scale;
  ctx.strokeStyle = "rgba(74, 222, 128, 0.9)";
  ctx.beginPath();
  for (const [a, b] of CONNECTIONS) {
    if (!visible(a) || !visible(b)) continue;
    ctx.moveTo(lm[a].x * w, lm[a].y * h);
    ctx.lineTo(lm[b].x * w, lm[b].y * h);
  }
  ctx.stroke();

  for (const i of POINTS) {
    if (!visible(i)) continue;
    // Wrists highlighted; they drive swing detection later.
    const wrist = WRISTS.has(i);
    ctx.fillStyle = wrist ? "#facc15" : "#ffffff";
    ctx.beginPath();
    ctx.arc(lm[i].x * w, lm[i].y * h, (wrist ? 6 : 4) * scale, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
