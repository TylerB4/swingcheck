/** Phone GPS through the browser, ported from the native app's tuned settings. */

export interface Coords {
  latitude: number;
  longitude: number;
  /** Horizontal accuracy radius in meters. */
  accuracy: number | null;
}

export type GpsFailure = "denied" | "unavailable";

const MAX_FIX_AGE_MS = 3000;
const FIX_TIMEOUT_MS = 12000;
const GOOD_ACCURACY_METERS = 15;
const AVERAGE_SAMPLE_COUNT = 5;
const AVERAGE_WINDOW_MS = 6000;
const AVERAGE_HARD_TIMEOUT_MS = 18000;
const AVERAGE_ACCEPT_ACCURACY_METERS = 20;

const WATCH_OPTS: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: AVERAGE_HARD_TIMEOUT_MS };

function toCoords(p: GeolocationPosition): Coords {
  return { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy ?? null };
}

/**
 * One live fix while you may be moving. Watches and throws away stale fixes,
 * takes the first one within 15 m, or the best seen after 12 s.
 */
export function getCurrentCoords(): Promise<Coords | GpsFailure> {
  if (!("geolocation" in navigator)) return Promise.resolve("unavailable");
  return new Promise((resolve) => {
    let best: Coords | null = null;
    let done = false;
    const finish = (r: Coords | GpsFailure) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      navigator.geolocation.clearWatch(watch);
      resolve(r);
    };
    const timer = setTimeout(() => finish(best ?? "unavailable"), FIX_TIMEOUT_MS);
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        if (Date.now() - p.timestamp > MAX_FIX_AGE_MS) return;
        const c = toCoords(p);
        if (!best || (c.accuracy ?? Infinity) < (best.accuracy ?? Infinity)) best = c;
        if (c.accuracy != null && c.accuracy <= GOOD_ACCURACY_METERS) finish(c);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) finish("denied");
      },
      WATCH_OPTS,
    );
  });
}

/**
 * For standing still (marking the green): averages up to 5 good fixes over a
 * few seconds, weighted by accuracy. Rough early fixes are thrown out.
 */
export function getAveragedCoords(): Promise<Coords | GpsFailure> {
  if (!("geolocation" in navigator)) return Promise.resolve("unavailable");
  return new Promise((resolve) => {
    const samples: Coords[] = [];
    let bestRejected: Coords | null = null;
    let windowTimer = 0;
    let done = false;
    const finish = (fail?: GpsFailure) => {
      if (done) return;
      done = true;
      clearTimeout(hard);
      clearTimeout(windowTimer);
      navigator.geolocation.clearWatch(watch);
      resolve(fail ?? averageCoords(samples) ?? bestRejected ?? "unavailable");
    };
    const hard = setTimeout(() => finish(), AVERAGE_HARD_TIMEOUT_MS);
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        if (Date.now() - p.timestamp > MAX_FIX_AGE_MS) return;
        const c = toCoords(p);
        if (c.accuracy != null && c.accuracy > AVERAGE_ACCEPT_ACCURACY_METERS) {
          if (!bestRejected || c.accuracy < (bestRejected.accuracy ?? Infinity)) bestRejected = c;
          return;
        }
        samples.push(c);
        if (!windowTimer) windowTimer = window.setTimeout(() => finish(), AVERAGE_WINDOW_MS);
        if (samples.length >= AVERAGE_SAMPLE_COUNT) finish();
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) finish("denied");
      },
      WATCH_OPTS,
    );
  });
}

function averageCoords(samples: Coords[]): Coords | null {
  if (!samples.length) return null;
  let w = 0, lat = 0, lon = 0;
  let bestAcc: number | null = null;
  for (const s of samples) {
    const weight = 1 / (s.accuracy ?? AVERAGE_ACCEPT_ACCURACY_METERS) ** 2;
    w += weight;
    lat += s.latitude * weight;
    lon += s.longitude * weight;
    if (s.accuracy != null && (bestAcc == null || s.accuracy < bestAcc)) bestAcc = s.accuracy;
  }
  return { latitude: lat / w, longitude: lon / w, accuracy: bestAcc };
}

// ---------- Geometry ----------

const EARTH_RADIUS_YARDS = 6371000 / 0.9144;
export const toRadians = (deg: number) => (deg * Math.PI) / 180;

export function distanceYards(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_YARDS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Compass bearing, 0-360, from point 1 to point 2. */
export function bearingDegrees(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = toRadians(lat1), p2 = toRadians(lat2), dl = toRadians(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
