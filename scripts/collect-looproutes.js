// Verzamelt trainingsdata voor het voorspellen van de looptijd (scripts/train-looptijd.js):
//   1. Echte looproutes: voor ±300 bestemmingen in Den Bosch (bedrijven en bekende plekken uit onze eigen
//      data) de parkeeropties die ParkSmart zou tonen, met de echte loopafstand van de routeservice van
//      OpenStreetMap (routing.openstreetmap.de, dezelfde als de app). Eén verzoek per bestemming
//      (table-service), met een pauze ertussen, zodat we deze gratis dienst niet overbelasten.
//   2. Obstakels voor voetgangers uit OpenStreetMap: water, spoor en snelwegen, en de plekken waar je
//      eroverheen of eronderdoor kunt (bruggen, tunnels, overwegen).
// Schrijft data/training/looptijd/looproutes.json en obstakels.json. Kan halverwege stoppen en verder.
// Gebruik: node scripts/collect-looproutes.js [aantal bestemmingen, standaard 300]
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRdw, uuidByArea } from '../server/rdw.js';
import { loadSpdp } from '../server/spdp.js';
import { loadOsm, overpass } from '../server/osm.js';
import { loadPlaces } from '../server/places.js';
import { search } from '../server/search.js';
import { CITY, LANDMARKS, SEARCH } from '../server/config.js';
import { haversine } from '../server/geo.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'data', 'training', 'looptijd');
await mkdir(outDir, { recursive: true });
const exists = (p) => stat(p).then(() => true, () => false);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const N = Number(process.argv[2]) || 300;

// Vaste willekeur, zodat dezelfde run dezelfde bestemmingen kiest
let seed = 20261202;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const shuffle = (a) => a.map((x) => [rand(), x]).sort((p, q) => p[0] - q[0]).map(([, x]) => x);

// ---------- 2. Obstakels (eerst, want klein) ----------
const obstFile = path.join(outDir, 'obstakels.json');
if (!(await exists(obstFile))) {
  const b = CITY.osmBBox;
  const box = `(${b.south},${b.west},${b.north},${b.east})`;
  console.log('OpenStreetMap: water, spoor en snelwegen ophalen...');
  const lines = await overpass(
    `[out:json][timeout:120];(way["waterway"~"^(river|canal)$"]${box};way["railway"="rail"]["usage"!~"industrial|military"]${box};way["highway"~"^(motorway|trunk)$"]${box};way["natural"="water"]["name"]${box};);out geom tags;`,
    { timeoutMs: 150000 },
  );
  const kindOf = (t) => (t.waterway || t.natural === 'water' ? 'water' : t.railway ? 'spoor' : 'snelweg');
  const barriers = lines
    .filter((e) => e.geometry?.length >= 2 && !(e.tags?.tunnel && e.tags.tunnel !== 'no') && !(e.tags?.bridge && e.tags.bridge !== 'no' && e.tags.railway))
    .map((e) => ({ kind: kindOf(e.tags ?? {}), name: e.tags?.name ?? null, pts: e.geometry.map((g) => [Math.round(g.lat * 1e5) / 1e5, Math.round(g.lon * 1e5) / 1e5]) }));
  console.log('OpenStreetMap: bruggen, tunnels en overwegen ophalen...');
  const passEls = await overpass(
    `[out:json][timeout:120];(way["highway"]["highway"!~"^(motorway|trunk|motorway_link|trunk_link|construction|proposed)$"]["bridge"]["bridge"!="no"]${box};way["highway"]["highway"!~"^(motorway|trunk|construction|proposed)$"]["tunnel"]["tunnel"!="no"]${box};node["railway"~"^(level_crossing|crossing)$"]${box};);out center;`,
    { timeoutMs: 150000 },
  );
  const passages = passEls.map((e) => [Math.round((e.lat ?? e.center?.lat) * 1e5) / 1e5, Math.round((e.lon ?? e.center?.lon) * 1e5) / 1e5]).filter(([a, o]) => Number.isFinite(a) && Number.isFinite(o));
  await writeFile(obstFile, JSON.stringify({ bron: 'OpenStreetMap (ODbL), via Overpass API', opgehaald: new Date().toISOString(), barriers, passages }));
  console.log(`  ${barriers.length} obstakels (${['water', 'spoor', 'snelweg'].map((k) => `${k} ${barriers.filter((x) => x.kind === k).length}`).join(', ')}), ${passages.length} doorgangen`);
}

// ---------- 1. Echte looproutes ----------
await loadRdw({ fast: true });
const extra = [...uuidByArea().entries()].filter(([id]) => id.startsWith(`${CITY.areaManagerId}_`)).map(([, u]) => u);
await Promise.all([loadSpdp(extra, { fast: true }), loadOsm({ fast: true }), loadPlaces({ fast: true })]);
const rawPlaces = JSON.parse(await readFile(path.join(root, 'data', 'snapshot', 'places.json'), 'utf8')).data;
const b = CITY.osmBBox;
const inBox = (p) => p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east;
const near = shuffle(rawPlaces.filter((p) => inBox(p) && haversine(CITY.center, p) <= 2000));
const far = shuffle(rawPlaces.filter((p) => inBox(p) && haversine(CITY.center, p) > 2000));
const dests = [
  ...LANDMARKS.map((l) => ({ id: l.id, label: l.label, lat: l.lat, lon: l.lon })),
  ...near.slice(0, Math.round(N * 0.65)).map((p) => ({ id: p.id, label: p.name, lat: p.lat, lon: p.lon })),
  ...far.slice(0, Math.round(N * 0.35)).map((p) => ({ id: p.id, label: p.name, lat: p.lat, lon: p.lon })),
].slice(0, N + LANDMARKS.length);

const routeFile = path.join(outDir, 'looproutes.json');
const done = (await exists(routeFile)) ? JSON.parse(await readFile(routeFile, 'utf8')) : { routes: [] };
const doneDest = new Set(done.routes.map((r) => r.dest.id));
const arrival = new Date(Date.UTC(2026, 11, 9, 14, 0)); // een woensdag om 14:00: tijd maakt voor lopen niet uit
let requests = 0;
for (const [i, dest] of dests.entries()) {
  if (doneDest.has(dest.id)) continue;
  const options = (await search({ dest, arrival, durationMin: 120 })).filter((o) => o.walk && !o.shuttle && !o.walk.insideZone && o.walk.straightM >= 30 && o.walk.straightM <= SEARCH.walkRadiusM);
  const uniq = [...new Map(options.map((o) => [o.id, o])).values()].sort((a, c) => a.walk.straightM - c.walk.straightM);
  const pick = [...uniq.slice(0, 5), ...shuffle(uniq.slice(5)).slice(0, 5)];
  if (!pick.length) continue;
  const coords = [dest, ...pick].map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const url = `https://routing.openstreetmap.de/routed-foot/table/v1/foot/${coords}?sources=0&annotations=distance,duration`;
  let j = null;
  let tooMany = false;
  for (let attempt = 1; attempt <= 3 && !j && !tooMany; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'ParkSmart-prototype/0.1' }, signal: AbortSignal.timeout(20000) });
      if (res.ok) j = await res.json();
      else if (res.status === 429) tooMany = true; // de dienst zegt: te veel verzoeken. Dan stoppen we, niet opnieuw proberen
      else await sleep(5000 * attempt);
    } catch {
      await sleep(5000 * attempt);
    }
  }
  if (tooMany) {
    console.warn('De routeservice zegt "te veel verzoeken" (429). We stoppen; draai het script later opnieuw om verder te gaan.');
    break;
  }
  requests++;
  if (!j || j.code !== 'Ok') {
    console.warn(`  ${dest.label}: geen antwoord van de routeservice`);
    continue;
  }
  pick.forEach((o, k) => {
    const routeM = j.distances?.[0]?.[k + 1];
    const snapM = j.destinations?.[k + 1]?.distance ?? null; // hoe ver het punt van een pad ligt
    if (routeM == null) return;
    done.routes.push({
      dest: { id: dest.id, label: dest.label, lat: dest.lat, lon: dest.lon, snapM: j.destinations?.[0]?.distance ?? null },
      to: { id: o.id, type: o.type, name: o.name, lat: o.lat, lon: o.lon, snapM },
      straightM: Math.round(o.walk.straightM),
      routeM: Math.round(routeM),
      routeS: Math.round(j.durations?.[0]?.[k + 1] ?? 0),
    });
  });
  if (requests % 10 === 0 || i === dests.length - 1) {
    await writeFile(routeFile, JSON.stringify({ bron: 'Looproutes van routing.openstreetmap.de (OSRM, voetganger), op OpenStreetMap-data (ODbL)', opgehaald: new Date().toISOString(), aantal: done.routes.length, routes: done.routes }));
    console.log(`  ${i + 1}/${dests.length} bestemmingen, ${done.routes.length} routes`);
  }
  await sleep(3000); // rustig aan: gratis dienst
}
await writeFile(routeFile, JSON.stringify({ bron: 'Looproutes van routing.openstreetmap.de (OSRM, voetganger), op OpenStreetMap-data (ODbL)', opgehaald: new Date().toISOString(), aantal: done.routes.length, routes: done.routes }));
console.log(`Klaar: ${done.routes.length} looproutes van ${new Set(done.routes.map((r) => r.dest.id)).size} bestemmingen, ${requests} verzoeken.`);
