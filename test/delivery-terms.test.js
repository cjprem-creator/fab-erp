const test = require('node:test');
const assert = require('node:assert/strict');
const { replaceDeliveryTerms, DEFAULT_TERMS } = require('../lib/delivery-terms');

test('renaming keeps the id and a removed term is only dropped from the list', () => {
  const data = {
    delivery_terms: [
      { id: 1, label: 'EXW - Ex Works Hallam (customer collect)', sort_order: 1 },
      { id: 2, label: 'Delivered - freight included', sort_order: 2 },
    ],
  };
  const saved = replaceDeliveryTerms(data, [
    { id: 2, label: 'Delivered - freight included' },
    { id: 1, label: 'EXW - customer collect' },
    { label: 'Courier - freight extra' },
  ]);
  assert.equal(saved[0].id, 2);
  assert.equal(saved[1].id, 1);
  assert.equal(saved[1].label, 'EXW - customer collect');
  assert.equal(saved[2].label, 'Courier - freight extra');
  assert.equal(saved[2].sort_order, 3);
  assert.equal(DEFAULT_TERMS.length, 5);
  assert.throws(() => replaceDeliveryTerms(data, [{ label: 'Same' }, { label: 'Same' }]), /unique/);
});
