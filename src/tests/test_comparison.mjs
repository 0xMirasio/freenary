import { strict as assert } from 'assert';
import { comparisonSeriesForPeriod } from '../public/comparison.js';

const day = 864e5;
const now = new Date(2026,10,11,12).getTime();
const series = [130,90,29,6,.8,0].map((days,index) => ({time:now-days*day,real:index*10,virtual:index*20}));
for (const [range,count] of [['1d',2],['7d',3],['1m',4],['3m',5],['all',6]]) {
  const points=comparisonSeriesForPeriod(series,range,now);
  assert.equal(points.length,count);
  assert.equal(points[0].real,0);
  assert.equal(points[0].virtual,0);
}
const daily=comparisonSeriesForPeriod(series,'1d',now);
// Rebase portfolio values, rather than subtracting their old percentage gains.
assert.ok(Math.abs(daily[1].real-(150/140-1)*100)<1e-9);
assert.ok(Math.abs(daily[1].virtual-(200/180-1)*100)<1e-9);
assert.equal(series[4].real,40); // Original history is retained for other ranges.
const yearStart=new Date(2026,0,1).getTime();
const yearly=[{time:yearStart-1,real:0,virtual:0},{time:yearStart,real:10,virtual:20},{time:now,real:21,virtual:44}];
const ytd=comparisonSeriesForPeriod(yearly,'ytd',now);
assert.equal(ytd.length,2);
assert.equal(ytd[0].time,yearStart);
assert.ok(Math.abs(ytd[1].real-10)<1e-9);
assert.ok(Math.abs(ytd[1].virtual-20)<1e-9);
assert.deepEqual(comparisonSeriesForPeriod([], '1d', now),[]);
assert.deepEqual(comparisonSeriesForPeriod([series[0]], '1d', now),[]);
assert.equal(comparisonSeriesForPeriod([series[5]], '1d', now)[0].real,0);
assert.deepEqual(comparisonSeriesForPeriod([{time:now,real:-100,virtual:0}], 'all', now),[]);
assert.equal(comparisonSeriesForPeriod([{time:now-day,real:0,virtual:0},{time:now+1,real:20,virtual:20}], '1d', now).length,1);
const late=comparisonSeriesForPeriod([{time:now-3*day,real:0,v1:null},{time:now-2*day,real:10,v1:0},{time:now-day,real:21,v1:50}],'all',now);
assert.equal(late[0].v1,null); // a portfolio created later stays empty until its first observation
assert.equal(late[1].v1,0);
assert.ok(Math.abs(late[2].v1-50)<1e-9);
assert.ok(Math.abs(late[2].real-21)<1e-9);
console.log('PASS: late-starting lines,  comparison windows, local YTD boundary, rebased returns, input preservation, missing/single observations and zero baselines');
