/* eslint-disable @typescript-eslint/no-require-imports -- Existing TypeScript runtime harness exercises the actual use case. */
require('../helpers/postgres-runtime.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { suggestMovementProduct } = require('../../src/modules/inventory/application/suggest-movement-product.ts');
const chair = (id, exact = false) => ({ id, exact, photo: 'photo-' + id, imageUrl: '/sample', productCode: id, productName: 'chair', variant: id });
const usage = { inputTokens: 100, outputTokens: 10 };
test('exact catalogue code skips photo comparison', async () => {
  const result = await suggestMovementProduct({
    photo: 'saved', extract: async photo => { assert.equal(photo, 'saved'); return { value: { code: '1', terms: ['chair'] }, usage }; },
    find: async clues => { assert.equal(clues.code, '1'); return [chair('1', true), chair('2')]; },
    compare: async () => assert.fail('Exact SKU should not make a second call'),
  });
  assert.deepEqual(result.suggestions.map(row => row.id), ['1']);
  assert.deepEqual(result.usage, { calls: 1, ...usage });
  assert.equal(result.suggestions[0].photo, undefined);
});
test('vision ranks only known pictured candidates and usage adds both calls', async () => {
  const result = await suggestMovementProduct({
    photo: 'saved', extract: async () => ({ value: { code: '', terms: [] }, usage }),
    find: async () => Array.from({ length: 7 }, (_, i) => chair(String(i + 1))),
    compare: async (_, shortlist) => {
      assert.equal(shortlist.length, 5);
      return { value: ['2','2','999','1','3','5'], usage };
    },
  });
  assert.deepEqual(result.suggestions.map(row => row.id), ['2','1','3']);
  assert.deepEqual(result.usage, { calls: 2, inputTokens: 200, outputTokens: 20 });
});
test('no clear match never auto-selects a candidate and does not invent usage', async () => {
  const result = await suggestMovementProduct({
    photo: 'saved', extract: async () => ({ value: { code: '', terms: ['unlisted'] }, usage: null }),
    find: async () => [chair('1'), chair('2')],
    compare: async () => ({ value: [], usage }),
  });
  assert.deepEqual(result, { suggestions: [], usage: { calls: 2, inputTokens: null, outputTokens: null } });
});
