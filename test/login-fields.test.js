const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function section(name) {
  const start = source.indexOf(name);
  assert.notEqual(start, -1, name + ' is missing');
  const next = source.indexOf('\nfunction ', start + name.length);
  const nextAsync = source.indexOf('\nasync function ', start + name.length);
  const ends = [next, nextAsync].filter(index => index !== -1);
  return source.slice(start, ends.length ? Math.min(...ends) : source.length);
}

test('a successful login clears the username and password before refs reload', () => {
  const login = section('async function login()');
  const clearAt = login.indexOf('clearLoginFields()');
  const reloadAt = login.indexOf('await reloadRefs()');
  assert.ok(clearAt !== -1 && reloadAt !== -1 && clearAt < reloadAt);
  const failed = login.slice(login.indexOf('catch'));
  assert.equal(failed.includes('clearLoginFields'), false);
});

test('logout clears the login fields and guards missing elements', () => {
  const logout = section('function logout()');
  assert.match(logout, /clearLoginFields\(\)/);
  const clear = section('function clearLoginFields()');
  assert.match(clear, /getElementById\('username'\)/);
  assert.match(clear, /getElementById\('password'\)/);
  assert.match(clear, /if \(username\) username\.value = ''/);
  assert.match(clear, /if \(password\) password\.value = ''/);
});

test('changing a password still shows the login message', () => {
  const change = section('async function changePassword()');
  assert.match(change, /Password changed\. Log in with your new password\./);
  assert.match(change, /logout\(\)/);
});
