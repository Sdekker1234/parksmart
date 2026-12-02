// Slim zoeken met AI, zonder account of sleutel.
// Een klein meertalig taalmodel (paraphrase-multilingual-MiniLM-L12-v2) zet een vraag om in een
// betekenisvector en vergelijkt die met vectoren die we vooraf hebben berekend voor onze eigen bronnen:
// de bedrijven uit OpenStreetMap, de soorten zaken (met gewone woorden erbij, zoals "kiespijn" bij
// tandarts) en bekende plekken. Het antwoord komt dus altijd uit onze eigen lijst. Lijkt niets er
// genoeg op, dan zegt de assistent dat hij het niet weet.
// Dit bestand bevat alleen de rekenregels; het model zelf draait in semantic-worker.js (browser) of
// via scripts/semantic-node.js (tests en het vooraf berekenen van de vectoren).

export const SEMANTIC = {
  model: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
  revision: '2c4055b12046f11709e9df2c122e59ffbdc2f900', // vaste versie, zodat het model niet ongemerkt verandert
  dtype: 'q8',
  downloadMb: 150, // model (118 MB) + woordenlijst (17 MB) + rekenmotor (±15-25 MB), eenmalig
};

// Drempels, afgesteld met de testset (scripts/bot-scenarios.js). Gelijkenis (cosinus) tussen -1 en 1.
// Eén vaste drempel werkt niet: ook onzin als "qwerty" of "blabla" scoort 0,8+, omdat het model altijd
// iets vindt dat er een beetje op lijkt. Wat wel onderscheidt: bij een echte vraag steekt de beste soort
// zaak ver boven de andere soorten uit. Daarom kijken we ook naar het verschil ("gap") tussen de beste
// soort en de 8e beste soort (per soort telt de beste treffer: een woord bij die soort of een zaak ervan).
// Bekende grens: een vraag die bij meerdere soorten past ("zin in een biertje": kroeg, bar of café)
// heeft een kleine gap en krijgt dus "weet ik niet". Dat is veilig, maar niet behulpzaam.
export const THRESHOLDS = {
  minTop: 0.7, // daaronder: "weet ik niet"
  minGap: 0.16, // beste soort moet minstens zoveel boven de 8e soort uitsteken, anders: "weet ik niet"
  gapRank: 8,
  sureTop: 0.85, // vanaf hier (en sureGap) zoeken we bij één zaak of plek direct; anders eerst vragen
  sureGap: 0.25,
  placeOverCategory: 0.04, // een losse zaak wint van een soort zaak als hij duidelijk beter past
  nameSure: 0.9, // lijkt de vraag zo sterk op de naam van een zaak of plek, dan gaat die naam voor
};

// ---------- Opslag van de vectoren: per vector een schaal (float32) en de waarden als int8 ----------
export function quantize(vec) {
  let max = 0;
  for (const x of vec) max = Math.max(max, Math.abs(x));
  const scale = max / 127 || 1;
  const q = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) q[i] = Math.round(vec[i] / scale);
  return { scale, q };
}

export function encodeIndex(vectors, dims) {
  const n = vectors.length;
  const buf = new ArrayBuffer(n * 4 + n * dims);
  const scales = new Float32Array(buf, 0, n);
  const q = new Int8Array(buf, n * 4, n * dims);
  vectors.forEach((v, i) => {
    if (v.length !== dims) throw new Error(`vector ${i} heeft ${v.length} dimensies, verwacht ${dims}`);
    const r = quantize(v);
    scales[i] = r.scale;
    q.set(r.q, i * dims);
  });
  return buf;
}

export function decodeIndex(meta, buf, head = null) {
  const n = meta.items.length;
  const dims = meta.dims;
  if (buf.byteLength !== n * 4 + n * dims) throw new Error('Vectorbestand past niet bij de lijst met items');
  const index = { meta, items: meta.items, dims, scales: new Float32Array(buf, 0, n), q: new Int8Array(buf, n * 4, n * dims) };
  if (head && head.dims === dims) {
    index.head = head;
    index.catSet = new Set(meta.items.filter((it) => it.k === 'c').map((it) => it.cat));
  }
  return index;
}

// ---------- Onze eigen getrainde laag (scripts/train-intent.js) ----------
// Een kleine classifier bovenop het taalmodel: uit de betekenisvector van een vraag een kans per soort
// zaak in Den Bosch, plus de kans dat er geen bestemming in zit. Net als bij Teachable Machine blijft het
// grote model zelf hetzelfde; alleen deze laag is met onze eigen voorbeelden getraind.
// Opslag: per soort een beginwaarde (float32), een schaal (float32) en de gewichten als int8.
export const NONE_CLASS = 'GEEN';
export function encodeHead(W, B, K, dims) {
  const buf = new ArrayBuffer(K * 8 + K * dims);
  const bias = new Float32Array(buf, 0, K);
  const scales = new Float32Array(buf, K * 4, K);
  const q = new Int8Array(buf, K * 8, K * dims);
  for (let k = 0; k < K; k++) {
    const r = quantize(W.subarray(k * dims, (k + 1) * dims));
    bias[k] = B[k];
    scales[k] = r.scale;
    q.set(r.q, k * dims);
  }
  return buf;
}
export function decodeHead(meta, buf) {
  const K = meta.classes.length;
  const dims = meta.dims;
  if (buf.byteLength !== K * 8 + K * dims) throw new Error('Bestand van de getrainde laag past niet bij de lijst met soorten');
  return { ...meta, K, bias: new Float32Array(buf, 0, K), scales: new Float32Array(buf, K * 4, K), q: new Int8Array(buf, K * 8, K * dims) };
}
// Kans per soort zaak (som 1), voor één genormaliseerde vraagvector
export function classify(head, qvec) {
  const { K, dims, bias, scales, q, temperature = 1 } = head;
  const z = new Float32Array(K);
  let max = -Infinity;
  for (let k = 0; k < K; k++) {
    let s = 0;
    const off = k * dims;
    for (let d = 0; d < dims; d++) s += q[off + d] * qvec[d];
    z[k] = (bias[k] + s * scales[k]) / temperature;
    if (z[k] > max) max = z[k];
  }
  let sum = 0;
  for (let k = 0; k < K; k++) sum += z[k] = Math.exp(z[k] - max);
  for (let k = 0; k < K; k++) z[k] /= sum;
  return z;
}
// Beste en op één na beste soort volgens de getrainde laag (alleen soorten die nu in de AI-index staan)
export function headTop(index, probs) {
  const { head, catSet } = index;
  let best = null;
  let second = null;
  for (let k = 0; k < head.K; k++) {
    const name = head.classes[k];
    if (name !== NONE_CLASS && !catSet.has(name)) continue;
    const c = { name, p: probs[k] };
    if (!best || c.p > best.p) [second, best] = [best, c];
    else if (!second || c.p > second.p) second = c;
  }
  return { best, second };
}

// Gelijkenis van de vraag met elk item (vectoren zijn genormaliseerd, dus het inproduct is de cosinus)
export function scoreAll(index, qvec) {
  const { items, dims, scales, q } = index;
  const out = new Float32Array(items.length);
  for (let i = 0; i < items.length; i++) {
    let s = 0;
    const off = i * dims;
    for (let d = 0; d < dims; d++) s += q[off + d] * qvec[d];
    out[i] = s * scales[i];
  }
  return out;
}

const round = (x) => Math.round(x * 1000) / 1000;

// Wat bedoelt de bestuurder? Eén zaak, een soort zaak, een bekende plek, of niets dat erop lijkt.
// Uitkomst: { kind: 'place'|'category'|'landmark'|'none', score, confident, ... }
export function interpret(index, scores, { limit = 4, probs = null } = {}) {
  const nn = interpretSimilarity(index, scores, { limit });
  if (!probs || !index.head) return nn;
  // Met de getrainde laag: die beslist welke soort zaak (of "weet ik niet"), behalve als de vraag
  // duidelijk de naam van één zaak of bekende plek is. Twijfelt de laag, dan blijft het bij de gelijkenis.
  const { items } = index;
  let nameHit = -1;
  for (let i = 0; i < items.length; i++) if (items[i].k !== 'c' && scores[i] > nameHit) nameHit = scores[i];
  if (nameHit >= THRESHOLDS.nameSure) return { ...nn, how: 'gelijkenis' };
  const { best, second } = headTop(index, probs);
  const t = index.head.thresholds;
  // 'gelijkenis-eerst': heeft de gelijkenis al een antwoord, dan blijft dat; de laag helpt alleen als de
  // gelijkenis "weet ik niet" zegt. 'training-eerst': de laag beslist (behalve bij een duidelijke naam).
  if (index.head.order === 'gelijkenis-eerst' && nn.kind !== 'none') return { ...nn, how: 'gelijkenis', p: round(best.p) };
  const extra = { how: 'training', p: round(best.p), second: second ? { name: second.name, p: round(second.p) } : null };
  if (best.name === NONE_CLASS) {
    if (best.p >= t.none) return { kind: 'none', score: nn.score, gap: nn.gap, confident: false, ...extra };
    return { ...nn, how: 'gelijkenis', p: round(best.p) };
  }
  if (best.p < t.min) return { ...nn, how: 'gelijkenis', p: round(best.p) };
  const confident = best.p >= t.sure;
  const inCat = [];
  for (let i = 0; i < items.length; i++) if (items[i].k === 'p' && items[i].cat === best.name) inCat.push([i, scores[i]]);
  inCat.sort((a, b) => b[1] - a[1]);
  const place = (i) => ({ ...items[i], score: round(scores[i]) });
  const base = { score: nn.score, gap: nn.gap, confident, ...extra };
  if (inCat.length === 1) return { kind: 'place', ...base, place: place(inCat[0][0]), alternatives: [], category: best.name };
  return { kind: 'category', ...base, category: best.name, phrase: null, count: inCat.length, candidates: inCat.slice(0, limit).map(([i]) => place(i)) };
}

function interpretSimilarity(index, scores, { limit = 4 } = {}) {
  const { items } = index;
  const catBest = new Map(); // soort zaak -> beste score (via zijn woorden)
  const placeScore = new Map(); // zaak-id -> score
  let bestPlace = null;
  let bestLm = null;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const s = scores[i];
    if (it.k === 'c') {
      if (!catBest.has(it.cat) || s > catBest.get(it.cat).score) catBest.set(it.cat, { score: s, phrase: it.text });
    } else if (it.k === 'p') {
      placeScore.set(i, s);
      if (!bestPlace || s > bestPlace.score) bestPlace = { i, score: s };
    } else if (it.k === 'l') {
      if (!bestLm || s > bestLm.score) bestLm = { i, score: s };
    }
  }
  let bestCat = null;
  for (const [cat, v] of catBest) if (!bestCat || v.score > bestCat.score) bestCat = { cat, ...v };

  const top = Math.max(bestCat?.score ?? -1, bestPlace?.score ?? -1, bestLm?.score ?? -1);
  // Per soort zaak (en per bekende plek) de beste score; de gap meten we tussen die groepen
  const groups = new Map();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const key = it.k === 'l' ? `l:${it.id}` : `c:${it.cat}`;
    if (!groups.has(key) || scores[i] > groups.get(key)) groups.set(key, scores[i]);
  }
  const ranked = [...groups.values()].sort((a, b) => b - a);
  const gap = top - (ranked[THRESHOLDS.gapRank - 1] ?? ranked[ranked.length - 1] ?? 0);
  const base = { score: round(top), gap: round(gap) };
  if (top < THRESHOLDS.minTop || gap < THRESHOLDS.minGap) return { kind: 'none', ...base, confident: false };
  const confident = top >= THRESHOLDS.sureTop && gap >= THRESHOLDS.sureGap;
  const place = (i) => ({ ...items[i], score: round(placeScore.get(i)) });

  if (bestLm && bestLm.score === top) return { kind: 'landmark', ...base, confident, landmark: items[bestLm.i] };

  if (bestPlace && (!bestCat || bestPlace.score >= bestCat.score + THRESHOLDS.placeOverCategory)) {
    // Andere zaken die bijna even goed passen, voor als we het niet zeker weten
    const alts = [...placeScore.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([i]) => place(i));
    return { kind: 'place', ...base, confident, place: place(bestPlace.i), alternatives: alts };
  }

  // Een soort zaak: de zaken van die soort die zelf het best bij de vraag passen
  const inCat = [...placeScore.entries()].filter(([i]) => items[i].cat === bestCat.cat).sort((a, b) => b[1] - a[1]);
  if (inCat.length === 1) return { kind: 'place', ...base, confident, place: place(inCat[0][0]), alternatives: [], category: bestCat.cat };
  return { kind: 'category', ...base, confident, category: bestCat.cat, phrase: bestCat.phrase, count: inCat.length, candidates: inCat.slice(0, limit).map(([i]) => place(i)) };
}

// Woorden die alleen iets over de rit zeggen (tijd, duur, parkeren). Blijft er na het weghalen
// daarvan niets over, dan is er ook niets om met AI te zoeken.
const TRIP_WORDS = new Set(
  ('ik je jij we wij u wil wilt willen ga gaat gaan moet moeten kan kun kunnen zou naar de het een bij in op aan van voor om tot vanaf na ' +
    'uur uurtje uurtjes uren minuten minuut min kwartier half kwart over dag dagje hele lang langer kort korter ' +
    'vandaag morgen overmorgen vanavond vanmiddag vanochtend vanmorgen ochtend middag avond nacht straks nu zo ' +
    'maandag dinsdag woensdag donderdag vrijdag zaterdag zondag weekend volgende week ' +
    'parkeren parkeer parkeerplek parkeerplaats plek plekje rijden staan neerzetten kwijt ' +
    'max maximaal hooguit lopen loopafstand euro gratis goedkoop goedkoopst goedkoopste duur garage garages straat p+r transferium ' +
    'waar wat hoe ergens graag even eens alsjeblieft liever alleen ook nog maar dan toch eigenlijk misschien wel niet geen is ben zijn ' +
    'please the a to at for near and hours hour minutes parking park').split(' '),
);
export function aiQuery(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+ ]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !TRIP_WORDS.has(w) && !/^\d+([.,:]\d+)?$/.test(w) && !/^\d+(u|e|ste|de)$/.test(w));
  return words.join(' ');
}

// Motor: laadt het model (via loadModel) en de vooraf berekende vectoren (via loadIndex) pas als het nodig is.
export function createSemanticEngine({ loadIndex, loadModel, supported = () => true }) {
  let status = supported() ? 'off' : 'unsupported'; // off | loading | ready | error | unsupported
  let index = null;
  let embed = null;
  let loading = null;
  let lastError = null;
  const listeners = new Set();
  const setStatus = (s) => {
    status = s;
    for (const fn of listeners) fn(s);
  };

  function enable(onProgress) {
    if (status === 'unsupported') return Promise.reject(new Error('Deze browser kan het AI-model niet draaien.'));
    if (status === 'ready') return Promise.resolve();
    loading ??= (async () => {
      setStatus('loading');
      try {
        const [idx, fn] = await Promise.all([loadIndex(), loadModel(onProgress)]);
        index = idx;
        embed = fn;
        setStatus('ready');
      } catch (err) {
        lastError = err;
        loading = null;
        setStatus('error');
        throw err;
      }
    })();
    return loading;
  }

  async function match(text) {
    if (status !== 'ready') throw new Error('AI-model is nog niet geladen');
    const query = aiQuery(text) || String(text);
    const qvec = await embed(query);
    const scores = scoreAll(index, qvec);
    const probs = index.head ? classify(index.head, qvec) : null;
    return { query, ...interpret(index, scores, { probs }) };
  }

  return {
    status: () => status,
    error: () => lastError,
    onStatus: (fn) => listeners.add(fn),
    enable,
    match,
    info: () => (index ? { ...index.meta, head: index.head ? { classes: index.head.K - 1, trainedAt: index.head.trainedAt, counts: index.head.counts, metrics: index.head.metrics } : null } : null),
  };
}
