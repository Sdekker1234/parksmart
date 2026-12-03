// Rekent zelf duizenden looproutes uit als trainingsdata voor het looptijdmodel, op het looppadennetwerk van
// OpenStreetMap (scripts/collect-netwerk.js + scripts/router.js). Geen enkele externe dienst nodig.
// Bestemmingen: bedrijven en bekende plekken uit onze eigen data. Per bestemming de parkeeropties die
// ParkSmart zou tonen. De 50 bestemmingen van de echte routeservice-routes (looproutes.json) en alles binnen
// 300 m daarvan laten we eruit: die routes zijn de onafhankelijke toets.
// Schrijft data/training/looptijd/routes-zelf.json. Gebruik: node scripts/routes-zelf.js [aantal bestemmingen]
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRdw, uuidByArea } from '../server/rdw.js';
import { loadSpdp } from '../server/spdp.js';
import { loadOsm } from '../server/osm.js';
import { loadPlaces } from '../server/places.js';
import { search } from '../server/search.js';
import { CITY, LANDMARKS, SEARCH } from '../server/config.js';
import { haversine } from '../server/geo.js';
import { loadRouter } from './router.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data', 'training', 'looptijd');
const N = Number(process.argv[2]) || 800;
const PER_DEST = 20;
let seed = 20261203;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const shuffle = (a) => a.map((x) => [rand(), x]).sort((p, q) => p[0] - q[0]).map(([, x]) => x);

const router = await loadRouter(path.join(root, '.cache', 'netwerk.json'));
await loadRdw({ fast: true });
const extra = [...uuidByArea().entries()].filter(([id]) => id.startsWith(`${CITY.areaManagerId}_`)).map(([, u]) => u);
await Promise.all([loadSpdp(extra, { fast: true }), loadOsm({ fast: true }), loadPlaces({ fast: true })]);

const toets = JSON.parse(await readFile(path.join(dir, 'looproutes.json'), 'utf8')).routes;
const toetsDest = [...new Map(toets.map((r) => [r.dest.id, r.dest])).values()];
const b = CITY.osmBBox;
const inBox = (p) => p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east;
const farFromToets = (p) => toetsDest.every((t) => haversine(t, p) > 300);
const rawPlaces = JSON.parse(await readFile(path.join(root, 'data', 'snapshot', 'places.json'), 'utf8')).data;
const candidates = shuffle([
  ...LANDMARKS.map((l) => ({ id: l.id, label: l.label, lat: l.lat, lon: l.lon })),
  ...rawPlaces.map((p) => ({ id: p.id, label: p.name, lat: p.lat, lon: p.lon })),
]).filter((p) => inBox(p) && farFromToets(p));
// Niet twee bestemmingen binnen 50 m van elkaar (anders lijken de routes te veel op elkaar)
const dests = [];
for (const c of candidates) {
  if (dests.length >= N) break;
  if (dests.some((d) => haversine(d, c) < 50)) continue;
  dests.push(c);
}

const arrival = new Date(Date.UTC(2026, 11, 9, 13, 0));
const routes = [];
const t0 = Date.now();
for (const [i, dest] of dests.entries()) {
  const options = (await search({ dest, arrival, durationMin: 120, names: false })).filter((o) => o.walk && !o.shuttle && !o.walk.insideZone && o.walk.straightM >= 30 && o.walk.straightM <= SEARCH.walkRadiusM);
  const uniq = [...new Map(options.map((o) => [o.id, o])).values()].sort((x, y) => x.walk.straightM - y.walk.straightM);
  const pick = [...uniq.slice(0, 7), ...shuffle(uniq.slice(7)).slice(0, PER_DEST - 7)];
  const s = router.snap(dest);
  if (!s || !pick.length) continue;
  const dist = router.distancesFrom(s.node, SEARCH.walkRadiusM * 2.5);
  for (const o of pick) {
    const t = router.snap(o);
    if (!t || !Number.isFinite(dist[t.node])) continue;
    routes.push({
      dest: { id: dest.id, label: dest.label, lat: dest.lat, lon: dest.lon, snapM: Math.round(s.dist) },
      to: { id: o.id, type: o.type, name: o.name, lat: o.lat, lon: o.lon, snapM: Math.round(t.dist) },
      straightM: Math.round(o.walk.straightM),
      routeM: Math.round(dist[t.node]),
    });
  }
  if ((i + 1) % 100 === 0) console.log(`  ${i + 1}/${dests.length} bestemmingen, ${routes.length} routes (${Math.round((Date.now() - t0) / 1000)} s)`);
}
await writeFile(path.join(dir, 'routes-zelf.json'), JSON.stringify({ bron: 'Zelf uitgerekend (kortste route) op het looppadennetwerk van OpenStreetMap (ODbL)', gemaakt: new Date().toISOString(), aantal: routes.length, bestemmingen: new Set(routes.map((r) => r.dest.id)).size, routes }));
console.log(`Klaar: ${routes.length} routes van ${new Set(routes.map((r) => r.dest.id)).size} bestemmingen in ${Math.round((Date.now() - t0) / 1000)} s.`);
