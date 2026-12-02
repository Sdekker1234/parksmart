// Berekent vooraf de betekenisvectoren van onze eigen bronnen voor het AI-zoeken:
// soorten zaken (met gewone woorden), alle bedrijven uit OpenStreetMap en de bekende plekken.
// Schrijft data/snapshot/semantic.json (wat er in de index staat) en semantic.bin (de vectoren).
// Doet niets als de bronnen niet veranderd zijn. Gebruik: node scripts/build-semantic.js [--force] [--keep-on-error]
import { createHash } from 'node:crypto';
import { readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANDMARKS, CITY } from '../server/config.js';
import { CAT_PHRASES, placeText } from '../server/semantic-cats.js';
import { SEMANTIC, encodeIndex } from '../public/js/semantic.js';
import { embedMany, INDEX_JSON, INDEX_BIN } from './semantic-node.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');
const keepOnError = process.argv.includes('--keep-on-error');
const exists = (p) => stat(p).then(() => true, () => false);

const raw = JSON.parse(await readFile(path.join(root, 'data', 'snapshot', 'places.json'), 'utf8'));
const places = (raw.data ?? raw).filter((p) => p.name && p.cat);

const items = [];
const cats = [...new Set(places.map((p) => p.cat))].sort((a, b) => a.localeCompare(b, 'nl'));
for (const cat of cats) {
  for (const text of new Set([cat, ...(CAT_PHRASES[cat] ?? [])])) items.push({ k: 'c', cat, text });
}
for (const p of places) {
  items.push({ k: 'p', id: p.id, cat: p.cat, name: p.name, street: p.street ?? null, nr: p.nr ?? null, lat: p.lat, lon: p.lon, text: placeText(p) });
}
for (const lm of LANDMARKS) {
  for (const text of new Set([lm.label, ...(lm.aliases ?? [])])) items.push({ k: 'l', id: lm.id, label: lm.label, lat: lm.lat, lon: lm.lon, text });
}
// Extra bekende plekken uit de verzamelde open data (scripts/collect-denbosch.js): wijken, pleinen,
// monumenten, parken, water en gebouwen met een Wikipedia-artikel. Alleen binnen de stad en met een
// gewone naam; wat al een bedrijf of bekende plek is, slaan we over.
const extra = await extraLandmarks();
for (const lm of extra) {
  for (const text of new Set([lm.label, ...lm.aliases])) items.push({ k: 'l', id: lm.id, label: lm.label, lat: lm.lat, lon: lm.lon, text });
}

async function extraLandmarks() {
  const read = async (f) => {
    try {
      return JSON.parse(await readFile(path.join(root, 'data', 'training', 'bronnen', f), 'utf8')).data ?? [];
    } catch {
      return [];
    }
  };
  const [osm, wd] = await Promise.all([read('osm-plekken.json'), read('wikidata-plekken.json')]);
  const key = (s) =>
    String(s)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  // Te algemeen om als bestemming te kiezen ("Zuid"), de hele stad, of een andere gemeente
  const TOO_VAGUE = /^(plein|noord|zuid|west|oost|zuidoost|hoven|'s-hertogenbosch|den bosch|vught)$/i;
  const clean = (s) => typeof s === 'string' && s.length >= 4 && s.length <= 60 && !/\d|\(|\//.test(s) && !TOO_VAGUE.test(s.trim());
  const b = CITY.osmBBox;
  const inCity = (p) => p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east;
  const taken = new Set([...places.map((p) => key(p.name)), ...LANDMARKS.flatMap((l) => [key(l.label), ...(l.aliases ?? []).map(key)])]);
  const out = [];
  const add = (id, label, aliases, p) => {
    if (!clean(label) || !inCity(p) || taken.has(key(label))) return;
    taken.add(key(label));
    out.push({ id, label, aliases: [...new Set(aliases.filter(clean).filter((a) => !taken.has(key(a))))], lat: p.lat, lon: p.lon });
  };
  const OSM_KINDS = /^(place=(suburb|neighbourhood|quarter|village|hamlet|square)|historic=(castle|fort|church|ruins|building|bridge|archaeological_site|yes)|tourism=(attraction|viewpoint|museum)|waterway=|leisure=(park|nature_reserve|stadium|marina)|landuse=retail|plein)/;
  for (const p of osm) if (OSM_KINDS.test(p.kind)) add(`osm-${p.id}`, p.name, p.alt ?? [], p);
  const WD_TYPES = /kerk|kapel|klooster|kathedraal|basiliek|museum|poort|brug|bastion|fort|kasteel|molen|park|plein|natuurgebied|recreatie|plas|meer|theater|poppodium|bioscoop|station|sportpark|stadion|watertoren|kazerne|gevangenis|sluis|haven|buurt|wijk|buurtschap|dorp|gehucht|woonplaats|landgoed|kanaal|rivier|watergang|schans|verdedigingswerk|cultureel centrum|evenementenlocatie|fabriek|brouwerij|ziekenhuis|gemeentehuis|stadhuis/;
  for (const w of wd) if (w.types.some((t) => WD_TYPES.test(t)) && !w.types.some((t) => /straat|seizoen|toernooi|editie|belegering|veldslag|conflict|gemeente\b/.test(t))) add(`wd-${w.id}`, w.name, [w.en, ...w.aliases].filter(Boolean), w);
  return out;
}

const inputHash = createHash('sha256')
  .update(JSON.stringify([SEMANTIC.model, SEMANTIC.revision, SEMANTIC.dtype, items.map((i) => [i.k, i.id ?? i.cat, i.text])]))
  .digest('hex')
  .slice(0, 16);

if (!force && (await exists(INDEX_JSON)) && (await exists(INDEX_BIN))) {
  const old = JSON.parse(await readFile(INDEX_JSON, 'utf8'));
  if (old.inputHash === inputHash) {
    console.log(`AI-index is actueel (${old.items.length} items, ${inputHash}); niets te doen.`);
    process.exit(0);
  }
}

try {
  const t0 = Date.now();
  const vectors = await embedMany(items.map((i) => i.text));
  const dims = vectors[0].length;
  const buf = encodeIndex(vectors, dims);
  const meta = {
    model: SEMANTIC.model,
    revision: SEMANTIC.revision,
    dtype: SEMANTIC.dtype,
    dims,
    inputHash,
    createdAt: new Date().toISOString(),
    counts: { categories: cats.length, categoryPhrases: items.filter((i) => i.k === 'c').length, places: places.length, landmarks: LANDMARKS.length + extra.length, extraLandmarks: extra.length },
    items,
  };
  await writeFile(INDEX_BIN, Buffer.from(buf));
  await writeFile(INDEX_JSON, JSON.stringify(meta));
  console.log(`AI-index gemaakt: ${items.length} items × ${dims} dimensies in ${Math.round((Date.now() - t0) / 1000)} s (${Math.round(buf.byteLength / 1024)} kB).`);
} catch (err) {
  console.error(`AI-index maken mislukt: ${err.message}`);
  if (!keepOnError || !(await exists(INDEX_JSON))) process.exit(1);
  console.error('De vorige AI-index blijft in gebruik.');
}
