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
  assert.match(login, /login-submit/);
  assert.match(login, /button.disabled = true/);
  const signin = fs.readFileSync(path.join(__dirname, '../public/signin.js'), 'utf8');
  assert.match(signin, /Incorrect username or password/);
  assert.match(signin, /Can't reach Faber-X\. Check your connection and try again\./);
});

test('the sign-in page can show the password and names the toggle', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const signin = fs.readFileSync(path.join(__dirname, '../public/signin.js'), 'utf8');
  assert.match(html, /id="password-toggle"/);
  assert.match(html, /aria-label="Show password"/);
  assert.match(html, /type="button"/);
  assert.match(signin, /Hide password/);
  assert.match(signin, /Show password/);
  const pickup = fs.readFileSync(path.join(__dirname, '../public/pickup.html'), 'utf8');
  const clock = fs.readFileSync(path.join(__dirname, '../public/clock.html'), 'utf8');
  assert.match(pickup, /pickup-pass-toggle/);
  assert.match(clock, /clock-pass-toggle/);
});

test('pre-login screens show the Faber-X wordmark and no company logo', () => {
  const index = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const pickup = fs.readFileSync(path.join(__dirname, '../public/pickup.html'), 'utf8');
  const clock = fs.readFileSync(path.join(__dirname, '../public/clock.html'), 'utf8');
  const branding = fs.readFileSync(path.join(__dirname, '../public/branding.js'), 'utf8');
  const login = index.slice(index.indexOf('id="login-screen"'), index.indexOf('id="kiosk-block"'));
  assert.match(index, /<title>Faber-X<\/title>/);
  assert.match(pickup, /<title>Faber-X<\/title>/);
  assert.match(clock, /<title>Faber-X<\/title>/);
  assert.equal(login.includes('aston-logo'), false);
  assert.equal(login.includes('Aston Precision'), false);
  assert.match(login, /FABER-/);
  assert.match(pickup, /kiosk-logo hidden/);
  assert.match(clock, /kiosk-logo hidden/);
  assert.equal(branding.includes('/api/company/branding'), false);
  assert.match(index, /data-company-logo="light"/);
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
