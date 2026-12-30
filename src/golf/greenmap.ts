// MAP GREENS: mark each hole's green on an aerial photo instead of walking to it.
// Imagery: Esri World Imagery by default (sharp, often ~10-30 cm in US metros;
// free with attribution, no key). Backup: USDA/USGS National Map orthoimagery
// (public domain, ~0.6-1 m). Its cached tiles stop at zoom 16, so closer than
// that we ask its export endpoint for each tile.

import L from "leaflet";
import "leaflet/dist/leaflet.css";

export interface GreenSpot { hole_number: number; latitude: number; longitude: number }

export interface GreenMapOptions {
  title: string;
  holes: number;
  greens: GreenSpot[];
  /** Where to open when no greens are marked yet. */
  center: { latitude: number; longitude: number } | null;
  /** Saves one green; resolves when stored. */
  onSet: (g: GreenSpot) => Promise<void> | void;
  onClose: () => void;
}

const BASE = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer";
const EARTH = 20037508.342789244;

const UsgsLayer = L.TileLayer.extend({
  getTileUrl(c: L.Coords) {
    if (c.z <= 16) return `${BASE}/tile/${c.z}/${c.y}/${c.x}`;
    const size = (2 * EARTH) / 2 ** c.z;
    const minx = -EARTH + c.x * size;
    const maxy = EARTH - c.y * size;
    const bbox = [minx, maxy - size, minx + size, maxy].map((v) => v.toFixed(2)).join(",");
    return `${BASE}/export?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=256,256&format=jpg&f=image`;
  },
});

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function openGreenMap(root: HTMLElement, o: GreenMapOptions) {
  const greens = new Map<number, GreenSpot>(o.greens.map((g) => [g.hole_number, { ...g }]));
  let hole = 1;
  while (greens.has(hole) && hole < o.holes) hole++;
  if (greens.size === o.holes) hole = 1;

  const wrap = el("div", "t-map");
  const top = el("div", "t-map-top");
  const done = el("button", "t-btn small", "< DONE");
  const name = el("span", "t-brand", o.title.toUpperCase());
  top.append(done, name);

  const search = el("form", "t-map-search");
  const q = el("input", "t-input");
  q.placeholder = "Search a course or town";
  q.autocapitalize = "off";
  q.enterKeyHint = "search";
  const go = el("button", "t-btn small", "GO");
  go.type = "submit";
  search.append(q, go);

  const box = el("div", "t-map-box");
  const cross = el("div", "t-cross");
  box.append(cross);

  const bar = el("div", "t-map-bar");
  const prev = el("button", "t-btn small", "<");
  const label = el("span", "t-map-hole");
  const next = el("button", "t-btn small", ">");
  const set = el("button", "t-btn t-map-set");
  const msg = el("div", "t-dim t-map-msg");
  const nav = el("div", "t-map-nav");
  nav.append(prev, label, next);
  bar.append(nav, set, msg);

  wrap.append(top, search, box, bar);
  root.append(wrap);

  const map = L.map(box, { zoomControl: true, attributionControl: true, maxZoom: 21 });
  const esri = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { maxNativeZoom: 20, maxZoom: 21, attribution: "Esri, Maxar, Earthstar Geographics" },
  );
  const usgs = new (UsgsLayer as unknown as new (u: string, o: L.TileLayerOptions) => L.TileLayer)("", {
    maxNativeZoom: 19,
    maxZoom: 21,
    attribution: "USDA, USGS The National Map",
  });
  const photoKey = "gsg-map-photo";
  (localStorage.getItem(photoKey) === "usgs" ? usgs : esri).addTo(map);
  L.control.layers({ "SHARP PHOTO": esri, "USGS PHOTO": usgs }, undefined, { position: "topright" }).addTo(map);
  map.on("baselayerchange", (e: L.LayersControlEvent) => localStorage.setItem(photoKey, e.layer === usgs ? "usgs" : "esri"));

  const markers = new Map<number, L.Marker>();
  const icon = (n: number, current: boolean) =>
    L.divIcon({ className: "t-pin" + (current ? " on" : ""), html: `<span>${n}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] });

  function drawMarkers() {
    for (const m of markers.values()) m.remove();
    markers.clear();
    for (const g of greens.values()) {
      const m = L.marker([g.latitude, g.longitude], { icon: icon(g.hole_number, g.hole_number === hole), interactive: true });
      m.on("click", () => { hole = g.hole_number; update(true); });
      m.addTo(map);
      markers.set(g.hole_number, m);
    }
  }

  function update(pan: boolean) {
    label.textContent = `HOLE ${hole}`;
    set.textContent = greens.has(hole) ? `MOVE GREEN ${hole} HERE` : `SET GREEN ${hole} HERE`;
    msg.textContent = `${greens.size} OF ${o.holes} GREENS MARKED. Put the cross on the middle of the green.`;
    prev.disabled = hole <= 1;
    next.disabled = hole >= o.holes;
    drawMarkers();
    const g = greens.get(hole);
    if (pan && g) map.setView([g.latitude, g.longitude], Math.max(map.getZoom(), 18));
  }

  // Start view: the greens already marked, else the given center, else GPS.
  if (greens.size) {
    const b = L.latLngBounds([...greens.values()].map((g) => [g.latitude, g.longitude] as [number, number]));
    map.fitBounds(b.pad(0.2), { maxZoom: 17 });
  } else if (o.center) {
    map.setView([o.center.latitude, o.center.longitude], 16);
  } else {
    map.setView([39.5, -98.35], 4);
    msg.textContent = "Finding you...";
    navigator.geolocation?.getCurrentPosition(
      (p) => map.setView([p.coords.latitude, p.coords.longitude], 16),
      () => (msg.textContent = "Search for the course above."),
      { timeout: 8000, maximumAge: 600000 },
    );
  }
  update(false);
  requestAnimationFrame(() => map.invalidateSize());

  prev.onclick = () => { if (hole > 1) { hole--; update(true); } };
  next.onclick = () => { if (hole < o.holes) { hole++; update(true); } };
  set.onclick = async () => {
    if (map.getZoom() < 16) {
      msg.textContent = "Zoom in closer first, so the cross is on the green.";
      return;
    }
    const c = map.getCenter();
    const g = { hole_number: hole, latitude: c.lat, longitude: c.lng };
    set.disabled = true;
    try {
      await o.onSet(g);
      greens.set(hole, g);
      if (hole < o.holes) hole++;
      update(false);
    } catch (err) {
      msg.textContent = `Couldn't save: ${err instanceof Error ? err.message : err}`;
    }
    set.disabled = false;
  };
  search.onsubmit = async (e) => {
    e.preventDefault();
    const text = q.value.trim();
    if (!text) return;
    q.blur();
    msg.textContent = "Searching...";
    try {
      // Try the whole text, then drop words from the end ("... Country Club Escondido"
      // fails when OSM files the course under another town). OSM asks for <= 1 request/s.
      const words = text.split(/\s+/);
      for (let n = words.length; n >= Math.min(2, words.length); n--) {
        if (n < words.length) await new Promise((r) => setTimeout(r, 1100));
        const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=${encodeURIComponent(words.slice(0, n).join(" "))}`;
        const res = await fetch(url, { headers: { Accept: "application/json" } });
        const hits = (await res.json()) as { lat: string; lon: string }[];
        if (hits.length) {
          map.setView([+hits[0].lat, +hits[0].lon], 16);
          update(false);
          return;
        }
        if (words.length - n >= 2) break;
      }
      msg.textContent = "Nothing found. Courses are sometimes listed under an old name. Try the town, then zoom in.";
    } catch {
      msg.textContent = "Search failed. Check the connection.";
    }
  };
  done.onclick = () => {
    map.remove();
    wrap.remove();
    o.onClose();
  };
}
