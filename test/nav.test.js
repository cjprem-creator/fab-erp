const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function menusIn(fragment) {
  return [...fragment.matchAll(/data-menu="([^"]+)"/g)].map(match => match[1]);
}

test('top categories open the first page and keep the remaining order', () => {
  const pageRow = html.slice(html.indexOf('id="page-row"'), html.indexOf('</nav>', html.indexOf('id="page-row"')));
  const sales = [...pageRow.matchAll(/data-menu="([^"]+)" data-cat="sales"/g)].map(match => match[1]);
  const production = [...pageRow.matchAll(/data-menu="([^"]+)" data-cat="production"/g)].map(match => match[1]);
  const purchasing = [...pageRow.matchAll(/data-menu="([^"]+)" data-cat="purchasing"/g)].map(match => match[1]);
  const settings = [...pageRow.matchAll(/data-menu="([^"]+)" data-cat="settings"/g)].map(match => match[1]);
  assert.deepEqual(sales, ['orders', 'customers', 'quotes', 'dockets', 'invoices']);
  assert.deepEqual(production, ['works', 'parts', 'boms', 'routings', 'production']);
  assert.deepEqual(purchasing, ['procurement', 'suppliers', 'stock', 'bills']);
  assert.deepEqual(settings, ['rates', 'company', 'xero', 'pickup', 'users']);
  assert.equal(pageRow.includes('data-menu="attendance"'), false);
});

test('Time and attendance is a top-level item and Settings replaces Admin', () => {
  const top = html.slice(html.indexOf('class="top-cats"'), html.indexOf('</nav>', html.indexOf('class="top-cats"')));
  assert.match(top, /data-menu="attendance"[^>]*>Time &amp; attendance</);
  assert.match(top, /data-cat="settings" data-group="settings">Settings</);
  assert.equal(top.includes('>Admin<'), false);
  assert.equal(html.includes('data-cat="admin"'), false);
  const labels = [...top.matchAll(/>([^<]+)</g)].map(match => match[1].trim()).filter(Boolean);
  assert.deepEqual(labels, ['Dashboard', 'Sales', 'Production', 'Purchasing', 'Time &amp; attendance', 'Settings']);
  assert.match(app, /id: 'attendance', label: 'Time & attendance'/);
  assert.match(app, /function canView\(page\)/);
  assert.match(app, /rates: \['admin'\]/);
  assert.match(app, /closest\('\.top-cats \[data-group\]'\)/);
  assert.match(app, /\.top-cats \[data-menu="/);
});
