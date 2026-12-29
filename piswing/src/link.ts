// Shot source: PiTrac's web server (live) or a demo generator.
// PiTrac pushes its current ShotData as JSON on ws://<pi>:8080/ws, first right
// after connecting (an old shot, skipped here) and then on every update.

import type { Launch } from "./physics";

export interface IncomingShot extends Launch {
  at: number; // epoch ms
  source: "pitrac" | "demo";
}

export type LinkStatus = "off" | "connecting" | "live" | "lost" | "demo";

interface PiTracShot {
  speed?: number;
  launch_angle?: number;
  side_angle?: number;
  back_spin?: number;
  side_spin?: number;
  result_type?: string;
  timestamp?: string | null;
  shot_id?: number | null;
}

export class ShotLink {
  status: LinkStatus = "off";
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer = 0;
  private lastKey = "";
  private wantUrl = "";
  constructor(
    private onShot: (s: IncomingShot) => void,
    private onStatus: (s: LinkStatus, detail?: string) => void,
  ) {}

  private set(s: LinkStatus, detail?: string) {
    this.status = s;
    this.onStatus(s, detail);
  }

  connect(host: string) {
    this.stop();
    const h = host.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    this.wantUrl = `ws://${h.includes(":") ? h : h + ":8080"}/ws`;
    this.open(true);
  }

  private open(first: boolean) {
    this.set("connecting", this.wantUrl);
    let skipFirst = true;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wantUrl);
    } catch {
      this.set("lost", "Bad address");
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.set("live", this.wantUrl);
    };
    ws.onmessage = (ev) => {
      let d: PiTracShot;
      try {
        d = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const key = `${d.shot_id ?? ""}|${d.timestamp ?? ""}|${d.speed}|${d.back_spin}`;
      if (skipFirst) {
        skipFirst = false;
        this.lastKey = key;
        return;
      }
      if (d.result_type !== "Hit" || key === this.lastKey || !d.speed) return;
      this.lastKey = key;
      this.onShot({
        speed: d.speed,
        launch: d.launch_angle ?? 0,
        side: d.side_angle ?? 0,
        backSpin: d.back_spin ?? 0,
        sideSpin: d.side_spin ?? 0,
        at: Date.now(),
        source: "pitrac",
      });
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.set("lost", first && this.retry === 0 ? "Can't reach PiTrac" : "Reconnecting");
      const wait = Math.min(15000, 1000 * 2 ** this.retry++);
      this.timer = window.setTimeout(() => this.open(false), wait);
    };
  }

  startDemo() {
    this.stop();
    this.set("demo");
  }

  stop() {
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.retry = 0;
    this.set("off");
  }
}

// Demo shots: an amateur pull-slicer's bag, with scatter.
const DEMO: Record<string, [number, number, number]> = {
  // speed mph, launch deg, back spin rpm
  Driver: [140, 13, 3000],
  "3W": [130, 12, 3800],
  Hybrid: [122, 14, 4400],
  "5i": [115, 14, 5200],
  "6i": [110, 15.5, 5900],
  "7i": [104, 17, 6600],
  "8i": [98, 19, 7300],
  "9i": [92, 21, 8000],
  PW: [86, 24, 8600],
  GW: [78, 27, 9000],
  SW: [70, 30, 9400],
};

export const CLUBS = Object.keys(DEMO);

function gauss(): number {
  return (Math.random() + Math.random() + Math.random() - 1.5) / 0.5;
}

export function demoShot(club: string): IncomingShot {
  const [sp, la, bs] = DEMO[club] ?? DEMO["7i"];
  // Pull-slice tendency: starts a bit left, curves right.
  const side = -1.5 + gauss() * 2;
  return {
    speed: +(sp * (1 + gauss() * 0.04)).toFixed(1),
    launch: +(la + gauss() * 1.5).toFixed(1),
    side: +side.toFixed(1),
    backSpin: Math.round(bs * (1 + gauss() * 0.1)),
    sideSpin: Math.round(500 + gauss() * 600),
    at: Date.now(),
    source: "demo",
  };
}
