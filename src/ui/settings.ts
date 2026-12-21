/** Remembers start-screen choices between visits. Storage may be unavailable (private mode); that's fine. */
const KEY = "swingcheck.settings";
const FIELDS = ["view", "club", "handed", "model", "autoAdvance", "voice", "numbersToggle"] as const;

type Field = (typeof FIELDS)[number];

const el = (id: Field) => document.getElementById(id) as HTMLInputElement | HTMLSelectElement;

export function restoreSettings() {
  let saved: Partial<Record<Field, string | boolean>> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return;
  }
  for (const id of FIELDS) {
    const input = el(id);
    const value = saved[id];
    if (value === undefined) continue;
    if (input instanceof HTMLInputElement && input.type === "checkbox") input.checked = Boolean(value);
    else input.value = String(value);
  }
}

export function persistSettings() {
  const out: Partial<Record<Field, string | boolean>> = {};
  for (const id of FIELDS) {
    const input = el(id);
    out[id] = input instanceof HTMLInputElement && input.type === "checkbox" ? input.checked : input.value;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(out));
  } catch {
    // ignore
  }
}

export function watchSettings() {
  for (const id of FIELDS) el(id).addEventListener("change", persistSettings);
}
