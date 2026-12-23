import { strict as assert } from 'assert';
globalThis.window = globalThis;
const { holdingPerformance, periodGain, squarify, shortName } = await import('../public/treemap.js');
const at = (day, hour = 12) => new Date(2026, 11, day, hour).getTime();
const nvda = { id: 'NVDA', group: 'CTO', shares: 10, value: 1000, name: 'NVIDIA Corporation',
  variations: { '3m': { amount: -600, since: at(1) }, '1d': { amount: -20, since: at(22) } } };
// All ten shares bought this week: over 3 months the gain is since the purchase, not the 3-month price move.
const trades = [{ identifier: 'NVDA', group_name: 'CTO', side: 'buy', shares: 10, price: 105, recorded_at: at(21) }];
assert.equal(periodGain(nvda, '3m', trades).amount, -50);
assert.equal(periodGain(nvda, '1d', trades).amount, -20);          // bought before yesterday's close: plain day move
assert.equal(periodGain(nvda, '3m', []).amount, -600);             // held all along
// Half bought during the period: the held half moves with the price, the new half since its purchase.
const half = [{ identifier: 'NVDA', group_name: 'CTO', side: 'buy', shares: 5, price: 105, recorded_at: at(21) }];
assert.equal(periodGain(nvda, '3m', half).amount, 1000 - (5 * 160 + 5 * 105));
assert.equal(holdingPerformance([nvda], '3m', trades).items[0].amount, -50);
assert.equal(shortName('Applied Optoelectronics, Inc.'), 'Applied Optoelectronics');
const boxes = squarify([{ size: 3 }, { size: 1 }], 100, 100);
assert.ok(Math.abs(boxes.reduce((sum, b) => sum + b.w * b.h, 0) - 10000) < 1e-6);
console.log('PASS: holding gain since purchase, square map areas, short names');
