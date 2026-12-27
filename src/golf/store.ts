/**
 * GreenScreen Golf data, kept on this phone in IndexedDB as one document.
 * Field names match the old native app's SQLite tables, so a backup from
 * either one reads the same way.
 */

export interface Course { id: number; name: string; created_at: string }
export interface CourseTee {
  id: number;
  course_id: number;
  name: string;
  sort_order: number;
  /** Course rating and slope, for the handicap estimate. */
  rating?: number | null;
  slope?: number | null;
}
export interface CourseHole { course_id: number; hole_number: number; par: number; stroke_index?: number | null }
export interface TeeYardage { tee_id: number; hole_number: number; yardage: number }
export interface GreenPoint { course_id: number; hole_number: number; latitude: number; longitude: number; created_at: string }
export interface Club { id: number; name: string; avg_distance: number | null; sort_order: number }
export type GameType = "own_ball" | "scramble";
export type FairwayHit = "miss_left" | "hit" | "miss_right";
export interface Round {
  id: number;
  course_id: number;
  tee_id: number;
  played_on: string;
  gps_tracking_enabled: boolean;
  starting_hole: number;
  wind_adjustment_enabled: boolean;
  game_type: GameType;
  completed_at: string | null;
  created_at: string;
}
export interface RoundHole {
  round_id: number;
  hole_number: number;
  par: number;
  score: number | null;
  fairway_hit: FairwayHit | null;
  gir: boolean | null;
  putts: number | null;
  tee_club_id: number | null;
}
export interface Shot {
  id: number;
  round_id: number;
  hole_number: number;
  club_id: number | null;
  start_latitude: number;
  start_longitude: number;
  end_latitude: number;
  end_longitude: number;
  distance_yards: number;
  created_at: string;
}

export interface GolfData {
  app: "GreenScreen Golf";
  format: 1;
  nextId: number;
  courses: Course[];
  tees: CourseTee[];
  holes: CourseHole[];
  yardages: TeeYardage[];
  greens: GreenPoint[];
  clubs: Club[];
  rounds: Round[];
  roundHoles: RoundHole[];
  shots: Shot[];
  settings: {
    selfCorrection: boolean;
    /** When the last backup file was made, and what the data looked like then. */
    lastBackupAt: string | null;
    backupSignature: string | null;
  };
}

export function emptyData(): GolfData {
  return {
    app: "GreenScreen Golf",
    format: 1,
    nextId: 1,
    courses: [],
    tees: [],
    holes: [],
    yardages: [],
    greens: [],
    clubs: [],
    rounds: [],
    roundHoles: [],
    shots: [],
    settings: { selfCorrection: false, lastBackupAt: null, backupSignature: null },
  };
}

// ---------- Persistence ----------

const DB_NAME = "greenscreen-golf";
const STORE = "kv";
const KEY = "data";

let data: GolfData = emptyData();
let dbPromise: Promise<IDBDatabase> | null = null;
let writeChain: Promise<void> = Promise.resolve();

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function load(): Promise<void> {
  const d = await db();
  const stored = await new Promise<unknown>((resolve, reject) => {
    const req = d.transaction(STORE).objectStore(STORE).get(KEY);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  data = stored ? normalize(stored) : emptyData();
  void navigator.storage?.persist?.().catch(() => {});
}

/** Writes the whole document. Writes run one after another so none is lost. */
function save(): Promise<void> {
  const snapshot = structuredClone(data);
  writeChain = writeChain.then(async () => {
    const d = await db();
    await new Promise<void>((resolve, reject) => {
      const tx = d.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(snapshot, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
  return writeChain;
}

export function getData(): GolfData {
  return data;
}

/** Replaces everything (restore from a backup file). */
export async function replaceAll(next: GolfData): Promise<void> {
  data = next;
  await save();
}

/** Fills in anything missing, so older or hand-edited backups still load. */
export function normalize(raw: unknown): GolfData {
  const r = (raw ?? {}) as Partial<GolfData>;
  const base = emptyData();
  const out: GolfData = {
    ...base,
    nextId: Number(r.nextId) || 1,
    courses: arr(r.courses),
    tees: arr(r.tees),
    holes: arr(r.holes),
    yardages: arr(r.yardages),
    greens: arr(r.greens),
    clubs: arr(r.clubs),
    rounds: arr(r.rounds),
    roundHoles: arr(r.roundHoles),
    shots: arr(r.shots),
    settings: { ...base.settings, ...(r.settings ?? {}) },
  };
  const maxId = Math.max(0, ...[out.courses, out.tees, out.clubs, out.rounds, out.shots].flat().map((x) => x.id));
  out.nextId = Math.max(out.nextId, maxId + 1);
  return out;
}

const arr = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
const newId = () => data.nextId++;
const now = () => new Date().toISOString();

export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------- Settings ----------

export function isSelfCorrectionEnabled() {
  return data.settings.selfCorrection;
}
export async function setSelfCorrectionEnabled(on: boolean) {
  data.settings.selfCorrection = on;
  await save();
}

/** A fingerprint of the saved rounds and courses, to tell whether a backup is out of date. */
export function dataSignature(): string {
  const completed = data.rounds.filter((r) => r.completed_at).length;
  const scored = data.roundHoles.filter((h) => h.score != null).length;
  return `${completed}:${scored}:${data.courses.length}:${data.greens.length}:${data.clubs.length}:${data.shots.length}`;
}
export function backupIsStale(): boolean {
  const hasData = data.rounds.length > 0 || data.courses.length > 0;
  return hasData && data.settings.backupSignature !== dataSignature();
}
export async function markBackedUp() {
  data.settings.lastBackupAt = now();
  data.settings.backupSignature = dataSignature();
  await save();
}

// ---------- Clubs ----------

export function listClubs(): Club[] {
  return [...data.clubs].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
}
export async function createClub(name: string, avg: number | null) {
  data.clubs.push({ id: newId(), name, avg_distance: avg, sort_order: data.clubs.length });
  await save();
}
export async function updateClub(id: number, name: string, avg: number | null) {
  const c = data.clubs.find((x) => x.id === id);
  if (c) Object.assign(c, { name, avg_distance: avg });
  await save();
}
export async function deleteClub(id: number) {
  data.clubs = data.clubs.filter((c) => c.id !== id);
  for (const h of data.roundHoles) if (h.tee_club_id === id) h.tee_club_id = null;
  for (const s of data.shots) if (s.club_id === id) s.club_id = null;
  await save();
}
function recalculateClubDistance(id: number) {
  const shots = data.shots.filter((s) => s.club_id === id);
  const c = data.clubs.find((x) => x.id === id);
  if (c && shots.length) c.avg_distance = Math.round(shots.reduce((t, s) => t + s.distance_yards, 0) / shots.length);
}

// ---------- Courses ----------

export function listCourses(): Course[] {
  return [...data.courses].sort((a, b) => a.name.localeCompare(b.name));
}
export const getCourse = (id: number) => data.courses.find((c) => c.id === id) ?? null;
export const getCourseTees = (courseId: number) =>
  data.tees.filter((t) => t.course_id === courseId).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
export const getTee = (id: number) => data.tees.find((t) => t.id === id) ?? null;
export const getCourseHoles = (courseId: number) =>
  data.holes.filter((h) => h.course_id === courseId).sort((a, b) => a.hole_number - b.hole_number);
export const getTeeYardages = (teeId: number) =>
  data.yardages.filter((y) => y.tee_id === teeId).sort((a, b) => a.hole_number - b.hole_number);
export const getGreenPoint = (courseId: number, hole: number) =>
  data.greens.find((g) => g.course_id === courseId && g.hole_number === hole) ?? null;

export async function saveGreenPoint(courseId: number, hole: number, latitude: number, longitude: number) {
  const existing = getGreenPoint(courseId, hole);
  if (existing) Object.assign(existing, { latitude, longitude });
  else data.greens.push({ course_id: courseId, hole_number: hole, latitude, longitude, created_at: now() });
  await save();
}

/** Saves several greens at once (from a map lookup). Keeps greens you marked yourself unless overwrite is set. */
export async function saveGreenPoints(courseId: number, points: { hole_number: number; latitude: number; longitude: number }[], overwrite: boolean) {
  let changed = 0;
  for (const p of points) {
    const existing = getGreenPoint(courseId, p.hole_number);
    if (existing && !overwrite) continue;
    if (existing) Object.assign(existing, { latitude: p.latitude, longitude: p.longitude });
    else data.greens.push({ course_id: courseId, hole_number: p.hole_number, latitude: p.latitude, longitude: p.longitude, created_at: now() });
    changed++;
  }
  await save();
  return changed;
}

export interface CourseInput {
  name: string;
  holes: { hole_number: number; par: number; stroke_index: number | null }[];
  tees: { name: string; rating: number | null; slope: number | null; yardages: { hole_number: number; yardage: number }[] }[];
}

export async function saveCourse(courseId: number | null, input: CourseInput): Promise<number> {
  let id = courseId;
  if (id == null) {
    id = newId();
    data.courses.push({ id, name: input.name, created_at: now() });
  } else {
    const c = getCourse(id);
    if (c) c.name = input.name;
  }
  const cid = id;

  data.holes = data.holes.filter((h) => h.course_id !== cid);
  for (const h of input.holes) data.holes.push({ course_id: cid, ...h });

  // Tees may be used by saved rounds, so match by name (ignoring case) and keep their ids.
  const norm = (s: string) => s.trim().toUpperCase();
  const existing = data.tees.filter((t) => t.course_id === cid);
  const usedTeeIds = new Set(data.rounds.map((r) => r.tee_id));
  const keep = new Set<number>();
  input.tees.forEach((tee, index) => {
    let t = existing.find((e) => norm(e.name) === norm(tee.name) && !keep.has(e.id));
    if (t) Object.assign(t, { name: tee.name, sort_order: index, rating: tee.rating, slope: tee.slope });
    else {
      t = { id: newId(), course_id: cid, name: tee.name, sort_order: index, rating: tee.rating, slope: tee.slope };
      data.tees.push(t);
    }
    keep.add(t.id);
    const teeId = t.id;
    data.yardages = data.yardages.filter((y) => y.tee_id !== teeId);
    for (const y of tee.yardages) data.yardages.push({ tee_id: teeId, ...y });
  });
  // Drop tees that were removed, unless a saved round still points at one.
  const dropped = new Set(existing.filter((t) => !keep.has(t.id) && !usedTeeIds.has(t.id)).map((t) => t.id));
  data.tees = data.tees.filter((t) => !dropped.has(t.id));
  data.yardages = data.yardages.filter((y) => !dropped.has(y.tee_id));

  await save();
  return cid;
}

export function courseHasRounds(courseId: number) {
  return data.rounds.some((r) => r.course_id === courseId);
}

export async function deleteCourse(courseId: number) {
  if (courseHasRounds(courseId)) throw new Error("This course has rounds recorded against it.");
  const teeIds = new Set(getCourseTees(courseId).map((t) => t.id));
  data.courses = data.courses.filter((c) => c.id !== courseId);
  data.tees = data.tees.filter((t) => t.course_id !== courseId);
  data.holes = data.holes.filter((h) => h.course_id !== courseId);
  data.yardages = data.yardages.filter((y) => !teeIds.has(y.tee_id));
  data.greens = data.greens.filter((g) => g.course_id !== courseId);
  await save();
}

// ---------- Rounds ----------

export function getInProgressRound(): Round | null {
  return [...data.rounds].filter((r) => !r.completed_at).sort((a, b) => b.id - a.id)[0] ?? null;
}
export const getRound = (id: number) => data.rounds.find((r) => r.id === id) ?? null;
export const getRoundHoles = (roundId: number) =>
  data.roundHoles.filter((h) => h.round_id === roundId).sort((a, b) => a.hole_number - b.hole_number);

export async function createRound(opts: {
  courseId: number;
  teeId: number;
  gps: boolean;
  startingHole: number;
  wind: boolean;
  gameType: GameType;
}): Promise<number> {
  const id = newId();
  data.rounds.push({
    id,
    course_id: opts.courseId,
    tee_id: opts.teeId,
    played_on: todayLocal(),
    gps_tracking_enabled: opts.gps,
    starting_hole: opts.startingHole,
    wind_adjustment_enabled: opts.wind,
    game_type: opts.gameType,
    completed_at: null,
    created_at: now(),
  });
  for (const h of getCourseHoles(opts.courseId)) {
    data.roundHoles.push({ round_id: id, hole_number: h.hole_number, par: h.par, score: null, fairway_hit: null, gir: null, putts: null, tee_club_id: null });
  }
  await save();
  return id;
}

export async function updateRoundHole(roundId: number, hole: number, patch: Partial<Omit<RoundHole, "round_id" | "hole_number" | "par">>) {
  const h = data.roundHoles.find((x) => x.round_id === roundId && x.hole_number === hole);
  if (h) Object.assign(h, patch);
  await save();
}

export async function updateRound(roundId: number, patch: Partial<Pick<Round, "gps_tracking_enabled" | "wind_adjustment_enabled" | "completed_at">>) {
  const r = getRound(roundId);
  if (r) Object.assign(r, patch);
  await save();
}

export async function deleteRound(roundId: number) {
  data.rounds = data.rounds.filter((r) => r.id !== roundId);
  data.roundHoles = data.roundHoles.filter((h) => h.round_id !== roundId);
  data.shots = data.shots.filter((s) => s.round_id !== roundId);
  await save();
}

export interface RoundSummary extends Round { course_name: string }

export function listCompletedRounds(gameType: GameType): RoundSummary[] {
  return data.rounds
    .filter((r) => r.completed_at && r.game_type === gameType)
    .sort((a, b) => b.played_on.localeCompare(a.played_on) || b.id - a.id)
    .map((r) => ({ ...r, course_name: getCourse(r.course_id)?.name ?? "(deleted course)" }));
}

export interface RoundStats {
  strokes: number;
  par: number;
  putts: number;
  fairwayHits: number;
  fairwayTracked: number;
  girHits: number;
  girTracked: number;
}

export function statsFor(holes: RoundHole[]): RoundStats {
  const s: RoundStats = { strokes: 0, par: 0, putts: 0, fairwayHits: 0, fairwayTracked: 0, girHits: 0, girTracked: 0 };
  for (const h of holes) {
    if (h.score != null) {
      s.strokes += h.score;
      s.par += h.par;
    }
    s.putts += h.putts ?? 0;
    if (h.fairway_hit != null) {
      s.fairwayTracked++;
      if (h.fairway_hit === "hit") s.fairwayHits++;
    }
    if (h.gir != null) {
      s.girTracked++;
      if (h.gir) s.girHits++;
    }
  }
  return s;
}

export function trendsSummary(gameType: GameType) {
  const rounds = listCompletedRounds(gameType);
  const ids = new Set(rounds.map((r) => r.id));
  return { roundCount: rounds.length, ...statsFor(data.roundHoles.filter((h) => ids.has(h.round_id))) };
}

// ---------- Shots ----------

export async function recordShot(s: Omit<Shot, "id" | "created_at">) {
  data.shots.push({ ...s, id: newId(), created_at: now() });
  if (s.club_id != null && data.settings.selfCorrection) recalculateClubDistance(s.club_id);
  await save();
}
