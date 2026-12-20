import "./style.css";
import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import { FpsMeter, startCamera, stopCamera, WakeLock } from "./camera";
import { createPoseLandmarker, type Landmarks, type PoseModel } from "./pose";
import { FrameGrabber, RingBuffer } from "./buffer";
import { drawSkeleton } from "./ui/overlay";
import { Replay } from "./ui/replay";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const screens = { start: $("start"), live: $("live"), replay: $("replay") };
const video = $<HTMLVideoElement>("video");
const liveCanvas = $<HTMLCanvasElement>("liveCanvas");
const liveCtx = liveCanvas.getContext("2d")!;
const startBtn = $<HTMLButtonElement>("startBtn");
const startStatus = $<HTMLParagraphElement>("startStatus");
const modelSelect = $<HTMLSelectElement>("model");
const fpsEl = $<HTMLSpanElement>("fps");
const poseStateEl = $<HTMLSpanElement>("poseState");

const wakeLock = new WakeLock();
const fpsMeter = new FpsMeter();
const buffer = new RingBuffer(4000);
const grabber = new FrameGrabber();
const replay = new Replay();

let stream: MediaStream | null = null;
let landmarker: PoseLandmarker | null = null;
let loadedModel: PoseModel | null = null;
let delegate = "";
let running = false;
let lastVideoTime = -1;
let lastTs = 0;

function show(name: keyof typeof screens) {
  for (const [key, el] of Object.entries(screens)) el.hidden = key !== name;
}

function setStatus(msg: string, error = false) {
  startStatus.textContent = msg;
  startStatus.classList.toggle("error", error);
}

async function startSession() {
  startBtn.disabled = true;
  try {
    // Camera first: iOS requires getUserMedia to run from the tap.
    setStatus("Starting camera…");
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

function resumeLive() {
  running = true;
  lastVideoTime = -1;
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
    poseStateEl.textContent = landmarks ? "Pose ✓" : "No pose";
    poseStateEl.classList.toggle("ok", !!landmarks);

    void grabber.grab(video).then((bitmap) => {
      if (running) buffer.push({ t: now, bitmap, landmarks });
      else bitmap.close();
    });
  }
  scheduleFrame();
}

function capture() {
  const frames = buffer.take();
  if (frames.length < 2) return;
  running = false;
  show("replay");
  replay.open(frames);
}

function nextShot() {
  replay.close();
  show("live");
  resumeLive();
}

async function endSession() {
  running = false;
  buffer.clear();
  replay.close();
  stopCamera(stream);
  stream = null;
  await wakeLock.disable();
  show("start");
}

startBtn.addEventListener("click", () => void startSession());
$("captureBtn").addEventListener("click", capture);
$("nextShotBtn").addEventListener("click", nextShot);
$("stopBtn").addEventListener("click", () => void endSession());

if (!wakeLock.supported) {
  setStatus("Tip: this browser can't keep the screen awake. Turn off Auto-Lock while you practice.");
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch((err) => console.warn("SW registration failed", err));
}
