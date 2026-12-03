import { strict as assert } from 'assert';
import { aggregate, sliceColor } from '../public/allocation.js';

const lines = [
  { group: 'CTO', id: 'A', name: 'Alpha', value: 300 },
  { group: 'PEA', id: 'A', name: 'Alpha', value: 100 },
  { group: 'PEA', id: 'LIQUIDITY_EURO', name: 'Liquidités', value: 50 },
  { group: 'CTO', id: 'LIQUIDITY_EURO', name: 'Liquidités', value: 25 },
  { group: 'CTO', id: 'Z', name: 'Zero', value: 0 },
  { group: 'CTO', id: 'N', name: 'Unpriced', value: null },
];
assert.deepEqual(aggregate(lines, 'group'), [{ name: 'CTO', value: 325 }, { name: 'PEA', value: 150 }]);
assert.deepEqual(aggregate(lines, 'id', (id, line) => line.name), [{ name: 'Alpha', value: 400 }, { name: 'Liquidités', value: 75 }]);
assert.notEqual(sliceColor(8), sliceColor(9));
assert.equal(sliceColor(0), '#839ef6');
console.log('PASS: allocation sums by key, merges lines of one asset, ignores empty values, extends the palette');
