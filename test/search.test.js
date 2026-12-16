const test = require('node:test');
const assert = require('node:assert/strict');
const { matchesQuery, applySearch } = require('../lib/search');

const parts = [
  { id: 1, number: 'AP04655', name: 'DM2D zinc awm' },
  { id: 2, number: 'AP04656', name: 'Gate bracket' },
  { id: 3, number: 'AP10000', name: 'Plain cover' },
];

test('search matches code or name, ignoring case', () => {
  assert.equal(matchesQuery('ap04655', ['AP04655', 'DM2D zinc awm']), true);
  assert.equal(matchesQuery('ZINC', ['AP04655', 'DM2D zinc awm']), true);
  assert.equal(matchesQuery('bracket', ['AP04656', 'Gate bracket']), true);
  assert.equal(matchesQuery('laser', ['AP04655', 'DM2D zinc awm']), false);
  assert.equal(matchesQuery('  ', ['anything']), true);
});

test('a query is limited and an unlimited list stays whole', () => {
  const found = applySearch({ query: { q: 'ap', limit: '2' } }, parts, row => [row.number, row.name]);
  assert.equal(found.length, 2);
  assert.equal(found[0].number, 'AP04655');
  const all = applySearch({ query: {} }, parts, row => [row.number, row.name]);
  assert.equal(all.length, 3);
  const capped = applySearch({ query: { q: 'ap' } }, parts, row => [row.number, row.name]);
  assert.equal(capped.length, 3);
});
