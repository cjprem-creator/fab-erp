const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseCsv, plan } = require('../scripts/import-customers');

test('customer import strips CS numbers, skips Raven, and merges Proa', () => {
  const rows = parseCsv(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'customers-cj-list.csv'), 'utf8'));
  assert.equal(rows.length, 476);
  const customers = [
    { id: 1, number: 'CN00486', name: 'CJ', contact: '', email: '', phone: '', address: '' },
    { id: 2, number: 'CN00487', name: 'Altimate Foods Pty Ltd', contact: '', email: '', phone: '', address: '' },
    { id: 3, number: 'CN00488', name: 'Raven Tanks', contact: 'Keep', email: '', phone: '', address: '' },
    { id: 4, number: 'CN00489', name: 'MR Cabinets', contact: '', email: '', phone: '', address: '' },
    { id: 5, number: 'CN00490', name: 'Proa Energy Australia Pty Ltd', contact: 'Accounts', email: 'proa@example.com', phone: '', address: 'Existing address', xero_contact_id: 'xero-1' },
  ];
  const result = plan(rows, customers);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].number, 'CN00480');
  assert.equal(result.updates.length, 1);
  assert.equal(result.updates[0].from, 'CN00490');
  assert.equal(result.updates[0].to, 'CN00047');
  assert.equal(result.updates[0].row.name, 'Proa Energy Australia Pty Ltd');
  assert.equal(result.updates[0].row.email, 'proa@example.com');
  assert.equal(result.updates[0].row.address, 'Existing address');
  assert.equal(result.updates[0].row.abn, '71 614 203 191');
  assert.equal(result.updates[0].row.tax_rate, 10);
  assert.equal(result.inserts.length, 474);
  assert.equal(result.stripped.length, 17);
  const form = result.inserts.find(row => row.number === 'CN00148');
  assert.equal(form.abn, '');
  const cs = result.inserts.find(row => row.source_number === 'CN00269CS');
  assert.equal(cs.number, 'CN00269');
  assert.ok(result.inserts.every(row => row.tax_rate === 10));
  const again = plan(rows, customers.concat(result.inserts.map((row, index) => Object.assign({ id: 100 + index }, row))).map(row => {
    if (row.id === 5) return Object.assign({}, row, { number: 'CN00490' });
    return row;
  }));
  assert.equal(again.inserts.length, 0);
});
