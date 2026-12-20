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

  clear() {
    for (const f of this.frames) f.bitmap.close();
    this.frames = [];
  }

  get length() {
    return this.frames.length;
  }
}

/** Long side of stored frames. 480px keeps a 4s/60fps buffer near 120 MB. */
const STORE_LONG_SIDE = 480;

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
