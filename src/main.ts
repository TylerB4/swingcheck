import "./style.css";
import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import { FpsMeter, startCamera, stopCamera, WakeLock } from "./camera";
import { createPoseLandmarker, type Landmarks, type PoseModel } from "./pose";
import { FrameGrabber, RingBuffer } from "./buffer";
import { SwingDetector, tempo, type DetectorState, type SwingEvents } from "./detect";
import { deleteSwing, loadSwing, requestPersistence, saveSwing, type SwingMeta } from "./storage";
import { analyzePlane, PATH_SPOKEN, VERDICT_SPOKEN, type Club, type Handed, type Pt, type SwingSetup, type View } from "./analysis/plane";
import { analyzeBody, FLAG_LABEL, type BodyFlag, type BodyResult } from "./analysis/body";
import { drawSetupLine, drawSkeleton } from "./ui/overlay";
import { Replay } from "./ui/replay";
import { renderHistory } from "./ui/history";
import { restoreSettings, watchSettings } from "./ui/settings";
import { lastModeWasGolf, openGolf } from "./golf/app";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const screens = { start: $("start"), live: $("live"), replay: $("replay"), history: $("history") };
const video = $<HTMLVideoElement>("video");
const liveCanvas = $<HTMLCanvasElement>("liveCanvas");
const liveCtx = liveCanvas.getContext("2d")!;
const startBtn = $<HTMLButtonElement>("startBtn");
const startStatus = $<HTMLParagraphElement>("startStatus");
const modelSelect = $<HTMLSelectElement>("model");
const autoAdvanceSelect = $<HTMLSelectElement>("autoAdvance");
const fpsEl = $<HTMLSpanElement>("fps");
const armStateEl = $<HTMLDivElement>("armState");
const banner = $<HTMLDivElement>("advanceBanner");
const doneBtn = $<HTMLButtonElement>("doneBtn");
const ballBtn = $<HTMLButtonElement>("ballBtn");
const voiceToggle = $<HTMLInputElement>("voice");

const wakeLock = new WakeLock();
const fpsMeter = new FpsMeter();
const buffer = new RingBuffer(6000);
const grabber = new FrameGrabber();
const detector = new SwingDetector();
const replay = new Replay();

let stream: MediaStream | null = null;
let landmarker: PoseLandmarker | null = null;
let loadedModel: PoseModel | null = null;
let delegate = "";
let running = false;
let lastVideoTime = -1;
let lastTs = 0;
let audio: AudioContext | null = null;
/** Ball position for this session (normalized image coords), tapped once on the live view. */
let ball: Pt | null = null;
/** Every analyzed swing this session, for the summary shown after End. */
const sessionResults: { plane: ReturnType<typeof analyzePlane>; body: BodyResult | null; tempo: number | null }[] = [];

/** This session's path results, for the live tally. */
const tally = { inToOut: 0, total: 0 };
const tallyEl = $<HTMLSpanElement>("tally");

function renderTally() {
  tallyEl.textContent = tally.total ? `In-to-out ${tally.inToOut}/${tally.total}` : "";
}

function currentSetup(): SwingSetup {
  return {
    view: $<HTMLSelectElement>("view").value as View,
    club: $<HTMLSelectElement>("club").value as Club,
    handed: $<HTMLSelectElement>("handed").value as Handed,
    ball,
  };
}

const needsBall = () => currentSetup().view === "dtl" && !ball;

/** What the replay screen is showing: a fresh capture, or a swing opened from history. */
let replayMode: "result" | "saved" = "result";
let replaySwingId: Promise<string | null> = Promise.resolve(null);
let advanceTimer = 0;

function show(name: keyof typeof screens) {
  for (const [key, el] of Object.entries(screens)) el.hidden = key !== name;
}

function setStatus(msg: string, error = false) {
  startStatus.textContent = msg;
  startStatus.classList.toggle("error", error);
}

// ---------- Session ----------

async function startSession() {
  startBtn.disabled = true;
  try {
    // Camera and audio first: iOS only allows both from the tap itself.
    setStatus("Starting camera…");
    audio ??= new AudioContext();
    void audio.resume();
    primeSpeech();
    stream = await startCamera(video);

    const model = modelSelect.value as PoseModel;
    if (!landmarker || loadedModel !== model) {
      setStatus("Loading pose model…");
      landmarker?.close();
      ({ landmarker, delegate } = await createPoseLandmarker(model));
      loadedModel = model;
    }

    liveCanvas.width = video.videoWidth;
    liveCanvas.height = video.videoHeight;
    detector.setAspect(video.videoWidth / video.videoHeight);
    requestPersistence();
    ball = null; // the phone may have moved since the last session
    tally.inToOut = tally.total = 0;
    sessionResults.length = 0;
    $("sessionSummary").hidden = true;
    renderTally();
    ballBtn.hidden = currentSetup().view !== "dtl";
    await wakeLock.enable();
    setStatus("");
    show("live");
    resumeLive();
  } catch (err) {
    console.error(err);
    stopCamera(stream);
    stream = null;
    setStatus(describeError(err), true);
  } finally {
    startBtn.disabled = false;
  }
}

function describeError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") return "Camera permission denied. Allow camera access in your browser settings, then try again.";
    if (err.name === "NotFoundError") return "No camera found.";
    if (err.name === "NotReadableError") return "Camera is in use by another app.";
  }
  return err instanceof Error ? err.message : String(err);
}

/** Session recap on the start screen: counts plus the most common body issues. */
function renderSummary() {
  const el = $("sessionSummary");
  const n = sessionResults.length;
  if (!n) {
    el.hidden = true;
    return;
  }
  const count = (pred: (r: (typeof sessionResults)[number]) => boolean) => sessionResults.filter(pred).length;
  const tempos = sessionResults.map((r) => r.tempo).filter((t): t is number => t !== null);
  const flagCounts = new Map<BodyFlag, number>();
  for (const r of sessionResults) for (const f of r.body?.flags ?? []) flagCounts.set(f, (flagCounts.get(f) ?? 0) + 1);
  const top = [...flagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);

  const rows: [string, string][] = [["Swings", String(n)]];
  const withPath = count((r) => !!r.plane?.path);
  if (withPath) {
    rows.push(["In-to-out", `${count((r) => r.plane?.path === "inToOut")} / ${withPath}`]);
    rows.push(["Out-to-in", `${count((r) => r.plane?.path === "outToIn")} / ${withPath}`]);
    rows.push(["On plane", `${count((r) => r.plane?.verdict === "on")} / ${withPath}`]);
  }
  if (tempos.length) rows.push(["Avg tempo", `${(tempos.reduce((a, b) => a + b, 0) / tempos.length).toFixed(1)} : 1`]);
  for (const [flag, c] of top) rows.push([FLAG_LABEL[flag], `${c} / ${n}`]);

  const title = document.createElement("h2");
  title.textContent = "Last session";
  const dl = document.createElement("dl");
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    dl.append(dt, dd);
  }
  el.replaceChildren(title, dl);
  el.hidden = false;
}

async function endSession() {
  running = false;
  renderSummary();
  clearAdvance();
  buffer.clear();
  replay.close();
  stopCamera(stream);
  stream = null;
  await wakeLock.disable();
  show("start");
}

// ---------- Live loop ----------

function resumeLive() {
  running = true;
  lastVideoTime = -1;
  detector.reset();
  renderArmState(detector.state);
  scheduleFrame();
}

function scheduleFrame() {
  if (!running) return;
  if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback(onFrame);
  else requestAnimationFrame(onFrame);
}

function onFrame() {
  if (!running || !landmarker) return;
  // rAF fallback can fire without a new camera frame; skip duplicates.
  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    // MediaPipe requires strictly increasing timestamps.
    const now = Math.max(performance.now(), lastTs + 1);
    lastTs = now;

    let landmarks: Landmarks | null = null;
    try {
      landmarks = landmarker.detectForVideo(video, now).landmarks[0] ?? null;
    } catch (err) {
      console.warn("Pose detection failed for frame", err);
    }

    const { width: w, height: h } = liveCanvas;
    liveCtx.drawImage(video, 0, 0, w, h);
    if (landmarks) drawSkeleton(liveCtx, landmarks, w, h);
    if (ball) drawSetupLine(liveCtx, ball, detector.state === "address" ? landmarks : null, w, h);

    fpsMeter.tick(now);
    fpsEl.textContent = `${fpsMeter.fps} fps · ${delegate}`;

    void grabber.grab(video).then((bitmap) => {
      if (running) buffer.push({ t: now, bitmap, landmarks });
      else bitmap.close();
    });

    const events = detector.update(now, landmarks);
    if (events) {
      capture(events);
      return;
    }
  }
  scheduleFrame();
}

const ARM_TEXT: Record<DetectorState, string> = {
  idle: "Set up and hold your address",
  address: "Ready. Swing!",
  backswing: "Recording…",
  downswing: "Recording…",
  follow: "Recording…",
};

function renderArmState(state: DetectorState) {
  if (needsBall() && state === "idle") {
    armStateEl.textContent = "Tap the ball on screen";
    armStateEl.dataset.state = "ball";
    return;
  }
  armStateEl.textContent = ARM_TEXT[state];
  armStateEl.dataset.state = state;
}

/** Maps a tap to normalized video coords, accounting for object-fit: contain letterboxing. */
function tapToVideo(e: PointerEvent): Pt | null {
  const r = liveCanvas.getBoundingClientRect();
  const scale = Math.min(r.width / liveCanvas.width, r.height / liveCanvas.height);
  const cw = liveCanvas.width * scale;
  const ch = liveCanvas.height * scale;
  const x = (e.clientX - (r.left + (r.width - cw) / 2)) / cw;
  const y = (e.clientY - (r.top + (r.height - ch) / 2)) / ch;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

liveCanvas.addEventListener("pointerdown", (e) => {
  if (!needsBall()) return;
  const p = tapToVideo(e);
  if (!p) return;
  ball = p;
  beep(1200, 0.06);
  renderArmState(detector.state);
});

ballBtn.addEventListener("click", () => {
  ball = null;
  renderArmState(detector.state);
});

function primeSpeech() {
  // iOS only allows speech after it has been started from a tap once.
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.speak(new SpeechSynthesisUtterance(""));
}

function speak(text: string) {
  if (!voiceToggle.checked || !("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

detector.onStateChange = (state) => {
  renderArmState(state);
  if (state === "address") beep(880, 0.12);
};

function beep(freq: number, seconds: number) {
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.25, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + seconds);
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + seconds);
}

// ---------- Capture + result ----------

/** Auto capture passes the detected swing; the manual button passes null. */
function capture(events: SwingEvents | null) {
  // Keep from 1s before takeaway; manual capture keeps the last 4s.
  const from = events ? events.takeawayT - 1000 : lastTs - 4000;
  const frames = buffer.takeRange(from, Infinity);
  if (frames.length < 2) {
    scheduleFrame();
    return;
  }
  running = false;
  beep(660, 0.08);

  const setup = currentSetup();
  const aspect = liveCanvas.width / liveCanvas.height;
  const plane = events ? analyzePlane(frames, events, setup, aspect) : null;
  const body = events ? analyzeBody(frames, events, setup, aspect) : null;
  if (plane?.path) {
    tally.total++;
    if (plane.path === "inToOut") tally.inToOut++;
    renderTally();
  }
  const r = events && tempo(events);
  if (events) sessionResults.push({ plane, body, tempo: r });
  const spoken = [
    plane ? VERDICT_SPOKEN[plane.verdict] : "",
    plane?.path ? PATH_SPOKEN[plane.path] : "",
    body?.flags.includes("earlyExt") ? "Early extension." : "",
    r ? `Tempo ${r.toFixed(1)} to 1.` : "",
  ].join(" ").trim();
  if (spoken) speak(spoken);

  const save = saveSwing(frames, events, setup, plane, body);
  replaySwingId = save.then((m) => m.id).catch((err) => {
    console.error("Save failed", err);
    showBanner("Couldn't save this swing (storage full?)");
    return null;
  });

  replayMode = "result";
  doneBtn.textContent = "Next shot";
  resetDeleteBtn();
  show("replay");
  replay.open(frames, events, { setup, plane, body, loop: true, expandCard: true, pendingSave: save.catch(() => {}) });
  startAdvance();
}

function startAdvance() {
  clearAdvance();
  let remaining = Number(autoAdvanceSelect.value);
  if (!remaining) return;
  const tick = () => {
    if (remaining <= 0) return nextShot();
    showBanner(`Next shot in ${remaining}s · tap to stay`);
    remaining--;
    advanceTimer = window.setTimeout(tick, 1000);
  };
  tick();
}

function clearAdvance() {
  clearTimeout(advanceTimer);
  advanceTimer = 0;
  banner.hidden = true;
}

function showBanner(text: string) {
  banner.textContent = text;
  banner.hidden = false;
}

replay.onInteract = () => {
  if (advanceTimer) clearAdvance();
};

function nextShot() {
  clearAdvance();
  replay.close();
  show("live");
  resumeLive();
}

const deleteBtn = $<HTMLButtonElement>("deleteBtn");
let deleteArmTimer = 0;

function resetDeleteBtn() {
  clearTimeout(deleteArmTimer);
  deleteArmTimer = 0;
  deleteBtn.textContent = "Delete";
  deleteBtn.classList.remove("armed");
}

/** Two taps to delete: the first arms the button for 3 seconds. */
async function deleteCurrent() {
  clearAdvance();
  if (!deleteArmTimer) {
    deleteBtn.textContent = "Tap again to delete";
    deleteBtn.classList.add("armed");
    deleteArmTimer = window.setTimeout(resetDeleteBtn, 3000);
    return;
  }
  resetDeleteBtn();
  const id = await replaySwingId;
  if (id) await deleteSwing(id);
  if (replayMode === "result") return nextShot();
  // Browsing saved swings: stay in the viewer and show the next one.
  savedList.splice(savedIndex, 1);
  if (!savedList.length) return void openHistory();
  void openSaved(Math.min(savedIndex, savedList.length - 1));
}

// ---------- History ----------

/** Saved swings being browsed (newest first) and which one is open. */
let savedList: SwingMeta[] = [];
let savedIndex = -1;
let savedLoadToken = 0;

async function openHistory() {
  replay.close();
  show("history");
  await renderHistory((meta, all) => {
    savedList = all;
    void openSaved(all.indexOf(meta));
  });
}

async function openSaved(index: number) {
  const meta = savedList[index];
  if (!meta) return;
  const token = ++savedLoadToken;
  const frames = await loadSwing(meta.id);
  if (token !== savedLoadToken) {
    // A newer swipe won the race; drop this clip.
    frames.forEach((f) => f.bitmap.close());
    return;
  }
  savedIndex = index;
  replayMode = "saved";
  replaySwingId = Promise.resolve(meta.id);
  doneBtn.textContent = "Back";
  resetDeleteBtn();
  show("replay");
  replay.open(frames, meta.events, { setup: meta.setup, plane: meta.plane, body: meta.body });
  flashBanner(`Swing ${index + 1} of ${savedList.length}${savedList.length > 1 ? " · swipe for more" : ""}`);
}

let flashTimer = 0;
function flashBanner(text: string) {
  clearTimeout(flashTimer);
  showBanner(text);
  flashTimer = window.setTimeout(() => (banner.hidden = true), 1800);
}

/** Swipe left = next (older) swing, right = previous (newer), while browsing saved swings. */
function setupSwipe() {
  const canvas = $<HTMLCanvasElement>("replayCanvas");
  let start: { x: number; y: number; t: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    start = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!start || replayMode !== "saved") return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const quick = performance.now() - start.t < 700;
    start = null;
    if (!quick || Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const next = savedIndex + (dx < 0 ? 1 : -1);
    if (next < 0 || next >= savedList.length) {
      flashBanner(next < 0 ? "Newest swing" : "Oldest swing");
      return;
    }
    void openSaved(next);
  });
  canvas.addEventListener("pointercancel", () => (start = null));
}
setupSwipe();

// ---------- Wiring ----------

restoreSettings();
watchSettings();

startBtn.addEventListener("click", () => void startSession());
$("captureBtn").addEventListener("click", () => capture(null));
$("stopBtn").addEventListener("click", () => void endSession());
$("historyBtn").addEventListener("click", () => void openHistory());
$("historyBack").addEventListener("click", () => {
  replay.close();
  show("start");
});
$("deleteBtn").addEventListener("click", () => void deleteCurrent());
$("golfBtn").addEventListener("click", () => void openGolf(() => show("start")));
if (lastModeWasGolf()) void openGolf(() => show("start"));
doneBtn.addEventListener("click", () => (replayMode === "result" ? nextShot() : void openHistory()));

if (!wakeLock.supported) {
  setStatus("Tip: this browser can't keep the screen awake. Turn off Auto-Lock while you practice.");
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch((err) => console.warn("SW registration failed", err));
}
