const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCustomer, customerFieldErrors, googleDriveDocError } = require('../public/customer-validation.js');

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

test('a drive folder link must be a web address', () => {
  const bad = customerFieldErrors(normalizeCustomer({ name: 'Acme', drive_url: 'G:\\My Drive\\Acme' }));
  assert.equal(bad.drive_url, 'Enter a Google Drive link starting with http:// or https://');
  const good = customerFieldErrors(normalizeCustomer({
    name: 'Acme',
    drive_url: 'https://drive.google.com/drive/folders/abc',
    drive_path: 'G:\\My Drive\\Acme',
  }));
  assert.equal(good.drive_url, undefined);
});

test('a customer PO link must be an https Google Drive or Docs address', () => {
  assert.equal(googleDriveDocError(''), 'A Google Drive link is required');
  assert.equal(googleDriveDocError('G:\\My Drive\\PO.pdf'), 'Enter an https link to Google Drive or Google Docs');
  assert.equal(googleDriveDocError('http://drive.google.com/file/d/abc'), 'Enter an https link to Google Drive or Google Docs');
  assert.equal(googleDriveDocError('https://example.com/file'), 'Enter an https link to Google Drive or Google Docs');
  assert.equal(googleDriveDocError('https://drive.google.com/file/d/abc'), '');
  assert.equal(googleDriveDocError('https://docs.google.com/document/d/abc'), '');
  assert.equal(googleDriveDocError('https://www.docs.google.com/spreadsheets/d/abc'), '');
});
