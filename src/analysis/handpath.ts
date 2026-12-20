import type { Frame } from "../buffer";
import type { Landmarks } from "../pose";

export interface Pt {
  x: number;
  y: number;
}

// Wrists plus pinky, index and thumb of both hands. The grip sits among the
// finger points, so averaging them lands closer to the club than wrists alone.
const HAND_POINTS: [index: number, weight: number][] = [
  [15, 1], [16, 1],
  [17, 0.5], [18, 0.5], [19, 0.5], [20, 0.5], [21, 0.5], [22, 0.5],
];
const MIN_CONFIDENCE = 0.8; // summed weight × visibility needed to trust a frame

function rawHand(lm: Landmarks | null): Pt | null {
  if (!lm) return null;
  let x = 0, y = 0, total = 0;
  for (const [i, weight] of HAND_POINTS) {
    const p = lm[i];
    if (!p) continue;
    const w = weight * (p.visibility ?? 1);
    x += p.x * w;
    y += p.y * w;
    total += w;
  }
  return total >= MIN_CONFIDENCE ? { x: x / total, y: y / total } : null;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Hand position per frame, cleaned up for analysis and drawing:
 * 1. drop outlier frames (a point far from its neighbours' median — motion-blur misses),
 * 2. fill short gaps by interpolating in time,
 * 3. light [1,2,1] smoothing to remove jitter without flattening the top or impact.
 */
export function handPath(frames: Frame[]): (Pt | null)[] {
  const raw = frames.map((f) => rawHand(f.landmarks));
  const n = raw.length;

  // 1. Outlier rejection (Hampel filter over ±2 frames).
  const clean: (Pt | null)[] = raw.map((p, i) => {
    if (!p) return null;
    const win = raw.slice(Math.max(0, i - 2), i + 3).filter((q): q is Pt => !!q);
    if (win.length < 3) return p;
    const med = { x: median(win.map((q) => q.x)), y: median(win.map((q) => q.y)) };
    const spread = median(win.map((q) => dist(q, med)));
    return dist(p, med) > 3 * Math.max(spread, 0.01) ? null : p;
  });

  // 2. Interpolate gaps of up to 6 frames.
  for (let i = 0; i < n; i++) {
    if (clean[i]) continue;
    const a = i - 1;
    let b = i;
    while (b < n && !clean[b]) b++;
    if (a >= 0 && b < n && b - a <= 7 && clean[a] && clean[b]) {
      const pa = clean[a]!, pb = clean[b]!;
      const ta = frames[a].t, tb = frames[b].t;
      for (let k = i; k < b; k++) {
        const u = (frames[k].t - ta) / (tb - ta);
        clean[k] = { x: pa.x + (pb.x - pa.x) * u, y: pa.y + (pb.y - pa.y) * u };
      }
    }
    i = b;
  }

  // 3. Smooth.
  return clean.map((p, i) => {
    if (!p) return null;
    const prev = clean[i - 1], next = clean[i + 1];
    if (!prev || !next) return p;
    return { x: (prev.x + 2 * p.x + next.x) / 4, y: (prev.y + 2 * p.y + next.y) / 4 };
  });
}
