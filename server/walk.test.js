// Tests voor het looptijdmodel (server/walk.js), met een zelfgemaakte rivier en brug.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareGeo, walkFeatures, predictMeters, walkEstimate, buildPathGrid, FEATURES, PASS_CAP_M } from './walk.js';
import { haversine } from './geo.js';

// Een rivier van zuid naar noord bij lengtegraad 5,30, met één brug in het midden (breedtegraad 51,69)
const geo = prepareGeo(
  {
    barriers: [{ kind: 'water', pts: [[51.68, 5.3], [51.7, 5.3]] }],
    passages: [[51.69, 5.3]],
  },
  { lat: 51.69, lon: 5.3 },
);

test('oversteken tellen, en hoe ver de brug is', () => {
  const [d, nWater, nSpoor, nSnelweg, passWater] = walkFeatures({ lat: 51.69, lon: 5.299 }, { lat: 51.69, lon: 5.301 }, geo);
  assert.ok(d > 100 && d < 150);
  assert.equal(nWater, 1);
  assert.equal(nSpoor + nSnelweg, 0);
  assert.ok(passWater < 5, `brug ligt op de oversteek, kreeg ${passWater}`);

  // Zelfde oversteek, maar 556 m ten zuiden van de brug: dan telt die afstand mee
  const far = walkFeatures({ lat: 51.685, lon: 5.299 }, { lat: 51.685, lon: 5.301 }, geo);
  assert.equal(far[1], 1);
  assert.ok(Math.abs(far[4] - 553) < 15, `afstand tot de brug ±553 m, kreeg ${far[4]}`);

  // Aan dezelfde kant van het water: geen oversteek
  const same = walkFeatures({ lat: 51.685, lon: 5.295 }, { lat: 51.695, lon: 5.298 }, geo);
  assert.equal(same[1], 0);
  assert.equal(same[4], 0);
  assert.equal(FEATURES.length, same.length);
});

test('een bundel sporen naast elkaar telt als één oversteek', () => {
  const tracks = [5.3, 5.3002, 5.3004, 5.3006].map((lon) => ({ kind: 'spoor', pts: [[51.68, lon], [51.7, lon]] }));
  const g = prepareGeo({ barriers: tracks, passages: [[51.69, 5.3003]] }, { lat: 51.69, lon: 5.3 });
  const x = walkFeatures({ lat: 51.69, lon: 5.299 }, { lat: 51.69, lon: 5.302 }, g);
  assert.equal(x[2], 1, 'vier sporen binnen 80 m = één oversteek');
  assert.ok(x[5] < 20);
});

test('ver van elke doorgang: begrensd, zodat één rare plek het niet opblaast', () => {
  const lonely = prepareGeo({ barriers: [{ kind: 'spoor', pts: [[51.6, 5.3], [51.8, 5.3]] }], passages: [] }, { lat: 51.69, lon: 5.3 });
  const x = walkFeatures({ lat: 51.69, lon: 5.299 }, { lat: 51.69, lon: 5.301 }, lonely);
  assert.equal(x[2], 1);
  assert.equal(x[5], PASS_CAP_M);
});

test('padenkaart: hoe ver een punt van een weg of pad ligt', () => {
  // Eén straat van west naar oost op breedtegraad 51,69
  const net = { nodes: { 1: [51.69, 5.29], 2: [51.69, 5.31] }, ways: [{ n: [1, 2] }] };
  const origin = { lat: 51.69, lon: 5.3 };
  const g = prepareGeo({ pathGrid: buildPathGrid(net, origin) }, origin);
  const onStreet = walkFeatures({ lat: 51.69, lon: 5.299 }, { lat: 51.69, lon: 5.301 }, g);
  assert.ok(onStreet[7] < 1 && onStreet[8] < 1, 'op de straat: 0 m van een pad');
  // Bestemming ±200 m ten noorden van de straat (midden in een groot gebouw)
  const inside = walkFeatures({ lat: 51.69, lon: 5.299 }, { lat: 51.6918, lon: 5.301 }, g);
  assert.ok(inside[7] > 150 && inside[7] < 230, `bestemming ±200 m van een pad, kreeg ${inside[7]}`);
  assert.ok(inside[8] < 1);
});

test('voorspelling is nooit korter dan hemelsbreed', () => {
  const model = { intercept: -500, coef: [1, 0, 0, 0, 0, 0, 0] };
  const x = [300, 0, 0, 0, 0, 0, 0];
  assert.equal(predictMeters(model, x), 300);
  const m2 = { intercept: 20, coef: [1.2, 50, 0, 0, 1.5, 0, 0] };
  assert.equal(predictMeters(m2, [1000, 1, 0, 0, 400, 0, 0]), 20 + 1200 + 50 + 600);
});

test('zonder model: de oude vuistregel (hemelsbreed × 1,25)', () => {
  const a = { lat: 51.69, lon: 5.3 };
  const b = { lat: 51.695, lon: 5.305 };
  const w = walkEstimate(a, b);
  assert.equal(w.method, 'vuistregel');
  assert.equal(w.meters, Math.round(haversine(a, b) * 1.25));
});
