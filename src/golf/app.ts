/**
 * GreenScreen Golf inside SwingCheck: round tracking, history, trends, courses,
 * bag and backups, in the green-terminal look of the original iPhone app.
 */
import "./golf.css";
import { WakeLock } from "../camera";
import { exportBackup, exportCsv, readBackup, restoreBackup } from "./backup";
import { bearingDegrees, distanceYards, getAveragedCoords, getCurrentCoords, type Coords, type GpsFailure } from "./gps";
import { computeHandicap, courseHandicap } from "./handicap";
import { findCoursesNear, loadCourseHoles, type OsmCourse } from "./osm";
import { parseScorecard } from "./scorecard";
import * as db from "./store";
import type { Club, FairwayHit, GameType, GreenPoint, Round } from "./store";
import { applyWindAdjustment, getCurrentWind, type WindAdjustment } from "./wind";

// ---------- Tiny DOM helpers ----------

type Child = Node | string | number | null | undefined | false | Child[];

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k in el && k !== "list") (el as any)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

function box(title: string | null, ...children: Child[]) {
  return h("div", { class: "t-box" }, title ? h("div", { class: "t-box-title" }, title) : null, ...children);
}

interface BtnOpts { selected?: boolean; suggested?: boolean; small?: boolean; danger?: boolean; disabled?: boolean; wide?: boolean }
function btn(label: string, onclick: () => unknown, o: BtnOpts = {}) {
  const cls = ["t-btn", o.selected && "sel", o.suggested && "sug", o.small && "small", o.danger && "danger", o.wide && "wide"].filter(Boolean).join(" ");
  return h("button", { class: cls, disabled: o.disabled, onclick: () => void onclick() }, label);
}

const row = (...c: Child[]) => h("div", { class: "t-row" }, ...c);
const dim = (...c: Child[]) => h("div", { class: "t-dim" }, ...c);
const label = (...c: Child[]) => h("div", { class: "t-label" }, ...c);
const big = (...c: Child[]) => h("div", { class: "t-big" }, ...c);

function toPar(diff: number) {
  const r = Math.round(diff * 10) / 10;
  return r === 0 ? "E" : r > 0 ? `+${r}` : `${r}`;
}
const pct = (hit: number, of: number) => (of > 0 ? `${Math.round((hit / of) * 100)}%` : "--");

// ---------- App state ----------

type Tab = "play" | "history" | "trends" | "courses" | "bag" | "data";
const TABS: { id: Tab; glyph: string; name: string }[] = [
  { id: "play", glyph: ">", name: "PLAY" },
  { id: "history", glyph: "=", name: "HISTORY" },
  { id: "trends", glyph: "^", name: "TRENDS" },
  { id: "courses", glyph: "#", name: "COURSES" },
  { id: "bag", glyph: "|||", name: "BAG" },
  { id: "data", glyph: "[v]", name: "BACKUP" },
];

let root: HTMLElement;
let main: HTMLElement;
let nav: HTMLElement;
let tab: Tab = "play";
let lastViewKey = "";
let historyRoundId: number | null = null;
let gameFilter: GameType = "own_ball";
let loaded = false;
const wakeLock = new WakeLock();

/** Re-draws the current tab, keeping the scroll position when the view hasn't changed. */
function render() {
  const viewKey = `${tab}:${historyRoundId}:${courseForm?.id ?? (courseForm ? "new" : "")}:${db.getInProgressRound()?.id ?? ""}`;
  const keepScroll = viewKey === lastViewKey ? main.scrollTop : 0;
  lastViewKey = viewKey;
  const view =
    tab === "play" ? viewPlay() :
    tab === "history" ? (historyRoundId != null ? viewRoundDetail(historyRoundId) : viewHistory()) :
    tab === "trends" ? viewTrends() :
    tab === "courses" ? (courseForm ? viewCourseForm() : viewCourses()) :
    tab === "bag" ? viewBag() :
    viewData();
  main.replaceChildren(view);
  main.scrollTop = keepScroll;
  nav.replaceChildren(
    ...TABS.map((t) =>
      h("button", { class: `t-tab${t.id === tab ? " on" : ""}`, onclick: () => goTab(t.id) },
        h("span", { class: "glyph" }, t.glyph), h("span", null, t.name)),
    ),
  );
  void syncWakeLock();
}

function goTab(t: Tab) {
  if (t === tab) {
    // Tapping the open tab goes back to its list.
    historyRoundId = null;
    courseForm = null;
  }
  tab = t;
  render();
}

let wakeWanted = false;
async function syncWakeLock() {
  const want = !root.hidden && db.getInProgressRound() != null;
  if (want === wakeWanted) return;
  wakeWanted = want;
  await (want ? wakeLock.enable() : wakeLock.disable());
}

// ---------- Play: start a round ----------

const start = {
  courseId: null as number | null,
  teeId: null as number | null,
  startingHole: 1,
  gps: false,
  wind: true,
  gameType: "own_ball" as GameType,
};

function viewPlay(): HTMLElement {
  const round = db.getInProgressRound();
  return round ? viewActive(round) : viewStart();
}

function viewStart(): HTMLElement {
  const courses = db.listCourses();
  if (start.courseId != null && !db.getCourse(start.courseId)) start.courseId = null;
  const tees = start.courseId != null ? db.getCourseTees(start.courseId) : [];
  if (!tees.some((t) => t.id === start.teeId)) start.teeId = tees[0]?.id ?? null;
  const holes = start.courseId != null ? db.getCourseHoles(start.courseId) : [];

  const pick = (fn: () => void) => () => { fn(); render(); };
  const onOff = (title: string, value: boolean, set: (v: boolean) => void) =>
    box(title, row(btn("ON", pick(() => set(true)), { selected: value }), btn("OFF", pick(() => set(false)), { selected: !value })));

  return h("div", { class: "t-page" },
    backupNag(),
    h("h2", { class: "t-head" }, "START ROUND"),
    box("COURSE",
      courses.length === 0
        ? dim("No courses yet. Add one in the COURSES tab.")
        : row(courses.map((c) => btn(c.name.toUpperCase(), pick(() => { start.courseId = c.id; start.startingHole = 1; }), { selected: start.courseId === c.id })))),
    start.courseId != null && box("TEE",
      row(tees.map((t) => btn(t.name.toUpperCase(), pick(() => (start.teeId = t.id)), { selected: start.teeId === t.id }))),
      startCourseHandicap(start.teeId, holes)),
    holes.length > 0 && box("STARTING HOLE", row(holes.map((hh) => btn(String(hh.hole_number), pick(() => (start.startingHole = hh.hole_number)), { selected: start.startingHole === hh.hole_number })))),
    box("GAME TYPE", row(
      btn("OWN BALL", pick(() => (start.gameType = "own_ball")), { selected: start.gameType === "own_ball" }),
      btn("SCRAMBLE", pick(() => (start.gameType = "scramble")), { selected: start.gameType === "scramble" }),
    )),
    onOff("GPS SHOT TRACKING", start.gps, (v) => (start.gps = v)),
    onOff("WIND ADJUSTMENT", start.wind, (v) => (start.wind = v)),
    btn("START ROUND", async () => {
      if (start.courseId == null || start.teeId == null) return alert("Pick a course and tee first.");
      if (holes.length === 0) return alert("This course has no holes set up. Edit it in the COURSES tab.");
      await db.createRound({ courseId: start.courseId, teeId: start.teeId, gps: start.gps, startingHole: start.startingHole, wind: start.wind, gameType: start.gameType });
      holeNumber = start.startingHole;
      render();
    }, { wide: true, disabled: start.courseId == null || start.teeId == null }),
  );
}

function startCourseHandicap(teeId: number | null, holes: { par: number }[]): Child {
  const tee = teeId != null ? db.getTee(teeId) : null;
  if (tee?.rating == null || tee?.slope == null || holes.length !== 18) return null;
  const { index } = computeHandicap(db.getData());
  if (index == null) return null;
  const par = holes.reduce((t, x) => t + x.par, 0);
  return dim(`COURSE HANDICAP: ${courseHandicap(index, tee.slope, tee.rating, par)} (INDEX ${index.toFixed(1)})`);
}

function backupNag(): Child {
  if (!db.backupIsStale() || !db.getData().rounds.some((r) => r.completed_at)) return null;
  const last = db.getData().settings.lastBackupAt;
  return box("BACKUP",
    dim(last ? `CHANGES SINCE YOUR LAST BACKUP (${new Date(last).toLocaleDateString()})` : "YOUR ROUNDS HAVE NEVER BEEN BACKED UP"),
    row(btn("EXPORT BACKUP", doExportBackup)),
  );
}

// ---------- Play: active round ----------

let holeNumber = 1;
let activeRoundId: number | null = null;
const HOLE_KEY = "golf.hole.";

const SCORE_BUTTONS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

function viewActive(round: Round): HTMLElement {
  if (activeRoundId !== round.id) {
    activeRoundId = round.id;
    holeNumber = Number(localStorage.getItem(HOLE_KEY + round.id)) || round.starting_hole;
  }
  const holes = db.getRoundHoles(round.id);
  const holeCount = holes.length || 18;
  holeNumber = Math.min(holeCount, Math.max(1, holeNumber));
  localStorage.setItem(HOLE_KEY + round.id, String(holeNumber));
  const cur = holes.find((x) => x.hole_number === holeNumber) ?? null;
  const par = cur?.par ?? 4;
  const score = cur?.score ?? null;
  const putts = cur?.putts ?? 0;
  const yardage = db.getTeeYardages(round.tee_id).find((y) => y.hole_number === holeNumber)?.yardage || null;
  const s = db.statsFor(holes);
  const clubs = db.listClubs();

  ensureGps(round, holeNumber);

  const target = gps.wind?.effectiveDistance ?? gps.liveDistance ?? yardage;
  let suggested: Club | null = null;
  if (target != null) {
    let bestDiff = Infinity;
    for (const c of clubs) {
      if (c.avg_distance == null) continue;
      const d = Math.abs(c.avg_distance - target);
      if (d < bestDiff) { bestDiff = d; suggested = c; }
    }
  }

  const patch = (p: Parameters<typeof db.updateRoundHole>[2]) => async () => {
    await db.updateRoundHole(round.id, holeNumber, p);
    render();
  };
  const goHole = (n: number) => { holeNumber = Math.min(holeCount, Math.max(1, n)); render(); };
  const fwy = (v: FairwayHit, text: string) =>
    btn(text, patch({ fairway_hit: cur?.fairway_hit === v ? null : v }), { selected: cur?.fairway_hit === v });

  return h("div", { class: "t-page" },
    h("div", { class: "t-hole-head" },
      btn("<", () => goHole(holeNumber - 1), { small: true, disabled: holeNumber <= 1 }),
      h("h2", { class: "t-head" }, `HOLE ${holeNumber}`),
      btn(">", () => goHole(holeNumber + 1), { small: true, disabled: holeNumber >= holeCount }),
    ),
    round.game_type === "scramble" && dim("SCRAMBLE"),
    h("div", { class: "t-hole-sub" },
      dim(`PAR ${par}${yardage != null ? ` - ${yardage} YDS` : ""}`),
      big(s.par || s.strokes ? toPar(s.strokes - s.par) : "E"),
    ),
    box("SCORE", row(
      SCORE_BUTTONS.map((n) => btn(String(n), patch({ score: score === n ? null : n }), { selected: score === n })),
      btn(score != null && score >= 10 ? String(score) : "?", patch({ score: score != null && score >= 10 ? score + 1 : 10 }), { selected: score != null && score >= 10 }),
    )),
    par !== 3 && box("FAIRWAY", row(fwy("miss_left", "MISS L"), fwy("hit", "HIT"), fwy("miss_right", "MISS R"))),
    box("GIR / PUTTS", h("div", { class: "t-row gap-lg" },
      row(
        btn("YES", patch({ gir: cur?.gir === true ? null : true }), { selected: cur?.gir === true }),
        btn("NO", patch({ gir: cur?.gir === false ? null : false }), { selected: cur?.gir === false }),
      ),
      h("div", { class: "t-row stepper" },
        btn("-", patch({ putts: Math.max(0, putts - 1) }), { small: true }),
        big(putts),
        btn("+", patch({ putts: putts + 1 }), { small: true }),
      ),
    )),
    box("GPS", gpsPanel(round)),
    box("CLUB", clubs.length === 0
      ? dim("No clubs yet. Add them in the BAG tab.")
      : row(clubs.map((c) => btn(c.name.toUpperCase(), patch({ tee_club_id: cur?.tee_club_id === c.id ? null : c.id }), { selected: cur?.tee_club_id === c.id, suggested: suggested?.id === c.id })))),
    h("div", { class: "t-footer" },
      btn("FINISH ROUND", async () => {
        const scored = holes.filter((x) => x.score != null).length;
        if (!confirm(`FINISH ROUND?\n\nYou've entered scores for ${scored} of ${holeCount} holes. This ends the round and moves it to History.`)) return;
        await db.updateRound(round.id, { completed_at: new Date().toISOString() });
        activeRoundId = null;
        render();
      }, { wide: true }),
    ),
  );
}

// ---------- GPS panel ----------

const ACCURACY_WARNING_METERS = 20;

const gps = {
  key: "",
  token: 0,
  greenPoint: null as GreenPoint | null,
  liveDistance: null as number | null,
  wind: null as WindAdjustment | null,
  windFailed: false,
  pendingStart: null as Coords | null,
  lastShot: null as number | null,
  message: null as string | null,
  confirmation: null as string | null,
  busy: false,
};
let confirmTimer = 0;

function failMessage(f: GpsFailure) {
  return f === "denied"
    ? "LOCATION BLOCKED - ALLOW LOCATION FOR THIS SITE IN SETTINGS"
    : "LOCATION UNAVAILABLE - CHECK PERMISSIONS & GPS";
}
function accuracyWarning(c: Coords) {
  return c.accuracy != null && c.accuracy > ACCURACY_WARNING_METERS ? `GPS ACCURACY LOW (~${Math.round(c.accuracy)}M) - READING MAY BE OFF` : null;
}

/** Resets the panel when the hole changes, and measures to the green if it's marked. */
function ensureGps(round: Round, hole: number) {
  const key = `${round.id}:${hole}`;
  if (gps.key === key) return;
  gps.key = key;
  gps.token++;
  Object.assign(gps, { liveDistance: null, wind: null, windFailed: false, pendingStart: null, lastShot: null, message: null, confirmation: null, busy: false });
  clearTimeout(confirmTimer);
  gps.greenPoint = db.getGreenPoint(round.course_id, hole);
  if (gps.greenPoint) {
    // Measure after this render finishes, showing "..." meanwhile.
    gps.busy = true;
    queueMicrotask(() => void refreshDistance(round));
  }
}

async function refreshDistance(round: Round) {
  const point = gps.greenPoint;
  if (!point) return;
  const token = gps.token;
  gps.busy = true;
  render();
  const c = await getCurrentCoords();
  if (token !== gps.token) return;
  gps.busy = false;
  if (typeof c === "string") {
    gps.message = failMessage(c);
    return render();
  }
  gps.message = accuracyWarning(c);
  const dist = distanceYards(c.latitude, c.longitude, point.latitude, point.longitude);
  gps.liveDistance = dist;
  gps.wind = null;
  render();
  if (db.getRound(round.id)?.wind_adjustment_enabled) {
    const wind = await getCurrentWind(point.latitude, point.longitude);
    if (token !== gps.token) return;
    gps.windFailed = !wind;
    if (!wind) return render();
    gps.wind = applyWindAdjustment(dist, bearingDegrees(c.latitude, c.longitude, point.latitude, point.longitude), wind);
    render();
  }
}

async function markGreen(round: Round) {
  const token = gps.token;
  const hole = holeNumber;
  gps.busy = true;
  gps.message = "ACQUIRING GPS FIX - HOLD STILL...";
  render();
  const c = await getAveragedCoords();
  if (token !== gps.token) return;
  gps.busy = false;
  if (typeof c === "string") {
    gps.message = failMessage(c);
    return render();
  }
  const wasMarked = gps.greenPoint != null;
  await db.saveGreenPoint(round.course_id, hole, c.latitude, c.longitude);
  gps.greenPoint = db.getGreenPoint(round.course_id, hole);
  gps.message = null;
  gps.confirmation = wasMarked ? "GREEN LOCATION UPDATED" : "GREEN MARKED";
  clearTimeout(confirmTimer);
  confirmTimer = window.setTimeout(() => { gps.confirmation = null; render(); }, 2500);
  await refreshDistance(round);
}

async function markShotPoint(round: Round) {
  const token = gps.token;
  const hole = holeNumber;
  gps.busy = true;
  render();
  const c = await getCurrentCoords();
  if (token !== gps.token) return;
  gps.busy = false;
  if (typeof c === "string") {
    gps.message = failMessage(c);
    return render();
  }
  gps.message = accuracyWarning(c);
  if (!gps.pendingStart) {
    gps.pendingStart = c;
    return render();
  }
  const start = gps.pendingStart;
  const dist = distanceYards(start.latitude, start.longitude, c.latitude, c.longitude);
  const clubId = db.getRoundHoles(round.id).find((x) => x.hole_number === hole)?.tee_club_id ?? null;
  await db.recordShot({
    round_id: round.id,
    hole_number: hole,
    club_id: clubId,
    start_latitude: start.latitude,
    start_longitude: start.longitude,
    end_latitude: c.latitude,
    end_longitude: c.longitude,
    distance_yards: dist,
  });
  gps.lastShot = dist;
  gps.pendingStart = null;
  render();
}

function gpsPanel(round: Round): HTMLElement {
  const busy = gps.busy;
  const toggle = (field: "gps_tracking_enabled" | "wind_adjustment_enabled") => async () => {
    await db.updateRound(round.id, { [field]: !round[field] });
    if (field === "wind_adjustment_enabled") {
      gps.wind = null;
      gps.windFailed = false;
      if (round.wind_adjustment_enabled && gps.greenPoint) return refreshDistance(round);
    }
    render();
  };
  return h("div", { class: "t-gps" },
    label(gps.greenPoint ? "TO PIN" : "GREEN NOT MARKED"),
    gps.greenPoint && h("div", { class: "t-dist" },
      h("span", { class: "num" }, gps.liveDistance != null ? Math.round(gps.liveDistance) : busy ? "..." : "--"),
      h("span", { class: "t-dim" }, " YDS")),
    !gps.wind && gps.windFailed && round.wind_adjustment_enabled && dim("WIND: UNAVAILABLE (NO NEARBY REPORT)"),
    gps.wind && dim(`WIND: ${gps.wind.label}${gps.wind.label !== "CALM" ? ` (PLAYS ${Math.round(gps.wind.effectiveDistance)})` : ""}`),
    row(gps.greenPoint
      ? [
          btn("REFRESH", () => refreshDistance(round), { disabled: busy }),
          btn("RE-MARK GREEN", () => {
            if (confirm("RE-MARK GREEN?\n\nThis overwrites the saved green location for this hole with your current position.")) return markGreen(round);
          }, { disabled: busy }),
        ]
      : btn("MARK GREEN", () => markGreen(round), { disabled: busy })),
    row(
      btn(round.gps_tracking_enabled ? "SHOT TRACKING ON" : "SHOT TRACKING OFF", toggle("gps_tracking_enabled"), { small: true, selected: round.gps_tracking_enabled }),
      btn(round.wind_adjustment_enabled ? "WIND ADJUST ON" : "WIND ADJUST OFF", toggle("wind_adjustment_enabled"), { small: true, selected: round.wind_adjustment_enabled }),
    ),
    round.gps_tracking_enabled && row(btn(gps.pendingStart ? "MARK LANDING" : "MARK SHOT START", () => markShotPoint(round), { disabled: busy })),
    gps.lastShot != null && dim(`LAST SHOT: ${Math.round(gps.lastShot)} YDS`),
    gps.confirmation && h("div", { class: "t-confirm" }, `>> ${gps.confirmation} <<`),
    gps.message && h("div", { class: "t-msg" }, gps.message),
  );
}

// ---------- History ----------

function gameToggle(): HTMLElement {
  const set = (g: GameType) => () => { gameFilter = g; render(); };
  return h("div", { class: "t-row left" },
    btn("OWN BALL", set("own_ball"), { small: true, selected: gameFilter === "own_ball" }),
    btn("SCRAMBLE", set("scramble"), { small: true, selected: gameFilter === "scramble" }),
  );
}

function viewHistory(): HTMLElement {
  const rounds = db.listCompletedRounds(gameFilter);
  return h("div", { class: "t-page" },
    h("h2", { class: "t-head" }, "HISTORY"),
    gameToggle(),
    box(null,
      rounds.length === 0
        ? dim(`No completed ${gameFilter === "scramble" ? "scramble" : "own ball"} rounds yet.`)
        : rounds.map((r) => {
            const s = db.statsFor(db.getRoundHoles(r.id));
            return h("button", { class: "t-list-row", onclick: () => { historyRoundId = r.id; render(); } },
              h("div", null, h("div", null, r.course_name.toUpperCase()), dim(r.played_on)),
              h("div", { class: "t-right" }, s.strokes ? `${s.strokes} (${toPar(s.strokes - s.par)})` : "--"));
          }),
    ),
  );
}

const FAIRWAY_LABEL: Record<FairwayHit, string> = { miss_left: "L", hit: "HIT", miss_right: "R" };

function viewRoundDetail(id: number): HTMLElement {
  const r = db.getRound(id);
  if (!r) {
    historyRoundId = null;
    return viewHistory();
  }
  const holes = db.getRoundHoles(id);
  const s = db.statsFor(holes);
  const clubs = new Map(db.listClubs().map((c) => [c.id, c.name.toUpperCase()]));
  const back = () => { historyRoundId = null; render(); };
  const cell = (c: Child, cls = "") => h("td", { class: cls }, c);

  return h("div", { class: "t-page" },
    btn("< HISTORY", back, { small: true }),
    h("h2", { class: "t-head" }, db.getCourse(r.course_id)?.name.toUpperCase() ?? "ROUND"),
    dim(`${db.getTee(r.tee_id)?.name.toUpperCase() ?? ""} TEES - ${r.played_on}${r.game_type === "scramble" ? " - SCRAMBLE" : ""}`),
    box("SUMMARY", h("div", { class: "t-summary" },
      h("div", null, big(`${s.strokes} (${toPar(s.strokes - s.par)})`), dim("SCORE")),
      h("div", null, big(s.putts), dim("PUTTS")),
      h("div", null, big(pct(s.fairwayHits, s.fairwayTracked)), dim("FWY")),
      h("div", null, big(pct(s.girHits, s.girTracked)), dim("GIR")),
    )),
    h("table", { class: "t-table" },
      h("thead", null, h("tr", null, ["H", "PAR", "SC", "PT", "FWY", "GIR", "CLUB"].map((x) => h("th", null, x)))),
      h("tbody", null, holes.map((x) => h("tr", null,
        cell(x.hole_number), cell(x.par), cell(x.score ?? "--"), cell(x.putts ?? "--"),
        cell(x.fairway_hit ? FAIRWAY_LABEL[x.fairway_hit] : "--"),
        cell(x.gir == null ? "--" : x.gir ? "Y" : "N"),
        cell(x.tee_club_id != null ? clubs.get(x.tee_club_id) ?? "--" : "--", "club"),
      ))),
    ),
    h("div", { class: "t-stack" },
      btn("RESUME ROUND", async () => {
        const inProgress = db.getInProgressRound();
        if (inProgress && inProgress.id !== id) return alert("Finish or delete your current in-progress round on the PLAY tab before resuming this one.");
        if (!confirm("Resume this round?\n\nThis moves it back to in-progress on the PLAY tab so you can keep entering scores.")) return;
        await db.updateRound(id, { completed_at: null });
        historyRoundId = null;
        tab = "play";
        render();
      }, { wide: true }),
      btn("DELETE ROUND", async () => {
        if (!confirm("Delete this round?\n\nThis permanently deletes the round and its scorecard. It can't be undone unless you have a backup.")) return;
        await db.deleteRound(id);
        back();
      }, { wide: true, danger: true }),
    ),
  );
}

// ---------- Trends ----------

function viewTrends(): HTMLElement {
  const t = db.trendsSummary(gameFilter);
  const recent = db.listCompletedRounds(gameFilter).slice(0, 5);
  const n = t.roundCount;
  return h("div", { class: "t-page" },
    h("h2", { class: "t-head" }, "TRENDS"),
    gameToggle(),
    n === 0
      ? dim(`No completed ${gameFilter === "scramble" ? "scramble" : "own ball"} rounds yet.`)
      : [
          dim(`OVER ${n} ROUND${n === 1 ? "" : "S"}`),
          h("div", { class: "t-grid" },
            box("AVG SCORE", big((t.strokes / n).toFixed(1)), dim(`${toPar((t.strokes - t.par) / n)} TO PAR`)),
            box("AVG PUTTS", big((t.putts / n).toFixed(1)), dim("PER ROUND")),
            box("FAIRWAYS", big(pct(t.fairwayHits, t.fairwayTracked)), dim("HIT")),
            box("GIR", big(pct(t.girHits, t.girTracked)), dim("GREENS")),
          ),
          gameFilter === "own_ball" && handicapBox(),
          box("RECENT ROUNDS", recent.map((r) => h("div", { class: "t-list-row static" }, h("span", null, r.course_name.toUpperCase()), dim(r.played_on)))),
        ],
  );
}

function handicapBox(): HTMLElement {
  const hc = computeHandicap(db.getData());
  const n = hc.differentials.length;
  return box("HANDICAP INDEX (ESTIMATE)",
    hc.index != null
      ? [big(hc.index.toFixed(1)), dim(`FROM ${n} ROUND${n === 1 ? "" : "S"} - LOWEST ${hc.usedIds.size} AVERAGED`)]
      : dim(`NEEDS 3 FINISHED 18-HOLE ROUNDS ON TEES WITH A COURSE RATING AND SLOPE. HAVE ${n}.`),
    hc.missingRating > 0 && dim(`${hc.missingRating} ROUND${hc.missingRating === 1 ? "" : "S"} LEFT OUT: ADD THE TEE'S RATING AND SLOPE IN COURSES.`),
    n > 0 && h("table", { class: "t-table" },
      h("thead", null, h("tr", null, ["DATE", "COURSE", "ADJ", "DIFF"].map((x) => h("th", null, x)))),
      h("tbody", null, hc.differentials.map((d) => h("tr", { class: hc.usedIds.has(d.roundId) ? "t-used" : "" },
        h("td", null, d.playedOn.slice(5)), h("td", { class: "club" }, d.courseName.toUpperCase()),
        h("td", null, d.adjustedGross), h("td", null, (hc.usedIds.has(d.roundId) ? "*" : "") + d.differential.toFixed(1)))))),
    dim("UNOFFICIAL. WORLD HANDICAP SYSTEM MATH: HOLES CAPPED AT NET DOUBLE BOGEY, NO PLAYING-CONDITIONS ADJUSTMENT. * = COUNTED."),
  );
}

// ---------- Courses ----------

interface CourseForm {
  id: number | null;
  name: string;
  teesText: string;
  holeCountText: string;
  holes: { par: string; si: string; yardages: Record<string, string> }[];
  teeInfo: Record<string, { rating: string; slope: string }>;
  /** Greens found on the map, saved with the course. */
  greens: { hole_number: number; latitude: number; longitude: number }[] | null;
}
let courseForm: CourseForm | null = null;
/** Map lookup and paste state for the open course form. */
const fill = { busy: false, status: "", courses: null as OsmCourse[] | null, pasteOpen: false, pasteText: "", center: null as { latitude: number; longitude: number } | null };

const blankHoles = (n: number) => Array.from({ length: n }, () => ({ par: "4", si: "", yardages: {} as Record<string, string> }));

function openCourseForm(id: number | null) {
  Object.assign(fill, { busy: false, status: "", courses: null, pasteOpen: false, pasteText: "", center: null });
  if (id == null) {
    courseForm = { id: null, name: "", teesText: "White", holeCountText: "18", holes: blankHoles(18), teeInfo: {}, greens: null };
  } else {
    const course = db.getCourse(id);
    const tees = db.getCourseTees(id);
    const holes = db.getCourseHoles(id);
    const ys = tees.map((t) => db.getTeeYardages(t.id));
    courseForm = {
      id,
      name: course?.name ?? "",
      teesText: tees.map((t) => t.name).join(", "),
      holeCountText: String(holes.length || 18),
      holes: holes.length
        ? holes.map((hh) => {
            const yardages: Record<string, string> = {};
            tees.forEach((t, i) => {
              const y = ys[i].find((yy) => yy.hole_number === hh.hole_number);
              if (y) yardages[t.name] = String(y.yardage);
            });
            return { par: String(hh.par), si: hh.stroke_index != null ? String(hh.stroke_index) : "", yardages };
          })
        : blankHoles(18),
      teeInfo: Object.fromEntries(tees.map((t) => [t.name, { rating: t.rating != null ? String(t.rating) : "", slope: t.slope != null ? String(t.slope) : "" }])),
      greens: null,
    };
  }
  render();
}

function viewCourses(): HTMLElement {
  const courses = db.listCourses();
  return h("div", { class: "t-page" },
    h("div", { class: "t-hole-head" }, h("h2", { class: "t-head" }, "COURSES"), btn("+ ADD", () => openCourseForm(null), { small: true })),
    box(null,
      courses.length === 0
        ? dim("No courses yet. Tap + ADD to create one.")
        : courses.map((c) => h("button", { class: "t-list-row", onclick: () => openCourseForm(c.id) },
            h("span", null, c.name.toUpperCase()),
            dim(`${db.getCourseHoles(c.id).length} HOLES`))),
    ),
  );
}

function viewCourseForm(): HTMLElement {
  const f = courseForm!;
  const teeNames = f.teesText.split(",").map((t) => t.trim()).filter(Boolean);
  const input = (props: Record<string, unknown>) => h("input", { class: "t-input", ...props });

  return h("div", { class: "t-page" },
    btn("< COURSES", () => { courseForm = null; render(); }, { small: true }),
    h("h2", { class: "t-head" }, f.id != null ? "EDIT COURSE" : "ADD COURSE"),
    fillTools(f),
    label("COURSE NAME"),
    input({ value: f.name, autocapitalize: "characters", oninput: (e: Event) => (f.name = (e.target as HTMLInputElement).value) }),
    label("TEES (COMMA SEPARATED)"),
    input({ value: f.teesText, autocapitalize: "characters", oninput: (e: Event) => (f.teesText = (e.target as HTMLInputElement).value), onchange: () => render() }),
    teeNames.length > 0 && h("table", { class: "t-table t-form-table" },
      h("thead", null, h("tr", null, h("th", null, "TEE"), h("th", null, "RATING"), h("th", null, "SLOPE"))),
      h("tbody", null, teeNames.map((t) => {
        const info = (f.teeInfo[t] ??= { rating: "", slope: "" });
        return h("tr", null,
          h("td", null, t.toUpperCase()),
          h("td", null, input({ class: "t-input cell wide", value: info.rating, inputmode: "decimal", placeholder: "72.1", oninput: (e: Event) => (info.rating = (e.target as HTMLInputElement).value) })),
          h("td", null, input({ class: "t-input cell wide", value: info.slope, inputmode: "numeric", placeholder: "128", oninput: (e: Event) => (info.slope = (e.target as HTMLInputElement).value) })));
      }))),
    dim("Rating and slope are on the scorecard or the course's website. Only needed for the handicap estimate."),
    label("NUMBER OF HOLES"),
    input({
      value: f.holeCountText, inputmode: "numeric",
      oninput: (e: Event) => (f.holeCountText = (e.target as HTMLInputElement).value),
      onchange: () => {
        const n = parseInt(f.holeCountText, 10);
        if (Number.isFinite(n) && n > 0 && n <= 36) {
          f.holes = n < f.holes.length ? f.holes.slice(0, n) : [...f.holes, ...blankHoles(n - f.holes.length)];
        }
        render();
      },
    }),
    h("table", { class: "t-table t-form-table" },
      h("thead", null, h("tr", null, h("th", null, "HOLE"), h("th", null, "PAR"), h("th", null, "HCP"), teeNames.map((t) => h("th", null, t.slice(0, 4).toUpperCase())))),
      h("tbody", null, f.holes.map((hole, i) => h("tr", null,
        h("td", null, i + 1),
        h("td", null, input({ class: "t-input cell", value: hole.par, inputmode: "numeric", oninput: (e: Event) => (hole.par = (e.target as HTMLInputElement).value) })),
        h("td", null, input({ class: "t-input cell", value: hole.si, inputmode: "numeric", oninput: (e: Event) => (hole.si = (e.target as HTMLInputElement).value) })),
        teeNames.map((t) => h("td", null, input({ class: "t-input cell wide", value: hole.yardages[t] ?? "", inputmode: "numeric", oninput: (e: Event) => (hole.yardages[t] = (e.target as HTMLInputElement).value) }))),
      ))),
    ),
    h("div", { class: "t-stack" },
      btn(f.id != null ? "UPDATE COURSE" : "SAVE COURSE", async () => {
        const name = f.name.trim();
        if (!name) return alert("Enter a course name.");
        if (teeNames.length === 0) return alert("Enter at least one tee.");
        try {
          const numOrNull = (v: string | undefined, parse: (x: string) => number) => {
            const n = parse(v ?? "");
            return Number.isFinite(n) && n > 0 ? n : null;
          };
          const cid = await db.saveCourse(f.id, {
            name,
            holes: f.holes.map((x, i) => ({ hole_number: i + 1, par: parseInt(x.par, 10) || 0, stroke_index: numOrNull(x.si, (v) => parseInt(v, 10)) })),
            tees: teeNames.map((t) => ({
              name: t,
              rating: numOrNull(f.teeInfo[t]?.rating, parseFloat),
              slope: numOrNull(f.teeInfo[t]?.slope, (v) => parseInt(v, 10)),
              yardages: f.holes.map((x, i) => ({ hole_number: i + 1, yardage: parseInt(x.yardages[t], 10) || 0 })),
            })),
          });
          if (f.greens?.length) {
            const added = await db.saveGreenPoints(cid, f.greens.filter((g) => g.hole_number <= f.holes.length), false);
            if (added < f.greens.length) alert(`Saved ${added} greens from the map. Greens you had already marked were kept.`);
          }
          courseForm = null;
          render();
        } catch (err) {
          alert(`Save failed: ${err instanceof Error ? err.message : err}`);
        }
      }, { wide: true }),
      f.id != null && btn("DELETE COURSE", async () => {
        const id = f.id!;
        if (db.courseHasRounds(id)) return alert("This course has rounds recorded against it and can't be deleted.");
        if (!confirm("Delete this course?\n\nThis permanently deletes the course, its tees, yardages and marked greens.")) return;
        await db.deleteCourse(id);
        courseForm = null;
        render();
      }, { wide: true, danger: true }),
    ),
  );
}

// ---------- Course fill: map lookup and scorecard paste ----------

function fillTools(f: CourseForm): HTMLElement {
  const setStatus = (msg: string) => { fill.status = msg; render(); };

  const findOnMap = async () => {
    fill.busy = true;
    fill.courses = null;
    setStatus("GETTING YOUR LOCATION...");
    const c = await getCurrentCoords();
    if (typeof c === "string") {
      fill.busy = false;
      return setStatus(failMessage(c));
    }
    setStatus("SEARCHING OPENSTREETMAP...");
    try {
      fill.courses = await findCoursesNear(c.latitude, c.longitude);
      fill.status = fill.courses.length ? "PICK YOUR COURSE" : "NO GOLF COURSES MAPPED WITHIN 25 KM";
    } catch (err) {
      fill.status = (err instanceof Error ? err.message : String(err)).toUpperCase();
    }
    fill.busy = false;
    render();
  };

  const pickCourse = async (oc: OsmCourse) => {
    fill.busy = true;
    setStatus(`LOADING ${oc.name.toUpperCase()}...`);
    try {
      const holes = await loadCourseHoles(oc.areaId);
      fill.courses = null;
      fill.center = { latitude: oc.lat, longitude: oc.lon };
      if (!f.name.trim() && oc.name !== "(unnamed course)") f.name = oc.name;
      if (holes.length === 0) {
        fill.status = "THIS COURSE'S HOLES AREN'T MAPPED. ENTER PARS BY HAND OR PASTE THE SCORECARD.";
      } else {
        const count = Math.max(...holes.map((x) => x.hole_number));
        const n = count <= 9 ? 9 : 18;
        if (f.holes.length !== n) {
          f.holes = n < f.holes.length ? f.holes.slice(0, n) : [...f.holes, ...blankHoles(n - f.holes.length)];
          f.holeCountText = String(n);
        }
        let pars = 0, sis = 0;
        for (const x of holes) {
          const row = f.holes[x.hole_number - 1];
          if (!row) continue;
          if (x.par != null) { row.par = String(x.par); pars++; }
          if (x.stroke_index != null) { row.si = String(x.stroke_index); sis++; }
        }
        f.greens = holes.filter((x) => x.green).map((x) => ({ hole_number: x.hole_number, ...x.green! }));
        fill.status = `FROM THE MAP: ${f.greens.length} GREENS, ${pars} PARS${sis ? `, ${sis} HANDICAPS` : ""}. CHECK THE PARS, ADD YARDAGES, THEN SAVE. GREENS ARE SAVED WITH THE COURSE.`;
      }
    } catch (err) {
      fill.status = (err instanceof Error ? err.message : String(err)).toUpperCase();
    }
    fill.busy = false;
    render();
  };

  const applyPaste = () => {
    try {
      const card = parseScorecard(fill.pasteText);
      const n = card.par.length;
      f.holes = Array.from({ length: n }, (_, i) => ({
        par: String(card.par[i]),
        si: card.strokeIndex ? String(card.strokeIndex[i]) : f.holes[i]?.si ?? "",
        yardages: { ...(f.holes[i]?.yardages ?? {}) },
      }));
      f.holeCountText = String(n);
      if (card.tees.length) {
        f.teesText = card.tees.map((t) => t.name).join(", ");
        for (const t of card.tees) {
          t.yardages.forEach((y, i) => { if (f.holes[i]) f.holes[i].yardages[t.name] = String(y); });
          f.teeInfo[t.name] = {
            rating: t.rating != null ? String(t.rating) : f.teeInfo[t.name]?.rating ?? "",
            slope: t.slope != null ? String(t.slope) : f.teeInfo[t.name]?.slope ?? "",
          };
        }
      }
      fill.pasteOpen = false;
      fill.pasteText = "";
      fill.status = `FROM THE SCORECARD: ${n} PARS${card.strokeIndex ? ", HANDICAPS" : ""}${card.tees.length ? `, TEES ${card.tees.map((t) => t.name.toUpperCase()).join(", ")}` : ", NO YARDAGE ROWS"}. CHECK EVERYTHING, THEN SAVE.`;
    } catch (err) {
      fill.status = (err instanceof Error ? err.message : String(err)).toUpperCase();
    }
    render();
  };

  return box("FILL IN AUTOMATICALLY",
    row(
      btn("FIND ON MAP", findOnMap, { small: true, disabled: fill.busy }),
      btn(fill.pasteOpen ? "CLOSE PASTE" : "PASTE SCORECARD", () => { fill.pasteOpen = !fill.pasteOpen; render(); }, { small: true, disabled: fill.busy }),
    ),
    row(btn("MAP GREENS (AERIAL PHOTO)", () => void openMapGreens(f), { small: true, disabled: fill.busy })),
    fill.courses && fill.courses.length > 0 && h("div", null, fill.courses.slice(0, 12).map((oc) =>
      h("button", { class: "t-list-row", disabled: fill.busy, onclick: () => void pickCourse(oc) },
        h("span", null, oc.name.toUpperCase()), dim(`${oc.miles.toFixed(1)} MI`)))),
    fill.pasteOpen && h("div", null,
      dim("In Photos, open a picture of the scorecard, press and hold on the text, Select All, Copy, then paste here."),
      h("textarea", { class: "t-input t-paste", rows: 8, placeholder: "HOLE 1 2 3 ...\nBLUE 385 412 ...\nPAR 4 4 3 ...\nHCP 7 15 3 ...", value: fill.pasteText, oninput: (e: Event) => (fill.pasteText = (e.target as HTMLTextAreaElement).value) }),
      row(btn("READ SCORECARD", applyPaste, { small: true })),
    ),
    fill.status && h("div", { class: /^(FROM|PICK)/.test(fill.status) ? "t-confirm" : "t-msg" }, fill.status),
    !fill.status && dim("FIND ON MAP uses OpenStreetMap: pars and greens where volunteers have mapped the course. PASTE SCORECARD reads text copied from a photo."),
  );
}

/** Mark greens on an aerial photo. Saved courses store each green right away; a new course keeps them until SAVE. */
async function openMapGreens(f: CourseForm) {
  const { openGreenMap } = await import("./greenmap");
  const holes = f.holes.length;
  const saved = f.id != null
    ? Array.from({ length: holes }, (_, i) => db.getGreenPoint(f.id!, i + 1)).filter((g): g is GreenPoint => g != null)
    : [];
  const pending = f.greens ?? [];
  const greens = [...saved.map((g) => ({ hole_number: g.hole_number, latitude: g.latitude, longitude: g.longitude })),
    ...pending.filter((p) => !saved.some((g) => g.hole_number === p.hole_number))];
  openGreenMap(root, {
    title: f.name.trim() || "New course",
    holes,
    greens,
    center: fill.center,
    onSet: async (g) => {
      if (f.id != null) {
        await db.saveGreenPoint(f.id, g.hole_number, g.latitude, g.longitude);
      } else {
        f.greens = [...(f.greens ?? []).filter((x) => x.hole_number !== g.hole_number), g];
      }
    },
    onClose: () => {
      if (f.id == null && f.greens?.length) fill.status = `FROM THE MAP: ${f.greens.length} GREEN${f.greens.length === 1 ? "" : "S"} MARKED. ${f.greens.length === 1 ? "IT'S" : "THEY'RE"} SAVED WITH THE COURSE.`;
      render();
    },
  });
}

// ---------- Bag ----------

const bagForm = { editingId: null as number | null, name: "", distance: "" };

function viewBag(): HTMLElement {
  const clubs = db.listClubs();
  const self = db.isSelfCorrectionEnabled();
  const reset = () => Object.assign(bagForm, { editingId: null, name: "", distance: "" });
  const setSelf = (v: boolean) => async () => { await db.setSelfCorrectionEnabled(v); render(); };

  return h("div", { class: "t-page" },
    h("h2", { class: "t-head" }, "BAG"),
    box("AUTO-UPDATE DISTANCES FROM SHOTS", row(btn("ON", setSelf(true), { selected: self }), btn("OFF", setSelf(false), { selected: !self }))),
    box(null,
      clubs.length === 0
        ? dim("No clubs yet. Add one below.")
        : clubs.map((c) => h("div", { class: `t-list-row${bagForm.editingId === c.id ? " editing" : ""}` },
            h("button", { class: "t-link", onclick: () => { Object.assign(bagForm, { editingId: c.id, name: c.name, distance: c.avg_distance != null ? String(c.avg_distance) : "" }); render(); } },
              c.name.toUpperCase()),
            dim(c.avg_distance != null ? `${c.avg_distance} YDS` : "-- YDS"),
            btn("X", async () => {
              if (!confirm(`Delete ${c.name.toUpperCase()} from your bag?`)) return;
              if (bagForm.editingId === c.id) reset();
              await db.deleteClub(c.id);
              render();
            }, { small: true }),
          )),
    ),
    box(bagForm.editingId != null ? "EDIT CLUB" : "ADD CLUB",
      h("input", { class: "t-input", placeholder: "CLUB NAME (E.G. 7 IRON)", value: bagForm.name, autocapitalize: "characters", oninput: (e: Event) => (bagForm.name = (e.target as HTMLInputElement).value) }),
      h("input", { class: "t-input", placeholder: "AVG DISTANCE (YDS)", value: bagForm.distance, inputmode: "numeric", oninput: (e: Event) => (bagForm.distance = (e.target as HTMLInputElement).value) }),
      h("div", { class: "t-row left" },
        btn(bagForm.editingId != null ? "SAVE" : "ADD", async () => {
          const name = bagForm.name.trim();
          if (!name) return;
          const n = parseInt(bagForm.distance, 10);
          const dist = Number.isFinite(n) ? n : null;
          if (bagForm.editingId != null) await db.updateClub(bagForm.editingId, name, dist);
          else await db.createClub(name, dist);
          reset();
          render();
        }),
        bagForm.editingId != null && btn("CANCEL", () => { reset(); render(); }),
      ),
    ),
  );
}

// ---------- Backup ----------

let dataStatus = "";

async function doExportBackup() {
  try {
    const r = await exportBackup();
    dataStatus = r === "cancelled" ? "BACKUP CANCELLED - NOTHING SAVED" : "BACKUP CREATED - KEEP THE FILE SOMEWHERE SAFE";
  } catch (err) {
    dataStatus = `BACKUP FAILED: ${err instanceof Error ? err.message : err}`;
  }
  render();
}

function viewData(): HTMLElement {
  const d = db.getData();
  const completed = d.rounds.filter((r) => r.completed_at).length;
  const last = d.settings.lastBackupAt;
  const fileInput = h("input", {
    type: "file",
    accept: ".json,application/json",
    hidden: true,
    onchange: async (e: Event) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const p = await readBackup(file);
        const when = p.exportedAt ? ` made ${new Date(p.exportedAt).toLocaleDateString()}` : "";
        const msg =
          `Restore this backup${when}?\n\nIt has ${p.rounds} rounds, ${p.courses} courses and ${p.clubs} clubs.\n\n` +
          `Everything on this phone now (${completed} rounds, ${d.courses.length} courses) will be REPLACED. ` +
          `Export a backup first if you might want it.`;
        if (!confirm(msg)) return;
        await restoreBackup(p);
        activeRoundId = null;
        gps.key = "";
        dataStatus = "BACKUP RESTORED";
      } catch (err) {
        dataStatus = err instanceof Error ? err.message.toUpperCase() : "RESTORE FAILED";
      }
      render();
    },
  });

  return h("div", { class: "t-page" },
    h("h2", { class: "t-head" }, "BACKUP"),
    dim("Your rounds live only on this phone, in this browser. Clearing Brave's website data, or deleting the app from your home screen, erases them. Export a backup after each round and save it to Files or iCloud Drive."),
    box("FULL BACKUP",
      dim(last ? `LAST BACKUP: ${new Date(last).toLocaleString()}` : "NEVER BACKED UP"),
      db.backupIsStale() && h("div", { class: "t-msg" }, "CHANGES SINCE LAST BACKUP"),
      row(btn("EXPORT BACKUP", doExportBackup)),
      dim("Saves everything: rounds, courses, marked greens, clubs, shots. Restore it below on any phone."),
    ),
    box("SPREADSHEET",
      row(btn("EXPORT ROUNDS (CSV)", async () => { await exportCsv(); })),
      dim("One row per hole for every finished round. Opens in Numbers, Excel or Google Sheets. Can't be restored, so use FULL BACKUP for that."),
    ),
    box("RESTORE",
      row(btn("RESTORE FROM BACKUP", () => fileInput.click())),
      dim("Pick a backup file. It replaces what's on this phone, after asking."),
      fileInput,
    ),
    box("ON THIS PHONE",
      dim(`${completed} FINISHED ROUND${completed === 1 ? "" : "S"} - ${d.courses.length} COURSES - ${d.greens.length} GREENS MARKED - ${d.clubs.length} CLUBS - ${d.shots.length} SHOTS`),
    ),
    dataStatus && h("div", { class: "t-confirm" }, dataStatus),
  );
}

// ---------- Open / close ----------

const MODE_KEY = "swingcheck.mode";

export async function openGolf(onClose: () => void) {
  if (!root) {
    root = h("section", { id: "golf", class: "screen", hidden: true });
    const header = h("header", { class: "t-top" },
      h("span", { class: "t-brand main" }, "GREENSCREEN GOLF"),
      h("button", { class: "t-btn small", onclick: () => { closeGolf(); onClose(); } }, "SWING CAMERA >"));
    main = h("main", { class: "t-main" });
    nav = h("nav", { class: "t-nav" });
    root.append(header, main, nav);
    document.body.append(root);
  }
  if (!loaded) {
    await db.load();
    loaded = true;
  }
  localStorage.setItem(MODE_KEY, "golf");
  root.hidden = false;
  if (db.getInProgressRound()) tab = "play";
  render();
}

function closeGolf() {
  localStorage.setItem(MODE_KEY, "swing");
  root.hidden = true;
  wakeWanted = false;
  void wakeLock.disable();
}

/** Golf is the home screen: it opens first unless the swing camera was in use last. */
export function lastModeWasGolf() {
  return localStorage.getItem(MODE_KEY) !== "swing";
}
