import { strict as assert } from 'assert';
import { timeTicks, tickLabel } from '../public/portfolio-performance.js';

const hour = 3600e3, day = 24 * hour;
const start = new Date(2026, 11, 19, 9, 17).getTime();
// 1D: round hours, labelled with hours rather than the day.
const oneDay = timeTicks(start, start + day - hour, 7);
assert.equal(oneDay.format, 'dayHour');
assert.ok(oneDay.ticks.length >= 4 && oneDay.ticks.length <= 7);
for (const tick of oneDay.ticks) assert.equal(new Date(tick).getMinutes(), 0);
assert.ok(oneDay.ticks[0] >= start);
const short = timeTicks(start, start + 8 * hour, 7);
assert.equal(short.format, 'hour');
assert.match(tickLabel(short.ticks[0], 'hour'), /^\d{2}[:h]\d{2}/);
// Midnight inside a 1D view shows the day.
assert.ok(!/^\d{2}:\d{2}$/.test(tickLabel(new Date(2026, 11, 20).getTime(), 'dayHour')));
// Longer views use days, then months.
assert.equal(timeTicks(start, start + 7 * day, 7).format, 'day');
assert.equal(timeTicks(start, start + 365 * day, 7).format, 'month');
assert.deepEqual(timeTicks(start, start), { ticks: [], format: 'day' }); // a brand-new portfolio has one point
console.log('PASS: time axis ticks: round hours on 1D, days on 7D, months on long views');
