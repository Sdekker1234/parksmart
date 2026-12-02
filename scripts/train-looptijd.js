// Traint het model dat de looptijd voorspelt (voorspellen op tabeldata), op echte looproutes in Den Bosch
// (scripts/collect-looproutes.js). Elke route is een rij in een tabel: kenmerken (afstand hemelsbreed, hoe vaak
// je water/spoor/snelweg oversteekt, hoe ver de dichtstbijzijnde brug/tunnel/overweg is) en de uitkomst
// (de echte loopafstand). Het model is een lineaire regressie, dus je kunt per kenmerk zien wat het kost.
//
// Eerlijk meten: 5-voudige kruisvalidatie, waarbij alle routes naar dezelfde bestemming samen in één deel
// zitten. Het model wordt dus steeds getest op bestemmingen die het niet heeft gezien. We vergelijken met de
// vuistregel die de app eerst gebruikte (hemelsbreed × 1,25).
// Schrijft data/snapshot/looptijd.json (model + vereenvoudigde obstakels) en data/training/looptijd/meting.json.
// Gebruik: node scripts/train-looptijd.js
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITY, WALK } from '../server/config.js';
import { prepareGeo, walkFeatures, predictMeters, FEATURES } from '../server/walk.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data', 'training', 'looptijd');
const { routes } = JSON.parse(await readFile(path.join(dir, 'looproutes.json'), 'utf8'));
const obst = JSON.parse(await readFile(path.join(dir, 'obstakels.json'), 'utf8'));
const MIN = WALK.speedMPerMin;

// ---------- Obstakels vereenvoudigen (Douglas-Peucker, 12 m), zodat het bestand klein blijft ----------
const origin = CITY.center;
const kx = Math.cos((origin.lat * Math.PI) / 180) * 111320;
const ky = 110574;
function simplify(pts, tol = 12) {
  const xy = pts.map(([lat, lon]) => [(lon - origin.lon) * kx, (lat - origin.lat) * ky]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let best = -1;
    let bi = -1;
    const [ax, ay] = xy[s];
    const [bx, by] = xy[e];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs((bx - ax) * (ay - xy[i][1]) - (ax - xy[i][0]) * (by - ay)) / len;
      if (d > best) [best, bi] = [d, i];
    }
    if (best > tol) {
      keep[bi] = 1;
      stack.push([s, bi], [bi, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
const barriers = obst.barriers.map((b) => ({ kind: b.kind, pts: simplify(b.pts) })).filter((b) => b.pts.length >= 2);
const passages = obst.passages;
const geo = prepareGeo({ barriers, passages }, origin);

// ---------- De tabel: kenmerken en uitkomst per route ----------
// Weg: routes waarvan het begin- of eindpunt ver van een pad ligt (dan meet de routeservice iets anders),
// en routes die korter zijn dan hemelsbreed (kan niet, dus een meetfout).
const rows = [];
let dropped = 0;
for (const r of routes) {
  if ((r.to.snapM ?? 0) > 150 || (r.dest.snapM ?? 0) > 150 || r.routeM < r.straightM * 0.9) {
    dropped++;
    continue;
  }
  const x = walkFeatures(r.to, r.dest, geo);
  rows.push({ x, y: r.routeM, group: r.dest.id, r });
}

// ---------- Lineaire regressie (kleinste kwadraten met een klein beetje ridge) ----------
function fit(data, lambda = 1) {
  const D = data[0].x.length + 1;
  const A = Array.from({ length: D }, () => new Float64Array(D));
  const bvec = new Float64Array(D);
  for (const { x, y } of data) {
    const v = [1, ...x];
    for (let i = 0; i < D; i++) {
      bvec[i] += v[i] * y;
      for (let j = 0; j < D; j++) A[i][j] += v[i] * v[j];
    }
  }
  for (let i = 1; i < D; i++) A[i][i] += lambda;
  // Gauss-eliminatie
  const M = A.map((row, i) => [...row, bvec[i]]);
  for (let c = 0; c < D; c++) {
    let p = c;
    for (let r = c + 1; r < D; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < D; r++) {
      if (r === c || !M[c][c]) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= D; k++) M[r][k] -= f * M[c][k];
    }
  }
  const w = M.map((row, i) => row[D] / row[i]);
  return { intercept: w[0], coef: w.slice(1) };
}

// Een oversteek kan je nooit sneller maken. Krijgt een kenmerk toch een negatief gewicht (te weinig
// voorbeelden, of het hangt samen met een ander kenmerk), dan laten we dat kenmerk weg en trainen opnieuw.
function fitPhysical(data) {
  const D = data[0].x.length;
  const use = new Set(Array.from({ length: D }, (_, i) => i));
  for (;;) {
    const idx = [...use];
    const m = fit(data.map((r) => ({ x: idx.map((i) => r.x[i]), y: r.y })));
    const coef = new Array(D).fill(0);
    idx.forEach((i, k) => (coef[i] = m.coef[k]));
    const bad = idx.filter((i) => i > 0 && coef[i] < 0).sort((p, q) => coef[p] - coef[q])[0];
    if (bad === undefined) return { intercept: m.intercept, coef, dropped: Array.from({ length: D }, (_, i) => i).filter((i) => !use.has(i)) };
    use.delete(bad);
  }
}

// ---------- Kruisvalidatie per bestemming ----------
const groups = [...new Set(rows.map((r) => r.group))];
let s = 20261202;
const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const foldOf = new Map(groups.map((g) => [g, Math.floor(rand() * 5)]));
const median = (a) => {
  const b = [...a].sort((p, q) => p - q);
  return b[Math.floor(b.length / 2)];
};
const methods = { vuistregel: [], vasteFactor: [], alleenAfstand: [], model: [] };
for (let f = 0; f < 5; f++) {
  const train = rows.filter((r) => foldOf.get(r.group) !== f);
  const test = rows.filter((r) => foldOf.get(r.group) === f);
  const factor = median(train.map((r) => r.y / r.x[0]));
  const onlyD = fit(train.map((r) => ({ x: [r.x[0]], y: r.y })));
  const full = fitPhysical(train);
  for (const r of test) {
    methods.vuistregel.push([r.x[0] * WALK.detourFactor, r.y]);
    methods.vasteFactor.push([r.x[0] * factor, r.y]);
    methods.alleenAfstand.push([predictMeters(onlyD, [r.x[0]]), r.y]);
    methods.model.push([predictMeters(full, r.x), r.y]);
  }
}
const minutes = (m) => Math.max(1, Math.round(m / MIN));
function score(pairs) {
  const err = pairs.map(([p, y]) => minutes(p) - minutes(y));
  const abs = err.map(Math.abs);
  return {
    gemFoutMin: Math.round((abs.reduce((a, b) => a + b, 0) / abs.length) * 100) / 100,
    binnen1Min: Math.round((abs.filter((e) => e <= 1).length / abs.length) * 1000) / 10,
    binnen2Min: Math.round((abs.filter((e) => e <= 2).length / abs.length) * 1000) / 10,
    vijfOfMeerMis: Math.round((abs.filter((e) => e >= 5).length / abs.length) * 1000) / 10,
    teKort: Math.round((err.filter((e) => e <= -3).length / err.length) * 1000) / 10, // 3+ min korter dan echt: gevaarlijkst
    gemAfwijkingMin: Math.round((err.reduce((a, b) => a + b, 0) / err.length) * 100) / 100,
  };
}
const results = Object.fromEntries(Object.entries(methods).map(([k, v]) => [k, score(v)]));

// ---------- Eindmodel op alle routes ----------
const final = fitPhysical(rows);
const crossing = rows.filter((r) => r.x[1] + r.x[2] + r.x[3] > 0).length;
const meta = {
  origin,
  features: FEATURES,
  coef: final.coef.map((c) => Math.round(c * 10000) / 10000),
  intercept: Math.round(final.intercept * 10) / 10,
  weggelaten: final.dropped.map((i) => FEATURES[i]),
  barriers: barriers.map((b) => ({ kind: b.kind, pts: b.pts })),
  passages,
  trainedAt: new Date().toISOString(),
  counts: { routes: rows.length, bestemmingen: groups.length, weggelaten: dropped, metOversteek: crossing, obstakels: barriers.length, doorgangen: passages.length },
  metrics: results,
};
await writeFile(path.join(root, 'data', 'snapshot', 'looptijd.json'), JSON.stringify({ savedAt: Date.now(), data: meta }));
await writeFile(path.join(dir, 'meting.json'), JSON.stringify({ wanneer: meta.trainedAt, counts: meta.counts, kruisvalidatie: results, model: { features: FEATURES, coef: meta.coef, intercept: meta.intercept, weggelaten: meta.weggelaten } }, null, 2));

console.log(`Routes: ${rows.length} van ${groups.length} bestemmingen (${dropped} weggelaten), ${crossing} met een oversteek van water, spoor of snelweg.`);
console.log('Kruisvalidatie (getest op bestemmingen die het model niet zag), fout in minuten lopen:');
for (const [k, v] of Object.entries(results)) console.log(`  ${k.padEnd(14)} gem. ${v.gemFoutMin} min mis · binnen 1 min ${v.binnen1Min}% · binnen 2 min ${v.binnen2Min}% · 5+ min mis ${v.vijfOfMeerMis}% · 3+ min te kort ${v.teKort}% · gem. afwijking ${v.gemAfwijkingMin} min`);
console.log(`Model: ${meta.intercept} m + ${FEATURES.map((f, i) => `${meta.coef[i]} × ${f}`).join(' + ')}${final.dropped.length ? ` (weggelaten: ${final.dropped.map((i) => FEATURES[i]).join(', ')})` : ''}`);
const size = JSON.stringify(meta).length;
console.log(`Opgeslagen: data/snapshot/looptijd.json (${Math.round(size / 1024)} kB, ${barriers.length} obstakels, ${passages.length} doorgangen)`);
