export async function startCamera(video: HTMLVideoElement): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera API unavailable. Open the app over HTTPS in Safari or Chrome.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: "environment",
      frameRate: { ideal: 60 },
      width: { ideal: 1280 },
    },
  });
  video.srcObject = stream;
  await video.play();
  if (!video.videoWidth) {
    await new Promise((resolve) => video.addEventListener("loadedmetadata", resolve, { once: true }));
  }
  return stream;
}

export function stopCamera(stream: MediaStream | null) {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Keeps the screen on during a session; re-acquires after the tab regains focus. */
export class WakeLock {
  private sentinel: WakeLockSentinel | null = null;
  private wanted = false;

  constructor() {
    document.addEventListener("visibilitychange", () => {
      if (this.wanted && document.visibilityState === "visible") void this.acquire();
    });
  }

  get supported() {
    return "wakeLock" in navigator;
  }

  async enable() {
    this.wanted = true;
    await this.acquire();
  }

  async disable() {
    this.wanted = false;
    await this.sentinel?.release().catch(() => {});
    this.sentinel = null;
  }

  private async acquire() {
    if (!this.supported) return;
    try {
      this.sentinel = await navigator.wakeLock.request("screen");
    } catch {
      // Denied (low battery mode, etc.). Not fatal.
    }
  }
}

/** Rolling frames-per-second over the last second of ticks. */
export class FpsMeter {
  private times: number[] = [];

  tick(now = performance.now()) {
    this.times.push(now);
    while (this.times.length && now - this.times[0] > 1000) this.times.shift();
  }

  get fps() {
    return this.times.length;
  }
}
