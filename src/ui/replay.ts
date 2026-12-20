import type { Frame } from "../buffer";
import { drawSkeleton } from "./overlay";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Frame-by-frame replay of a captured clip. Owns the clip's bitmaps until closed. */
export class Replay {
  private canvas = $<HTMLCanvasElement>("replayCanvas");
  private ctx = this.canvas.getContext("2d")!;
  private scrub = $<HTMLInputElement>("scrub");
  private playBtn = $<HTMLButtonElement>("playBtn");
  private speed = $<HTMLSelectElement>("speed");
  private skelToggle = $<HTMLInputElement>("skelToggle");
  private frameInfo = $<HTMLSpanElement>("frameInfo");

  private frames: Frame[] = [];
  private index = 0;
  private playing = false;
  private raf = 0;

  constructor() {
    this.scrub.addEventListener("input", () => {
      this.pause();
      this.show(Number(this.scrub.value));
    });
    $("prevBtn").addEventListener("click", () => this.step(-1));
    $("nextBtn").addEventListener("click", () => this.step(1));
    this.playBtn.addEventListener("click", () => (this.playing ? this.pause() : this.play()));
    this.skelToggle.addEventListener("change", () => this.show(this.index));
  }

  open(frames: Frame[]) {
    this.close();
    this.frames = frames;
    const first = frames[0].bitmap;
    this.canvas.width = first.width;
    this.canvas.height = first.height;
    this.scrub.max = String(frames.length - 1);
    this.show(0);
    this.play();
  }

  close() {
    this.pause();
    for (const f of this.frames) f.bitmap.close();
    this.frames = [];
  }

  private step(delta: number) {
    this.pause();
    this.show(Math.min(this.frames.length - 1, Math.max(0, this.index + delta)));
  }

  private show(i: number) {
    const f = this.frames[i];
    if (!f) return;
    this.index = i;
    this.scrub.value = String(i);
    const { width: w, height: h } = this.canvas;
    this.ctx.drawImage(f.bitmap, 0, 0, w, h);
    if (this.skelToggle.checked && f.landmarks) drawSkeleton(this.ctx, f.landmarks, w, h);
    const ms = Math.round(f.t - this.frames[0].t);
    this.frameInfo.textContent = `${i + 1}/${this.frames.length} · ${ms} ms`;
  }

  /** Plays using the real capture timestamps, scaled by the speed setting. */
  private play() {
    if (this.frames.length < 2) return;
    if (this.index >= this.frames.length - 1) this.show(0);
    this.playing = true;
    this.playBtn.textContent = "Pause";
    const startWall = performance.now();
    const startClip = this.frames[this.index].t;
    const tick = () => {
      if (!this.playing) return;
      const clipT = startClip + (performance.now() - startWall) * Number(this.speed.value);
      let i = this.index;
      while (i < this.frames.length - 1 && this.frames[i + 1].t <= clipT) i++;
      if (i !== this.index) this.show(i);
      if (i >= this.frames.length - 1) return this.pause();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private pause() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.playBtn.textContent = "Play";
  }
}
