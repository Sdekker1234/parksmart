// Traint het model dat de looptijd voorspelt (voorspellen op tabeldata). Elke route is een rij in een tabel:
// kenmerken (afstand hemelsbreed, hoe vaak je water/spoor/snelweg oversteekt, hoe ver de dichtstbijzijnde
// brug/tunnel/overweg is, hoe ver bestemming en parkeerplek van een pad liggen) en de uitkomst (de loopafstand).
// Het model is een lineaire regressie, dus je kunt per kenmerk zien wat het kost.
//
// Trainingsdata: duizenden routes die we zelf hebben uitgerekend op het looppadennetwerk van OpenStreetMap
// (scripts/routes-zelf.js). Toets: de 497 echte routes van de routeservice (scripts/collect-looproutes.js),
// naar bestemmingen waar de training niet in de buurt kwam. Daarnaast kruisvalidatie per bestemming op de
// trainingsdata. We vergelijken met de vuistregel die de app eerst gebruikte (hemelsbreed × 1,25).
// Schrijft data/snapshot/looptijd.json (model + vereenvoudigde obstakels + padenkaart) en meting.json.
// Gebruik: node scripts/train-looptijd.js
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITY, WALK } from '../server/config.js';
import { prepareGeo, walkFeatures, predictMeters, FEATURES, buildPathGrid } from '../server/walk.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data', 'training', 'looptijd');
const zelf = JSON.parse(await readFile(path.join(dir, 'routes-zelf.json'), 'utf8')).routes;
const echt = JSON.parse(await readFile(path.join(dir, 'looproutes.json'), 'utf8')).routes;
const obst = JSON.parse(await readFile(path.join(dir, 'obstakels.json'), 'utf8'));
const net = JSON.parse(await readFile(path.join(root, '.cache', 'netwerk.json'), 'utf8'));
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
// Padenkaart: in welke vakjes van 25 m ligt een weg of pad (om te zien hoe ver een punt van een pad ligt)
const pathGrid = buildPathGrid(net, origin);
const geo = prepareGeo({ barriers, passages, pathGrid }, origin);

// ---------- De tabellen ----------
// Weg: routes waarvan een punt heel ver van een pad ligt (dan meet je iets anders), en routes die korter zijn
// dan hemelsbreed (kan niet, dus een meetfout).
function table(routes) {
  const rows = [];
  let dropped = 0;
  for (const r of routes) {
    if ((r.to.snapM ?? 0) > 150 || (r.dest.snapM ?? 0) > 150 || r.routeM < r.straightM * 0.9) {
      dropped++;
      continue;
    }
    rows.push({ x: walkFeatures(r.to, r.dest, geo), y: r.routeM, group: r.dest.id, r });
  }
  return { rows, dropped };
}
const train = table(zelf);
const test = table(echt);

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
// Een oversteek of een pad verder weg kan je nooit sneller maken. Krijgt een kenmerk toch een negatief
// gewicht, dan laten we dat kenmerk weg en trainen we opnieuw.
function fitPhysical(data, allowed = null) {
  const D = data[0].x.length;
  const use = new Set(Array.from({ length: D }, (_, i) => i).filter((i) => !allowed || allowed.includes(i)));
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

const minutes = (m) => Math.max(1, Math.round(m / MIN));
function score(pairs) {
  const err = pairs.map(([p, y]) => minutes(p) - minutes(y));
  const abs = err.map(Math.abs);
  const pct = (n) => Math.round((n / abs.length) * 1000) / 10;
  return {
    n: abs.length,
    gemFoutMin: Math.round((abs.reduce((a, b) => a + b, 0) / abs.length) * 100) / 100,
    binnen1Min: pct(abs.filter((e) => e <= 1).length),
    binnen2Min: pct(abs.filter((e) => e <= 2).length),
    vijfOfMeerMis: pct(abs.filter((e) => e >= 5).length),
    teKort: pct(err.filter((e) => e <= -3).length), // 3+ min korter dan echt: gevaarlijkst
    gemAfwijkingMin: Math.round((err.reduce((a, b) => a + b, 0) / err.length) * 100) / 100,
  };
}
const median = (a) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
const BASE = [0, 1, 2, 3, 4, 5, 6]; // zonder de padenkaart-kenmerken
const ALL = FEATURES.map((_, i) => i);
const methods = {
  vuistregel: () => ({ predict: (x) => x[0] * WALK.detourFactor }),
  vasteFactor: (tr) => {
    const f = median(tr.map((r) => r.y / r.x[0]));
    return { predict: (x) => x[0] * f };
  },
  alleenAfstand: (tr) => {
    const m = fitPhysical(tr, [0]);
    return { predict: (x) => predictMeters(m, x) };
  },
  modelZonderPaden: (tr) => {
    const m = fitPhysical(tr, BASE);
    return { predict: (x) => predictMeters(m, x) };
  },
  model: (tr) => {
    const m = fitPhysical(tr, ALL);
    return { predict: (x) => predictMeters(m, x) };
  },
};

// ---------- 1. Kruisvalidatie op de zelf uitgerekende routes (per bestemming) ----------
const groups = [...new Set(train.rows.map((r) => r.group))];
let s = 20261203;
const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const foldOf = new Map(groups.map((g) => [g, Math.floor(rand() * 5)]));
const cv = {};
for (const [name, make] of Object.entries(methods)) {
  const pairs = [];
  for (let f = 0; f < 5; f++) {
    const m = make(train.rows.filter((r) => foldOf.get(r.group) !== f));
    for (const r of train.rows.filter((q) => foldOf.get(q.group) === f)) pairs.push([m.predict(r.x), r.y]);
  }
  cv[name] = score(pairs);
}

// ---------- 2. Toets op de echte routes van de routeservice (nooit gebruikt om te leren) ----------
const toets = {};
for (const [name, make] of Object.entries(methods)) {
  const m = make(train.rows);
  toets[name] = score(test.rows.map((r) => [m.predict(r.x), r.y]));
}

// ---------- Eindmodel op alle zelf uitgerekende routes ----------
const final = fitPhysical(train.rows, ALL);
const crossing = train.rows.filter((r) => r.x[1] + r.x[2] + r.x[3] > 0).length;
const meta = {
  origin,
  features: FEATURES,
  coef: final.coef.map((c) => Math.round(c * 10000) / 10000),
  intercept: Math.round(final.intercept * 10) / 10,
  weggelaten: final.dropped.map((i) => FEATURES[i]),
  barriers: barriers.map((b) => ({ kind: b.kind, pts: b.pts })),
  passages,
  pathGrid,
  trainedAt: new Date().toISOString(),
  counts: {
    routes: train.rows.length,
    bestemmingen: groups.length,
    weggelaten: train.dropped,
    metOversteek: crossing,
    toetsRoutes: test.rows.length,
    toetsBestemmingen: new Set(test.rows.map((r) => r.group)).size,
    obstakels: barriers.length,
    doorgangen: passages.length,
    netwerkWegen: net.ways.length,
  },
  metrics: { toets, kruisvalidatie: cv },
};
await writeFile(path.join(root, 'data', 'snapshot', 'looptijd.json'), JSON.stringify({ savedAt: Date.now(), data: meta }));
await writeFile(
  path.join(dir, 'meting.json'),
  JSON.stringify({ wanneer: meta.trainedAt, counts: meta.counts, toets, kruisvalidatie: cv, model: { features: FEATURES, coef: meta.coef, intercept: meta.intercept, weggelaten: meta.weggelaten } }, null, 2),
);

const line = (k, v) => `  ${k.padEnd(17)} gem. ${v.gemFoutMin} min mis · binnen 1 min ${v.binnen1Min}% · binnen 2 min ${v.binnen2Min}% · 5+ min mis ${v.vijfOfMeerMis}% · 3+ min te kort ${v.teKort}% · gem. afwijking ${v.gemAfwijkingMin} min`;
console.log(`Training: ${train.rows.length} zelf uitgerekende routes van ${groups.length} bestemmingen (${train.dropped} weggelaten). Toets: ${test.rows.length} echte routes van ${meta.counts.toetsBestemmingen} andere bestemmingen.`);
console.log('Toets op de echte routes van de routeservice:');
for (const [k, v] of Object.entries(toets)) console.log(line(k, v));
console.log('Kruisvalidatie op de zelf uitgerekende routes:');
for (const [k, v] of Object.entries(cv)) console.log(line(k, v));
console.log(`Model: ${meta.intercept} m + ${FEATURES.map((f, i) => `${meta.coef[i]} × ${f}`).filter((_, i) => meta.coef[i]).join(' + ')}${meta.weggelaten.length ? ` (weggelaten: ${meta.weggelaten.join(', ')})` : ''}`);
console.log(`Opgeslagen: data/snapshot/looptijd.json (${Math.round(JSON.stringify(meta).length / 1024)} kB)`);
