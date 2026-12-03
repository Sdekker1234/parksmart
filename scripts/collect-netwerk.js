// Haalt het looppadennetwerk van Den Bosch op uit OpenStreetMap (één Overpass-vraag): alle wegen en paden
// waar je mag lopen. Daarmee rekenen we zelf looproutes uit (scripts/routes-zelf.js), zodat we veel meer
// trainingsdata hebben zonder een gratis routeservice te belasten.
// Schrijft .cache/netwerk.json (groot, niet in de repo) en een samenvatting in data/training/looptijd/.
// Gebruik: node scripts/collect-netwerk.js
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITY } from '../server/config.js';
import { overpass } from '../server/osm.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(root, '.cache'), { recursive: true });
const b = CITY.osmBBox;
// Iets ruimer dan de stad, zodat routes aan de rand niet afgesneden worden
const box = `(${b.south - 0.01},${b.west - 0.015},${b.north + 0.01},${b.east + 0.015})`;
// Wegen waar je (meestal) mag lopen. Geen snelwegen, geen privéterrein, geen paden in aanleg.
const q = `[out:json][timeout:240];
way["highway"]["highway"!~"^(motorway|motorway_link|trunk|trunk_link|construction|proposed|raceway|bus_guideway|busway|abandoned|platform)$"]["area"!="yes"]["foot"!~"^(no|private)$"]["access"!~"^(no|private)$"]${box};
out body qt;
>;
out skel qt;`;
console.log('OpenStreetMap: looppadennetwerk ophalen (kan een paar minuten duren)...');
const els = await overpass(q, { timeoutMs: 300000 });
const nodes = {};
const ways = [];
for (const e of els) {
  if (e.type === 'node') nodes[e.id] = [Math.round(e.lat * 1e6) / 1e6, Math.round(e.lon * 1e6) / 1e6];
  else if (e.type === 'way') ways.push({ id: e.id, hw: e.tags?.highway, n: e.nodes, steps: e.tags?.highway === 'steps' || undefined });
}
await writeFile(path.join(root, '.cache', 'netwerk.json'), JSON.stringify({ opgehaald: new Date().toISOString(), nodes, ways }));
const perType = {};
for (const w of ways) perType[w.hw] = (perType[w.hw] ?? 0) + 1;
const summary = { bron: 'OpenStreetMap (ODbL), via Overpass API', opgehaald: new Date().toISOString(), punten: Object.keys(nodes).length, wegen: ways.length, perSoort: perType };
await mkdir(path.join(root, 'data', 'training', 'looptijd'), { recursive: true });
await writeFile(path.join(root, 'data', 'training', 'looptijd', 'netwerk-samenvatting.json'), JSON.stringify(summary, null, 2));
console.log(`${ways.length} wegen en paden, ${Object.keys(nodes).length} punten`);
console.log(Object.entries(perType).sort((x, y) => y[1] - x[1]).slice(0, 15).map(([k, v]) => `${k} ${v}`).join(', '));
