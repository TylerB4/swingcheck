import { numbersText, type NumbersInput } from "./ui/numbers";

/**
 * Packs one swing (frames, pose landmarks, analysis and the Numbers text) into a
 * single JSON file. Nothing is sent anywhere: the person chooses where the file
 * goes from the share sheet, or it downloads.
 */
export async function buildExport(input: NumbersInput): Promise<File> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const frames = [];
  for (const f of input.frames) {
    canvas.width = f.bitmap.width;
    canvas.height = f.bitmap.height;
    ctx.drawImage(f.bitmap, 0, 0);
    const jpeg = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("JPEG encode failed"))), "image/jpeg", 0.8),
    );
    frames.push({
      t: Math.round(f.t * 10) / 10,
      landmarks: f.landmarks?.map(({ x, y, z, visibility }) => ({ x: r4(x), y: r4(y), z: r4(z), visibility: r4(visibility ?? 0) })) ?? null,
      jpeg: await toBase64(jpeg),
    });
  }

  const now = new Date();
  const data = {
    app: "SwingCheck",
    format: 1,
    exportedAt: now.toISOString(),
    width: input.frames[0]?.bitmap.width ?? 0,
    height: input.frames[0]?.bitmap.height ?? 0,
    setup: input.setup ?? null,
    events: input.events,
    plane: input.plane,
    body: input.body,
    numbers: numbersText(input),
    frames,
  };
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return new File([JSON.stringify(data)], `swingcheck-${stamp}.json`, { type: "application/json" });
}

/** Opens the share sheet with the file, or downloads it where sharing files isn't supported. */
export async function shareFile(file: File): Promise<"shared" | "downloaded" | "cancelled"> {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return "shared";
    } catch (e) {
      if ((e as DOMException)?.name === "AbortError") return "cancelled";
      // Fall through to a download if the share sheet refused.
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "downloaded";
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const pad = (n: number) => String(n).padStart(2, "0");
