// Sessions and shots, kept on this device (localStorage). Nothing is uploaded.

import type { IncomingShot } from "./link";

export interface Shot extends IncomingShot {
  id: string;
  club: string;
  carry: number;
  total: number;
  offline: number;
  apex: number; // ft
  landAngle: number;
  hang: number;
  curve: number;
}

export interface Session {
  id: string;
  start: number;
  shots: Shot[];
}

interface Data {
  version: 1;
  sessions: Session[];
  settings: { host: string; club: string };
}

const KEY = "piswing-v1";

function blank(): Data {
  return { version: 1, sessions: [], settings: { host: "", club: "7i" } };
}

let data: Data = load();

function load(): Data {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const d = JSON.parse(raw) as Data;
      if (d && d.version === 1 && Array.isArray(d.sessions)) return d;
    }
  } catch {
    /* fall through */
  }
  return blank();
}

function save() {
  localStorage.setItem(KEY, JSON.stringify(data));
}

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function settings() {
  return data.settings;
}

export function setSetting<K extends keyof Data["settings"]>(k: K, v: Data["settings"][K]) {
  data.settings[k] = v;
  save();
}

export function sessions(): Session[] {
  return data.sessions;
}

export function current(): Session {
  let s = data.sessions[data.sessions.length - 1];
  // A new session after 3 hours idle.
  const last = s?.shots[s.shots.length - 1]?.at ?? s?.start ?? 0;
  if (!s || Date.now() - last > 3 * 3600_000) {
    s = { id: uid(), start: Date.now(), shots: [] };
    data.sessions.push(s);
    save();
  }
  return s;
}

export function newSession(): Session {
  const s = { id: uid(), start: Date.now(), shots: [] };
  const cur = data.sessions[data.sessions.length - 1];
  if (cur && cur.shots.length === 0) data.sessions.pop();
  data.sessions.push(s);
  save();
  return s;
}

export function addShot(shot: Shot) {
  current().shots.push(shot);
  save();
}

export function deleteShot(sessionId: string, shotId: string) {
  const s = data.sessions.find((x) => x.id === sessionId);
  if (!s) return;
  s.shots = s.shots.filter((x) => x.id !== shotId);
  save();
}

export function deleteSession(sessionId: string) {
  data.sessions = data.sessions.filter((x) => x.id !== sessionId);
  save();
}
