// Modeltoets: hoe goed herkent het AI-zoeken wat iemand zoekt? Meet alleen het AI-deel (niet de vaste
// regels), met de vragen uit data/training/toets.js die nooit in de training zitten.
// Per vraag: goed, eerlijk fout ("weet ik niet" terwijl er wel een antwoord was) of fout (verkeerde soort
// zaak, of een antwoord terwijl "weet ik niet" goed was).
// Gebruik: node scripts/eval-model.js [--zonder-training] [--verbose] [--json=pad]
import { writeFile } from 'node:fs/promises';
import { TOETS } from '../data/training/toets.js';
import { createNodeSemantic } from './semantic-node.js';

const args = process.argv.slice(2);
const useHead = !args.includes('--zonder-training');
const verbose = args.includes('--verbose');
const semantic = createNodeSemantic({ head: useHead });
await semantic.enable();
const trained = Boolean(semantic.info()?.head);

// Een bekende plek van de goede soort telt ook als goed ("FC Den Bosch" -> Stadion De Vliert)
const LANDMARK_KIND = { 'lm-vliert': 'Stadion', 'lm-bibliotheek': 'Bibliotheek', 'lm-jbz': 'Ziekenhuis', 'lm-parade': 'Theater', 'lm-sintjan': 'Kerk/gebedshuis', 'lm-brabanthallen': 'Beurshal', 'lm-nbm': 'Museum', 'lm-design': 'Museum', 'lm-jbac': 'Museum' };
const label = (m) => (m.kind === 'category' ? m.category : m.kind === 'place' ? m.place.cat : m.kind === 'landmark' ? (LANDMARK_KIND[m.landmark.id] ?? `plek: ${m.landmark.label}`) : 'GEEN');
const groups = {};
const rows = [];
for (const [q, want, style] of TOETS) {
  const m = await semantic.match(q);
  const got = label(m);
  const ok = [want].flat();
  const kind = ok.includes(got) ? 'goed' : got === 'GEEN' ? 'eerlijk' : 'fout';
  const g = (groups[style] ??= { goed: 0, eerlijk: 0, fout: 0 });
  g[kind]++;
  rows.push({ q, want: ok, got, kind, style, confident: m.confident, how: m.how ?? 'gelijkenis', p: m.p ?? null });
  if (verbose || kind !== 'goed') console.log(`${kind === 'goed' ? '✔' : kind === 'eerlijk' ? '?' : '✖'} [${style}] "${q}" -> ${got}${m.p != null ? ` (${Math.round(m.p * 100)}%)` : ''} | verwacht ${ok.join(' of ')}`);
}
const tot = Object.values(groups).reduce((s, g) => ({ goed: s.goed + g.goed, eerlijk: s.eerlijk + g.eerlijk, fout: s.fout + g.fout }), { goed: 0, eerlijk: 0, fout: 0 });
const n = tot.goed + tot.eerlijk + tot.fout;
console.log(`\nModeltoets ${trained ? 'MET eigen getrainde laag' : 'zonder training (alleen gelijkenis)'}: ${tot.goed}/${n} goed (${Math.round((tot.goed / n) * 100)}%) · ${tot.eerlijk} eerlijk fout · ${tot.fout} fout`);
for (const [s, g] of Object.entries(groups)) console.log(`  ${s.padEnd(18)} ${g.goed}/${g.goed + g.eerlijk + g.fout} goed · ${g.eerlijk} eerlijk · ${g.fout} fout`);
const out = args.find((a) => a.startsWith('--json='));
if (out) await writeFile(out.slice(7), JSON.stringify({ when: new Date().toISOString(), trained, totaal: tot, groups, rows }, null, 2));
