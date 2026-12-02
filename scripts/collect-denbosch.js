// Verzamelt open data over Den Bosch als bron voor het trainen van de AI (scripts/train-intent.js)
// en voor extra bekende plekken in het AI-zoeken. Alles is open data zonder account of sleutel:
//   - OpenStreetMap (Overpass): alle bedrijven en voorzieningen met naam, met hun details
//     (keuken, sport, andere namen) en bekende plekken zoals wijken, monumenten en water.
//   - Wikidata: bekende plekken in de gemeente met een Wikipedia-artikel, met andere namen (nl/en).
// Schrijft data/training/bronnen/*.json. Gebruik: node scripts/collect-denbosch.js
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITY } from '../server/config.js';
import { overpass } from '../server/osm.js';
import { fetchJson } from '../server/cache.js';
import { inBBox } from '../server/geo.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'data', 'training', 'bronnen');
await mkdir(outDir, { recursive: true });
const area = `area["boundary"="administrative"]["admin_level"="8"]["name"="${CITY.name}"]->.a;`;
const at = (e) => ({ lat: Math.round((e.lat ?? e.center?.lat) * 1e6) / 1e6, lon: Math.round((e.lon ?? e.center?.lon) * 1e6) / 1e6 });

// ---------- 1. OpenStreetMap: bedrijven en voorzieningen met hun details ----------
const DETAIL = ['cuisine', 'sport', 'religion', 'denomination', 'healthcare:speciality', 'clothes', 'shoes', 'diet:vegan', 'diet:vegetarian', 'diet:halal', 'takeaway', 'delivery', 'wheelchair', 'alt_name', 'old_name', 'short_name', 'official_name', 'name:en', 'brand', 'description', 'operator', 'museum', 'theatre:genre', 'organic', 'second_hand', 'craft', 'tourism', 'leisure', 'amenity', 'shop', 'office', 'healthcare'];
const KEYS = ['shop', 'amenity', 'office', 'healthcare', 'craft', 'tourism', 'leisure'];
const sel = KEYS.map((k) => `nwr["${k}"]["name"](area.a);`).join('');
console.log('OpenStreetMap: bedrijven en voorzieningen ophalen...');
const pois = await overpass(`[out:json][timeout:180];${area}(${sel});out center tags;`, { timeoutMs: 200000 });
const poiOut = pois
  .filter((e) => e.tags?.name && (e.lat ?? e.center?.lat) != null)
  .map((e) => {
    const tags = {};
    for (const k of DETAIL) if (e.tags[k] != null) tags[k] = e.tags[k];
    return { id: `${e.type}/${e.id}`, name: e.tags.name, ...at(e), tags };
  });
await writeFile(path.join(outDir, 'osm-bedrijven.json'), JSON.stringify({ bron: 'OpenStreetMap (ODbL), via Overpass API', opgehaald: new Date().toISOString(), aantal: poiOut.length, data: poiOut }));
console.log(`  ${poiOut.length} bedrijven en voorzieningen`);

// ---------- 2. OpenStreetMap: bekende plekken (wijken, monumenten, water, pleinen) ----------
const PLACE_SEL = [
  'nwr["place"~"^(suburb|neighbourhood|quarter|village|hamlet|square)$"]["name"](area.a);',
  'nwr["historic"]["name"](area.a);',
  'nwr["tourism"~"^(attraction|viewpoint|artwork|museum)$"]["name"](area.a);',
  'way["waterway"~"^(river|canal)$"]["name"](area.a);',
  'nwr["leisure"~"^(park|nature_reserve|stadium|marina)$"]["name"](area.a);',
  'nwr["landuse"~"^(retail|recreation_ground)$"]["name"](area.a);',
  'nwr["highway"="pedestrian"]["area"="yes"]["name"](area.a);',
].join('');
console.log('OpenStreetMap: bekende plekken ophalen...');
const places = await overpass(`[out:json][timeout:180];${area}(${PLACE_SEL});out center tags;`, { timeoutMs: 200000 });
const kindOf = (t) =>
  t.place ? `place=${t.place}` : t.historic ? `historic=${t.historic}` : t.tourism ? `tourism=${t.tourism}` : t.waterway ? `waterway=${t.waterway}` : t.leisure ? `leisure=${t.leisure}` : t.landuse ? `landuse=${t.landuse}` : t.highway ? 'plein' : 'overig';
const seenPlace = new Set();
const placeOut = [];
for (const e of places) {
  const t = e.tags ?? {};
  if (!t.name || (e.lat ?? e.center?.lat) == null) continue;
  const key = `${t.name}|${kindOf(t)}`;
  if (seenPlace.has(key)) continue; // een rivier bestaat uit veel stukjes: één keer is genoeg
  seenPlace.add(key);
  placeOut.push({
    id: `${e.type}/${e.id}`,
    name: t.name,
    kind: kindOf(t),
    ...at(e),
    alt: [t.alt_name, t.old_name, t.short_name, t.official_name, t['name:en']].filter(Boolean).flatMap((s) => s.split(';')).map((s) => s.trim()),
    wikidata: t.wikidata ?? null,
  });
}
await writeFile(path.join(outDir, 'osm-plekken.json'), JSON.stringify({ bron: 'OpenStreetMap (ODbL), via Overpass API', opgehaald: new Date().toISOString(), aantal: placeOut.length, data: placeOut }));
console.log(`  ${placeOut.length} bekende plekken`);

// ---------- 3. Wikidata: bekende plekken met een Wikipedia-artikel ----------
const b = CITY.bbox;
const sparql = `
SELECT ?item ?nl ?en ?descNl ?coord (GROUP_CONCAT(DISTINCT ?aliasNl; separator="|") AS ?aliasesNl) (GROUP_CONCAT(DISTINCT ?aliasEn; separator="|") AS ?aliasesEn) (GROUP_CONCAT(DISTINCT ?typeNl; separator="|") AS ?types) WHERE {
  SERVICE wikibase:box { ?item wdt:P625 ?coord. bd:serviceParam wikibase:cornerSouthWest "Point(${b.west} ${b.south})"^^geo:wktLiteral. bd:serviceParam wikibase:cornerNorthEast "Point(${b.east} ${b.north})"^^geo:wktLiteral. }
  ?article schema:about ?item; schema:isPartOf <https://nl.wikipedia.org/>.
  ?item rdfs:label ?nl. FILTER(LANG(?nl) = "nl")
  OPTIONAL { ?item rdfs:label ?en. FILTER(LANG(?en) = "en") }
  OPTIONAL { ?item schema:description ?descNl. FILTER(LANG(?descNl) = "nl") }
  OPTIONAL { ?item skos:altLabel ?aliasNl. FILTER(LANG(?aliasNl) = "nl") }
  OPTIONAL { ?item skos:altLabel ?aliasEn. FILTER(LANG(?aliasEn) = "en") }
  OPTIONAL { ?item wdt:P31 ?type. ?type rdfs:label ?typeNl. FILTER(LANG(?typeNl) = "nl") }
} GROUP BY ?item ?nl ?en ?descNl ?coord`;
console.log('Wikidata: bekende plekken ophalen...');
let wdOut = [];
try {
  const j = await fetchJson(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`, { timeoutMs: 120000, headers: { Accept: 'application/sparql-results+json' } });
  for (const r of j.results.bindings) {
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(r.coord.value);
    if (!m) continue;
    const p = { lat: +m[2], lon: +m[1] };
    if (!inBBox(p, CITY.bbox)) continue;
    const split = (v) => (v?.value ? v.value.split('|').filter(Boolean) : []);
    wdOut.push({
      id: r.item.value.split('/').pop(),
      name: r.nl.value,
      en: r.en?.value ?? null,
      description: r.descNl?.value ?? null,
      types: split(r.types),
      aliases: [...new Set([...split(r.aliasesNl), ...split(r.aliasesEn)])],
      lat: Math.round(p.lat * 1e6) / 1e6,
      lon: Math.round(p.lon * 1e6) / 1e6,
    });
  }
} catch (err) {
  console.error(`  Wikidata mislukt: ${err.message}`);
}
await writeFile(path.join(outDir, 'wikidata-plekken.json'), JSON.stringify({ bron: 'Wikidata (CC0), via query.wikidata.org', opgehaald: new Date().toISOString(), aantal: wdOut.length, data: wdOut }));
console.log(`  ${wdOut.length} plekken met een Wikipedia-artikel`);
