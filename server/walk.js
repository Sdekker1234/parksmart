// Looptijd voorspellen: hoe ver is het echt lopen van een parkeerplek naar je bestemming?
// Hemelsbreed × 1,25 klopt in Den Bosch vaak niet: wie aan de andere kant van de Dommel, het spoor of de
// A2 parkeert, loopt om naar een brug of tunnel. Daarom een model dat we zelf hebben getraind op echte
// looproutes (scripts/train-looptijd.js), met kenmerken die je op de kaart kunt zien: de afstand, hoe vaak
// je water, spoor of een snelweg oversteekt, en hoe ver de dichtstbijzijnde brug, tunnel of overweg is.
// Het model draait in de browser en heeft geen internet nodig. Zonder model: de oude vuistregel.
import { WALK } from './config.js';
import { haversine } from './geo.js';
import { loadWithFallback } from './cache.js';

export const KINDS = ['water', 'spoor', 'snelweg'];
export const PASS_CAP_M = 1500; // verder dan dit naar een doorgang telt niet zwaarder mee
export const FEATURES = ['afstand', ...KINDS.map((k) => `oversteken ${k}`), ...KINDS.map((k) => `afstand tot doorgang ${k}`), 'afstand tot pad bij bestemming', 'afstand tot pad bij parkeerplek'];
export const PATH_CELL_M = 25; // padenkaart: vakjes van 25 bij 25 meter
export const PATH_CAP_M = 300; // verder dan dit van een pad telt niet zwaarder mee

// Padenkaart maken (alleen bij het trainen): in welke vakjes ligt een weg of pad uit het looppadennetwerk
export function buildPathGrid({ nodes, ways }, origin) {
  const kx = kLon(origin.lat);
  const pts = {};
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [id, [lat, lon]] of Object.entries(nodes)) {
    const x = (lon - origin.lon) * kx;
    const y = (lat - origin.lat) * K_LAT;
    pts[id] = [x, y];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const C = PATH_CELL_M;
  const x0 = Math.floor(minX / C);
  const y0 = Math.floor(minY / C);
  const w = Math.floor(maxX / C) - x0 + 1;
  const h = Math.floor(maxY / C) - y0 + 1;
  const bits = new Uint8Array(Math.ceil((w * h) / 8));
  const set = (x, y) => {
    const i = (Math.floor(y / C) - y0) * w + (Math.floor(x / C) - x0);
    bits[i >> 3] |= 1 << (i & 7);
  };
  for (const way of ways) {
    for (let k = 0; k < way.n.length - 1; k++) {
      const a = pts[way.n[k]];
      const b = pts[way.n[k + 1]];
      if (!a || !b) continue;
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (C / 2)));
      for (let s = 0; s <= steps; s++) set(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps);
    }
  }
  return { cell: C, x0, y0, w, h, bits: Buffer.from(bits).toString('base64') };
}

function decodeBits(b64) {
  if (typeof atob === 'function') return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

let state = null;

// Lokale projectie naar meters rond een punt (klein gebied, dus vlak genoeg)
const K_LAT = 110574;
const kLon = (lat) => Math.cos((lat * Math.PI) / 180) * 111320;

// Obstakels en doorgangen klaarzetten: lijnen in meters met een omhullende rechthoek, doorgangen in een raster
export function prepareGeo({ barriers = [], passages = [], pathGrid = null }, origin = { lat: 51.69, lon: 5.3 }) {
  const kx = kLon(origin.lat);
  const P = (lat, lon) => [(lon - origin.lon) * kx, (lat - origin.lat) * K_LAT];
  const lines = barriers.map((b) => {
    const pts = b.pts.map(([lat, lon]) => P(lat, lon));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return { kind: b.kind, pts, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  });
  const CELL = 250;
  const grid = new Map();
  for (const [lat, lon] of passages) {
    const [x, y] = P(lat, lon);
    const key = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push([x, y]);
  }
  const paths = pathGrid ? { ...pathGrid, bits: decodeBits(pathGrid.bits) } : null;
  return { origin, kx, P, lines, grid, CELL, paths };
}

// Hoe ver ligt een punt van de dichtstbijzijnde weg of pad (volgens de padenkaart)? Zonder kaart: 0.
function pathDistance(geo, x, y) {
  const g = geo.paths;
  if (!g) return 0;
  const cx = Math.floor(x / g.cell) - g.x0;
  const cy = Math.floor(y / g.cell) - g.y0;
  const has = (i, j) => i >= 0 && j >= 0 && i < g.w && j < g.h && (g.bits[(j * g.w + i) >> 3] >> ((j * g.w + i) & 7)) & 1;
  if (has(cx, cy)) return 0;
  const maxR = Math.ceil(PATH_CAP_M / g.cell);
  let best = PATH_CAP_M;
  for (let r = 1; r <= maxR; r++) {
    for (let i = cx - r; i <= cx + r; i++) {
      for (let j = cy - r; j <= cy + r; j++) {
        if (Math.max(Math.abs(i - cx), Math.abs(j - cy)) !== r || !has(i, j)) continue;
        const d = Math.hypot((i + g.x0 + 0.5) * g.cell - x, (j + g.y0 + 0.5) * g.cell - y);
        if (d < best) best = d;
      }
    }
    if (best < r * g.cell) break; // verder weg kan niets dichterbij liggen
  }
  return best;
}

// Snijpunt van twee lijnstukken (of null)
function intersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / den;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [ax + t * rx, ay + t * ry];
}

// Afstand tot de dichtstbijzijnde brug, tunnel of overweg (gezocht in het raster, tot PASS_CAP_M)
function nearestPassage(geo, x, y) {
  const { grid, CELL } = geo;
  const cx = Math.floor(x / CELL);
  const cy = Math.floor(y / CELL);
  const r = Math.ceil(PASS_CAP_M / CELL);
  let best = PASS_CAP_M;
  for (let i = cx - r; i <= cx + r; i++) {
    for (let j = cy - r; j <= cy + r; j++) {
      for (const [px, py] of grid.get(`${i},${j}`) ?? []) {
        const d = Math.hypot(px - x, py - y);
        if (d < best) best = d;
      }
    }
  }
  return best;
}

// Oversteken die dichter dan dit bij elkaar liggen, tellen als één (een spoorbundel van 8 sporen, of een
// rivier die zowel als lijn als als wateroppervlak in OpenStreetMap staat)
export const GROUP_M = 80;

// Kenmerken van één looptocht a -> b (hemelsbreed lijnstuk)
export function walkFeatures(a, b, geo) {
  const straight = haversine(a, b);
  const [ax, ay] = geo.P(a.lat, a.lon);
  const [bx, by] = geo.P(b.lat, b.lon);
  const box = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  const hits = { water: [], spoor: [], snelweg: [] };
  for (const line of geo.lines) {
    if (line.box[0] > box[2] || line.box[2] < box[0] || line.box[1] > box[3] || line.box[3] < box[1]) continue;
    const pts = line.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const hit = intersect(ax, ay, bx, by, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
      if (hit) hits[line.kind].push({ along: Math.hypot(hit[0] - ax, hit[1] - ay), x: hit[0], y: hit[1] });
    }
  }
  const n = {};
  const pass = {};
  for (const k of KINDS) {
    const list = hits[k].sort((p, q) => p.along - q.along);
    n[k] = 0;
    pass[k] = 0;
    for (let i = 0; i < list.length; ) {
      let j = i;
      while (j + 1 < list.length && list[j + 1].along - list[j].along <= GROUP_M) j++;
      const mid = list[Math.floor((i + j) / 2)];
      n[k]++;
      pass[k] += nearestPassage(geo, mid.x, mid.y);
      i = j + 1;
    }
  }
  return [straight, ...KINDS.map((k) => n[k]), ...KINDS.map((k) => pass[k]), pathDistance(geo, bx, by), pathDistance(geo, ax, ay)];
}

// Voorspelde loopafstand in meters: lineair model op de kenmerken, nooit korter dan hemelsbreed
export function predictMeters(model, x) {
  let m = model.intercept;
  for (let i = 0; i < x.length; i++) m += (model.coef[i] ?? 0) * x[i];
  return Math.max(x[0], m);
}

// Het model staat alleen in de momentopname (er is geen live bron), dus altijd 'fast' laden
export async function loadWalk() {
  try {
    const s = await loadWithFallback('looptijd', Infinity, async () => {
      throw new Error('alleen uit de momentopname');
    }, { fast: true });
    const d = s.data;
    state = { model: { coef: d.coef, intercept: d.intercept }, geo: prepareGeo(d, d.origin), meta: { trainedAt: d.trainedAt, routes: d.counts?.routes } };
  } catch {
    state = null; // dan de vuistregel
  }
  return state;
}

export const walkStatus = () => (state ? { model: true, ...state.meta } : { model: false });

// Geschatte looptocht van een parkeerplek p naar de bestemming
export function walkEstimate(dest, p) {
  const straight = haversine(dest, p);
  if (!state) return { straightM: Math.round(straight), meters: Math.round(straight * WALK.detourFactor), method: 'vuistregel' };
  const x = walkFeatures(p, dest, state.geo);
  return { straightM: Math.round(straight), meters: Math.round(predictMeters(state.model, x)), method: 'model' };
}
