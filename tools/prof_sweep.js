const S = require('../js/sim.js');
const now = () => Number(process.hrtime.bigint()) / 1e6;
const RE = /^_?(npc|match|execute|event|etf|dividend|board|salary|readNews|quote)/i;

function profRun(npcCount, ticks) {
  const t0 = now();
  const w = new S.World({ seed: 12345, population: npcCount, warmup: 0 });
  const createMs = now() - t0;
  const proto = Object.getPrototypeOf(w);
  const names = Object.getOwnPropertyNames(proto).filter(k =>
    RE.test(k) && typeof proto[k] === 'function' && k !== '_mark' && k !== '_news');
  if (names.indexOf('_totalMoney') < 0 && typeof proto._totalMoney === 'function') names.push('_totalMoney');
  const orig = {}, spent = {};
  names.forEach(k => {
    const f = proto[k]; orig[k] = f;
    proto[k] = function () { const a = now(); try { return f.apply(this, arguments); } finally { spent[k] = (spent[k] || 0) + (now() - a); } };
  });
  const t1 = now();
  for (let i = 0; i < ticks; i++) w.step();
  const wall = now() - t1;
  names.forEach(k => { proto[k] = orig[k]; });
  const rest = (w.stats.st_rest || []).slice().sort((a, b) => a - b);
  const q = f => rest.length ? rest[Math.min(rest.length - 1, Math.floor(rest.length * f))] : 0;
  const rows = Object.keys(spent).sort((a, b) => spent[b] - spent[a]);
  const sumTop = rows.reduce((s, k) => s + spent[k], 0);
  return { npcCount, ticks, actualNpc: (w.npcs || []).length, createMs, wall, perTick: wall / ticks,
           restSum: rest.reduce((s, v) => s + v, 0), restP50: q(0.5), restP95: q(0.95),
           top: rows.slice(0, 6).map(k => [k, spent[k], spent[k] / wall * 100, spent[k] / ticks]),
           sumTop, pctOfWall: sumTop / wall * 100 };
}

const plan = [[300, 240], [800, 240], [3000, 240], [22400, 60]];
for (const [n, t] of plan) {
  const r = profRun(n, t);
  console.log(`\n=== NPC ${r.npcCount}（实际 ${r.actualNpc}） × ${r.ticks} tick ===`);
  console.log(`创建 ${r.createMs.toFixed(0)}ms ｜ 总 ${r.wall.toFixed(0)}ms ｜ ${r.perTick.toFixed(2)}ms/tick`);
  console.log(`st_rest 合计 ${r.restSum.toFixed(0)}ms（占 ${(r.restSum / r.wall * 100).toFixed(0)}%） p50 ${r.restP50.toFixed(2)} p95 ${r.restP95.toFixed(2)}`);
  console.log(`被包装方法合计 ${r.sumTop.toFixed(0)}ms（占总 ${r.pctOfWall.toFixed(0)}%）  ← 与 st_rest 对账`);
  r.top.forEach(([k, ms, pct, pt], i) => console.log(`  ${i + 1}. ${k.padEnd(24)} ${ms.toFixed(0).padStart(7)}ms  ${pct.toFixed(1).padStart(5)}%  ${pt.toFixed(3)}ms/tick`));
}
