// Flow-field tuning harness: measures how evenly the soup stays mixed.
// Run: npx tsx scripts/tune-flow.ts
// Reports, per parameter set, averaged over several seeds and the full 90 s round:
//   rings  - share of letters in 4 equal-area rings (centre -> rim); ideal 25% each
//   byPhase - the same, separately for SIMMER / BOIL / ROLLING BOIL
//   nbrs   - mean neighbours within 13 px (clumping; higher = tighter clusters)
//   void   - mean radius of the largest empty patch, in letter diameters
//   speed  - mean letter speed per phase (px/s)
import { GameSession } from '../src/game/session';
import { CONTAIN_RADIUS, FLOW, LETTER_RADIUS } from '../src/game/rules';

type Params = Partial<typeof FLOW>;
const sets: Record<string, Params> = {
  current: {},
  ...(process.argv[2] ? JSON.parse(process.argv[2]) : {}),
};

function measure(params: Params, seeds = 4) {
  const saved = { ...FLOW };
  Object.assign(FLOW, params);
  const rings = [0, 0, 0, 0];
  const phaseRings = [0, 1, 2].map(() => [0, 0, 0, 0]);
  let nbrs = 0, voidR = 0, samples = 0;
  const speed = [0, 0, 0], speedN = [0, 0, 0];
  for (let k = 0; k < seeds; k++) {
    const s = new GameSession({ mode: 'practice', seed: 1000 + k * 7919, dict: null });
    s.start();
    let frame = 0;
    while (s.status === 'playing') {
      s.update(1 / 60);
      if (++frame % 30 !== 0) continue;
      const b = s.world.bodies;
      const R = CONTAIN_RADIUS - LETTER_RADIUS;
      for (const p of b) {
        const q = (p.x * p.x + p.y * p.y) / (R * R);
        rings[Math.min(3, Math.floor(q * 4))]++;
        phaseRings[s.phase][Math.min(3, Math.floor(q * 4))]++;
        let n = 0;
        for (const o of b) if (o !== p && Math.hypot(o.x - p.x, o.y - p.y) < 13) n++;
        nbrs += n;
        speed[s.phase] += Math.hypot(p.vx, p.vy);
        speedN[s.phase]++;
      }
      let worst = 0;
      for (let gx = -R; gx <= R; gx += 4)
        for (let gy = -R; gy <= R; gy += 4) {
          if (gx * gx + gy * gy > R * R) continue;
          let d = Infinity;
          for (const p of b) d = Math.min(d, Math.hypot(p.x - gx, p.y - gy));
          worst = Math.max(worst, d);
        }
      voidR += worst;
      samples++;
    }
  }
  Object.assign(FLOW, saved);
  const total = rings.reduce((a, v) => a + v, 0);
  return {
    rings: rings.map((r) => `${((r / total) * 100).toFixed(0)}%`).join(' '),
    byPhase: phaseRings.map((pr) => { const t = pr.reduce((a, v) => a + v, 0) || 1; return pr.map((r) => Math.round((r / t) * 100)).join('/'); }).join('  '),
    nbrs: (nbrs / total).toFixed(2),
    void: (voidR / samples / (2 * LETTER_RADIUS)).toFixed(2),
    speed: speed.map((v, i) => (v / Math.max(1, speedN[i])).toFixed(1)).join('/'),
  };
}

for (const [name, p] of Object.entries(sets)) console.log(name.padEnd(12), JSON.stringify(measure(p)));
