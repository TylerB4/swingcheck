import type { Frame } from "../buffer";
import { tempo, type SwingEvents } from "../detect";
import { nearestFrame } from "../storage";
import { PATH_LABEL, planeAdvice, VERDICT_LABEL, type PlaneResult, type SwingSetup } from "../analysis/plane";
import { handPath, type Pt } from "../analysis/handpath";
import { bodyAdvice, bodyChecks, type BodyResult } from "../analysis/body";
import { drawPlane, drawSkeleton } from "./overlay";
import { numbersText, renderNumbers, type NumbersInput } from "./numbers";
import { buildExport, shareFile } from "../export";
import { formatBytes } from "../storage";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Jump = "address" | "top" | "impact" | "finish";

export interface ReplayOptions {
  setup?: SwingSetup;
  plane?: PlaneResult | null;
  body?: BodyResult | null;
  loop?: boolean;
  /** Show the verdict card full-size first, then shrink it so the replay is visible. */
  expandCard?: boolean;
  /** Bitmaps can't be freed until a pending save has finished encoding them. */
  pendingSave?: Promise<unknown>;
}

/** Frame-by-frame replay of a clip. Owns the clip's bitmaps until closed. */
export class Replay {
  private canvas = $<HTMLCanvasElement>("replayCanvas");
  private ctx = this.canvas.getContext("2d")!;
  private scrub = $<HTMLInputElement>("scrub");
  private playBtn = $<HTMLButtonElement>("playBtn");
  private speed = $<HTMLSelectElement>("speed");
  private skelToggle = $<HTMLInputElement>("skelToggle");
  private planeToggle = $<HTMLInputElement>("planeToggle");
  private frameInfo = $<HTMLSpanElement>("frameInfo");
  private tempoEl = $<HTMLSpanElement>("tempo");
  private verdictEl = $<HTMLSpanElement>("verdict");
  private adviceEl = $<HTMLUListElement>("advice");
  private card = $<HTMLDivElement>("analysisCard");
  private cardHint = $<HTMLSpanElement>("cardHint");
  private cardTimer = 0;
  private pathEl = $<HTMLSpanElement>("swingPath");
  private checksEl = $<HTMLDivElement>("checks");
  private body: BodyResult | null = null;
  private jumps = $<HTMLDivElement>("jumps");
  private numbersToggle = $<HTMLInputElement>("numbersToggle");
  private numbersPanel = $<HTMLDivElement>("numbersPanel");
  private copyBtn = $<HTMLButtonElement>("copyNumbersBtn");
  private numbers: NumbersInput | null = null;
  private exportBtn = $<HTMLButtonElement>("exportBtn");
  private exportFile: File | null = null;
  private exportBusy = false;

  private frames: Frame[] = [];
  private events: SwingEvents | null = null;
  private plane: PlaneResult | null = null;
  private hands: (Pt | null)[] = [];
  private index = 0;
  private playing = false;
  private loop = false;
  private raf = 0;
  private pendingSave: Promise<unknown> = Promise.resolve();

  /** Called on any user interaction with the replay (used to cancel auto-advance). */
  onInteract?: () => void;

  constructor() {
    this.scrub.addEventListener("input", () => {
      this.pause();
      this.show(Number(this.scrub.value));
    });
    $("prevBtn").addEventListener("click", () => this.step(-1));
    $("nextBtn").addEventListener("click", () => this.step(1));
    this.playBtn.addEventListener("click", () => (this.playing ? this.pause() : this.play()));
    this.skelToggle.addEventListener("change", () => this.show(this.index));
    this.planeToggle.addEventListener("change", () => this.show(this.index));
    this.jumps.addEventListener("click", (e) => {
      const jump = (e.target as HTMLElement).dataset.jump as Jump | undefined;
      if (jump) this.jumpTo(jump);
    });
    $("replay").addEventListener("pointerdown", () => this.onInteract?.());
    this.numbersToggle.addEventListener("change", () => this.syncNumbers());
    this.copyBtn.addEventListener("click", () => void this.copyNumbers());
    this.exportBtn.addEventListener("click", () => void this.onExport());
    this.card.addEventListener("click", () => (this.card.classList.contains("expanded") ? this.collapseCard() : this.expandCard()));
  }

  private expandCard() {
    clearTimeout(this.cardTimer);
    this.pause();
    this.card.classList.add("expanded");
    this.cardHint.textContent = "Tap to watch the replay";
    this.syncNumbers();
  }

  private collapseCard() {
    clearTimeout(this.cardTimer);
    const wasExpanded = this.card.classList.contains("expanded");
    this.card.classList.remove("expanded");
    this.cardHint.textContent = this.adviceEl.childElementCount ? "Tap for tips" : "";
    this.syncNumbers();
    if (wasExpanded && this.frames.length) this.play();
  }

  open(frames: Frame[], events: SwingEvents | null, opts: ReplayOptions = {}) {
    this.close();
    this.frames = frames;
    this.events = events;
    this.plane = opts.plane ?? null;
    this.body = opts.body ?? null;
    this.hands = this.plane ? handPath(frames) : [];
    this.loop = opts.loop ?? false;
    this.pendingSave = opts.pendingSave ?? Promise.resolve();

    const first = frames[0].bitmap;
    this.canvas.width = first.width;
    this.canvas.height = first.height;
    this.scrub.max = String(frames.length - 1);

    const r = events && tempo(events);
    this.tempoEl.textContent = r ? `Tempo ${r.toFixed(1)} : 1 ·` : "";
    this.renderVerdict(opts.setup);
    this.numbers = { frames, events, setup: opts.setup, plane: this.plane, body: this.body };
    renderNumbers($("numbersBody"), this.numbers);
    this.copyBtn.textContent = "Copy numbers";
    this.exportFile = null;
    this.exportBtn.textContent = "Export";
    for (const b of this.jumps.querySelectorAll<HTMLButtonElement>("[data-jump]")) {
      const needsEvents = b.dataset.jump === "top" || b.dataset.jump === "impact";
      b.disabled = needsEvents && !events;
    }

    this.show(0);
    const hasTips = this.adviceEl.childElementCount > 0;
    if (opts.expandCard && hasTips) {
      this.expandCard();
      this.cardTimer = window.setTimeout(() => this.collapseCard(), 2500);
    } else {
      this.collapseCard();
      this.play();
    }
  }

  close() {
    this.pause();
    clearTimeout(this.cardTimer);
    const frames = this.frames;
    this.frames = [];
    this.numbers = null;
    this.exportFile = null;
    this.numbersPanel.hidden = true;
    void this.pendingSave.finally(() => frames.forEach((f) => f.bitmap.close()));
  }

  /** The numbers panel shows when toggled on, but never over the full-size card. */
  private syncNumbers() {
    this.numbersPanel.hidden = !this.numbersToggle.checked || this.card.classList.contains("expanded") || !this.numbers;
  }

  private async copyNumbers() {
    if (!this.numbers) return;
    try {
      await navigator.clipboard.writeText(numbersText(this.numbers));
      this.copyBtn.textContent = "Copied ✓";
    } catch {
      this.copyBtn.textContent = "Copy failed: take a screenshot";
    }
  }

  /**
   * Two taps: the first builds the file (which takes a moment), the second opens
   * the share sheet. iOS only allows sharing straight from a tap, so the slow
   * part can't sit between the tap and the share.
   */
  private async onExport() {
    if (this.exportFile) {
      const result = await shareFile(this.exportFile);
      if (result !== "cancelled") this.exportBtn.textContent = result === "shared" ? "Shared ✓ (again?)" : "Saved ✓ (again?)";
      return;
    }
    if (!this.numbers || this.exportBusy) return;
    const numbers = this.numbers;
    this.exportBusy = true;
    this.pause();
    this.exportBtn.textContent = "Preparing…";
    try {
      const file = await buildExport(numbers);
      if (this.numbers !== numbers) return; // another swing was opened meanwhile
      this.exportFile = file;
      this.exportBtn.textContent = `Share file (${formatBytes(file.size)})`;
    } catch {
      if (this.numbers === numbers) this.exportBtn.textContent = "Export failed";
    } finally {
      this.exportBusy = false;
    }
  }

  private renderVerdict(setup?: SwingSetup) {
    this.renderChecks();
    const bodyTips = this.body ? bodyAdvice(this.body, setup?.handed).slice(0, 2) : [];
    if (this.plane) {
      this.verdictEl.textContent = VERDICT_LABEL[this.plane.verdict];
      this.verdictEl.dataset.verdict = this.plane.verdict;
      this.setTips([...planeAdvice(this.plane, setup?.handed), ...bodyTips]);
      this.pathEl.textContent = this.plane.path ? PATH_LABEL[this.plane.path] : "";
      this.pathEl.dataset.path = this.plane.path ?? "";
      return;
    }
    delete this.verdictEl.dataset.verdict;
    this.pathEl.textContent = "";
    this.verdictEl.textContent = this.events ? "Swing captured" : "Clip";
    if (!this.events) this.setTips(["Manual capture: no swing analysis."]);
    else if (setup?.view === "faceon") this.setTips(["Plane check needs the down-the-line view."]);
    else if (setup && !setup.ball) this.setTips(["Tap the ball on the live screen to get plane feedback."]);
    else this.setTips(bodyTips);
  }

  private renderChecks() {
    const checks = this.body ? bodyChecks(this.body) : [];
    this.checksEl.replaceChildren(
      ...checks.map((c) => {
        const chip = document.createElement("span");
        chip.className = `check ${c.ok ? "ok" : "bad"}`;
        chip.textContent = `${c.label} ${c.ok ? "✓" : "✗"}`;
        return chip;
      }),
    );
  }

  private setTips(tips: string[]) {
    this.adviceEl.replaceChildren(
      ...tips.map((t) => {
        const li = document.createElement("li");
        li.textContent = t;
        return li;
      }),
    );
  }

  private jumpTo(jump: Jump) {
    this.pause();
    const last = this.frames.length - 1;
    if (jump === "address") return this.show(0);
    if (jump === "finish") return this.show(last);
    if (!this.events) return;
    const target = nearestFrame(this.frames, jump === "top" ? this.events.topT : this.events.impactT);
    if (target) this.show(this.frames.indexOf(target));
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
    if (this.planeToggle.checked && this.plane) drawPlane(this.ctx, this.plane, this.frames, this.hands, i, this.events, w, h);
    const ms = Math.round(f.t - this.frames[0].t);
    this.frameInfo.textContent = `${i + 1}/${this.frames.length} · ${ms} ms`;
  }

  /** Plays using the real capture timestamps, scaled by the speed setting. */
  private play() {
    if (this.frames.length < 2) return;
    if (this.index >= this.frames.length - 1) this.show(0);
    this.playing = true;
    this.playBtn.textContent = "Pause";
    let startWall = performance.now();
    let startClip = this.frames[this.index].t;
    const tick = () => {
      if (!this.playing) return;
      const clipT = startClip + (performance.now() - startWall) * Number(this.speed.value);
      let i = this.index;
      while (i < this.frames.length - 1 && this.frames[i + 1].t <= clipT) i++;
      if (i !== this.index) this.show(i);
      if (i >= this.frames.length - 1) {
        if (!this.loop) return this.pause();
        // Hold the finish briefly, then loop.
        if (clipT - this.frames[i].t > 600) {
          this.show(0);
          startWall = performance.now();
          startClip = this.frames[0].t;
        }
      }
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
