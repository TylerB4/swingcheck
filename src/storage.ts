import type { Frame } from "./buffer";
import type { SwingEvents } from "./detect";
import type { Landmarks } from "./pose";
import type { PlaneResult, SwingSetup } from "./analysis/plane";
import type { BodyResult } from "./analysis/body";

export interface SwingMeta {
  id: string;
  createdAt: number;
  frameCount: number;
  durationMs: number;
  events: SwingEvents | null;
  /** Missing on swings saved before plane analysis existed. */
  setup?: SwingSetup;
  plane?: PlaneResult | null;
  body?: BodyResult | null;
  thumb: Blob;
}

interface ClipRecord {
  id: string;
  frames: { t: number; landmarks: Landmarks | null; jpeg: Blob }[];
}

const DB_NAME = "swingcheck";
const META = "meta";
const CLIPS = "clips";

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(META, { keyPath: "id" });
      req.result.createObjectStore(CLIPS, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const encoder = document.createElement("canvas");
const encoderCtx = encoder.getContext("2d")!;

function toJpeg(bitmap: ImageBitmap, maxSide = Math.max(bitmap.width, bitmap.height), quality = 0.75): Promise<Blob> {
  const scale = maxSide / Math.max(bitmap.width, bitmap.height);
  encoder.width = Math.round(bitmap.width * scale);
  encoder.height = Math.round(bitmap.height * scale);
  encoderCtx.drawImage(bitmap, 0, 0, encoder.width, encoder.height);
  return new Promise((resolve, reject) =>
    encoder.toBlob((b) => (b ? resolve(b) : reject(new Error("JPEG encode failed"))), "image/jpeg", quality),
  );
}

/** Encodes the clip as JPEGs and stores it. The caller keeps ownership of the bitmaps. */
export async function saveSwing(
  frames: Frame[],
  events: SwingEvents | null,
  setup: SwingSetup,
  plane: PlaneResult | null,
  body: BodyResult | null,
): Promise<SwingMeta> {
  const encoded: ClipRecord["frames"] = [];
  for (const f of frames) {
    encoded.push({
      t: f.t,
      // Copy to plain objects so they survive structured cloning.
      landmarks: f.landmarks?.map(({ x, y, z, visibility }) => ({ x, y, z, visibility })) ?? null,
      jpeg: await toJpeg(f.bitmap),
    });
  }
  const thumbFrame = (events && nearestFrame(frames, events.topT)) ?? frames[Math.floor(frames.length / 2)];
  const meta: SwingMeta = {
    id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    createdAt: Date.now(),
    frameCount: frames.length,
    durationMs: frames[frames.length - 1].t - frames[0].t,
    events,
    setup,
    plane,
    body,
    thumb: await toJpeg(thumbFrame.bitmap, 200, 0.7),
  };

  const tx = (await db()).transaction([META, CLIPS], "readwrite");
  tx.objectStore(CLIPS).put({ id: meta.id, frames: encoded } satisfies ClipRecord);
  tx.objectStore(META).put(meta);
  await done(tx);
  return meta;
}

export async function listSwings(): Promise<SwingMeta[]> {
  const tx = (await db()).transaction(META, "readonly");
  const all = await request(tx.objectStore(META).getAll() as IDBRequest<SwingMeta[]>);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

/** Loads a saved clip as frames. The caller owns (and must close) the bitmaps. */
export async function loadSwing(id: string): Promise<Frame[]> {
  const tx = (await db()).transaction(CLIPS, "readonly");
  const rec = await request(tx.objectStore(CLIPS).get(id) as IDBRequest<ClipRecord | undefined>);
  if (!rec) throw new Error("Swing not found");
  return Promise.all(
    rec.frames.map(async (f) => ({ t: f.t, landmarks: f.landmarks, bitmap: await createImageBitmap(f.jpeg) })),
  );
}

export async function deleteSwing(id: string): Promise<void> {
  const tx = (await db()).transaction([META, CLIPS], "readwrite");
  tx.objectStore(META).delete(id);
  tx.objectStore(CLIPS).delete(id);
  await done(tx);
}

export async function deleteAllSwings(): Promise<void> {
  const tx = (await db()).transaction([META, CLIPS], "readwrite");
  tx.objectStore(META).clear();
  tx.objectStore(CLIPS).clear();
  await done(tx);
}

export function nearestFrame(frames: Frame[], t: number): Frame | undefined {
  let best: Frame | undefined;
  for (const f of frames) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
  return best;
}

export interface StorageUsage {
  swings: number;
  /** Bytes used by saved swing frames and thumbnails. */
  swingBytes: number;
  /** Everything this site stores on the phone (swings + cached app and pose model), if the browser reports it. */
  totalBytes: number | null;
  quotaBytes: number | null;
}

export async function storageUsage(): Promise<StorageUsage> {
  const tx = (await db()).transaction([META, CLIPS], "readonly");
  const [metas, clips] = await Promise.all([
    request(tx.objectStore(META).getAll() as IDBRequest<SwingMeta[]>),
    request(tx.objectStore(CLIPS).getAll() as IDBRequest<ClipRecord[]>),
  ]);
  let swingBytes = 0;
  for (const m of metas) swingBytes += m.thumb.size;
  for (const c of clips) for (const f of c.frames) swingBytes += f.jpeg.size;
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  return { swings: metas.length, swingBytes, totalBytes: est?.usage ?? null, quotaBytes: est?.quota ?? null };
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** Asks the browser not to evict saved swings under storage pressure. */
export function requestPersistence() {
  void navigator.storage?.persist?.().catch(() => {});
}
