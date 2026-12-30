const test = require('node:test');
const assert = require('node:assert/strict');
const Dirty = require('../public/dirty.js');

function field(props) {
  const el = {
    tagName: props.tagName || 'INPUT',
    type: props.type || 'text',
    disabled: !!props.disabled,
    readOnly: !!props.readOnly,
    classList: {
      contains(name) { return (props.classes || []).includes(name); },
    },
    closest(selector) {
      const hits = props.closest || [];
      const parts = String(selector).split(',').map(part => part.trim());
      return hits.some(hit => hit === selector || parts.includes(hit)) ? el : null;
    },
  };
  return el;
}

test('list filters, view controls, and typeahead searches do not count as form edits', () => {
  const root = { contains() { return true; } };
  assert.equal(Dirty.countsAsFormEdit(field({ closest: ['[data-filter], [data-column], .list-toolbar, tr.filters'] }), root), false);
  assert.equal(Dirty.countsAsFormEdit(field({ classes: ['view-pick'], tagName: 'SELECT' }), root), false);
  assert.equal(Dirty.countsAsFormEdit(field({ classes: ['view-name'] }), root), false);
  assert.equal(Dirty.countsAsFormEdit(field({ classes: ['typeahead-input'] }), root), false);
  assert.equal(Dirty.countsAsFormEdit(field({ closest: ['[data-column]'], type: 'checkbox' }), root), false);
});

test('hidden, readonly, and disabled fields do not count as unsaved edits', () => {
  const root = { contains() { return true; } };
  assert.equal(Dirty.countsAsFormEdit(field({ closest: ['.hidden'] }), root), false);
  assert.equal(Dirty.countsAsFormEdit(field({ type: 'hidden' }), root), false);
  assert.equal(Dirty.countsAsFormEdit(field({ readOnly: true }), root), false);
  assert.equal(Dirty.countsAsFormEdit(field({ disabled: true }), root), false);
});

test('an editable field on the visible form counts as an unsaved edit', () => {
  const root = { contains(el) { return el === mine; } };
  const mine = field({});
  const other = field({});
  assert.equal(Dirty.countsAsFormEdit(mine, root), true);
  assert.equal(Dirty.countsAsFormEdit(other, root), false);
  assert.equal(Dirty.countsAsFormEdit(mine, null), false);
});

test('leave checks only the visible form and ignore list controls', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  assert.match(app, /function noteFormEvent/);
  assert.match(app, /Dirty\.countsAsFormEdit/);
  assert.match(app, /if \(routeHash && routeHash !== hash\) markClean\(\)/);
  assert.equal(app.includes("document.addEventListener('input', event =>"), false);
  assert.match(app, /function visibleFormRoot/);
  assert.match(app, /document\.addEventListener\('input', noteFormEvent\)/);
});
