import type { Landmarks } from "../pose";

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
