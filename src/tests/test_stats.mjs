import { strict as assert } from 'assert';
import { performanceSummary } from '../public/stats.js';

const result = performanceSummary([
  {group:'PEA',cost:100,value:120},
  {group:'CTO',cost:900,value:810},
  {group:'CTO',cost:500,value:500,isCash:true},
  {group:'PEA',cost:300,value:null},
]);
assert.equal(result.total.gain,-70);
assert.equal(result.total.cost,1000);
assert.ok(Math.abs(result.total.percent+7)<1e-9);
assert.equal(result.total.missing,1);
assert.equal(result.groups.length,2);
assert.equal(result.groups.find(g=>g.name==='PEA').gain,20);
assert.equal(performanceSummary([]).total.percent,null);
assert.equal(performanceSummary([{group:'CTO',value:10,cost:0}]).total.percent,null);
console.log('PASS: sum of gains, weighted performance, groups, missing quotes, zero cost and cash exclusion');
