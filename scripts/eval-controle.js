// Kiest hoe de app de getrainde laag gebruikt, met de controleset (15% van de trainingsvoorbeelden die de
// laag niet heeft gezien) in plaats van de modeltoets, zodat die toets eerlijk blijft.
// Eerst: node scripts/train-intent.js --bewaar-controle   Daarna: node scripts/eval-controle.js
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNodeSemantic } from './semantic-node.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const val = JSON.parse(await readFile(path.join(root, '.cache', 'intent-controle.json'), 'utf8'));
const label = (m) => (m.kind === 'category' ? m.category : m.kind === 'place' ? m.place.cat : m.kind === 'landmark' ? `plek` : 'GEEN');

async function run(name, setup) {
  const sem = createNodeSemantic({ head: setup !== null });
  await sem.enable();
  if (setup) setup(sem);
  const t = { goed: 0, eerlijk: 0, fout: 0 };
  for (const ex of val) {
    const got = label(await sem.match(ex.text));
    t[got === ex.label ? 'goed' : got === 'GEEN' ? 'eerlijk' : 'fout']++;
  }
  console.log(`${name.padEnd(42)} ${t.goed} goed · ${t.eerlijk} eerlijk fout · ${t.fout} fout (van ${val.length})`);
}

// De index is in createNodeSemantic niet direct bereikbaar; we passen de drempels aan via het bestand in het geheugen
const policies = [
  ['zonder training', null],
  ['training eerst, drempel 0,45', { order: 'training-eerst', min: 0.45 }],
  ['training eerst, drempel 0,7', { order: 'training-eerst', min: 0.7 }],
  ['gelijkenis eerst, daarna training 0,45', { order: 'gelijkenis-eerst', min: 0.45 }],
  ['gelijkenis eerst, daarna training 0,7', { order: 'gelijkenis-eerst', min: 0.7 }],
];
const { loadHeadFromDisk } = await import('./semantic-node.js');
for (const [name, p] of policies) {
  if (!p) {
    await run(name, null);
    continue;
  }
  const head = await loadHeadFromDisk();
  head.order = p.order;
  head.thresholds = { ...head.thresholds, min: p.min };
  await runWithHead(name, head);
}

async function runWithHead(name, head) {
  const { createSemanticEngine } = await import('../public/js/semantic.js');
  const { loadIndexFromDisk, embedMany } = await import('./semantic-node.js');
  const engine = createSemanticEngine({
    loadIndex: async () => {
      const idx = await loadIndexFromDisk({ head: false });
      idx.head = head;
      idx.catSet = new Set(idx.items.filter((it) => it.k === 'c').map((it) => it.cat));
      return idx;
    },
    loadModel: async () => async (text) => Float32Array.from((await embedMany([text]))[0]),
  });
  await engine.enable();
  const t = { goed: 0, eerlijk: 0, fout: 0 };
  for (const ex of val) {
    const got = label(await engine.match(ex.text));
    t[got === ex.label ? 'goed' : got === 'GEEN' ? 'eerlijk' : 'fout']++;
  }
  console.log(`${name.padEnd(42)} ${t.goed} goed · ${t.eerlijk} eerlijk fout · ${t.fout} fout (van ${val.length})`);
}
