/**
 * Reads a scorecard from text, e.g. copied with iPhone Live Text from a photo.
 * Each scorecard row is a label (PAR, BLUE, HCP...) followed by numbers. Live
 * Text sometimes puts each cell on its own line, so a line of bare numbers is
 * added to the row above it. OUT / IN / TOTAL columns are dropped.
 */

export interface ParsedTee {
  name: string;
  yardages: number[];
  rating: number | null;
  slope: number | null;
}

export interface ParsedScorecard {
  par: number[];
  strokeIndex: number[] | null;
  tees: ParsedTee[];
}

interface RawRow { label: string; nums: number[]; rating: number | null; slope: number | null }

const sum = (a: number[]) => a.reduce((t, n) => t + n, 0);

/** Keeps the per-hole numbers: drops a nine's subtotal and the round total wherever they appear. */
export function stripTotals(nums: number[]): number[] {
  const holes: number[] = [];
  const nines: number[] = [];
  let seg: number[] = [];
  for (const n of nums) {
    if (holes.length >= 18 && seg.length === 0) break;
    if (seg.length === 9 && n === sum(seg)) {
      nines.push(n);
      seg = [];
      continue;
    }
    if (seg.length === 0 && holes.length > 0 && (nines.includes(n) || n === sum(holes))) continue;
    if (seg.length === 9) {
      // A nine with no subtotal after it.
      nines.push(sum(seg));
      seg = [];
    }
    seg.push(n);
    holes.push(n);
  }
  return holes.slice(0, 18);
}

function tokenize(line: string): RawRow {
  const clean = line.replace(/[|,;]+/g, " ").replace(/\s+/g, " ").trim();
  const firstNum = clean.search(/\d/);
  const label = (firstNum < 0 ? clean : clean.slice(0, firstNum)).replace(/[^A-Za-z' -]/g, "").trim();
  const rest = firstNum < 0 ? "" : clean.slice(firstNum);
  let rating: number | null = null;
  let slope: number | null = null;
  // "72.1/131" or "72.1 131": a course rating with its slope.
  const rs = rest.match(/(\d{2}\.\d)\s*[\/ ]\s*(\d{2,3})\b/);
  let body = rest;
  if (rs) {
    const r = parseFloat(rs[1]);
    const s = parseInt(rs[2], 10);
    if (r >= 25 && r <= 85 && s >= 55 && s <= 155) {
      rating = r;
      slope = s;
      body = rest.replace(rs[0], " ");
    }
  }
  const nums = (body.match(/\d+(?:\.\d+)?/g) ?? []).filter((t) => !t.includes(".")).map((t) => parseInt(t, 10));
  return { label, nums, rating, slope };
}

function rows(text: string): RawRow[] {
  const out: RawRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const t = tokenize(line);
    if (t.label) out.push(t);
    else if (out.length) {
      const cur = out[out.length - 1];
      cur.nums.push(...t.nums);
      cur.rating ??= t.rating;
      cur.slope ??= t.slope;
    }
  }
  return out;
}

const SKIP = /^(player|score|name|date|net|putt|out|in|tot|total|sig|attest|marker|front|back|gross|men|women|ladies|holes?$)/i;
const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

export function parseScorecard(text: string): ParsedScorecard {
  let par: number[] | null = null;
  let strokeIndex: number[] | null = null;
  const tees: ParsedTee[] = [];
  for (const r of rows(text)) {
    const label = r.label.toLowerCase();
    if (/^hole/.test(label)) continue;
    if (/\bpar\b/.test(label)) {
      const p = stripTotals(r.nums);
      if (!par && p.length >= 9 && p.every((n) => n >= 3 && n <= 6)) par = p;
      continue;
    }
    if (/hcp|hdcp|handicap|stroke|index|^si\b/.test(label)) {
      const si = r.nums.filter((n) => n >= 1 && n <= 18).slice(0, 18);
      if (!strokeIndex && si.length >= 9) strokeIndex = si;
      continue;
    }
    if (/rating|slope/.test(label) || SKIP.test(label)) continue;
    const y = stripTotals(r.nums);
    if (y.length >= 9 && y.filter((n) => n >= 50 && n <= 750).length >= y.length - 1) {
      const name = titleCase(r.label.replace(/\b(tees?|yards?|yds|yardage)\b/gi, "").trim()) || `Tee ${tees.length + 1}`;
      if (!tees.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
        tees.push({ name, yardages: y, rating: r.rating, slope: r.slope });
      }
    }
  }
  if (!par) throw new Error("Couldn't find a PAR row with 9 or 18 holes. Copy the whole scorecard, including the row labels.");
  return { par, strokeIndex: strokeIndex && strokeIndex.length >= par.length ? strokeIndex.slice(0, par.length) : null, tees };
}
