import { strict as assert } from 'assert';
import { formatNativePrice, nativeQuoteMarkup } from '../public/quotes.js';

assert.match(formatNativePrice(150,'USD'),/150.*USD/);
assert.match(formatNativePrice(75.5,'EUR'),/75,50.*EUR/);
assert.match(formatNativePrice(1200,'GBp'),/1.*200 GBp/);
assert.match(formatNativePrice(.000001,'USD'),/0,000001/);
const usd=nativeQuoteMarkup(150,'USD',135);
assert.match(usd,/<strong>150.*USD<\/strong>/);
assert.match(usd,/<small>135/);
const eur=nativeQuoteMarkup(100,'EUR',100);
assert.match(eur,/100.*EUR/);
assert.ok(!eur.includes('USD'));
assert.ok(!eur.includes('<small>'));
assert.equal(nativeQuoteMarkup(null,null,null),'—');
assert.match(nativeQuoteMarkup(null,null,100),/100/);
assert.ok(!nativeQuoteMarkup(1,'<script>',1).includes('<script>'));
console.log('PASS: native USD/EUR quotes, EUR equivalent, pence, small prices, unknown currency and safe markup');
