/**
 * Course lookup from OpenStreetMap through the public Overpass API (free, no key).
 * Only the search point (your location) and the chosen course's map id are sent.
 */

/** Public Overpass servers, tried in turn: each is often busy on its own. */
const OVERPASS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const TRY_MS = 30_000;
const SEARCH_RADIUS_M = 25_000;
const GREEN_MATCH_M = 80;

export interface OsmCourse {
  /** Overpass area id for the course outline. */
  areaId: number;
  name: string;
  lat: number;
  lon: number;
  /** Straight-line distance from the search point, in miles. */
  miles: number;
}

export interface OsmHole {
  hole_number: number;
  par: number | null;
  stroke_index: number | null;
  /** Centre of the green, if the hole or green is mapped. */
  green: { latitude: number; longitude: number } | null;
}

async function overpass(query: string): Promise<any> {
  const body = "data=" + encodeURIComponent(query);
  // Two passes over the servers, since a busy one is often free seconds later.
  for (let pass = 0; pass < 2; pass++) {
    for (const url of OVERPASS) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), TRY_MS);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body,
          signal: ctrl.signal,
        });
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json?.elements)) return json;
        }
      } catch {
        // offline, timed out or refused: try the next server
      } finally {
        clearTimeout(timer);
      }
    }
    if (pass === 0) await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(navigator.onLine === false ? "No internet connection." : "The map servers are busy. Try again in a minute.");
}

function metres(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180;
  const x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r);
  const y = (lat2 - lat1) * r;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/** Golf courses mapped within about 25 km of a point, nearest first. */
export async function findCoursesNear(lat: number, lon: number): Promise<OsmCourse[]> {
  const q = `[out:json][timeout:25];
(way["leisure"="golf_course"](around:${SEARCH_RADIUS_M},${lat},${lon});
 relation["leisure"="golf_course"](around:${SEARCH_RADIUS_M},${lat},${lon}););
out tags center;`;
  const json = await overpass(q);
  const out: OsmCourse[] = [];
  for (const el of json.elements ?? []) {
    const c = el.center;
    if (!c) continue;
    const areaId = el.type === "way" ? 2_400_000_000 + el.id : 3_600_000_000 + el.id;
    out.push({
      areaId,
      name: el.tags?.name ?? "(unnamed course)",
      lat: c.lat,
      lon: c.lon,
      miles: metres(lat, lon, c.lat, c.lon) / 1609.34,
    });
  }
  return out.sort((a, b) => a.miles - b.miles);
}

const num = (v: unknown) => {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? n : null;
};

function centroid(geom: { lat: number; lon: number }[]) {
  let lat = 0, lon = 0;
  for (const p of geom) { lat += p.lat; lon += p.lon; }
  return { latitude: lat / geom.length, longitude: lon / geom.length };
}

/**
 * The course's mapped holes: par and stroke index from each hole line's tags,
 * and the green from the green outline nearest the end of the hole line
 * (or the line's last point when no green is mapped).
 */
export async function loadCourseHoles(areaId: number): Promise<OsmHole[]> {
  const q = `[out:json][timeout:30];
area(id:${areaId})->.a;
(way["golf"="hole"](area.a);way["golf"="green"](area.a););
out tags geom;`;
  const json = await overpass(q);
  const greens: { latitude: number; longitude: number }[] = [];
  const lines: { ref: number; par: number | null; si: number | null; end: { lat: number; lon: number } }[] = [];
  for (const el of json.elements ?? []) {
    const geom = el.geometry as { lat: number; lon: number }[] | undefined;
    if (!geom?.length) continue;
    if (el.tags?.golf === "green") greens.push(centroid(geom));
    else {
      const ref = num(el.tags?.ref);
      if (ref == null || ref < 1 || ref > 36) continue;
      lines.push({ ref, par: num(el.tags?.par), si: num(el.tags?.handicap), end: geom[geom.length - 1] });
    }
  }
  const byRef = new Map<number, OsmHole>();
  for (const l of lines) {
    if (byRef.has(l.ref)) continue; // a second line for the same hole (another tee) adds nothing
    let green: OsmHole["green"] = { latitude: l.end.lat, longitude: l.end.lon };
    let best = GREEN_MATCH_M;
    for (const g of greens) {
      const d = metres(l.end.lat, l.end.lon, g.latitude, g.longitude);
      if (d < best) { best = d; green = g; }
    }
    byRef.set(l.ref, { hole_number: l.ref, par: l.par, stroke_index: l.si, green });
  }
  return [...byRef.values()].sort((a, b) => a.hole_number - b.hole_number);
}
