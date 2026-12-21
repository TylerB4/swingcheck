import type { Frame } from "../buffer";
import { tempo, type SwingEvents } from "../detect";
import { CLUB_LABEL, PATH_LIMITS, type PlaneResult, type SwingSetup } from "../analysis/plane";
import { BODY, type BodyResult } from "../analysis/body";

/**
 * Raw measurements behind each verdict, with the limit each is checked
 * against, so thresholds can be tuned from screenshots of real swings.
 */

type Status = "ok" | "bad" | "info";
interface Row {
  label: string;
  value: string;
  limit: string;
  status: Status;
}

export interface NumbersInput {
  frames: Frame[];
  events: SwingEvents | null;
  setup?: SwingSetup;
  plane: PlaneResult | null;
  body: BodyResult | null;
}

const f2 = (n: number) => (n >= 0 ? " " : "") + n.toFixed(2);
const deg = (n: number) => `${n.toFixed(0)}°`;
const within = (v: number, lo: number, hi: number): Status => (v >= lo && v <= hi ? "ok" : "bad");

function sections({ frames, events, setup, plane, body }: NumbersInput): [string, Row[]][] {
  const out: [string, Row[]][] = [];

  const capture: Row[] = [];
  if (setup) capture.push({ label: "Club", value: CLUB_LABEL[setup.club], limit: setup.handed === "right" ? "RH" : "LH", status: "info" });
  if (frames.length > 1) {
    const span = frames[frames.length - 1].t - frames[0].t;
    const fps = ((frames.length - 1) * 1000) / span;
    capture.push({ label: "Frame rate", value: `${fps.toFixed(0)} fps`, limit: "30+ good", status: fps >= 30 ? "ok" : "bad" });
  }
  if (events) {
    capture.push({ label: "Backswing", value: `${Math.round(events.topT - events.takeawayT)} ms`, limit: "", status: "info" });
    capture.push({ label: "Downswing", value: `${Math.round(events.impactT - events.topT)} ms`, limit: "", status: "info" });
    const r = tempo(events);
    if (r) capture.push({ label: "Tempo", value: `${r.toFixed(1)} : 1`, limit: "~3 : 1 typical", status: "info" });
  }
  out.push(["Capture", capture]);

  if (plane) {
    const rows: Row[] = [
      {
        label: "Downswing hands",
        value: f2(plane.downswing),
        limit: `${plane.under.toFixed(2)} to ${plane.over.toFixed(2)}`,
        status: within(plane.downswing, plane.under, plane.over),
      },
    ];
    if (plane.backswing !== null) {
      rows.push({
        label: "Backswing hands",
        value: f2(plane.backswing),
        limit: `${plane.under.toFixed(2)} to ${plane.over.toFixed(2)}`,
        status: within(plane.backswing, plane.under, plane.over),
      });
    }
    if (plane.approach !== undefined) {
      rows.push({
        label: "Late approach",
        value: f2(plane.approach),
        limit: `out-in > ${PATH_LIMITS.outToIn}, in-out < ${PATH_LIMITS.inToOut}`,
        status: plane.approach > PATH_LIMITS.outToIn ? "bad" : "ok",
      });
    }
    if (plane.loop !== undefined && plane.loop !== null) {
      rows.push({
        label: "Loop (down − back)",
        value: f2(plane.loop),
        limit: `±${PATH_LIMITS.loop} (+ = outside)`,
        status: plane.loop > PATH_LIMITS.loop ? "bad" : "ok",
      });
    }
    out.push(["Plane (0 = shaft line, 1 = shoulder line)", rows]);
  }

  if (body) {
    out.push([
      "Body (distances in torso lengths)",
      [
        { label: "Spine tilt", value: deg(body.spineTilt), limit: `${BODY.spineTiltMin}–${BODY.spineTiltMax}°`, status: within(body.spineTilt, BODY.spineTiltMin, BODY.spineTiltMax) },
        { label: "Knee flex", value: deg(body.kneeFlex), limit: `${BODY.kneeFlexMin}–${BODY.kneeFlexMax}°`, status: within(body.kneeFlex, BODY.kneeFlexMin, BODY.kneeFlexMax) },
        { label: "Reach", value: f2(body.reach), limit: `${BODY.reachMin} to ${BODY.reachMax}`, status: within(body.reach, BODY.reachMin, BODY.reachMax) },
        { label: "Hips toward ball", value: f2(body.hipToward), limit: `≤ ${BODY.earlyExtHip}`, status: body.hipToward > BODY.earlyExtHip ? "bad" : "ok" },
        { label: "Spine stood up", value: deg(body.spineChange), limit: `≤ ${BODY.earlyExtSpine}°`, status: body.spineChange > BODY.earlyExtSpine ? "bad" : "ok" },
        { label: "Head up / down", value: f2(body.headUp), limit: `±${BODY.headLift}`, status: within(body.headUp, -BODY.headLift, BODY.headLift) },
        { label: "Head toward ball", value: f2(body.headToward), limit: `≤ ${BODY.headToward}`, status: body.headToward > BODY.headToward ? "bad" : "ok" },
      ],
    ]);
  }
  return out;
}

const MARK: Record<Status, string> = { ok: "✓", bad: "✗", info: "" };

/** Plain-text version for pasting into a message. */
export function numbersText(input: NumbersInput): string {
  return sections(input)
    .map(([title, rows]) => [title, ...rows.map((r) => `  ${r.label}: ${r.value.trim()} ${MARK[r.status]}${r.limit ? `  (${r.limit})` : ""}`)].join("\n"))
    .join("\n");
}

export function renderNumbers(el: HTMLElement, input: NumbersInput) {
  const parts: HTMLElement[] = [];
  for (const [title, rows] of sections(input)) {
    if (!rows.length) continue;
    const h = document.createElement("h3");
    h.textContent = title;
    const table = document.createElement("table");
    for (const r of rows) {
      const tr = table.insertRow();
      tr.className = r.status;
      for (const text of [r.label, r.value, MARK[r.status], r.limit]) tr.insertCell().textContent = text;
    }
    parts.push(h, table);
  }
  el.replaceChildren(...parts);
}
