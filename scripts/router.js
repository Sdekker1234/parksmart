// Eigen looproute-berekening op het looppadennetwerk van OpenStreetMap (scripts/collect-netwerk.js).
// Kortste route met Dijkstra. Alleen voor het maken van trainingsdata; de app zelf gebruikt het model.
// Net als de routeservice: een punt wordt naar het dichtstbijzijnde punt op het netwerk geschoven, en die
// stukjes tellen niet mee in de afstand.
import { readFile } from 'node:fs/promises';
import { haversine } from '../server/geo.js';

export async function loadRouter(file) {
  const { nodes, ways } = JSON.parse(await readFile(file, 'utf8'));
  const ids = Object.keys(nodes);
  const idx = new Map(ids.map((id, i) => [Number(id), i]));
  const lat = new Float64Array(ids.length);
  const lon = new Float64Array(ids.length);
  ids.forEach((id, i) => ([lat[i], lon[i]] = nodes[id]));
  const adj = Array.from({ length: ids.length }, () => []);
  for (const w of ways) {
    for (let k = 0; k < w.n.length - 1; k++) {
      const a = idx.get(w.n[k]);
      const b = idx.get(w.n[k + 1]);
      if (a === undefined || b === undefined) continue;
      const d = haversine({ lat: lat[a], lon: lon[a] }, { lat: lat[b], lon: lon[b] });
      adj[a].push(b, d);
      adj[b].push(a, d);
    }
  }
  // Grootste samenhangende deel: losse stukjes (een pad op een afgesloten terrein) niet gebruiken om op te snappen
  const comp = new Int32Array(ids.length).fill(-1);
  let best = -1;
  let bestSize = 0;
  for (let s = 0, c = 0; s < ids.length; s++) {
    if (comp[s] !== -1 || !adj[s].length) continue;
    const stack = [s];
    comp[s] = c;
    let size = 0;
    while (stack.length) {
      const v = stack.pop();
      size++;
      for (let k = 0; k < adj[v].length; k += 2) if (comp[adj[v][k]] === -1) (comp[adj[v][k]] = c), stack.push(adj[v][k]);
    }
    if (size > bestSize) [best, bestSize] = [c, size];
    c++;
  }
  // Raster om snel het dichtstbijzijnde punt te vinden (cellen van ±100 m)
  const CELL = 0.001;
  const grid = new Map();
  for (let i = 0; i < ids.length; i++) {
    if (comp[i] !== best) continue;
    const key = `${Math.floor(lat[i] / CELL)},${Math.floor(lon[i] / (CELL * 1.6))}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  }
  function snap(p, maxRing = 6) {
    const cy = Math.floor(p.lat / CELL);
    const cx = Math.floor(p.lon / (CELL * 1.6));
    let bestI = -1;
    let bestD = Infinity;
    for (let r = 0; r <= maxRing; r++) {
      for (let i = cy - r; i <= cy + r; i++) {
        for (let j = cx - r; j <= cx + r; j++) {
          if (Math.max(Math.abs(i - cy), Math.abs(j - cx)) !== r) continue;
          for (const n of grid.get(`${i},${j}`) ?? []) {
            const d = haversine(p, { lat: lat[n], lon: lon[n] });
            if (d < bestD) [bestD, bestI] = [d, n];
          }
        }
      }
      if (bestI >= 0 && bestD < r * 100) break; // verder zoeken kan niets dichterbij opleveren
    }
    return bestI >= 0 ? { node: bestI, dist: bestD } : null;
  }
  // Dijkstra vanaf één punt, tot een maximale afstand
  function distancesFrom(start, maxM = 6000) {
    const dist = new Float64Array(ids.length).fill(Infinity);
    dist[start] = 0;
    const heap = [[0, start]];
    const push = (item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    while (heap.length) {
      const [d, v] = pop();
      if (d > dist[v] || d > maxM) continue;
      const a = adj[v];
      for (let k = 0; k < a.length; k += 2) {
        const nd = d + a[k + 1];
        if (nd < dist[a[k]]) {
          dist[a[k]] = nd;
          push([nd, a[k]]);
        }
      }
    }
    return dist;
  }
  return { snap, distancesFrom, size: ids.length, mainSize: bestSize };
}
