import "./style.css";
import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import { FpsMeter, startCamera, stopCamera, WakeLock } from "./camera";
import { createPoseLandmarker, type Landmarks, type PoseModel } from "./pose";
import { FrameGrabber, RingBuffer } from "./buffer";
import { SwingDetector, type DetectorState, type SwingEvents } from "./detect";
import { deleteSwing, loadSwing, requestPersistence, saveSwing } from "./storage";
import { drawSkeleton } from "./ui/overlay";
import { Replay } from "./ui/replay";
import { renderHistory } from "./ui/history";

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

async function endSession() {
  running = false;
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
  armStateEl.textContent = ARM_TEXT[state];
  armStateEl.dataset.state = state;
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

  const save = saveSwing(frames, events);
  replaySwingId = save.then((m) => m.id).catch((err) => {
    console.error("Save failed", err);
    showBanner("Couldn't save this swing (storage full?)");
    return null;
  });

  replayMode = "result";
  doneBtn.textContent = "Next shot";
  show("replay");
  replay.open(frames, events, { loop: true, pendingSave: save.catch(() => {}) });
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

async function deleteCurrent() {
  clearAdvance();
  const id = await replaySwingId;
  if (id) await deleteSwing(id);
  if (replayMode === "result") nextShot();
  else void openHistory();
}

// ---------- History ----------

async function openHistory() {
  replay.close();
  show("history");
  await renderHistory(async (meta) => {
    const frames = await loadSwing(meta.id);
    replayMode = "saved";
    replaySwingId = Promise.resolve(meta.id);
    doneBtn.textContent = "Back";
    show("replay");
    replay.open(frames, meta.events);
  });
}

// ---------- Wiring ----------

startBtn.addEventListener("click", () => void startSession());
$("captureBtn").addEventListener("click", () => capture(null));
$("stopBtn").addEventListener("click", () => void endSession());
$("historyBtn").addEventListener("click", () => void openHistory());
$("historyBack").addEventListener("click", () => {
  replay.close();
  show("start");
});
$("deleteBtn").addEventListener("click", () => void deleteCurrent());
doneBtn.addEventListener("click", () => (replayMode === "result" ? nextShot() : void openHistory()));

if (!wakeLock.supported) {
  setStatus("Tip: this browser can't keep the screen awake. Turn off Auto-Lock while you practice.");
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch((err) => console.warn("SW registration failed", err));
}
