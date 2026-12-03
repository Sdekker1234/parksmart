// Controle: geeft onze eigen routeberekening (scripts/router.js) ongeveer dezelfde loopafstand als de
// routeservice van OpenStreetMap, op de 497 echte routes? Pas als dat zo is, gebruiken we hem voor training.
// Gebruik: node scripts/check-router.js
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRouter } from './router.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const router = await loadRouter(path.join(root, '.cache', 'netwerk.json'));
const { routes } = JSON.parse(await readFile(path.join(root, 'data', 'training', 'looptijd', 'looproutes.json'), 'utf8'));
const byDest = new Map();
for (const r of routes) {
  if (!byDest.has(r.dest.id)) byDest.set(r.dest.id, []);
  byDest.get(r.dest.id).push(r);
}
const diffs = [];
for (const list of byDest.values()) {
  const s = router.snap(list[0].dest);
  if (!s) continue;
  const dist = router.distancesFrom(s.node);
  for (const r of list) {
    const t = router.snap(r.to);
    if (!t || !Number.isFinite(dist[t.node])) continue;
    diffs.push({ ours: dist[t.node], osrm: r.routeM, r });
  }
}
const minDiff = diffs.map((d) => Math.abs(Math.round(d.ours / 80) - Math.round(d.osrm / 80)));
const rel = diffs.map((d) => d.ours / d.osrm).sort((a, b) => a - b);
console.log(`Netwerk: ${router.size} punten, grootste samenhangende deel ${router.mainSize}`);
console.log(`Vergeleken: ${diffs.length} van ${routes.length} routes`);
console.log(`Verhouding eigen / routeservice: mediaan ${rel[Math.floor(rel.length / 2)].toFixed(3)}, 10% ${rel[Math.floor(rel.length * 0.1)].toFixed(3)}, 90% ${rel[Math.floor(rel.length * 0.9)].toFixed(3)}`);
console.log(`In minuten lopen: ${Math.round((minDiff.filter((x) => x === 0).length / minDiff.length) * 100)}% precies gelijk, ${Math.round((minDiff.filter((x) => x <= 1).length / minDiff.length) * 100)}% binnen 1 min, gemiddeld ${(minDiff.reduce((a, b) => a + b, 0) / minDiff.length).toFixed(2)} min verschil`);
const worst = diffs.sort((a, b) => Math.abs(b.ours - b.osrm) - Math.abs(a.ours - a.osrm)).slice(0, 6);
for (const w of worst) console.log(`  ${w.r.to.name} -> ${w.r.dest.label}: eigen ${Math.round(w.ours)} m, routeservice ${w.r.routeM} m`);
