import "./style.css";
import { simulate, type Launch } from "./physics";
import { ShotLink, CLUBS, demoShot, type IncomingShot, type LinkStatus } from "./link";
import * as store from "./store";
import type { Shot } from "./store";
import { drawSide, drawTop, type Trace } from "./draw";

type Tab = "range" | "session" | "camera" | "setup";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const app = $("#app");

let tab: Tab = "range";
let selected: Shot | null = null; // shot shown in the big numbers
let anim = 1; // 0..1 flight animation progress
let statusText = "";

const link = new ShotLink(onShot, (s, d) => {
  statusText = statusLabel(s, d);
  renderTop();
  if (tab === "setup") render();
});

function statusLabel(s: LinkStatus, d?: string): string {
  switch (s) {
    case "live": return "PITRAC LIVE";
    case "connecting": return "CONNECTING";
    case "lost": return (d ?? "OFFLINE").toUpperCase();
    case "demo": return "DEMO";
    default: return "NOT CONNECTED";
  }
}

function spinAxis(l: Launch): number {
  return (Math.atan2(l.sideSpin, l.backSpin) * 180) / Math.PI;
}

function onShot(s: IncomingShot) {
  const f = simulate(s);
  const shot: Shot = {
    ...s,
    id: store.uid(),
    club: store.settings().club,
    carry: f.carry,
    total: f.total,
    offline: f.offline,
    apex: f.apex,
    landAngle: f.landAngle,
    hang: f.hang,
    curve: f.curve,
  };
  store.addShot(shot);
  selected = shot;
  if (tab !== "range") tab = "range";
  render();
  animate(f.hang);
}

function animate(hang: number) {
  const dur = Math.min(2200, Math.max(900, hang * 320));
  const t0 = performance.now();
  const step = (t: number) => {
    anim = Math.min(1, (t - t0) / dur);
    drawRange();
    if (anim < 1) requestAnimationFrame(step);
    else renderNumbers();
  };
  anim = 0;
  requestAnimationFrame(step);
}

function trace(s: Shot): Trace {
  const f = simulate(s);
  return { points: f.points, total: f.total, offline: f.offline };
}

// ---------- formatting ----------
const n0 = (v: number) => Math.round(v).toString();
const n1 = (v: number) => v.toFixed(1);
const lr = (v: number, unit = "") => {
  const r = Math.round(v);
  return r === 0 ? `0${unit}` : `${Math.abs(r)}${unit} ${r > 0 ? "R" : "L"}`;
};
function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

// ---------- layout ----------
function renderTop() {
  const live = link.status === "live" ? " live" : link.status === "demo" ? " demo" : "";
  const top = $("#top");
  if (!top) return;
  top.innerHTML = `
    <span class="brand">PISWING</span>
    <span class="pill${live}">${esc(statusText || statusLabel(link.status))}</span>`;
}

function render() {
  app.innerHTML = `
    <header id="top" class="top"></header>
    <main class="main">${body()}</main>
    <nav class="nav">
      ${(["range", "session", "camera", "setup"] as Tab[])
        .map((t) => `<button data-tab="${t}" class="${t === tab ? "on" : ""}">${t.toUpperCase()}</button>`)
        .join("")}
    </nav>`;
  renderTop();
  wire();
  if (tab === "range") drawRange();
}

function body(): string {
  switch (tab) {
    case "range": return rangeView();
    case "session": return sessionView();
    case "camera": return cameraView();
    case "setup": return setupView();
  }
}

// ---------- RANGE ----------
function rangeView(): string {
  const club = store.settings().club;
  const canHit = link.status === "demo";
  return `
    <div class="range">
      <div class="tracer">
        <canvas id="top-view"></canvas>
        <canvas id="side-view"></canvas>
      </div>
      <div class="panel">
        <div class="clubs">${CLUBS.map((c) => `<button data-club="${c}" class="${c === club ? "on" : ""}">${c}</button>`).join("")}</div>
        <div id="numbers">${numbersHtml()}</div>
        ${
          canHit
            ? `<button id="hit" class="primary">HIT (SPACE)</button>`
            : link.status === "live"
              ? `<p class="hint">Waiting for a shot from PiTrac.</p>`
              : `<p class="hint">Not connected. Go to SETUP to connect to PiTrac, or start DEMO to try it with made-up shots.</p>`
        }
      </div>
    </div>`;
}

function numbersHtml(): string {
  const s = selected ?? lastShot();
  if (!s) return `<p class="hint">No shots yet.</p>`;
  const big = (label: string, v: string) => `<div class="big"><b>${v}</b><span>${label}</span></div>`;
  const small = (label: string, v: string) => `<div class="small"><b>${v}</b><span>${label}</span></div>`;
  return `
    <div class="flight ${flightName(s) === "STRAIGHT" ? "ok" : ""}">${flightName(s)}</div>
    <div class="bigs">
      ${big("CARRY YD", n0(s.carry))}
      ${big("TOTAL YD", n0(s.total))}
      ${big("OFFLINE", lr(s.offline))}
    </div>
    <div class="smalls">
      ${small("BALL MPH", n1(s.speed))}
      ${small("LAUNCH", n1(s.launch) + "°")}
      ${small("DIRECTION", lr(s.side, "°"))}
      ${small("SPIN RPM", n0(Math.hypot(s.backSpin, s.sideSpin)))}
      ${small("SPIN AXIS", lr(spinAxis(s), "°"))}
      ${small("CURVE YD", lr(s.curve))}
      ${small("APEX FT", n0(s.apex))}
      ${small("DESCENT", n0(s.landAngle) + "°")}
      ${small("HANG S", n1(s.hang))}
    </div>
    <p class="shape">${shape(s)}</p>`;
}

// Plain-words shot shape for a right-handed golfer.
function shape(s: Shot): string {
  const start = s.side < -2 ? "Starts left" : s.side > 2 ? "Starts right" : "Starts on line";
  const c = s.curve;
  const bend = c > 12 ? "slices right" : c > 4 ? "fades right" : c < -12 ? "hooks left" : c < -4 ? "draws left" : "flies straight";
  return `${s.club} · ${start}, ${bend}.`;
}

// The nine ball flights, as one big word: PULL SLICE, STRAIGHT, PUSH DRAW...
function flightName(s: Shot): string {
  const start = s.side < -2 ? "PULL" : s.side > 2 ? "PUSH" : "";
  const c = s.curve;
  const bend = c > 12 ? "SLICE" : c > 4 ? "FADE" : c < -12 ? "HOOK" : c < -4 ? "DRAW" : "";
  return [start, bend].filter(Boolean).join(" ") || "STRAIGHT";
}

function lastShot(): Shot | null {
  const s = store.current().shots;
  return s[s.length - 1] ?? null;
}

function drawRange() {
  const top = document.getElementById("top-view") as HTMLCanvasElement | null;
  const side = document.getElementById("side-view") as HTMLCanvasElement | null;
  if (!top || !side) return;
  const shots = store.current().shots;
  const cur = selected ?? shots[shots.length - 1] ?? null;
  const ghosts = shots.filter((s) => s !== cur && s.club === (cur?.club ?? store.settings().club)).slice(-12).map(trace);
  const t = cur ? trace(cur) : null;
  drawTop(top, t, ghosts, anim);
  drawSide(side, t, ghosts, anim);
}

function renderNumbers() {
  const el = document.getElementById("numbers");
  if (el) el.innerHTML = numbersHtml();
}

// ---------- SESSION ----------
function avg(xs: number[]) {
  return xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
}

function sessionView(): string {
  const s = store.current();
  if (!s.shots.length) {
    return `<div class="page"><p class="hint">No shots this session yet.</p>${olderSessions()}</div>`;
  }
  const byClub = new Map<string, Shot[]>();
  for (const sh of s.shots) byClub.set(sh.club, [...(byClub.get(sh.club) ?? []), sh]);
  const rows = CLUBS.filter((c) => byClub.has(c)).map((c) => {
    const xs = byClub.get(c)!;
    const spread = Math.max(...xs.map((x) => x.offline)) - Math.min(...xs.map((x) => x.offline));
    return `<tr><td>${c}</td><td>${xs.length}</td><td>${n0(avg(xs.map((x) => x.carry)))}</td><td>${n0(avg(xs.map((x) => x.total)))}</td><td>${n1(avg(xs.map((x) => x.speed)))}</td><td>${lr(avg(xs.map((x) => x.offline)))}</td><td>${n0(spread)}</td></tr>`;
  });
  const list = [...s.shots].reverse().map((x, i) => `
    <tr data-shot="${x.id}"><td>${s.shots.length - i}</td><td>${x.club}</td><td>${n0(x.carry)}</td><td>${n1(x.speed)}</td><td>${n1(x.launch)}</td><td>${n0(Math.hypot(x.backSpin, x.sideSpin))}</td><td>${lr(x.offline)}</td><td><button class="x" data-del="${x.id}">×</button></td></tr>`).join("");
  return `
    <div class="page">
      <h2>THIS SESSION · ${s.shots.length} SHOTS</h2>
      <table><thead><tr><th>CLUB</th><th>#</th><th>CARRY</th><th>TOTAL</th><th>MPH</th><th>AVG OFF</th><th>SPREAD</th></tr></thead><tbody>${rows.join("")}</tbody></table>
      <h2>SHOTS</h2>
      <table class="shots"><thead><tr><th>#</th><th>CLUB</th><th>CARRY</th><th>MPH</th><th>LAUNCH</th><th>SPIN</th><th>OFF</th><th></th></tr></thead><tbody>${list}</tbody></table>
      <div class="row">
        <button id="csv">EXPORT CSV</button>
        <button id="new-session">NEW SESSION</button>
      </div>
      ${olderSessions()}
    </div>`;
}

function olderSessions(): string {
  const old = store.sessions().filter((s) => s !== store.current() && s.shots.length);
  if (!old.length) return "";
  return `<h2>EARLIER SESSIONS</h2>${old.reverse().map((s) => `<div class="row"><span>${new Date(s.start).toLocaleString()} · ${s.shots.length} shots</span><button data-csv="${s.id}">CSV</button></div>`).join("")}`;
}

function csv(sessionId: string) {
  const s = store.sessions().find((x) => x.id === sessionId);
  if (!s) return;
  const head = "time,club,ball_mph,launch_deg,direction_deg,back_spin,side_spin,carry_yd,total_yd,offline_yd,apex_ft,descent_deg,source";
  const lines = s.shots.map((x) => [new Date(x.at).toISOString(), x.club, x.speed, x.launch, x.side, x.backSpin, x.sideSpin, n1(x.carry), n1(x.total), n1(x.offline), n0(x.apex), n0(x.landAngle), x.source].join(","));
  const blob = new Blob([head + "\n" + lines.join("\n") + "\n"], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `piswing-${new Date(s.start).toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- CAMERA ----------
function cameraView(): string {
  return `
    <div class="page">
      <h2>SWING CAMERA</h2>
      <p>Coming next: the SwingCheck swing camera, built in. It keeps a rolling clip, and when PiTrac sees a shot it saves the swing with that shot's numbers, so you can replay any shot with its swing next to it.</p>
      <p class="hint">Needs a third camera on the Pi (a USB webcam down the line), or your phone streaming to the Pi.</p>
    </div>`;
}

// ---------- SETUP ----------
function setupView(): string {
  const st = store.settings();
  return `
    <div class="page">
      <h2>PITRAC CONNECTION</h2>
      <label>Pi address <input id="host" placeholder="192.168.1.50 or pitrac.local" value="${esc(st.host)}" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      <div class="row">
        <button id="connect" class="primary">CONNECT</button>
        <button id="demo">DEMO SHOTS</button>
        <button id="disconnect">STOP</button>
      </div>
      <p class="hint">Status: ${esc(statusText || statusLabel(link.status))}. PiSwing listens to PiTrac's web server on port 8080. The simulator connection (GSPro, OpenGolfSim, E6) stays in PiTrac's own settings and runs alongside this.</p>
      <h2>ABOUT</h2>
      <p class="hint">Carry, roll and curve are worked out here from PiTrac's launch numbers (ball speed, launch, direction, spin) with a ball-flight model checked against tour averages. Roll is an estimate. Shots stay on this device.</p>
    </div>`;
}

// ---------- events ----------
function wire() {
  app.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) =>
    b.addEventListener("click", () => {
      tab = b.dataset.tab as Tab;
      render();
    }),
  );
  app.querySelectorAll<HTMLButtonElement>("[data-club]").forEach((b) =>
    b.addEventListener("click", () => {
      store.setSetting("club", b.dataset.club!);
      selected = null;
      render();
    }),
  );
  $("#hit")?.addEventListener("click", hit);
  $("#csv")?.addEventListener("click", () => csv(store.current().id));
  app.querySelectorAll<HTMLButtonElement>("[data-csv]").forEach((b) => b.addEventListener("click", () => csv(b.dataset.csv!)));
  $("#new-session")?.addEventListener("click", () => {
    store.newSession();
    selected = null;
    render();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      store.deleteShot(store.current().id, b.dataset.del!);
      if (selected?.id === b.dataset.del) selected = null;
      render();
    }),
  );
  app.querySelectorAll<HTMLTableRowElement>("tr[data-shot]").forEach((r) =>
    r.addEventListener("click", () => {
      selected = store.current().shots.find((x) => x.id === r.dataset.shot) ?? null;
      anim = 1;
      tab = "range";
      render();
    }),
  );
  $("#connect")?.addEventListener("click", () => {
    const host = ($("#host") as HTMLInputElement).value.trim();
    if (!host) return;
    store.setSetting("host", host);
    link.connect(host);
  });
  $("#demo")?.addEventListener("click", () => {
    link.startDemo();
    tab = "range";
    render();
  });
  $("#disconnect")?.addEventListener("click", () => link.stop());
}

function hit() {
  if (link.status !== "demo") return;
  onShot(demoShot(store.settings().club));
}

document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && tab === "range" && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    hit();
  }
});
window.addEventListener("resize", () => tab === "range" && drawRange());

// Start: reconnect to the saved Pi, else demo so there's something to see.
const saved = store.settings().host;
if (saved) link.connect(saved);
else link.startDemo();
render();
