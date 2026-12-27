/**
 * Unofficial Handicap Index estimate, following the World Handicap System:
 *  - score differential = (113 / slope) x (adjusted gross - course rating)
 *  - adjusted gross caps each hole at net double bogey (par + 2 + strokes
 *    received); before an index exists, at par + 5
 *  - the index averages the lowest differentials of the last 20 rounds,
 *    how many depending on how many rounds there are
 * Uses finished own-ball 18-hole rounds, every hole scored, on tees that have
 * a course rating and slope. No playing conditions adjustment, no caps.
 */
import type { CourseHole, CourseTee, GolfData, Round, RoundHole } from "./store";

export interface Differential {
  roundId: number;
  playedOn: string;
  courseName: string;
  adjustedGross: number;
  differential: number;
}

export interface HandicapResult {
  index: number | null;
  /** Rounds that count, newest first (at most 20). */
  differentials: Differential[];
  /** Which of those were averaged. */
  usedIds: Set<number>;
  /** Finished 18-hole rounds left out because their tee has no rating or slope. */
  missingRating: number;
}

/** [rounds, how many lowest to average, adjustment] from the WHS table. */
const TABLE: [number, number, number][] = [
  [3, 1, -2], [4, 1, -1], [5, 1, 0], [6, 2, -1], [7, 2, 0], [8, 2, 0],
  [9, 3, 0], [10, 3, 0], [11, 3, 0], [12, 4, 0], [13, 4, 0], [14, 4, 0],
  [15, 5, 0], [16, 5, 0], [17, 6, 0], [18, 6, 0], [19, 7, 0], [20, 8, 0],
];

function indexFrom(diffs: Differential[]): { index: number | null; used: Differential[] } {
  const recent = diffs.slice(0, 20);
  const row = TABLE.find((t) => t[0] === recent.length);
  if (!row) return { index: null, used: [] };
  const used = [...recent].sort((a, b) => a.differential - b.differential).slice(0, row[1]);
  const avg = used.reduce((t, d) => t + d.differential, 0) / used.length + row[2];
  return { index: Math.min(54, Math.round(avg * 10) / 10), used };
}

export function courseHandicap(index: number, slope: number, rating: number, par: number) {
  return Math.round(index * (slope / 113) + (rating - par));
}

function strokesOnHole(ch: number, si: number | null | undefined, holeCount: number) {
  if (ch <= 0) return 0;
  const base = Math.floor(ch / holeCount);
  const extra = ch % holeCount;
  if (si == null) return base + (extra > holeCount / 2 ? 1 : 0);
  return base + (si <= extra ? 1 : 0);
}

export function computeHandicap(d: GolfData): HandicapResult {
  const teeById = new Map<number, CourseTee>(d.tees.map((t) => [t.id, t]));
  const courseName = new Map(d.courses.map((c) => [c.id, c.name]));
  const holesByCourse = new Map<number, CourseHole[]>();
  for (const h of d.holes) {
    const list = holesByCourse.get(h.course_id) ?? [];
    list.push(h);
    holesByCourse.set(h.course_id, list);
  }
  const rhByRound = new Map<number, RoundHole[]>();
  for (const h of d.roundHoles) {
    const list = rhByRound.get(h.round_id) ?? [];
    list.push(h);
    rhByRound.set(h.round_id, list);
  }

  const candidates = d.rounds
    .filter((r) => r.completed_at && r.game_type === "own_ball")
    .sort((a, b) => a.played_on.localeCompare(b.played_on) || a.id - b.id);

  let missingRating = 0;
  const done: Differential[] = []; // oldest first while building
  for (const r of candidates as Round[]) {
    const holes = rhByRound.get(r.id) ?? [];
    if (holes.length !== 18 || holes.some((h) => h.score == null)) continue;
    const tee = teeById.get(r.tee_id);
    if (tee?.rating == null || tee?.slope == null) {
      missingRating++;
      continue;
    }
    const prior = indexFrom([...done].reverse()).index;
    const par = holes.reduce((t, h) => t + h.par, 0);
    const si = new Map((holesByCourse.get(r.course_id) ?? []).map((h) => [h.hole_number, h.stroke_index]));
    const ch = prior != null ? courseHandicap(prior, tee.slope, tee.rating, par) : null;
    let adjusted = 0;
    for (const h of holes) {
      const cap = ch != null ? h.par + 2 + strokesOnHole(ch, si.get(h.hole_number), 18) : h.par + 5;
      adjusted += Math.min(h.score!, cap);
    }
    const differential = Math.round(((113 / tee.slope) * (adjusted - tee.rating)) * 10) / 10;
    done.push({ roundId: r.id, playedOn: r.played_on, courseName: courseName.get(r.course_id) ?? "(deleted course)", adjustedGross: adjusted, differential });
  }
  const newestFirst = done.reverse().slice(0, 20);
  const { index, used } = indexFrom(newestFirst);
  return { index, differentials: newestFirst, usedIds: new Set(used.map((u) => u.roundId)), missingRating };
}
