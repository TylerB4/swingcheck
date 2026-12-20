import type { Landmarks } from "./pose";

export interface Frame {
  t: number; // ms, performance.now() timebase
  bitmap: ImageBitmap;
  landmarks: Landmarks | null;
}

/**
 * Keeps the last `windowMs` of downscaled frames. Owns the bitmaps it holds and
 * closes them as they age out; `take()` hands ownership to the caller.
 */
export class RingBuffer {
  private frames: Frame[] = [];

  constructor(private windowMs = 4000) {}

  push(frame: Frame) {
    this.frames.push(frame);
    const cutoff = frame.t - this.windowMs;
    while (this.frames.length && this.frames[0].t < cutoff) {
      this.frames.shift()!.bitmap.close();
    }
  }

  /** Removes and returns all buffered frames. The caller must close their bitmaps. */
  take(): Frame[] {
    const out = this.frames;
    this.frames = [];
    return out;
  }

  /** Returns frames with from <= t <= to (caller owns them) and empties the buffer. */
  takeRange(from: number, to: number): Frame[] {
    const out: Frame[] = [];
    for (const f of this.frames) {
      if (f.t >= from && f.t <= to) out.push(f);
      else f.bitmap.close();
    }
    this.frames = [];
    return out;
  }

  clear() {
    for (const f of this.frames) f.bitmap.close();
    this.frames = [];
  }

  get length() {
    return this.frames.length;
  }
}

/** Long side of stored frames. 440px keeps a 6s buffer near 80 MB at 30fps (160 MB at 60fps). */
const STORE_LONG_SIDE = 440;

export class FrameGrabber {
  private canvas = document.createElement("canvas");
  private ctx = this.canvas.getContext("2d")!;

  async grab(video: HTMLVideoElement): Promise<ImageBitmap> {
    const scale = STORE_LONG_SIDE / Math.max(video.videoWidth, video.videoHeight);
    const w = Math.round(video.videoWidth * scale);
    const h = Math.round(video.videoHeight * scale);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.drawImage(video, 0, 0, w, h);
    return createImageBitmap(this.canvas);
  }
}
