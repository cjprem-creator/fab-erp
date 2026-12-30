// Unsaved-change checks ignore list filters, searches, and hidden forms.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.Dirty = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function isViewControl(el) {
    if (!el || typeof el.closest !== 'function') return false;
    if (el.closest('[data-filter], [data-column], .list-toolbar, tr.filters')) return true;
    const cls = el.classList;
    if (!cls) return false;
    return cls.contains('view-pick') || cls.contains('view-name') || cls.contains('typeahead-input');
  }

  function isHiddenField(el) {
    if (!el || typeof el.closest !== 'function') return true;
    if (el.type === 'hidden') return true;
    return !!el.closest('.hidden');
  }

  function countsAsFormEdit(el, root) {
    if (!el || !root || typeof root.contains !== 'function') return false;
    if (isViewControl(el) || isHiddenField(el)) return false;
    if (el.disabled || el.readOnly) return false;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return false;
    return root.contains(el);
  }

  return { isViewControl, isHiddenField, countsAsFormEdit };
});
