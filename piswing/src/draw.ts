// Range tracer: top-down view (where it went) and side view (how high).

import type { FlightPoint } from "./physics";

const FG = "#33ff33";
const DIM = "#1c8f1c";
const MUTED = "#0e5e0e";
const GHOST = "rgba(51,255,51,0.22)";

export interface Trace {
  points: FlightPoint[];
  total: number;
  offline: number;
}

function fit(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const r = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const g = c.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  g.font = "11px Menlo, ui-monospace, Consolas, monospace";
  return g;
}

function niceMax(yards: number): number {
  for (const m of [100, 150, 200, 250, 300, 350, 400]) if (yards <= m * 0.92) return m;
  return 450;
}

// progress: 0..1 of the current shot's flight drawn (for the animation).
export function drawTop(c: HTMLCanvasElement, cur: Trace | null, ghosts: Trace[], progress = 1) {
  const g = fit(c);
  const { width: W, height: H } = c.getBoundingClientRect();
  const far = Math.max(cur?.total ?? 0, ...ghosts.map((t) => t.total), 150);
  const maxY = niceMax(far);
  const pad = 18;
  const scale = (H - pad * 2) / maxY;
  const cx = W / 2;
  const toX = (z: number) => cx + z * scale;
  const toY = (x: number) => H - pad - x * scale;

  // Distance rings every 50 yd.
  g.strokeStyle = MUTED;
  g.fillStyle = DIM;
  g.lineWidth = 1;
  for (let d = 50; d <= maxY; d += 50) {
    g.beginPath();
    g.arc(cx, toY(0), d * scale, Math.PI * 1.15, Math.PI * 1.85);
    g.stroke();
    g.fillText(String(d), cx + 4, toY(d) - 3);
  }
  // Target line.
  g.setLineDash([4, 6]);
  g.beginPath();
  g.moveTo(cx, toY(0));
  g.lineTo(cx, toY(maxY));
  g.stroke();
  g.setLineDash([]);

  const path = (t: Trace, n: number, color: string, width: number) => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const p = t.points[i];
      if (i === 0) g.moveTo(toX(p.z), toY(p.x));
      else g.lineTo(toX(p.z), toY(p.x));
    }
    g.stroke();
  };
  for (const t of ghosts) {
    path(t, t.points.length, GHOST, 1.5);
    g.fillStyle = GHOST;
    g.fillRect(toX(t.offline) - 2, toY(t.total) - 2, 4, 4);
  }
  if (cur) {
    const n = Math.max(2, Math.round(cur.points.length * progress));
    path(cur, n, FG, 2.5);
    const p = cur.points[n - 1];
    g.fillStyle = FG;
    g.beginPath();
    g.arc(toX(p.z), toY(p.x), 4, 0, Math.PI * 2);
    g.fill();
    if (progress >= 1) {
      // Roll-out to rest.
      g.strokeStyle = DIM;
      g.setLineDash([2, 3]);
      g.beginPath();
      g.moveTo(toX(p.z), toY(p.x));
      g.lineTo(toX(cur.offline), toY(cur.total));
      g.stroke();
      g.setLineDash([]);
      g.strokeStyle = FG;
      g.strokeRect(toX(cur.offline) - 4, toY(cur.total) - 4, 8, 8);
    }
  }
}

export function drawSide(c: HTMLCanvasElement, cur: Trace | null, ghosts: Trace[], progress = 1) {
  const g = fit(c);
  const { width: W, height: H } = c.getBoundingClientRect();
  const far = Math.max(cur?.total ?? 0, ...ghosts.map((t) => t.total), 150);
  const maxX = niceMax(far);
  const pad = 14;
  const sx = (W - pad * 2) / maxX;
  // Height drawn 2x for readability, capped to the box.
  const peak = Math.max(30, ...[cur, ...ghosts].filter(Boolean).flatMap((t) => t!.points.map((p) => p.y)));
  const sy = Math.min(sx * 2, (H - pad * 2) / peak);
  const toX = (x: number) => pad + x * sx;
  const toY = (y: number) => H - pad - y * sy;

  g.strokeStyle = MUTED;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(pad, toY(0));
  g.lineTo(W - pad, toY(0));
  g.stroke();
  g.fillStyle = DIM;
  for (let d = 50; d <= maxX; d += 50) {
    g.fillRect(toX(d), toY(0), 1, 4);
    g.fillText(String(d), toX(d) - 8, H - 1);
  }
  const path = (t: Trace, n: number, color: string, width: number) => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const p = t.points[i];
      const d = Math.hypot(p.x, p.z);
      if (i === 0) g.moveTo(toX(d), toY(p.y));
      else g.lineTo(toX(d), toY(p.y));
    }
    g.stroke();
  };
  for (const t of ghosts) path(t, t.points.length, GHOST, 1.5);
  if (cur) {
    const n = Math.max(2, Math.round(cur.points.length * progress));
    path(cur, n, FG, 2.5);
    const p = cur.points[n - 1];
    g.fillStyle = FG;
    g.beginPath();
    g.arc(toX(Math.hypot(p.x, p.z)), toY(p.y), 3.5, 0, Math.PI * 2);
    g.fill();
  }
}
