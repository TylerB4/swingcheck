import { tempo } from "../detect";
import { deleteAllSwings, formatBytes, listSwings, storageUsage, type SwingMeta } from "../storage";
import { CLUB_LABEL, PATH_LABEL, VERDICT_LABEL } from "../analysis/plane";

const list = document.getElementById("historyList") as HTMLDivElement;
const empty = document.getElementById("historyEmpty") as HTMLParagraphElement;
const usageEl = document.getElementById("storageUsage") as HTMLParagraphElement;

async function renderUsage() {
  try {
    const u = await storageUsage();
    const avg = u.swings ? ` (about ${formatBytes(u.swingBytes / u.swings)} each)` : "";
    let text = `${u.swings} swing${u.swings === 1 ? "" : "s"} · ${formatBytes(u.swingBytes)}${avg}`;
    if (u.totalBytes !== null) {
      text += ` · App total ${formatBytes(u.totalBytes)}`;
      if (u.quotaBytes) text += ` of ${formatBytes(u.quotaBytes)} available`;
    }
    usageEl.textContent = text;
  } catch {
    usageEl.textContent = "";
  }
}
const deleteAllBtn = document.getElementById("deleteAllBtn") as HTMLButtonElement;
let thumbUrls: string[] = [];
let swingCount = 0;
let armTimer = 0;
type OnOpen = (meta: SwingMeta, all: SwingMeta[]) => void;
let lastOnOpen: OnOpen = () => {};

function resetDeleteAll() {
  clearTimeout(armTimer);
  armTimer = 0;
  deleteAllBtn.textContent = "Delete all swings";
  deleteAllBtn.classList.remove("armed");
}

/** Two taps: the first arms the button for 3 seconds and shows how many will go. */
deleteAllBtn.addEventListener("click", async () => {
  if (!armTimer) {
    deleteAllBtn.textContent = `Tap again to delete all ${swingCount}`;
    deleteAllBtn.classList.add("armed");
    armTimer = window.setTimeout(resetDeleteAll, 3000);
    return;
  }
  resetDeleteAll();
  deleteAllBtn.disabled = true;
  try {
    await deleteAllSwings();
  } finally {
    deleteAllBtn.disabled = false;
  }
  await renderHistory(lastOnOpen);
});

/** Renders the saved-swing grid; `onOpen` fires with the tapped swing and the full (newest-first) list. */
export async function renderHistory(onOpen: OnOpen) {
  lastOnOpen = onOpen;
  resetDeleteAll();
  void renderUsage();
  const swings = await listSwings();
  swingCount = swings.length;
  deleteAllBtn.hidden = swings.length === 0;
  thumbUrls.forEach(URL.revokeObjectURL);
  thumbUrls = [];
  list.replaceChildren();
  empty.hidden = swings.length > 0;

  for (const s of swings) {
    const url = URL.createObjectURL(s.thumb);
    thumbUrls.push(url);
    const item = document.createElement("button");
    item.className = "history-item";
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    const label = document.createElement("span");
    const when = new Date(s.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const r = s.events && tempo(s.events);
    const parts = [when];
    if (s.setup) parts.push(CLUB_LABEL[s.setup.club]);
    if (s.plane) parts.push(VERDICT_LABEL[s.plane.verdict]);
    if (s.plane?.path) parts.push(PATH_LABEL[s.plane.path].replace("Path: ", ""));
    if (r) parts.push(`${r.toFixed(1)}:1`);
    label.textContent = parts.join(" · ");
    if (s.plane) label.dataset.verdict = s.plane.verdict;
    item.append(img, label);
    item.addEventListener("click", () => onOpen(s, swings));
    list.append(item);
  }
}
