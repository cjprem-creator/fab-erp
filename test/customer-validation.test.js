const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCustomer, customerFieldErrors } = require('../public/customer-validation.js');

test('name is required after trimming', () => {
  const errors = customerFieldErrors(normalizeCustomer({ name: '   ' }));
  assert.equal(errors.name, 'Name is required');
});

test('valid customer has no field errors', () => {
  const data = normalizeCustomer({
    name: '  Harbor Steel ',
    contact: 'Ada Lopez',
    company: 'Harbor Steel',
    email: 'ada@harbor.example',
    phone: '+1 (415) 555-1212',
    address: '12 Dock Street'
  });
  assert.equal(data.name, 'Harbor Steel');
  assert.deepEqual(customerFieldErrors(data), {});
});

test('email and phone are optional but checked when present', () => {
  const errors = customerFieldErrors(normalizeCustomer({
    name: 'Acme',
    email: 'not-an-email',
    phone: 'call me'
  }));
  assert.equal(errors.email, 'Enter a valid email');
  assert.equal(errors.phone, 'Enter a valid phone number');
  assert.equal(errors.name, undefined);
});

test('short phone numbers are rejected', () => {
  const errors = customerFieldErrors(normalizeCustomer({ name: 'Acme', phone: '12345' }));
  assert.equal(errors.phone, 'Enter a valid phone number');
});
