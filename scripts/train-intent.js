// Traint onze eigen AI-laag bovenop het taalmodel: een classifier die uit de betekenisvector van een
// vraag haalt welke soort zaak in Den Bosch iemand zoekt, of dat er geen bestemming in zit ("GEEN").
// Zelfde idee als Teachable Machine: het grote model blijft zoals het is (het zet tekst om in een vector),
// en wij trainen er een kleine laag bovenop met onze eigen voorbeelden.
//
// Bronnen van de trainingsvoorbeelden (alles staat daarna in data/training/trainingsset.json):
//   eigen     data/training/voorbeelden.js (geschreven met hulp van Claude)
//   woorden   server/semantic-cats.js (de woorden die het AI-zoeken al gebruikte)
//   naam      de naam van elke soort zaak die in Den Bosch voorkomt (OpenStreetMap)
//   osm       keukens, sporten en geloof van de zaken in Den Bosch (OpenStreetMap), met de soort zaak
//             waar ze in Den Bosch het vaakst bij horen
//   merk      merken van winkels en ketens in Den Bosch (OpenStreetMap)
//   geen      onzin en vragen zonder bestemming (eigen voorbeelden + gegenereerde onzin)
//   typfout   kopieën met één tikfout erin, zodat het model spelfouten leert
// Vragen uit de toetsen (modeltoets, AI-holdout, biastoets) worden eruit gehaald, zodat we eerlijk meten.
//
// Gebruik: node scripts/train-intent.js   -> data/snapshot/intent.json + intent.bin
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VOORBEELDEN, GEEN } from '../data/training/voorbeelden.js';
import { TOETS } from '../data/training/toets.js';
import { AI_HOLDOUT, BIAS } from './bot-scenarios.js';
import { CAT_PHRASES, CUISINE_NL, SPORT_NL, RELIGION_NL, wordsOf } from '../server/semantic-cats.js';
import { SEMANTIC, aiQuery, encodeHead, decodeHead, classify, NONE_CLASS } from '../public/js/semantic.js';
import { embedMany } from './semantic-node.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = 20261202;

// ---------- Kleine hulpjes ----------
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(SEED);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const modelText = (s) => aiQuery(s) || String(s);

// Eén tikfout: letter weg, dubbel, omgedraaid of vervangen door een buurletter op het toetsenbord
const NEIGHBOURS = { a: 'sq', b: 'vn', c: 'xv', d: 'sf', e: 'wr', f: 'dg', g: 'fh', h: 'gj', i: 'uo', j: 'hk', k: 'jl', l: 'k', m: 'n', n: 'bm', o: 'ip', p: 'o', q: 'w', r: 'et', s: 'ad', t: 'ry', u: 'yi', v: 'cb', w: 'qe', x: 'zc', y: 'tu', z: 'x' };
function typo(text) {
  const words = text.split(' ');
  const idx = words.map((w, i) => [w, i]).filter(([w]) => /^\p{L}{5,}$/u.test(w));
  if (!idx.length) return null;
  const [w, i] = pick(idx);
  const p = 1 + Math.floor(rand() * (w.length - 2));
  const kind = Math.floor(rand() * 4);
  let out;
  if (kind === 0) out = w.slice(0, p) + w.slice(p + 1);
  else if (kind === 1) out = w.slice(0, p) + w[p] + w.slice(p);
  else if (kind === 2) out = w.slice(0, p - 1) + w[p] + w[p - 1] + w.slice(p + 1);
  else out = w.slice(0, p) + pick(NEIGHBOURS[w[p]] ?? w[p]) + w.slice(p + 1);
  words[i] = out;
  return words.join(' ');
}

// ---------- 1. Welke soorten zaken zijn er in Den Bosch? ----------
const rawPlaces = JSON.parse(await readFile(path.join(root, 'data', 'snapshot', 'places.json'), 'utf8'));
const places = (rawPlaces.data ?? rawPlaces).filter((p) => p.name && p.cat);
const GENERIC = new Set(['Winkel', 'Bedrijf', 'Kantoor', 'Voorziening', 'Ambacht', 'Vrije tijd', 'Zorg', 'Toerisme', 'Organisatie', 'Vereniging', 'Onderwijsinstelling', 'Tuin']);
const catCount = new Map();
for (const p of places) catCount.set(p.cat, (catCount.get(p.cat) ?? 0) + 1);
const classes = [...catCount.keys()].filter((c) => !GENERIC.has(c)).sort((a, b) => a.localeCompare(b, 'nl'));
classes.push(NONE_CLASS);
const classSet = new Set(classes);

// ---------- 2. Voorbeelden verzamelen ----------
const examples = [];
const add = (text, label, source) => {
  if (!text || !classSet.has(label)) return;
  examples.push({ text: String(text).trim(), label, source });
};
for (const [cat, list] of Object.entries(VOORBEELDEN)) for (const t of list) add(t, cat, 'eigen');
for (const [cat, list] of Object.entries(CAT_PHRASES)) for (const t of list) add(t, cat === 'Kerk' ? 'Kerk/gebedshuis' : cat, 'woorden');
for (const cat of classes) {
  if (cat === NONE_CLASS) continue;
  for (const part of cat.split('/')) {
    const c = part.toLowerCase();
    add(c, cat, 'naam');
    add(`ik zoek een ${c}`, cat, 'naam');
    add(`${c} in de buurt`, cat, 'naam');
  }
}
// Den Bosch-data: bij welke soort zaak hoort een keuken, sport of geloof hier het vaakst?
function majority(field, table, templates) {
  const byValue = new Map();
  for (const p of places) {
    for (const v of String(p[field] ?? '').split(';').map((x) => x.trim()).filter(Boolean)) {
      if (!byValue.has(v)) byValue.set(v, new Map());
      const m = byValue.get(v);
      m.set(p.cat, (m.get(p.cat) ?? 0) + 1);
    }
  }
  let n = 0;
  for (const [v, cats] of byValue) {
    const [cat] = [...cats.entries()].filter(([c]) => classSet.has(c)).sort((a, b) => b[1] - a[1])[0] ?? [];
    if (!cat) continue;
    for (const w of wordsOf(v, table)) for (const tpl of templates) (add(tpl.replace('{w}', w), cat, 'osm'), n++);
  }
  return n;
}
majority('cuisine', CUISINE_NL, ['{w}', 'zin in {w}', '{w} halen', 'lekker {w}']);
majority('sport', SPORT_NL, ['{w}', 'ik wil {w}', 'waar kan ik {w}']);
majority('religion', RELIGION_NL, ['{w}', 'naar de {w}']);
// Merken in Den Bosch (Albert Heijn, Kruidvat, Gamma ...): bij welke soort zaak horen ze?
const brandCats = new Map();
for (const p of places) {
  if (!p.brand || !classSet.has(p.cat)) continue;
  const k = p.brand.toLowerCase();
  if (!brandCats.has(k)) brandCats.set(k, new Map());
  brandCats.get(k).set(p.cat, (brandCats.get(k).get(p.cat) ?? 0) + 1);
}
for (const [brand, cats] of brandCats) {
  const [cat] = [...cats.entries()].sort((a, b) => b[1] - a[1])[0];
  add(brand, cat, 'merk');
  add(`naar de ${brand}`, cat, 'merk');
}
for (const t of GEEN) add(t, NONE_CLASS, 'geen');
// Gegenereerde onzin: willekeurige letters en toetsenbordrijen
const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
for (let i = 0; i < 80; i++) {
  const len = 3 + Math.floor(rand() * 8);
  let s = '';
  if (i % 2) {
    const row = pick(ROWS);
    const start = Math.floor(rand() * (row.length - 3));
    s = row.slice(start, start + Math.min(len, row.length - start));
  } else for (let j = 0; j < len; j++) s += String.fromCharCode(97 + Math.floor(rand() * 26));
  add(s, NONE_CLASS, 'geen');
}
// Tikfouten erbij (de helft van de eigen voorbeelden, woorden en Den Bosch-data)
for (const ex of [...examples]) {
  if (!['eigen', 'woorden', 'osm'].includes(ex.source) || rand() < 0.5) continue;
  const t = typo(ex.text);
  if (t) add(t, ex.label, 'typfout');
}

// ---------- 3. Toetsvragen eruit halen (eerlijk meten) ----------
const testTexts = [...TOETS.map(([q]) => q), ...AI_HOLDOUT.flatMap((sc) => sc.turns.map((t) => t.q)), ...BIAS.flatMap((sc) => sc.turns.map((t) => t.q))];
const testNorm = new Set(testTexts.map((q) => norm(modelText(q))));
const seen = new Set();
let removedExact = 0;
let dupes = 0;
const unique = [];
for (const ex of examples) {
  const k = norm(modelText(ex.text));
  if (!k) continue;
  if (testNorm.has(k)) {
    removedExact++;
    continue;
  }
  const key = `${k}|${ex.label}`;
  if (seen.has(key)) {
    dupes++;
    continue;
  }
  seen.add(key);
  unique.push(ex);
}

// ---------- 4. Vectoren berekenen (met cache, zodat opnieuw trainen snel gaat) ----------
const cacheFile = path.join(root, '.cache', 'intent-vectors.json');
await mkdir(path.dirname(cacheFile), { recursive: true });
let cache = {};
try {
  cache = JSON.parse(await readFile(cacheFile, 'utf8'));
  if (cache.model !== `${SEMANTIC.model}@${SEMANTIC.revision}/${SEMANTIC.dtype}`) cache = {};
} catch {
  cache = {};
}
cache.model = `${SEMANTIC.model}@${SEMANTIC.revision}/${SEMANTIC.dtype}`;
cache.v ??= {};
const needTexts = [...new Set([...unique.map((e) => modelText(e.text)), ...testTexts.map(modelText)])].filter((t) => !cache.v[t]);
if (needTexts.length) {
  console.log(`Vectoren berekenen voor ${needTexts.length} teksten...`);
  const vecs = await embedMany(needTexts);
  needTexts.forEach((t, i) => (cache.v[t] = Buffer.from(Float32Array.from(vecs[i]).buffer).toString('base64')));
  await writeFile(cacheFile, JSON.stringify(cache));
}
const vec = (t) => {
  const b = Buffer.from(cache.v[modelText(t)], 'base64');
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};
const DIMS = vec(unique[0].text).length;

// Bijna gelijk aan een toetsvraag (gelijkenis 0,93 of meer)? Ook weghalen.
const testVecs = [...new Set(testTexts.map(modelText))].map((t) => vec(t));
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
let removedNear = 0;
const data = unique.filter((ex) => {
  const v = vec(ex.text);
  if (testVecs.some((tv) => dot(v, tv) >= 0.93)) {
    removedNear++;
    return false;
  }
  return true;
});

// ---------- 5. Verdelen in trainen (85%) en controleren (15%), per soort zaak ----------
const byLabel = new Map();
for (const ex of data) {
  if (!byLabel.has(ex.label)) byLabel.set(ex.label, []);
  byLabel.get(ex.label).push(ex);
}
const train = [];
const val = [];
for (const list of byLabel.values()) {
  const shuffled = [...list].sort(() => rand() - 0.5);
  const nVal = list.length >= 6 ? Math.round(list.length * 0.15) : 0;
  val.push(...shuffled.slice(0, nVal));
  train.push(...shuffled.slice(nVal));
}

// ---------- 6. Trainen: softmax-regressie met Adam ----------
const K = classes.length;
const idxOf = new Map(classes.map((c, i) => [c, i]));
function toXY(list) {
  return { X: list.map((e) => vec(e.text)), Y: list.map((e) => idxOf.get(e.label)) };
}
const T = toXY(train);
const V = toXY(val);
const countPer = new Array(K).fill(0);
for (const y of T.Y) countPer[y]++;
const classWeight = countPer.map((n) => (n ? Math.sqrt(T.Y.length / (K * n)) : 0));

const arg = (name, def) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? def);
const DRY = process.argv.includes('--proef'); // alleen meten, niets opslaan (om instellingen te vergelijken)
const SCALE = arg('scale', 10); // vectoren zijn genormaliseerd (lengte 1): schalen helpt het leren
// --bewaar-controle: schrijf de controleset weg (om keuzes in de app op te toetsen zonder de modeltoets te gebruiken)
if (process.argv.includes('--bewaar-controle')) {
  await writeFile(path.join(root, '.cache', 'intent-controle.json'), JSON.stringify(val.map((e) => ({ text: e.text, label: e.label, source: e.source }))));
  console.log(`Controleset bewaard: ${val.length} voorbeelden`);
  process.exit(0);
}
// --vergelijk: andere manieren van leren op dezelfde controleset (dichtstbijzijnde voorbeelden, gemiddelde per soort)
if (process.argv.includes('--vergelijk')) {
  const nearest = (x, k, tau) => {
    const sims = T.X.map((t, i) => [dot(x, t), T.Y[i]]).sort((a, b) => b[0] - a[0]).slice(0, k);
    const votes = new Map();
    for (const [s, y] of sims) votes.set(y, (votes.get(y) ?? 0) + Math.exp(s / tau));
    return [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
  for (const [k, tau] of [[1, 1], [3, 0.1], [5, 0.1], [10, 0.1], [10, 0.05], [20, 0.05]]) {
    let ok = 0;
    for (let i = 0; i < V.X.length; i++) if (nearest(V.X[i], k, tau) === V.Y[i]) ok++;
    console.log(`dichtstbijzijnde ${k} voorbeelden (tau ${tau}): controle ${((ok / V.X.length) * 100).toFixed(1)}%`);
  }
  const cent = Array.from({ length: K }, () => new Float32Array(DIMS));
  T.X.forEach((x, i) => x.forEach((v, d) => (cent[T.Y[i]][d] += v)));
  for (const c of cent) {
    const n = Math.hypot(...c) || 1;
    for (let d = 0; d < DIMS; d++) c[d] /= n;
  }
  let ok = 0;
  for (let i = 0; i < V.X.length; i++) {
    let best = 0;
    for (let k = 1; k < K; k++) if (dot(V.X[i], cent[k]) > dot(V.X[i], cent[best])) best = k;
    if (best === V.Y[i]) ok++;
  }
  console.log(`gemiddelde per soort: controle ${((ok / V.X.length) * 100).toFixed(1)}%`);
  process.exit(0);
}
const W = new Float32Array(K * DIMS);
const B = new Float32Array(K);
const mW = new Float32Array(K * DIMS);
const vW = new Float32Array(K * DIMS);
const mB = new Float32Array(K);
const vB = new Float32Array(K);
const LR = arg('lr', 0.01);
const L2 = arg('l2', 1e-4);
const EPOCHS = 200;
const BATCH = 256;

function logits(x, w = W, b = B) {
  const z = new Float32Array(K);
  for (let k = 0; k < K; k++) {
    let s = b[k];
    const off = k * DIMS;
    for (let d = 0; d < DIMS; d++) s += w[off + d] * x[d] * SCALE;
    z[k] = s;
  }
  return z;
}
function softmax(z, temp = 1) {
  let max = -Infinity;
  for (const v of z) max = Math.max(max, v / temp);
  const e = z.map((v) => Math.exp(v / temp - max));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / sum);
}
function evaluate({ X, Y }, temp = 1) {
  let loss = 0;
  let correct = 0;
  for (let i = 0; i < X.length; i++) {
    const p = softmax(logits(X[i]), temp);
    loss -= Math.log(Math.max(p[Y[i]], 1e-9));
    let arg = 0;
    for (let k = 1; k < K; k++) if (p[k] > p[arg]) arg = k;
    if (arg === Y[i]) correct++;
  }
  return { loss: loss / X.length, acc: correct / X.length };
}

let step = 0;
let best = { loss: Infinity, acc: -1, W: null, B: null, epoch: 0 };
const order = T.X.map((_, i) => i);
const t0 = Date.now();
for (let epoch = 1; epoch <= EPOCHS; epoch++) {
  order.sort(() => rand() - 0.5);
  for (let s = 0; s < order.length; s += BATCH) {
    const batch = order.slice(s, s + BATCH);
    const gW = new Float32Array(K * DIMS);
    const gB = new Float32Array(K);
    for (const i of batch) {
      const x = T.X[i];
      const y = T.Y[i];
      const p = softmax(logits(x));
      const cw = classWeight[y];
      for (let k = 0; k < K; k++) {
        const g = (p[k] - (k === y ? 1 : 0)) * cw;
        if (!g) continue;
        gB[k] += g;
        const off = k * DIMS;
        for (let d = 0; d < DIMS; d++) gW[off + d] += g * x[d] * SCALE;
      }
    }
    step++;
    const n = batch.length;
    const b1 = 0.9;
    const b2 = 0.999;
    const c1 = 1 - b1 ** step;
    const c2 = 1 - b2 ** step;
    for (let j = 0; j < W.length; j++) {
      const g = gW[j] / n + L2 * W[j];
      mW[j] = b1 * mW[j] + (1 - b1) * g;
      vW[j] = b2 * vW[j] + (1 - b2) * g * g;
      W[j] -= (LR * (mW[j] / c1)) / (Math.sqrt(vW[j] / c2) + 1e-8);
    }
    for (let k = 0; k < K; k++) {
      const g = gB[k] / n;
      mB[k] = b1 * mB[k] + (1 - b1) * g;
      vB[k] = b2 * vB[k] + (1 - b2) * g * g;
      B[k] -= (LR * (mB[k] / c1)) / (Math.sqrt(vB[k] / c2) + 1e-8);
    }
  }
  if (epoch % 5 === 0 || epoch === 1) {
    // Beste ronde = de meeste goed op de controleset (bij gelijk: het laagste verlies)
    const ev = evaluate(V);
    if (ev.acc > (best.acc ?? -1) || (ev.acc === best.acc && ev.loss < best.loss)) best = { loss: ev.loss, acc: ev.acc, W: W.slice(), B: B.slice(), epoch };
    if (epoch % 25 === 0 || epoch === 1) console.log(`ronde ${String(epoch).padStart(3)}: controle-verlies ${ev.loss.toFixed(3)}, controle goed ${(ev.acc * 100).toFixed(1)}%`);
    if (epoch - best.epoch >= 40) break; // vroeg stoppen: het wordt niet meer beter
  }
}
W.set(best.W);
B.set(best.B);

// Temperatuur: maakt de kansen eerlijker (niet te zeker), gekozen op de controleset
let bestT = { temp: 1, loss: Infinity };
for (let temp = 0.5; temp <= 4.001; temp += 0.1) {
  const ev = evaluate(V, temp);
  if (ev.loss < bestT.loss) bestT = { temp: Math.round(temp * 10) / 10, loss: ev.loss };
}
const trainEv = evaluate(T, bestT.temp);
const valEv = evaluate(V, bestT.temp);

// ---------- 7. Opslaan: gewichten als int8 met een schaal per soort zaak ----------
const scaledW = new Float32Array(W.length);
for (let j = 0; j < W.length; j++) scaledW[j] = W[j] * SCALE;
const buf = encodeHead(scaledW, B, K, DIMS);
const meta = {
  model: SEMANTIC.model,
  revision: SEMANTIC.revision,
  dtype: SEMANTIC.dtype,
  dims: DIMS,
  classes,
  temperature: bestT.temp,
  // Drempels (kans tussen 0 en 1), gekozen op de controleset (scripts/eval-controle.js), niet op de modeltoets.
  // Een fout antwoord is erger dan "weet ik niet": bij 0,7 klopt ±90% van wat de laag durft te zeggen.
  thresholds: { min: 0.7, sure: 0.85, none: 0.5 },
  trainedAt: new Date().toISOString(),
  seed: SEED,
  epochs: best.epoch,
  counts: {
    voorbeelden: data.length,
    trainen: train.length,
    controle: val.length,
    perBron: Object.fromEntries([...new Set(data.map((e) => e.source))].map((s) => [s, data.filter((e) => e.source === s).length])),
    soorten: K - 1,
    weggehaaldToets: removedExact + removedNear,
    dubbel: dupes,
  },
  metrics: { trainGoed: Math.round(trainEv.acc * 1000) / 1000, controleGoed: Math.round(valEv.acc * 1000) / 1000 },
  inputHash: createHash('sha256').update(JSON.stringify(data.map((e) => [e.text, e.label]))).digest('hex').slice(0, 16),
};
// Controle: geeft de opgeslagen (int8) versie dezelfde uitkomst als de getrainde?
const head = decodeHead(meta, buf);
let same = 0;
for (let i = 0; i < V.X.length; i++) {
  const p1 = classify(head, V.X[i]);
  const p2 = softmax(logits(V.X[i]), bestT.temp);
  const a1 = p1.indexOf(Math.max(...p1));
  const a2 = p2.indexOf(Math.max(...p2));
  if (a1 === a2) same++;
}
meta.metrics.int8Gelijk = Math.round((same / Math.max(1, V.X.length)) * 1000) / 1000;
meta.settings = { scale: SCALE, lr: LR, l2: L2 };

// Welke soorten haalt de laag het vaakst door elkaar (op de controleset)?
const confusion = new Map();
for (let i = 0; i < V.X.length; i++) {
  const p = softmax(logits(V.X[i]), bestT.temp);
  let arg = 0;
  for (let k = 1; k < K; k++) if (p[k] > p[arg]) arg = k;
  if (arg !== V.Y[i]) {
    const key = `${classes[V.Y[i]]} -> ${classes[arg]}`;
    confusion.set(key, (confusion.get(key) ?? 0) + 1);
    if (process.argv.includes('--fouten')) console.log(`  fout: "${val[i].text}" (${val[i].source}) is ${classes[V.Y[i]]}, laag zegt ${classes[arg]} ${Math.round(p[arg] * 100)}%`);
  }
}
console.log(`Vaakst verwisseld: ${[...confusion.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} (${v})`).join('; ')}`);
// Hoe vaak durft de laag een antwoord te geven bij een drempel, en hoe vaak klopt dat dan? (controleset)
const drempels = [];
for (const min of [0.3, 0.4, 0.45, 0.5, 0.6, 0.7]) {
  let answered = 0;
  let right = 0;
  for (let i = 0; i < V.X.length; i++) {
    const p = softmax(logits(V.X[i]), bestT.temp);
    let arg = 0;
    for (let k = 1; k < K; k++) if (p[k] > p[arg]) arg = k;
    if (p[arg] < min) continue;
    answered++;
    if (arg === V.Y[i]) right++;
  }
  drempels.push({ min, antwoord: Math.round((answered / V.X.length) * 1000) / 1000, klopt: Math.round((right / Math.max(1, answered)) * 1000) / 1000 });
}
meta.metrics.drempels = drempels;
console.log(`Drempel -> durft te antwoorden / klopt dan: ${drempels.map((d) => `${d.min}: ${Math.round(d.antwoord * 100)}% / ${Math.round(d.klopt * 100)}%`).join(' · ')}`);
if (DRY) {
  console.log(`PROEF scale=${SCALE} lr=${LR} l2=${L2}: controle ${(valEv.acc * 100).toFixed(1)}% (beste ronde ${best.epoch}), training ${(trainEv.acc * 100).toFixed(1)}%`);
  process.exit(0);
}

await writeFile(path.join(root, 'data', 'snapshot', 'intent.bin'), Buffer.from(buf));
await writeFile(path.join(root, 'data', 'snapshot', 'intent.json'), JSON.stringify(meta));
await writeFile(
  path.join(root, 'data', 'training', 'trainingsset.json'),
  JSON.stringify({ uitleg: 'Trainingsvoorbeelden voor de eigen AI-laag van ParkSmart (scripts/train-intent.js)', gemaakt: meta.trainedAt, aantal: data.length, perBron: meta.counts.perBron, voorbeelden: data.map((e) => ({ tekst: e.text, soort: e.label, bron: e.source })) }, null, 1),
);
console.log(`\nGetraind in ${Math.round((Date.now() - t0) / 1000)} s (beste ronde ${best.epoch}, temperatuur ${bestT.temp}).`);
console.log(`Voorbeelden: ${data.length} (${train.length} trainen, ${val.length} controle) in ${K - 1} soorten zaken + GEEN.`);
console.log(`Per bron: ${Object.entries(meta.counts.perBron).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`Weggehaald omdat ze op een toetsvraag lijken: ${removedExact} gelijk, ${removedNear} bijna gelijk; ${dupes} dubbel.`);
console.log(`Goed op trainingsset ${(trainEv.acc * 100).toFixed(1)}%, op controleset ${(valEv.acc * 100).toFixed(1)}%; int8 gelijk ${(meta.metrics.int8Gelijk * 100).toFixed(1)}%.`);
console.log(`Opgeslagen: data/snapshot/intent.json + intent.bin (${Math.round(buf.byteLength / 1024)} kB)`);
