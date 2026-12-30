// One type-to-search field for a single kind of saved record.
// The host element keeps data-search, data-value and an optional data-hidden-id.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.Typeahead = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function mount(host, options) {
    const opts = options || {};
    const hiddenId = opts.hiddenId || host.dataset.hiddenId || '';
    let value = opts.value != null ? String(opts.value) : (host.dataset.value || '');
    let label = opts.label || '';
    let items = [];
    let active = -1;
    let open = false;
    let lastQuery = '';
    let requestToken = 0;
    let timer = null;
    let choosing = false;

    if (host._typeaheadMenu && host._typeaheadMenu.parentNode === document.body) host._typeaheadMenu.remove();
    host.innerHTML = `<div class="typeahead">
      <div class="typeahead-row">
        <input type="text" class="typeahead-input" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off" placeholder="${esc(opts.placeholder || 'Type to search')}" value="${esc(label)}">
        <span class="typeahead-desc">${esc(opts.description || '')}</span>
      </div>
      ${hiddenId ? `<input type="hidden" id="${esc(hiddenId)}" value="${esc(value)}">` : ''}
      <ul class="typeahead-menu hidden" role="listbox"></ul>
    </div>`;
    const input = host.querySelector('.typeahead-input');
    const descEl = host.querySelector('.typeahead-desc');
    const hidden = hiddenId ? host.querySelector('input[type="hidden"]') : null;
    const menu = host.querySelector('.typeahead-menu');
    host._typeaheadMenu = menu;

    function place() {
      if (!host.isConnected) {
        menu.remove();
        return;
      }
      const rect = input.getBoundingClientRect();
      menu.style.left = rect.left + 'px';
      menu.style.top = (rect.bottom + 2) + 'px';
      menu.style.width = Math.max(rect.width, 240) + 'px';
    }

    function setExpanded(isOpen) {
      open = isOpen;
      input.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      menu.classList.toggle('hidden', !isOpen);
      if (isOpen) {
        if (menu.parentNode !== document.body) document.body.appendChild(menu);
        place();
      } else if (!host.isConnected) {
        menu.remove();
      }
    }

    function hasCreate() {
      return typeof opts.createLabel === 'function';
    }

    function optionCount() {
      return items.length + (hasCreate() ? 1 : 0);
    }

    function itemOffset() {
      return hasCreate() ? 1 : 0;
    }

    function render() {
      const rows = [];
      if (hasCreate()) {
        const text = opts.createLabel(lastQuery);
        rows.push(`<li role="option" data-create="1" class="typeahead-create${active === 0 ? ' active' : ''}" aria-selected="${active === 0 ? 'true' : 'false'}">${esc(text)}</li>`);
      }
      if (!items.length) rows.push('<li class="typeahead-empty">No matches</li>');
      items.forEach((item, index) => {
        const selected = active === index + itemOffset();
        const body = item.description
          ? `<span class="ta-number">${esc(item.number || item.label)}</span><span class="ta-desc">${esc(item.description)}</span>`
          : esc(item.label);
        rows.push(`<li role="option" data-index="${index}" class="${selected ? 'active' : ''}" aria-selected="${selected ? 'true' : 'false'}">${body}</li>`);
      });
      menu.innerHTML = rows.join('');
      setExpanded(true);
    }

    function chooseCreate() {
      if (!hasCreate() || typeof opts.onCreate !== 'function') return;
      choosing = true;
      const typed = lastQuery;
      close();
      opts.onCreate(typed);
      choosing = false;
    }

    function close() {
      setExpanded(false);
    }

    function commit(item) {
      choosing = true;
      value = item ? String(item.id) : '';
      label = item ? (item.number || item.label) : '';
      host.dataset.value = value;
      if (hidden) hidden.value = value;
      input.value = label;
      if (descEl) descEl.textContent = item && item.description ? item.description : '';
      close();
      if (opts.onPick) opts.onPick(item);
      choosing = false;
    }

    async function runSearch(q) {
      const token = ++requestToken;
      let rows = [];
      try {
        rows = await opts.search(q);
      } catch (err) {
        rows = [];
      }
      if (token !== requestToken) return;
      lastQuery = String(q || '').trim();
      items = Array.isArray(rows) ? rows : [];
      if (hasCreate()) active = items.length ? 1 : 0;
      else active = items.length ? 0 : -1;
      render();
    }

    function schedule(q) {
      clearTimeout(timer);
      timer = setTimeout(() => runSearch(q), 200);
    }

    input.addEventListener('focus', () => schedule(input.value.trim() === label ? '' : input.value));
    input.addEventListener('input', () => schedule(input.value));
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!open) { schedule(input.value); return; }
        const count = optionCount();
        if (!count) return;
        active = (active + 1) % count;
        render();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const count = optionCount();
        if (!count) return;
        active = active <= 0 ? count - 1 : active - 1;
        render();
      } else if (event.key === 'Enter') {
        if (open && active === 0 && hasCreate()) {
          event.preventDefault();
          chooseCreate();
        } else if (open && active >= itemOffset() && items[active - itemOffset()]) {
          event.preventDefault();
          commit(items[active - itemOffset()]);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        input.value = label;
        close();
      }
    });
    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (choosing) return;
        input.value = label;
        close();
      }, 150);
    });
    menu.addEventListener('mousedown', event => event.preventDefault());
    menu.addEventListener('click', event => {
      const createRow = event.target.closest('[data-create]');
      if (createRow) {
        chooseCreate();
        return;
      }
      const row = event.target.closest('[data-index]');
      if (!row) return;
      const item = items[Number(row.dataset.index)];
      if (item) commit(item);
    });
    window.addEventListener('scroll', () => { if (open) place(); }, true);
    window.addEventListener('resize', () => { if (open) place(); });

    host._typeahead = {
      set(nextValue, nextLabel, nextDescription) {
        value = nextValue == null ? '' : String(nextValue);
        label = nextLabel || '';
        host.dataset.value = value;
        if (hidden) hidden.value = value;
        input.value = label;
        if (descEl && arguments.length >= 3) descEl.textContent = nextDescription || '';
      },
    };
    return host._typeahead;
  }

  return { mount };
});
