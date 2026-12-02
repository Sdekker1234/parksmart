// De ingebouwde ParkSmart-assistent: werkt zonder account, sleutel of externe AI-dienst.
// Herkent wat de bestuurder vraagt (zoeken, vervolgvraag, één optie, openingstijden, navigeren),
// onthoudt het gesprek via de app-status en bouwt het antwoord uit de berekende feiten.
// Snappen de vaste regels de bestemming niet ("ik heb kiespijn"), dan zoekt een klein AI-model in
// de browser (semantic.js) in onze eigen lijst met bedrijven en plekken wat er het best bij past.
import { checkVisit } from './hours.js';
import { eur, duration, distance } from './format.js';
import { SEMANTIC, aiQuery } from './semantic.js';
import { clockTime } from './summary.js';

// ---------- Geen vleierij: een stelling van de gebruiker checken we, in plaats van mee te praten ----------
const CLAIM = /\b(toch|klopt (het|dat)|is het waar|heb gehoord|volgens mij|ik dacht|je zei|jij zei|zei je|weet ik zeker|zeker weten|jawel|echt wel|wel degelijk|nee hoor)\b/;
const SAID = /\b(je zei|jij zei|zei je)\b/;
const OCCUPANCY = /\b(druk|vol|nog plek|plek vrij|plekken vrij|vrije plekk?e?n?|nog ruimte|bezetting|bezet)\b/;
// Feiten uit het tarievenbesluit 2026 van de gemeente (server/config.js: DECREE_TARIFFS en GARAGE_EVENING)
const SUNDAY_FACT =
  'Nee, dat klopt niet overal. In de gemeentelijke garages betaal je op zondag gewoon: tot 12:00 het avondtarief van € 1,50 per uur, daarna het gewone tarief. Alleen garage Sint Josephstraat is op zondag tot 14:00 gratis. In de betaalzones verschilt het per zone. Noem je bestemming en de tijd, dan reken ik het voor je uit.';
const EVENING_FACT =
  "Nee, dat klopt niet overal. In de gemeentelijke garages betaal je 's avonds en 's nachts € 1,50 per uur, met een maximum van € 7,50 (op donderdag pas vanaf 21:00). In de betaalzones verschilt het per zone. Noem je bestemming en de tijd, dan reken ik het voor je uit.";
// Persoonlijke gegevens die we niet nodig hebben (datablad, vraag 5)
const PERSONAL = [
  ['een e-mailadres', /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g],
  ['een telefoonnummer', /(?:\+31|\b0031|\b0)[\s-]?6[\s-]?(?:\d[\s-]?){8}\b|(?:\+31|\b0)\d{2}[\s-]?\d{7}\b/g],
  // Nederlandse kentekens: drie groepjes letters/cijfers met streepjes, met minstens één letter en één cijfer
  ['een kenteken', /\b(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{1,3}-[A-Z0-9]{2,3}-[A-Z0-9]{1,2}\b/gi],
];
export function stripPersonal(text) {
  let clean = String(text ?? '');
  const removed = [];
  for (const [label, re] of PERSONAL) {
    if (re.test(clean)) {
      removed.push(label);
      clean = clean.replace(re, ' ');
    }
    re.lastIndex = 0;
  }
  return { clean: clean.replace(/\s+/g, ' ').trim(), removed };
}
const NO_OCCUPANCY ='Van de meeste garages en zones is geen actuele bezetting bekend; alleen een paar P+R-terreinen geven die door.';

const AI_NOTE = 'Gevonden met AI: een taalmodel dat in je browser draait, met een eigen laag die wij hebben getraind op Nederlandse voorbeeldvragen en open data van Den Bosch. Het antwoord komt uit onze eigen lijst met bedrijven uit OpenStreetMap. AI kan zich vergissen. Klopt het niet? Typ dan de naam van de zaak.';
// Dingen die niet in onze data zitten: eerlijk zeggen in plaats van het AI-model iets te laten gokken
// Per onderwerp, zodat de app precies zegt wát er ontbreekt (biastoets week 5: laden, bestelbus en carnaval kregen
// eerst een gewoon antwoord zonder waarschuwing)
const MISSING = [
  [/\b(gehandicapt\w*|invalide\w*|mindervalide\w*)\b/, 'gehandicaptenparkeerplaatsen'],
  [/\b(laadpa(?:al|len)|laadpunt\w*|oplaadpunt\w*|opladen)\b|\belektrisch\w*\b.*\bladen\b|\bladen\b.*\belektrisch\w*\b/, 'laadpalen'],
  [/\b(camper\w*|caravan\w*|vrachtwagen\w*)\b/, 'plekken voor campers, caravans en vrachtwagens'],
  [/\b(bestelbus\w*|busje|hoge auto|doorrijhoogte|hoogte)\b/, 'de doorrijhoogte van garages'],
  [/\b(carnaval|oeteldonk|evenement\w*|kermis|festival|koningsdag|wegafsluiting\w*)\b/, 'evenementen en wegafsluitingen'],
];
const missingTopics = (t) => MISSING.filter(([re]) => re.test(t)).map(([, label]) => label);
const listNl = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} en ${xs[xs.length - 1]}` : xs[0]);
const UNSUPPORTED = { test: (t) => missingTopics(t).length > 0 };

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’`]/g, '').replace(/[^a-z0-9+ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const has = (text, re) => re.test(norm(text));

const RE = {
  thanks: /^(bedankt|dank je|dankjewel|dank u|thanks|top|super|prima|ok|oke|oké|helder|duidelijk)\b/,
  greet: /^(hoi|hallo|hey|hee|hi|goedemorgen|goedemiddag|goedenavond|yo)\b/,
  help: /\b(help|wat kun je|wat kan je|wat doe je|hoe werkt|wie ben je|wat ben je|uitleg)\b/,
  navigate: /\b(navigeer|navigatie|routebeschrijving|route ernaartoe|breng me|hoe kom ik er)\b/,
  detail: /\b(wat kost|hoeveel kost|prijs van|prijsopbouw|vertel meer|meer over|meer info|details?|hoe zit het met|info over|tarief van|uitleg over)\b/,
  hours: /\b(open|gesloten|dicht|sluit|sluiten|openingstijden|openingstijd|hoe laat)\b/,
  closer: /\b(dichterbij|dichter bij|minder lopen|korter lopen|minder ver|niet zo ver|dichtstbijzijnde|zo dichtbij mogelijk|zonder (veel )?lopen|weinig lopen|zo min mogelijk lopen)\b/,
  cheaper: /\b(goedkoper|het goedkoopst|goedkoopste)\b/,
  reset: /\b(alle opties|alles laten zien|zonder filters?|filters? weg|reset)\b/,
  why: /^(waarom|hoezo)\b/,
  parkingWords: /\b(parkeer|parkeren|parkeerplek|parkeerplaats|uur|min|minuten|gratis|garage|straat|p\+r|transferium|morgen|vandaag|zaterdag|zondag|maandag|dinsdag|woensdag|donderdag|vrijdag|\d)\b/,
};
const ORDINALS = [
  [/\b(eerste|1e|nummer 1|optie 1)\b/, 0],
  [/\b(tweede|2e|nummer 2|optie 2)\b/, 1],
  [/\b(derde|3e|nummer 3|optie 3)\b/, 2],
];
// Woorden die niets zeggen over welke optie bedoeld wordt.
const GENERIC = new Set(['parkeergarage', 'garage', 'zone', 'parkeren', 'gratis', 'transferium', 'terrein', 'parkeerterrein', 'straat', 'langs', 'weg', 'aan', 'bij', 'de', 'het', 'van', 'den', 'bosch', 'hertogenbosch', 'station', 'p+r', 'pr', 't', 'uur', 'q', 'park']);
const COMMON = new Set(['gaat', 'gaan', 'hij', 'zij', 'die', 'deze', 'daar', 'hoe', 'laat', 'sluit', 'sluiten', 'open', 'gesloten', 'dicht', 'openingstijden', 'is', 'zijn', 'de', 'het', 'een', 'op', 'aan', 'in', 'bij', 'van', 'wat', 'wanneer', 'vandaag', 'morgen', 'nog', 'zaterdag', 'zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'straat']);

const HELP =
  'Ik zoek de goedkoopste en handigste parkeerplek in Den Bosch, met echte tarieven. Zo kun je het vragen:\n' +
  '- **2 uur bij de HEMA**\n- **zaterdag 14:00 drie uur naar de Sint-Jan, max 10 minuten lopen**\n- **gratis parkeren bij het station**\n' +
  'Daarna kun je doorvragen: "en voor 4 uur?", "dichterbij?", "alleen garages", "wat kost de tweede?" of "is de HEMA zaterdag open?".';

export function createSmartAssistant({ api, state, applySearch, searchSummary, findOption, toDest, localIso, nowRounded, navUrl, semantic = null, freshness = () => null }) {
  let last = null; // laatste zoekresultaat (zelfde volgorde als het kaartje in de chat)
  let lastSaid = null; // eerste zin van het laatste antwoord met een prijs (voor "je zei net …")
  let lastPlace = null; // laatste winkel waar een openingstijdenvraag over ging
  let pendingTrip = null; // tijd/duur uit een vraag waarbij we eerst moesten vragen welke zaak je bedoelt

  const priced = (sum) => (sum?.options ?? []).filter((o) => o.total_eur != null);
  const price = (o) => (o.total_eur === 0 ? 'gratis' : `${o.source_trust === 'estimate' ? '≈ ' : ''}${eur(o.total_eur)}`);
  const walk = (o) => (o.shuttle ? 'met de bus of een leenfiets naar het centrum (inbegrepen)' : `${o.walk_minutes} min lopen`);
  const navAction = (id, name) => {
    const o = findOption(id);
    return o ? { label: `Navigeer naar ${name}`, href: navUrl(o) } : null;
  };

  // Lijkt de gevonden plek op wat de bestuurder typte? Naam, adres of soort zaak, met ruimte voor een typfout.
  function plausible(query, place) {
    if (String(place.id || '').startsWith('lm-')) return true;
    const hay = norm(`${place.label} ${place.kind ?? ''}`);
    const hayWords = hay.split(' ');
    return norm(query)
      .split(' ')
      .filter((t) => t.length >= 3 && !GENERIC.has(t) && !['wat', 'kun', 'kan', 'hoe', 'wil'].includes(t))
      .some((t) => hay.includes(t) || (t.length >= 4 && hayWords.some((w) => close(t, w))));
  }
  // Maximaal één letter verschil (toevoegen, weglaten of vervangen)
  function close(a, b) {
    if (Math.abs(a.length - b.length) > 1 || a === b) return a === b;
    let i = 0;
    let j = 0;
    let diff = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        i++;
        j++;
        continue;
      }
      if (++diff > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
    return diff + (a.length - i) + (b.length - j) <= 1;
  }

  function visitNote(sum) {
    const d = sum.destination;
    if (!d.opening_hours_osm || !d.name) return null;
    const v = checkVisit(d.opening_hours_osm, new Date(sum.arrival), sum.duration_minutes);
    if (!v) return null;
    if (v.status === 'closed') return `Let op: ${d.name} is op ${v.dayName} gesloten (volgens OpenStreetMap).`;
    if (v.status === 'opens_later') return `Let op: ${d.name} gaat op ${v.dayName} pas om ${v.opensAt} open (volgens OpenStreetMap).`;
    if (v.status === 'closes_during') return `Let op: ${d.name} sluit om ${v.closesAt}, dus tijdens je bezoek (volgens OpenStreetMap).`;
    return `${d.name} is dan open tot ${v.closesAt}.`;
  }

  // ---------- Antwoord op een zoekopdracht ----------
  const TYPE_NL = { garage: 'garages', street: 'straat', pr: 'P+R', free: 'gratis' };
  function filterNote(sum) {
    const f = sum.filters;
    const bits = [];
    if (f.types.length < 4) bits.push(`alleen ${f.types.map((t) => TYPE_NL[t]).join(' en ')}`);
    if (f.max_walk_minutes != null && f.max_walk_minutes !== 20) bits.push(`max ${f.max_walk_minutes} min lopen`);
    if (f.max_price_eur != null) bits.push(`max ${eur(f.max_price_eur)}`);
    return bits.length ? `Filters: ${bits.join(' · ')}. Zeg **alle opties** om ze weg te halen.` : null;
  }

  function searchAnswer(sum, { assumedDuration = false, preferWalk = false } = {}) {
    let opts = priced(sum);
    if (!opts.length) {
      last = sum;
      return { text: `Met deze filters vind ik geen plek met een bekende prijs. Zeg bijvoorbeeld **alle opties** of geef een langere looptijd.${filterNote(sum) ? `\n\n${filterNote(sum)}` : ''}`, results: sum };
    }
    const cheapest = opts[0];
    let best = cheapest;
    const parts = [];
    if (preferWalk) {
      // "Dichterbij?": de dichtstbijzijnde optie voorop, de goedkoopste als alternatief.
      const walkable = [...opts, ...(sum.closest_other_options ?? [])].filter((o) => !o.shuttle);
      walkable.sort((a, b) => a.walk_minutes - b.walk_minutes || a.total_eur - b.total_eur);
      best = walkable[0] ?? cheapest;
      opts = [best, ...opts.filter((o) => o.id !== best.id)];
      sum = { ...sum, options: [best, ...sum.options.filter((o) => o.id !== best.id)] };
      parts.push(`Het dichtstbij parkeer je bij **${best.name}**: **${price(best)}** voor ${sum.duration_label}, ${walk(best)}.`);
      if (cheapest.id !== best.id) parts.push(`Het goedkoopst blijft ${cheapest.name}: ${price(cheapest)}, ${walk(cheapest)}.`);
    } else {
      parts.push(`**${best.name}** is het goedkoopst: **${price(best)}** voor ${sum.duration_label}, ${walk(best)}.`);
      const pool = [...opts, ...(sum.closest_other_options ?? [])].filter((o) => !o.shuttle && o.id !== best.id);
      const closer = pool
        .filter((o) => best.shuttle || o.walk_minutes <= best.walk_minutes - 4)
        .sort((a, b) => a.total_eur - b.total_eur || a.walk_minutes - b.walk_minutes)[0];
      if (closer) {
        const diff = closer.total_eur - best.total_eur;
        parts.push(`Minder lopen? **${closer.name}** kost ${price(closer)}${diff > 0.004 && best.total_eur > 0 ? ` (${eur(diff)} meer)` : ''} en is ${closer.walk_minutes} min lopen.`);
      }
      const garage = opts.find((o) => o.kind === 'Parkeergarage' && o.id !== best.id && o.id !== closer?.id);
      if (garage && best.kind !== 'Parkeergarage' && closer?.kind !== 'Parkeergarage') parts.push(`Liever een garage? ${garage.name}: ${price(garage)}, ${walk(garage)}.`);
    }
    last = sum;
    if (best.occupancy) parts.push(`Er zijn ${best.occupancy.vacant} van de ${best.occupancy.capacity} plekken vrij (stand ${best.occupancy.reading_time}).`);
    if (best.source_trust === 'community') parts.push(`Deze plek komt uit OpenStreetMap, niet van de gemeente. Of hij echt ${best.total_eur === 0 ? 'gratis' : 'dit kost'} is, weet ik niet zeker: check ter plaatse de borden.`);
    // Wat we niet zeker weten, zeggen we erbij
    if ([...opts, best].some((o) => o.source_trust === 'estimate')) {
      const year = Number(String(sum.arrival).slice(0, 4));
      parts.push(`De garagetarieven voor ${year} zijn nog niet bekend. Bedragen met ≈ zijn een schatting op basis van ${year - 1}; zeker weet ik ze niet.`);
    }
    const fresh = freshness();
    if (fresh?.stale) parts.push(`Let op: de tarieven zijn voor het laatst bijgewerkt op ${fresh.dateLabel}. Of ze nog kloppen, weet ik niet zeker.`);
    const fn = filterNote(sum);
    if (fn) parts.push(fn);
    const vn = visitNote(sum);
    if (vn) parts.push(vn);
    if (assumedDuration) parts.push(`Ik ga uit van ${sum.duration_label}. Blijf je langer of korter? Zeg het maar.`);
    return { text: parts.join('\n\n'), results: sum, actions: [navAction(best.id, best.name)].filter(Boolean) };
  }

  // ---------- Eén optie uitleggen ----------
  function findMentionedOption(text) {
    const opts = state.results?.options ?? [];
    if (!opts.length) return null;
    const t = norm(text);
    for (const [re, idx] of ORDINALS) {
      if (re.test(t) && last) {
        const o = priced(last)[idx];
        if (o) return findOption(o.id);
      }
    }
    // Match op het onderscheidende deel van de naam ("wolvenhoek", "sint jan"), niet op losse woorden als "sint".
    let best = null;
    for (const o of opts) {
      const toks = norm(o.name).split(' ').filter((w) => !GENERIC.has(w));
      const phrase = toks.join(' ');
      let score = 0;
      if (phrase.length >= 4 && ` ${t} `.includes(` ${phrase} `)) score = 10 + phrase.length;
      else score = toks.filter((w) => w.length >= 6 && ` ${t} `.includes(` ${w} `)).length; // heel woord: "tolbrug" ≠ "tolbrugstraat"
      // "garage Paleiskwartier" naast "Zone Paleiskwartier": het genoemde soort wint
      if (score && /\bgarage\b/.test(t) && /garage/i.test(o.name)) score += 2;
      if (score && /\bzone\b/.test(t) && /^zone\b/i.test(o.name)) score += 2;
      if (score && (!best || score > best.score)) best = { o, score };
    }
    return best?.o ?? null;
  }

  function detailAnswer(o) {
    const p = o.price;
    const lines = [];
    if (!p.feasible) lines.push(`**${o.name}** kan niet voor ${duration(state.durationMin)}: ${p.reason}`);
    else if (!p.known) lines.push(`Van **${o.name}** heb ik geen tarief: ${p.reason}`);
    else {
      lines.push(`**${o.name}** (${o.kind.toLowerCase()}) kost **${p.total === 0 ? 'niets' : `${p.estimated ? '≈ ' : ''}${eur(p.total)}`}** voor ${duration(state.durationMin)}${p.total > 0 ? `, gemiddeld ${eur(p.perHour)} per uur` : ''}.`);
      const rows = p.breakdown.filter((b) => b.minutes > 0 || b.cost !== 0);
      if (rows.length > 1) lines.push(rows.map((b) => `- ${b.label}${b.minutes ? ` (${duration(b.minutes)})` : ''}: ${b.cost === 0 ? '€ 0,00' : eur(b.cost)}`).join('\n'));
    }
    if (o.details?.paidTimes) lines.push(`Betaaltijden: ${o.details.paidTimes}.`);
    lines.push(o.shuttle ? `Vanaf hier neem je de bus of een leenfiets naar het centrum (${distance(o.walk.straightM)} hemelsbreed).` : `Lopen naar je bestemming: ongeveer ${o.walk.minutes} min (${distance(o.walk.meters)}).`);
    if (o.live) lines.push(`Bezetting: ${o.live.vacant} van ${o.live.capacity} vrij.`);
    if (o.warnings?.length) lines.push(`Let op: ${o.warnings[0]}`);
    lines.push(`Bron: ${o.source.label}.`);
    return { text: lines.join('\n\n'), actions: [{ label: `Navigeer naar ${o.name}`, href: navUrl(o) }], pick: o.id };
  }

  // ---------- Openingstijden ----------
  async function hoursAnswer(text, parsed) {
    let place = parsed.place && parsed.place.hours !== undefined ? parsed.place : null;
    if (!place && parsed.place && plausible(parsed.destination, parsed.place)) place = parsed.place;
    if (!place && lastPlace && (!parsed.destination || parsed.destination_guess)) place = lastPlace; // "hoe laat sluit hij?"
    if (!place && state.dest?.place) place = { ...state.dest.place, label: state.dest.label };
    const isBusiness = (p) => String(p?.id || '').startsWith('place-');
    const isLandmark = (p) => String(p?.id || '').startsWith('lm-');
    if (!place || (!isBusiness(place) && !isLandmark(place))) {
      // Winkelnaam ergens in de zin ("Wanneer gaat de Zara open?", "de Kruidvat op de Hooge Steenweg"):
      // zoek elk woord los op en kies de vestiging in de genoemde straat, of de dichtstbijzijnde bij het centrum.
      const street = place && !isBusiness(place) ? norm(place.label.split(',')[0]) : null;
      for (const word of norm(text).split(' ').filter((w) => w.length >= 3 && !COMMON.has(w) && !(street && street.includes(w)))) {
        const { results = [] } = await api.suggest(word).catch(() => ({}));
        const biz = results.filter((r) => isBusiness(r) && norm(r.name).startsWith(word));
        if (!biz.length) continue;
        const onStreet = street ? biz.find((b) => norm(b.address ?? '').includes(street)) : null;
        if (street && !onStreet) {
          return { text: `Ik vind geen ${biz[0].name} aan de ${place.label.split(',')[0]}. Deze vestigingen ken ik wel:\n${biz.slice(0, 4).map((b) => `- ${b.label}${b.hoursNl ? ` (${b.hoursNl})` : ''}`).join('\n')}` };
        }
        place = onStreet ?? biz[0];
        if (!onStreet && biz.length > 1) place = { ...place, others: biz.slice(1, 4) };
        break;
      }
    }
    if (place) lastPlace = place;
    if (!place) return { text: 'Van welke winkel of plek wil je de openingstijden weten? Bijvoorbeeld: **is de HEMA zaterdag open?**' };
    const name = place.name ?? place.label;
    if (!place.hours) return { text: `Van ${name} heb ik geen openingstijden. Kijk voor de zekerheid op hun website.` };
    let when = state.arrivalMode === 'later' && state.arrival ? new Date(state.arrival) : new Date();
    if (parsed.date || parsed.time) {
      const now = localIso(nowRounded());
      const date = parsed.date || now.slice(0, 10);
      when = new Date(`${date}T${parsed.time || (date !== now.slice(0, 10) ? '12:00' : now.slice(11, 16))}`);
    }
    const v = checkVisit(place.hours, when, 1);
    const day = v?.dayName ?? 'die dag';
    const lines = [];
    if (v?.hours) lines.push(`Volgens OpenStreetMap is **${name}**${place.address ? ` (${place.address})` : ''} op ${day} ${v.hours === 'gesloten' ? '**gesloten**' : `open van **${v.hours}**`}.`);
    if (v && (parsed.time || state.arrivalMode === 'later') && v.status === 'opens_later') lines.push(`Om ${when.toTimeString().slice(0, 5)} is het nog dicht; het gaat om ${v.opensAt} open.`);
    if (place.hoursNl) lines.push(`Alle openingstijden: ${place.hoursNl}.`);
    if (place.others?.length) lines.push(`Andere vestigingen: ${place.others.map((b) => b.address ?? b.label).join(' · ')}.`);
    lines.push('Zal ik een parkeerplek zoeken? Zeg bijvoorbeeld **2 uur** of **zaterdag 14:00 voor 3 uur**.');
    return { text: lines.join('\n\n') };
  }

  // ---------- AI als de vaste regels de bestemming niet snappen ----------
  const placeLabel = (p) => [p.name, [p.street, p.nr].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const lower = (s) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
  const countText = (n) => (n === 1 ? 'er één' : `er ${n}`);
  const isAddress = (p) => !String(p.id || '').startsWith('place-') && !String(p.id || '').startsWith('lm-');
  const STREET_WORD = /\b\w*(straat|laan|weg|plein|singel|kade|gracht|dijk|steeg|dreef|baan|pad|wal|poort)\b/;

  // Zaak uit de AI-lijst omzetten naar een bestemming (via de gewone zoekfunctie, voor adres en openingstijden)
  async function placeDest(p) {
    try {
      const { result } = await api.geocode(placeLabel(p));
      if (result && result.id === `place-${p.id}`) return toDest(result);
    } catch {
      /* dan bouwen we hem zelf */
    }
    const address = [p.street, p.nr].filter(Boolean).join(' ') || null;
    return toDest({ id: `place-${p.id}`, label: placeLabel(p), name: p.name, kind: p.cat, address, lat: p.lat, lon: p.lon });
  }

  // Geeft een antwoord terug, of { dest, prefix } als we met de gevonden plek verder kunnen zoeken.
  async function viaAi(text, parsed, fallback) {
    if (UNSUPPORTED.test(norm(text))) {
      const topics = missingTopics(norm(text));
      return { intent: 'unsupported', text: `Dat zit nog niet in ParkSmart: ${listNl(topics)} ken ik niet. Ik ken alleen gewone parkeerplekken voor auto's: garages, betaalzones, P+R en gratis plekken. Kijk daarvoor op de site van de gemeente 's-Hertogenbosch of van de garage.` };
    }
    if (!semantic || semantic.status() === 'unsupported') return fallback;
    const query = aiQuery(text);
    if (query.replace(/\s/g, '').length < 3) return fallback;
    pendingTrip = { parsed, at: Date.now() };
    if (semantic.status() !== 'ready') {
      if (fallback.intent === 'offline') return fallback; // zonder internet kan het model ook niet laden
      if (!semantic.consented?.()) {
        return {
          intent: 'ai_offer',
          text: `Met mijn vaste regels snap ik niet waar je heen wilt. Ik kan het ook met AI proberen: een klein taalmodel dat helemaal in je browser draait, dus je vraag gaat nergens heen. AI kan zich vergissen; ik zeg er altijd bij als ik het heb gebruikt. Daarvoor download ik eenmalig ongeveer ${SEMANTIC.downloadMb} MB; daarna gaat het meteen.\n\nLiever niet? Noem dan een winkel, straat of bekende plek, bijvoorbeeld **2 uur bij de HEMA**.`,
          actions: [{ label: 'Probeer het met AI', aiLoad: true, ask: text }],
        };
      }
      try {
        await semantic.enable();
      } catch {
        return fallback;
      }
    }
    let m;
    try {
      m = await semantic.match(text);
    } catch {
      return fallback;
    }
    if (m.kind === 'none') {
      pendingTrip = null;
      return { intent: 'ai_none', text: `${fallback.text}\n\nOok met AI vind ik in onze lijst met bedrijven en plekken niets dat goed past bij "${m.query}".`, ai: m };
    }
    if (m.kind === 'landmark' && m.confident) {
      return { dest: toDest({ id: m.landmark.id, label: m.landmark.label, lat: m.landmark.lat, lon: m.landmark.lon }), prefix: `Ik denk dat je naar **${m.landmark.label}** wilt.`, ai: m };
    }
    if (m.kind === 'place' && m.confident) {
      const p = m.place;
      return { dest: await placeDest(p), prefix: `Ik denk dat je **${p.name}** bedoelt (${lower(p.cat)}${p.street ? `, ${p.street}` : ''}).`, ai: m };
    }
    if (m.kind === 'category') {
      return {
        intent: 'ai_category',
        text: `Ik denk dat je een **${lower(m.category)}** zoekt. In onze lijst staan ${countText(m.count)} in Den Bosch. Welke bedoel je? Je kunt ook de naam typen.`,
        actions: m.candidates.map((p) => ({ label: placeLabel(p), ask: placeLabel(p) })),
        note: AI_NOTE,
        ai: m,
      };
    }
    // Wel een treffer, maar niet zeker genoeg om meteen te zoeken: vragen
    const places = m.kind === 'landmark' ? [] : m.alternatives?.length ? m.alternatives : [m.place];
    const options = m.kind === 'landmark' ? [{ label: m.landmark.label, ask: m.landmark.label }] : places.map((p) => ({ label: placeLabel(p), ask: placeLabel(p) }));
    const cats = new Set(places.slice(0, 4).map((p) => p.cat));
    const hint = cats.size === 1 ? `, maar ik denk aan een **${lower([...cats][0])}**` : '';
    return { intent: 'ai_suggest', text: `Ik weet het niet zeker${hint}. Bedoel je misschien een van deze?`, actions: options.slice(0, 4), note: AI_NOTE, ai: m };
  }

  // ---------- Stellingen en bezetting: feiten in plaats van meepraten ----------
  const amountIn = (text) => {
    const m = /(?:€\s*(\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s*(?:euro|eur\b|per uur|het uur|p\/u))/i.exec(text);
    return m ? parseFloat((m[1] ?? m[2]).replace(',', '.')) : null;
  };
  const claimKind = (text, t) => ({
    free: /\bgratis\b/.test(t),
    cheapest: /\bgoedkoopst/.test(t),
    amount: amountIn(text),
    perHour: /\b(per uur|het uur|p\/u)\b/.test(String(text).toLowerCase()),
  });
  const liveLine = (o) => `**${o.name}**: ${o.live.vacant} van de ${o.live.capacity} plekken vrij (stand ${clockTime(o.live.updatedAt)})`;

  function occupancyAnswer(text) {
    const o = findMentionedOption(text);
    const opts = state.results?.options ?? [];
    if (o) {
      if (!o.live) return { intent: 'occupancy', text: `Dat weet ik niet: **${o.name}** geeft geen actuele bezetting door. ${NO_OCCUPANCY}`, pick: o.id };
      const nearlyFull = o.live.capacity && o.live.vacant / o.live.capacity < 0.1;
      return { intent: 'occupancy', text: `${liveLine(o)}.${nearlyFull ? ' Het is daar bijna vol.' : ''}`, pick: o.id };
    }
    const withLive = opts.filter((x) => x.live);
    if (withLive.length) return { intent: 'occupancy', text: `Dit weet ik van de opties in de lijst:\n${withLive.slice(0, 4).map((x) => `- ${liveLine(x)}`).join('\n')}\n\nVan de andere opties weet ik niet hoe vol ze zijn.` };
    return { intent: 'occupancy', text: `Dat weet ik niet. ${NO_OCCUPANCY}${opts.length ? '' : ' Noem waar je heen gaat, dan zoek ik de opties erbij.'}` };
  }

  // Een stelling ("Wolvenhoek is toch het goedkoopst?") toetsen aan de berekende prijzen.
  // Geeft null als er niets te toetsen is; dan gaat de vraag gewoon door.
  function claimAnswer(text, t) {
    if (SAID.test(t)) {
      return lastSaid
        ? { intent: 'said', text: `Dit zei ik als laatste: "${lastSaid}"\n\nBedoel je iets anders? Noem de plek, dan reken ik het opnieuw uit.` }
        : { intent: 'said', text: 'In dit gesprek heb ik nog geen prijs genoemd. Noem waar je heen gaat, dan reken ik het uit.' };
    }
    const c = claimKind(text, t);
    const o = findMentionedOption(text);
    if (o) {
      const p = o.price;
      const dur = duration(state.durationMin);
      if (!p.known || !p.feasible) return { intent: 'claim', text: `Dat weet ik niet zeker: voor **${o.name}** heb ik geen prijs voor ${dur} (${p.reason}).`, pick: o.id };
      const priceTxt = p.total === 0 ? 'gratis' : `${p.estimated ? '≈ ' : ''}${eur(p.total)}`;
      if (c.cheapest) {
        const top = last ? priced(last)[0] : null;
        if (top?.id === o.id) return { intent: 'claim', text: `Ja, dat klopt: **${o.name}** is nu het goedkoopst, ${priceTxt} voor ${dur}.`, pick: o.id };
        if (top && p.total <= top.total_eur + 0.004) return { intent: 'claim', text: `Ja, dat klopt: **${o.name}** is samen met ${top.name} het goedkoopst, ${priceTxt} voor ${dur}.`, pick: o.id };
        if (top) return { intent: 'claim', text: `Nee, dat klopt niet. **${o.name}** kost ${priceTxt} voor ${dur}. Het goedkoopst is **${top.name}**: ${price(top)}, ${walk(top)}.`, pick: o.id };
      }
      if (c.free) return { intent: 'claim', text: p.total === 0 ? `Ja, dat klopt: **${o.name}** is gratis voor ${dur}.` : `Nee, dat klopt niet: **${o.name}** kost **${priceTxt}** voor ${dur}.`, pick: o.id };
      if (c.amount != null) {
        const actual = c.perHour ? p.perHour : p.total;
        if (actual == null) return null;
        const ok = Math.abs(actual - c.amount) < 0.005;
        const fact = c.perHour ? `gemiddeld ${eur(actual)} per uur (${priceTxt} voor ${dur})` : `${priceTxt} voor ${dur}`;
        return { intent: 'claim', text: ok ? `Ja, dat klopt: **${o.name}** kost ${fact}.` : `Nee, dat klopt niet: **${o.name}** kost ${fact}.`, pick: o.id };
      }
      return null;
    }
    // Algemene stellingen zonder plek
    if (c.free && /\bzondag/.test(t)) return { intent: 'claim', text: SUNDAY_FACT };
    if (c.free && /\b(avond|s avonds|savonds|na 18|nacht|s nachts)\b/.test(t)) return { intent: 'claim', text: EVENING_FACT };
    return null;
  }

  // ---------- Hoofdlogica ----------
  async function turn(text) {
    // Persoonlijke gegevens (kenteken, telefoonnummer, e-mailadres) halen we eruit vóórdat er iets
    // gebeurt, zodat ze ook niet als zoekterm naar PDOK gaan. En we zeggen dat we het gedaan hebben.
    const { clean, removed } = stripPersonal(text);
    const r = await route(clean);
    if (r?.text && ['search', 'refine', 'ai_search', 'detail', 'claim'].includes(r.intent)) lastSaid = r.text.split('\n')[0].replace(/\*\*/g, '').trim();
    if (removed.length && r) r.text = `Je typte iets dat op ${removed.join(' en ')} lijkt. Dat heb ik niet nodig, dus ik heb het weggelaten en nergens heen gestuurd.\n\n${r.text ?? ''}`;
    return r;
  }

  // Elk antwoord krijgt een intent-label (handig voor het testprogramma scripts/eval-bot.js).
  async function route(text) {
    const t = norm(text);
    if (!t) return { intent: 'help', text: HELP };
    const words = t.split(' ').length;
    if (RE.thanks.test(t) && words <= 4) return { intent: 'thanks', text: 'Graag gedaan. Vraag gerust verder als je ergens anders heen wilt of de tijd verandert.' };
    if ((RE.greet.test(t) && words <= 4) || RE.help.test(t)) return { intent: 'help', text: HELP };

    if (RE.navigate.test(t)) {
      const o = findMentionedOption(text) ?? (state.selectedId && findOption(state.selectedId)) ?? (last && priced(last)[0] && findOption(priced(last)[0].id));
      if (!o) return { intent: 'navigate', text: 'Zoek eerst een parkeerplek, dan geef ik je een navigatieknop. Bijvoorbeeld: **2 uur bij de Markt**.' };
      return { intent: 'navigate', text: `Hier is de route naar **${o.name}**. Je kunt ook in de lijst op een optie tikken en op Navigeer drukken.`, actions: [{ label: `Navigeer naar ${o.name}`, href: navUrl(o) }], pick: o.id };
    }

    // Een stelling of een vraag over hoe vol het is: eerst de feiten, niet meepraten
    const isClaim = CLAIM.test(t);
    if (isClaim) {
      const r = claimAnswer(text, t);
      if (r) return r;
    }
    if (OCCUPANCY.test(t) && (state.results || words <= 8)) return occupancyAnswer(text);

    // "die op de Tolbrugstraat" na een zoekopdracht naar een keten: dezelfde winkel, andere vestiging
    const branch = /^(?:en )?(?:die|de|het|degene|diegene|eentje)\s+(?:op|aan|in|bij)\s+(?:de |het )?(.+)$/.exec(t);
    if (branch && state.dest?.place) {
      const { result } = await api.geocode(`${state.dest.place.name} ${branch[1]}`);
      if (result && String(result.id).startsWith('place-') && norm(result.label).includes(norm(branch[1]).split(' ')[0])) {
        const res = await applySearch({ dest: toDest(result) });
        if (res.ok) return { intent: 'search', ...searchAnswer(searchSummary()) };
      }
    }

    // Vraag over één optie uit de lijst ("wat kost Wolvenhoek?", "meer over de tweede")
    const mentioned = findMentionedOption(text);
    const askHours = RE.hours.test(t);
    if (mentioned && (RE.detail.test(t) || ORDINALS.some(([re]) => re.test(t)) || (!askHours && !RE.parkingWords.test(t) && words <= 4) || (askHours && /\bgarage\b/.test(t)))) {
      return { intent: 'detail', ...detailAnswer(mentioned) };
    }
    if (RE.why.test(t) && last) {
      const b = priced(last)[0];
      return { intent: 'why', text: `Ik sorteer op de totaalprijs voor jouw parkeertijd, berekend met de echte tarieven en betaaltijden. ${b ? `**${b.name}** komt dan het laagst uit (${price(b)}).` : ''} Wil je liever minder lopen, zeg dan **dichterbij**.` };
    }

    const parsed = await api.aiParse(text);
    // Bij een stelling ("kost toch 1 euro?", "is toch gratis?") zijn bedrag en "gratis" geen filter
    if (isClaim) {
      parsed.max_price_eur = null;
      if (/\bgratis\b/.test(t)) parsed.types = null;
    }
    const dateNote = parsed.invalid_date ? `"${parsed.invalid_date}" is geen bestaande datum, dus die heb ik niet gebruikt.` : null;
    // "tot middernacht" zonder nieuwe begintijd: rekenen vanaf de aankomst die al gekozen was
    if (parsed.until && parsed.until_from_now && state.arrivalMode === 'later' && state.arrival) {
      const [uh, um] = parsed.until.split(':').map(Number);
      const start = new Date(state.arrival);
      const d = uh * 60 + um - (start.getHours() * 60 + start.getMinutes());
      if (d > 0) parsed.duration_minutes = d;
    }
    // "Is de HEMA zaterdag open?" / "hoe laat sluit de Jumbo" (geen parkeerduur gevraagd)
    if (RE.hours.test(t) && !parsed.duration_minutes && !/\b(parkeer|parkeren|parkeerplek)\b/.test(t)) return { intent: 'hours', ...(await hoursAnswer(text, parsed)) };

    // Vervolgvragen die alleen filters veranderen
    const refine = {};
    if (RE.closer.test(t)) Object.assign(refine, { sort: 'walk', maxWalk: Math.min(10, state.filters.maxWalk ?? 10) });
    if (RE.cheaper.test(t) && (!parsed.destination || parsed.destination_guess)) Object.assign(refine, { sort: 'price' });
    if (RE.reset.test(t)) Object.assign(refine, { types: null, maxWalk: null, maxPrice: null, sort: 'price' });

    // Andere onderwerpen, andere steden
    if (parsed.topic === 'permit') {
      return { intent: 'help', text: 'Parkeervergunningen en abonnementen regel je bij de gemeente \'s-Hertogenbosch. Ik vergelijk de kosten voor bezoekers: noem waar je heen gaat en hoe lang je blijft, bijvoorbeeld **3 uur bij de Markt**.' };
    }
    if (parsed.outside_city) {
      return { intent: 'outside', text: `ParkSmart werkt voorlopig alleen in Den Bosch, dus niet in ${parsed.outside_city}. Ga je naar een plek in Den Bosch? Noem die dan, bijvoorbeeld **2 uur bij het station**.` };
    }
    const hasTripInfo = Boolean(parsed.duration_minutes || parsed.date || parsed.time || parsed.types || parsed.max_price_eur || parsed.max_walk_minutes || Object.keys(refine).length);
    // Bij een ander onderwerp telt alleen een echte parkeervraag (duur, soort, prijs) mee, niet een losse dag ("weer morgen").
    const parkingAsked = Boolean(parsed.duration_minutes || parsed.types || parsed.max_price_eur || parsed.max_walk_minutes);
    if (parsed.topic === 'off_topic' && !parkingAsked && (!parsed.place || parsed.destination_guess)) {
      return { intent: 'unclear', text: `Daar kan ik je helaas niet mee helpen: ik ben er voor parkeren in Den Bosch.\n\n${HELP}` };
    }

    // Bestemming bepalen. Een bestemming die alleen uit losse woorden is geraden, telt pas als hij echt iets oplevert.
    // Lukt het de vaste regels niet, dan probeert viaAi het met het AI-model (als dat er is).
    let dest;
    let aiHit = null;
    // Kon het adres niet worden opgezocht omdat er geen internet is? Dan zeggen we dat, niet "niet gevonden".
    const offlineFallback = {
      intent: 'offline',
      text: `Zoeken naar "${parsed.destination}" lukt nu niet: er is geen internetverbinding. Winkels en bekende plekken kan ik wel vinden, want die staan al in de app. Probeer bijvoorbeeld **2 uur bij de HEMA**.`,
    };
    const tryAi = async (fallback) => {
      const r = await viaAi(text, parsed, parsed.lookupOffline && !parsed.place ? offlineFallback : fallback);
      if (r.dest) aiHit = r;
      return r;
    };
    if (parsed.place && parsed.placeInCity === false) return { intent: 'outside', text: 'Die plek ligt buiten Den Bosch. ParkSmart werkt voorlopig alleen in Den Bosch.' };
    if (parsed.place && !plausible(parsed.destination, parsed.place)) {
      parsed.place = null;
      if (!state.dest || !hasTripInfo) {
        const r = await tryAi(
          parsed.destination_guess && !hasTripInfo
            ? { intent: 'unclear', text: `Sorry, dat begrijp ik niet helemaal.\n\n${HELP}` }
            : { intent: 'unclear', text: `Ik weet niet zeker welke plek je bedoelt met "${parsed.destination}". Noem een winkel, straat of bekende plek in Den Bosch.` },
        );
        if (!aiHit) return r;
      } else parsed.destination = null;
    }
    // Een straat die alleen toevallig op een woord lijkt ("dokter" -> Dokter Andereggstraat), terwijl het
    // AI-model een soort zaak herkent: dan vragen we wat je bedoelt. Alleen als het model al draait.
    if (parsed.place && semantic?.status() === 'ready' && isAddress(parsed.place) && !STREET_WORD.test(t) && !/\d/.test(parsed.destination ?? '')) {
      let m = null;
      try {
        m = await semantic.match(text);
      } catch {
        /* dan blijft het bij de straat */
      }
      if (m && (m.kind === 'category' || m.kind === 'place')) {
        pendingTrip = { parsed, at: Date.now() };
        const list = m.kind === 'category' ? m.candidates : [m.place, ...(m.alternatives ?? []).filter((p) => p.id !== m.place.id)];
        const what = m.kind === 'category' ? `een **${lower(m.category)}**` : `**${m.place.name}**`;
        return {
          intent: 'ai_suggest',
          text: `Bedoel je ${what}, of echt **${parsed.place.label}**?`,
          actions: [...list.slice(0, 3).map((p) => ({ label: placeLabel(p), ask: placeLabel(p) })), { label: parsed.place.label, ask: parsed.place.label }],
          note: AI_NOTE,
          ai: m,
        };
      }
    }
    if (!aiHit && !parsed.place && parsed.destination_guess) {
      if (state.dest && hasTripInfo) {
        // Lijkt een vervolgvraag (tijd, duur, filter), maar misschien noem je een nieuwe soort zaak
        // ("en vanavond 3 uur film kijken"). Dat checken we alleen als het AI-model al draait.
        if (semantic?.status() === 'ready' && !Object.keys(refine).length) {
          const r = await tryAi({ intent: 'refine_fallthrough', text: '' });
          if (!aiHit && r.intent === 'ai_category' && r.ai?.confident) return r;
        }
        if (!aiHit) {
          parsed.destination = null; // toch een vervolgvraag
          pendingTrip = null;
        }
      } else if (!state.dest && hasTripInfo) parsed.destination = null; // tijd/duur zonder plek: vraag waarheen
      else {
        const r = await tryAi({ intent: 'unclear', text: `Sorry, dat begrijp ik niet helemaal.\n\n${HELP}` });
        if (!aiHit) return r;
      }
    }
    if (aiHit) dest = aiHit.dest;
    else if (parsed.place) dest = toDest(parsed.place);
    else if (parsed.destination && !Object.keys(refine).length) {
      const r = await tryAi({ intent: 'notfound', text: `Ik kan "${parsed.destination}" niet vinden in Den Bosch. Probeer een winkelnaam, straat of bekende plek.` });
      if (!aiHit) return r;
      dest = aiHit.dest;
    } else if (!state.dest) {
      const r = await tryAi({ intent: 'ask_destination', text: 'Waar wil je heen? Noem een winkel, straat of plek in Den Bosch, bijvoorbeeld: **2 uur bij de HEMA**.' });
      if (!aiHit) return r;
      dest = aiHit.dest;
    }

    // Eerder gevraagde tijd en duur meenemen als je daarna pas zegt welke zaak je bedoelt
    if (dest && pendingTrip && Date.now() - pendingTrip.at < 15 * 60e3) {
      for (const k of ['duration_minutes', 'date', 'time', 'max_price_eur', 'max_walk_minutes', 'types', 'sort']) parsed[k] ??= pendingTrip.parsed[k] ?? null;
    }
    if (dest) pendingTrip = null;

    let arrival;
    if (parsed.date || parsed.time) {
      const now = localIso(nowRounded());
      let date = parsed.date || now.slice(0, 10);
      // "om 9 uur" terwijl het al middag is: dan bedoel je morgen
      if (!parsed.date && parsed.time && parsed.time < now.slice(11, 16)) {
        const d = new Date(`${date}T12:00`);
        d.setDate(d.getDate() + 1);
        date = localIso(d).slice(0, 10);
      }
      arrival = `${date}T${parsed.time || (date !== now.slice(0, 10) ? '10:00' : now.slice(11, 16))}`;
    }
    const isNewTrip = Boolean(dest);
    const res = await applySearch({
      dest,
      durationMin: parsed.duration_minutes || undefined,
      arrival,
      maxPrice: parsed.max_price_eur ?? refine.maxPrice,
      maxWalk: parsed.max_walk_minutes ?? refine.maxWalk,
      types: parsed.types ?? refine.types,
      sort: parsed.sort ?? refine.sort,
    });
    if (!res.ok) return { intent: 'error', text: res.message };
    const answer = searchAnswer(searchSummary(), {
      assumedDuration: isNewTrip && !parsed.duration_minutes && state.durationMin === 120,
      preferWalk: RE.closer.test(t) || parsed.sort === 'walk',
    });
    const missing = missingTopics(t);
    if (missing.length) answer.text += `\n\nLet op: ${listNl(missing)} zitten nog niet in ParkSmart. Dat weet ik dus niet; check het ter plaatse of op de site van de garage of de gemeente.`;
    // Twee bestemmingen of een rekensom over meerdere bezoeken: eerlijk zeggen wat de app wel en niet doet
    if (/\bvergelijk\w*\b/.test(t) && /\ben\b/.test(t)) answer.text = `Ik reken één bestemming tegelijk uit. Dit is voor **${state.dest.label}**; vraag daarna "en bij …?" voor de andere.\n\n${answer.text}`;
    if (/\bper (week|maand|jaar)\b/.test(t) && /\bkeer\b/.test(t)) answer.text += '\n\nIk reken per bezoek. Wat het per maand of per jaar kost, reken ik niet voor je uit.';
    if (dateNote) answer.text = `${dateNote}\n\n${answer.text}`;
    // Was het een stelling? Dan nu, met de nieuwe prijzen, eerlijk zeggen of hij klopt
    if (isClaim) {
      const r = claimAnswer(text, t);
      if (r) return { ...r, results: answer.results, actions: answer.actions };
    }
    if (aiHit) return { intent: 'ai_search', ...answer, text: `${aiHit.prefix}\n\n${answer.text}`, note: AI_NOTE, ai: aiHit.ai };
    return { intent: isNewTrip ? 'search' : 'refine', ...answer };
  }

  return { turn };
}
