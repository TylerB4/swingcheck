/** Backup files: a full JSON backup that can be restored, and a CSV of every round for spreadsheets. */
import { shareFile } from "../export";
import {
  getCourse,
  getData,
  getTee,
  listClubs,
  markBackedUp,
  normalize,
  replaceAll,
  statsFor,
  type GolfData,
} from "./store";

const pad = (n: number) => String(n).padStart(2, "0");
function stamp() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function backupFile(): File {
  const data = { ...getData(), exportedAt: new Date().toISOString() };
  return new File([JSON.stringify(data, null, 1)], `greenscreen-golf-backup-${stamp()}.json`, { type: "application/json" });
}

/** One row per hole played, plus the round totals repeated on each row. */
export function roundsCsvFile(): File {
  const d = getData();
  const clubs = new Map(listClubs().map((c) => [c.id, c.name]));
  const fwy = { hit: "HIT", miss_left: "MISS L", miss_right: "MISS R" } as const;
  const rows: (string | number)[][] = [
    ["date", "course", "tees", "game", "round_score", "round_to_par", "hole", "par", "yards", "score", "putts", "fairway", "gir", "tee_club"],
  ];
  const rounds = d.rounds.filter((r) => r.completed_at).sort((a, b) => a.played_on.localeCompare(b.played_on) || a.id - b.id);
  for (const r of rounds) {
    const holes = d.roundHoles.filter((h) => h.round_id === r.id).sort((a, b) => a.hole_number - b.hole_number);
    const s = statsFor(holes);
    const yards = new Map(d.yardages.filter((y) => y.tee_id === r.tee_id).map((y) => [y.hole_number, y.yardage]));
    for (const h of holes) {
      rows.push([
        r.played_on,
        getCourse(r.course_id)?.name ?? "",
        getTee(r.tee_id)?.name ?? "",
        r.game_type === "scramble" ? "scramble" : "own ball",
        s.strokes,
        s.strokes - s.par,
        h.hole_number,
        h.par,
        yards.get(h.hole_number) ?? "",
        h.score ?? "",
        h.putts ?? "",
        h.fairway_hit ? fwy[h.fairway_hit] : "",
        h.gir == null ? "" : h.gir ? "Y" : "N",
        h.tee_club_id != null ? clubs.get(h.tee_club_id) ?? "" : "",
      ]);
    }
  }
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  return new File([csv], `greenscreen-golf-rounds-${stamp()}.csv`, { type: "text/csv" });
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Share or download the full backup. Counts as backed up unless the share sheet was cancelled. */
export async function exportBackup(): Promise<"shared" | "downloaded" | "cancelled"> {
  const result = await shareFile(backupFile());
  if (result !== "cancelled") await markBackedUp();
  return result;
}

export async function exportCsv() {
  return shareFile(roundsCsvFile());
}

export interface BackupPreview {
  data: GolfData;
  rounds: number;
  courses: number;
  clubs: number;
  exportedAt: string | null;
}

export async function readBackup(file: File): Promise<BackupPreview> {
  let raw: any;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    throw new Error("That file isn't a GreenScreen Golf backup (not JSON).");
  }
  if (raw?.app !== "GreenScreen Golf" || !Array.isArray(raw.rounds)) {
    throw new Error("That file isn't a GreenScreen Golf backup.");
  }
  const data = normalize(raw);
  return {
    data,
    rounds: data.rounds.filter((r) => r.completed_at).length,
    courses: data.courses.length,
    clubs: data.clubs.length,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : null,
  };
}

export async function restoreBackup(preview: BackupPreview) {
  await replaceAll(preview.data);
  await markBackedUp();
}
