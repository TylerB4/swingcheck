/** Current wind from the US National Weather Service (free, no key), and the club-choice adjustment. */
import { toRadians } from "./gps";

export interface WindReading {
  speedMph: number;
  /** Compass degrees the wind blows FROM. */
  directionDeg: number;
}

export interface WindAdjustment {
  effectiveDistance: number;
  /** Positive = tailwind, negative = headwind, along the shot line. */
  componentMph: number;
  label: string;
}

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { Accept: "application/geo+json" } });
  if (!res.ok) throw new Error(`NWS ${res.status}`);
  return res.json();
}

// Stations near the course don't change during a round, and readings change slowly.
let stationsCache: { key: string; stations: string[] } | null = null;
let readingCache: { key: string; at: number; wind: WindReading } | null = null;
const READING_TTL_MS = 5 * 60_000;
const MAX_STATIONS = 3;
const MAX_AGE_MS = 2 * 3600_000;

/**
 * The nearest station's latest report often has a blank wind, so this checks
 * its last few reports, then the next-nearest stations, and takes the first
 * real reading from the last two hours.
 */
export async function getCurrentWind(lat: number, lon: number): Promise<WindReading | null> {
  try {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    if (readingCache?.key === key && Date.now() - readingCache.at < READING_TTL_MS) return readingCache.wind;
    let stations = stationsCache?.key === key ? stationsCache.stations : null;
    if (!stations) {
      const point = await fetchJson(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`);
      const url = point?.properties?.observationStations;
      if (!url) return null;
      const list = await fetchJson(url);
      stations = (list?.features ?? []).slice(0, MAX_STATIONS).map((f: any) => f?.properties?.stationIdentifier).filter(Boolean) as string[];
      stationsCache = { key, stations };
    }
    for (const id of stations) {
      const obs = await fetchJson(`https://api.weather.gov/stations/${id}/observations?limit=4`).catch(() => null);
      for (const f of obs?.features ?? []) {
        const p = f?.properties;
        const kmh = p?.windSpeed?.value;
        const dir = p?.windDirection?.value;
        if (kmh == null || Date.now() - Date.parse(p.timestamp) > MAX_AGE_MS) continue;
        // Calm reports often come with no direction; a real wind without one is unusable.
        if (dir == null && kmh >= 1.6) continue;
        const wind = { speedMph: kmh * 0.621371, directionDeg: dir ?? 0 };
        readingCache = { key, at: Date.now(), wind };
        return wind;
      }
    }
    return null;
  } catch {
    return null;
  }
}

const HEADWIND_PCT_PER_MPH = 0.01;
const TAILWIND_PCT_PER_MPH = 0.005;

/** Adjusts the target distance for wind along the line to the pin. Crosswind is ignored. */
export function applyWindAdjustment(target: number, shotBearingDeg: number, wind: WindReading): WindAdjustment {
  const travel = (wind.directionDeg + 180) % 360;
  let diff = travel - shotBearingDeg;
  diff = ((((diff + 180) % 360) + 360) % 360) - 180;
  const componentMph = wind.speedMph * Math.cos(toRadians(diff));
  const rounded = Math.round(Math.abs(componentMph));
  if (rounded < 1) return { effectiveDistance: target, componentMph, label: "CALM" };
  if (componentMph < 0) {
    return { effectiveDistance: target * (1 + HEADWIND_PCT_PER_MPH * -componentMph), componentMph, label: `${rounded} MPH HEAD` };
  }
  return { effectiveDistance: target * (1 - TAILWIND_PCT_PER_MPH * componentMph), componentMph, label: `${rounded} MPH TAIL` };
}
