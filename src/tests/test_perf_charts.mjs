import { strict as assert } from 'assert';
globalThis.window = globalThis;
const { bucketPerformance, performanceSeries, periodStart } = await import('../public/perf-charts.js');

const at = (y, m, d, h = 12) => new Date(y, m, d, h).getTime();
const series = [
  { time: at(2024, 11, 30), value: 80 },
  { time: at(2025, 0, 2, 9), value: 100 }, { time: at(2025, 0, 2, 17), value: 110 },
  { time: at(2025, 0, 3), value: 99 },
  { time: at(2025, 1, 10), value: 132 },
];
// Days: close against the previous close; the very first day against its own first value.
const days = bucketPerformance(series, 'D');
assert.equal(days.length, 4);
assert.equal(days[0].value, 0);
assert.ok(Math.abs(days[1].value - 37.5) < 1e-9);   // 110 vs 80
assert.ok(Math.abs(days[2].value + 10) < 1e-9);     // 99 vs 110
// Months and years.
const months = bucketPerformance(series, 'M');
assert.deepEqual(months.map(m => Math.round(m.value * 100) / 100), [0, 23.75, 33.33]);
const years = bucketPerformance(series, 'Y');
assert.deepEqual(years.map(y => Math.round(y.value)), [0, 65]);
// Only the most recent buckets are kept: 31 days, 12 months, 20 years.
const long = Array.from({ length: 30 * 12 * 25 }, (_, i) => ({ time: at(2000, 0, 1) + i * 864e5, value: 100 + i }));
assert.equal(bucketPerformance(long, 'D').length, 31);
assert.equal(bucketPerformance(long, 'M').length, 12);
assert.equal(bucketPerformance(long, 'Y').length, 20);
assert.equal(bucketPerformance(long, 'Y').at(-1).key, String(new Date(long.at(-1).time).getFullYear()));
// Performance line: percent since the first point of the period.
const now = at(2025, 1, 10, 13);
const line = performanceSeries(series, 'ytd', now);
assert.equal(line[0].value, 0);
assert.ok(Math.abs(line.at(-1).value - 32) < 1e-9);
assert.equal(periodStart('ytd', now), new Date(2025, 0, 1).getTime());
assert.deepEqual(performanceSeries([], '1m', now), []);
console.log('PASS: performance per day / month / year, bucket limits, performance line since period start');
