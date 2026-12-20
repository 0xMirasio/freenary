import { strict as assert } from 'assert';
globalThis.window = globalThis;
const { adjustForDeposits, depositsBetween } = await import('../public/portfolio-performance.js');

// 1 000 € grows 10 %, then 1 000 € is deposited, then everything grows 10 %.
const series = [{ time: 1, value: 1000 }, { time: 2, value: 1100 }, { time: 3, value: 2100 }, { time: 4, value: 2310 }];
const deposits = [{ time: 0, amount: 1000 }, { time: 3, amount: 1000 }];
const index = adjustForDeposits(series, deposits);
assert.equal(index.length, 4);
assert.ok(Math.abs(index[2].value / index[1].value - 1) < 1e-12);         // the deposit is not a gain
assert.ok(Math.abs(index.at(-1).value / index[0].value - 1.21) < 1e-12);   // +10 % twice = +21 %, not +131 %
assert.equal(depositsBetween(deposits, 1, 4), 1000);                       // the first deposit predates the window
assert.equal(2310 - 1000 - depositsBetween(deposits, 1, 4), 310);          // gain in €: value change − deposits
// Without deposits the series is unchanged (old virtual portfolios).
assert.deepEqual(adjustForDeposits(series, []), series);
// A withdrawal is not a loss either.
const out = adjustForDeposits([{ time: 1, value: 1000 }, { time: 2, value: 500 }], [{ time: 2, amount: -500 }]);
assert.equal(out[1].value, 100);
console.log('PASS: deposit-corrected performance: deposits and withdrawals are neither gains nor losses');
