// Filter, sort and saved-view state for the main lists.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.Lists = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function statusPill(value) {
    const text = String(value || '');
    let tone = 'neutral';
    if (/overdue|cancel|unpaid/i.test(text)) tone = 'bad';
    else if (/^not invoiced$/i.test(text) || /^not started$/i.test(text)) tone = 'neutral';
    else if (/part invoiced|progress|production|partial|ready|sent|dispatch/i.test(text)) tone = 'info';
    else if (/complete|finish|deliver|paid|received|accept|fully invoiced|invoice|confirm/i.test(text)) tone = 'good';
    return '<span class="pill ' + tone + '">' + esc(text) + '</span>';
  }

  function cellValue(column, row) {
    if (column.value) return column.value(row);
    const raw = row ? row[column.key] : '';
    return raw == null ? '' : raw;
  }

  function sortValue(column, row) {
    if (column.sortValue) return column.sortValue(row);
    const value = cellValue(column, row);
    if (column.type === 'number') {
      const num = Number(String(value).replace(/[^0-9.-]/g, ''));
      return Number.isFinite(num) ? num : 0;
    }
    return value == null ? '' : value;
  }

  function mapOldOrderStatus(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    const key = text.toLowerCase().replace(/[_-]+/g, ' ');
    if (key === 'invoiced' || key === 'fully invoiced') return { key: 'invoice_status', value: 'Fully invoiced' };
    if (key === 'part invoiced' || key === 'partly invoiced') return { key: 'invoice_status', value: 'Part invoiced' };
    if (key === 'not invoiced') return { key: 'invoice_status', value: 'Not invoiced' };
    if (key === 'confirmed' || key === 'not started') return { key: 'production_status', value: 'Not started' };
    if (key === 'in production') return { key: 'production_status', value: 'In production' };
    if (key === 'ready' || key === 'ready for delivery' || key === 'completed') return { key: 'production_status', value: 'Completed' };
    if (key === 'part delivered' || key === 'partly delivered') return { key: 'production_status', value: 'In production' };
    if (key === 'delivered') return { key: 'production_status', value: 'Delivered' };
    if (key === 'cancelled' || key === 'canceled') return { key: 'production_status', value: 'Cancelled' };
    return { key: 'production_status', value: text };
  }

  function adaptSettings(settings, columns) {
    const state = normalized(settings);
    const keys = new Set((columns || []).map(column => column.key));
    function mapKey(key) {
      if (!key) return '';
      if (keys.has(key)) return key;
      if (key === 'customer' && keys.has('customer_name')) return 'customer_name';
      if (key === 'supplier' && keys.has('supplier_name')) return 'supplier_name';
      if ((key === 'part' || key === 'lines' || key === 'product') && keys.has('part_number')) return 'part_number';
      if (key === 'status' && !keys.has('status') && keys.has('production_status')) return 'production_status';
      return '';
    }
    state.sortKey = mapKey(state.sortKey);
    const filters = {};
    Object.keys(state.filters).forEach(key => {
      const suffix = key.match(/:(from|to)$/);
      const base = suffix ? key.slice(0, -suffix[0].length) : key;
      if (keys.has(base)) {
        filters[key] = state.filters[key];
        return;
      }
      const value = String(state.filters[key] || '');
      if (base === 'status' && !keys.has('status') && (keys.has('production_status') || keys.has('invoice_status'))) {
        const mapped = mapOldOrderStatus(value);
        if (mapped && keys.has(mapped.key)) filters[suffix ? mapped.key + suffix[0] : mapped.key] = mapped.value;
        return;
      }
      if (base === 'customer' || base === 'supplier') {
        const numberKey = base === 'customer' ? 'customer_number' : 'supplier_number';
        const nameKey = base === 'customer' ? 'customer_name' : 'supplier_name';
        const dest = /^(cn|v)\d/i.test(value.trim()) && keys.has(numberKey) ? numberKey : (keys.has(nameKey) ? nameKey : '');
        if (dest) filters[suffix ? dest + suffix[0] : dest] = state.filters[key];
      }
      if (base === 'part' || base === 'lines' || base === 'product') {
        const looksNumber = /^(ap|bom-|rt-)\d/i.test(value.trim()) || /^[A-Z]{1,4}\d/.test(value.trim());
        const dest = looksNumber && keys.has('part_number') ? 'part_number' : (keys.has('description') ? 'description' : '');
        if (dest) filters[suffix ? dest + suffix[0] : dest] = state.filters[key];
      }
    });
    state.filters = filters;
    const hidden = [];
    state.hidden.forEach(key => {
      if (keys.has(key)) hidden.push(key);
      else if (key === 'customer' || key === 'supplier') {
        const numberKey = key === 'customer' ? 'customer_number' : 'supplier_number';
        const nameKey = key === 'customer' ? 'customer_name' : 'supplier_name';
        if (keys.has(numberKey)) hidden.push(numberKey);
        if (keys.has(nameKey)) hidden.push(nameKey);
      } else if (key === 'part' || key === 'lines' || key === 'product') {
        if (keys.has('part_number')) hidden.push('part_number');
        if (keys.has('description')) hidden.push('description');
      } else if (key === 'status' && !keys.has('status') && keys.has('production_status')) {
        hidden.push('production_status');
      }
    });
    state.hidden = hidden;
    state.mode = normalized(settings).mode;
    return state;
  }

  function listMode(settings, fallback) {
    if (settings && settings.mode === 'lines') return 'lines';
    if (settings && settings.mode === 'collated') return 'collated';
    return fallback === 'lines' ? 'lines' : 'collated';
  }

  function columnsFor(spec, mode) {
    if (spec.columnSets && spec.columnSets[mode]) return spec.columnSets[mode];
    return spec.columns;
  }

  async function useMode(table, mode, settings, persist) {
    const spec = table._list;
    if (!spec || !spec.columnSets) return;
    const next = mode === 'lines' ? 'lines' : 'collated';
    spec.columns = columnsFor(spec, next);
    spec.settings = adaptSettings(settings || spec.settings, spec.columns);
    spec.settings.mode = next;
    spec.rowMode = next;
    if (spec.fetchRows) {
      try { spec.rows = await spec.fetchRows(next); }
      catch (err) { note(table, err.message, true); return; }
    }
    if (persist) remember(table);
    repaint(table);
    renderToolbar(table);
    if (persist && spec.onMode) spec.onMode(next);
  }

  function normalized(settings) {
    const src = settings || {};
    const mode = src.mode === 'lines' ? 'lines' : (src.mode === 'collated' ? 'collated' : '');
    return {
      filters: Object.assign({}, src.filters || {}),
      sortKey: src.sortKey || '',
      sortDir: src.sortDir === 'desc' ? 'desc' : 'asc',
      hidden: Array.isArray(src.hidden) ? src.hidden.filter(key => key).slice() : [],
      mode,
    };
  }

  function columnMatches(column, row, filters) {
    if (column.type === 'date') {
      const from = filters[column.key + ':from'] || '';
      const to = filters[column.key + ':to'] || '';
      if (!from && !to) return true;
      const day = String(sortValue(column, row) || '').slice(0, 10);
      if (!day) return false;
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    }
    const filter = String(filters[column.key] == null ? '' : filters[column.key]).trim().toLowerCase();
    if (!filter) return true;
    const text = String(cellValue(column, row) == null ? '' : cellValue(column, row)).toLowerCase();
    if (column.type === 'status') return text === filter;
    return text.includes(filter);
  }

  function apply(rows, columns, settings) {
    const state = normalized(settings);
    let next = (rows || []).filter(row => (columns || []).every(column => columnMatches(column, row, state.filters)));
    if (state.sortKey) {
      const column = (columns || []).find(item => item.key === state.sortKey);
      if (column) {
        const dir = state.sortDir === 'desc' ? -1 : 1;
        next = next.slice().sort((a, b) => {
          const av = sortValue(column, a);
          const bv = sortValue(column, b);
          if (column.type === 'number') return (Number(av) - Number(bv)) * dir;
          return String(av == null ? '' : av).localeCompare(String(bv == null ? '' : bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
        });
      }
    }
    return next;
  }

  function sessionKey(module) {
    return 'aprp-list:' + module;
  }

  function readSession(module) {
    try {
      if (typeof sessionStorage === 'undefined') return null;
      const raw = sessionStorage.getItem(sessionKey(module));
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function writeSession(module, payload) {
    try {
      if (typeof sessionStorage === 'undefined') return;
      sessionStorage.setItem(sessionKey(module), JSON.stringify(payload));
    } catch (err) { /* the list still works without session storage */ }
  }

  function visibleColumns(columns, settings) {
    const hidden = new Set((settings && settings.hidden) || []);
    return (columns || []).filter(column => !hidden.has(column.key));
  }

  let listening = false;

  function remember(table) {
    const spec = table._list;
    if (!spec) return;
    spec.touched = true;
    writeSession(spec.module, { touched: true, settings: spec.settings, viewId: spec.viewId || '' });
    const select = table._tools && table._tools.querySelector('.view-pick');
    if (select && spec.viewId) {
      const view = (spec.views || []).find(item => String(item.id) === String(spec.viewId));
      const same = view && JSON.stringify(normalized(view.settings)) === JSON.stringify(normalized(spec.settings));
      if (!same) {
        spec.viewId = '';
        select.value = '';
      }
    }
  }

  function columnKind(column) {
    const key = String((column && column.key) || '');
    if (!column) return 'flex';
    if (column.kind) return column.kind;
    if (key === 'works_orders') return 'id';
    if (column.type === 'status' || key === 'status' || key === 'xero' || key === 'po_attached') return 'status';
    if (column.type === 'date' || key === 'due' || key === 'created' || key === 'date' || /(?:^|_)(?:date|due|created)$/.test(key)) return 'date';
    if (column.type === 'number' || /(?:^|_)(?:qty|quantity|lines|line_no|packages|revision|cost|price|total|gst|subtotal|invoice)$/.test(key) || key === 'lines' || key === 'yet_to_invoice') return 'num';
    if (key === 'actions') return 'fit';
    if (key === 'phone') return 'phone';
    if (key === 'sku' || key === 'bom' || key === 'routing' || key === 'code') return 'code';
    if (key === 'part_number' || key === 'description' || key === 'part_name') return 'flex';
    if (key === 'number' || key === 'order' || key === 'quote' || key === 'abn' || /(?:^|_)number$/.test(key)) return 'id';
    return 'flex';
  }

  const CELL_FONT = '13px system-ui, -apple-system, sans-serif';
  const HEAD_FONT = '650 12px system-ui, -apple-system, sans-serif';
  const PILL_FONT = '600 12px system-ui, -apple-system, sans-serif';
  const CELL_PAD = 18;
  const FLEX_MIN = 128;
  const CUSTOMER_SAMPLE = 'Raven Tanks';
  const KIND_FLOOR = { id: 52, code: 56, phone: 64, date: 86, num: 40, status: 64, fit: 72, due: 88, flex: FLEX_MIN, customer: 72 };

  function customerColumnWidth(compact) {
    const pad = compact ? CELL_PAD - 6 : CELL_PAD;
    return Math.ceil(textPx(CUSTOMER_SAMPLE, CELL_FONT) + pad);
  }

  function textPx(text, font) {
    const value = String(text || '');
    if (typeof document === 'undefined') return value.length * 7.2;
    const canvas = textPx.canvas || (textPx.canvas = document.createElement('canvas'));
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return value.length * 7.2;
    ctx.font = font;
    return ctx.measureText(value).width;
  }

  function headerNeed(th) {
    const text = String(th && th.textContent || '').replace(/[▲▼]/g, '').trim();
    if (!text) return 36;
    const words = text.split(/\s+/).filter(Boolean);
    const longest = words.reduce((best, word) => textPx(word, HEAD_FONT) > textPx(best, HEAD_FONT) ? word : best, words[0] || '');
    const full = textPx(text, HEAD_FONT);
    const shown = full <= 88 ? full : textPx(longest, HEAD_FONT);
    return Math.ceil(shown + CELL_PAD + 10);
  }

  function cellNeed(cell) {
    if (!cell) return 0;
    const pill = cell.querySelector('.pill');
    const tag = cell.querySelector('.tag');
    const button = cell.querySelector('button');
    const link = cell.querySelector('a');
    const text = String(cell.textContent || '').replace(/\s+/g, ' ').trim();
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(link || cell) : null;
    const font = style ? (style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily) : CELL_FONT;
    let width = textPx(text, font);
    if (pill) {
      const pillText = String(pill.textContent || '').trim();
      const rest = text.replace(pillText, '').trim();
      width = textPx(pillText, PILL_FONT) + 22 + (rest ? 6 + textPx(rest, CELL_FONT) : 0);
    }
    if (tag) width += 18;
    if (button) width = Math.max(width, button.getBoundingClientRect().width || textPx(button.textContent, font) + 28);
    return Math.ceil(width + CELL_PAD);
  }

  function filterNeed(th) {
    if (!th) return 0;
    if (th.querySelector('.date-filter')) return 90;
    if (th.querySelector('select')) return 68;
    if (th.querySelector('input')) return 46;
    return 0;
  }

  function columnNeed(table, index, kind) {
    const heads = table.querySelectorAll('thead tr:first-child th');
    const filters = table.querySelectorAll('tr.filters th');
    const head = heads[index];
    let content = 0;
    const body = table.tBodies && table.tBodies[0];
    if (body) {
      for (let r = 0; r < body.rows.length; r++) {
        const row = body.rows[r];
        if (row.hidden || row.cells.length !== heads.length) continue;
        content = Math.max(content, cellNeed(row.cells[index]));
      }
    }
    const floor = KIND_FLOOR[kind] || 48;
    return Math.max(floor, headerNeed(head), content, filterNeed(filters[index]));
  }

  function planColumnWidths(columns, avail) {
    const list = (columns || []).map(column => {
      const kind = (column && column.kind) || 'flex';
      const need = Math.max(36, Math.ceil((column && column.need) || 0));
      const floor = Math.min(need, Math.max(36, Math.ceil((column && column.floor) || KIND_FLOOR[kind] || 48)));
      return { kind, need, floor };
    });
    const widths = list.map(column => column.need);
    const sum = values => values.reduce((total, value) => total + value, 0);
    const flexIdx = [];
    const softIdx = [];
    const hardIdx = [];
    list.forEach((column, index) => {
      if (column.kind === 'flex') flexIdx.push(index);
      else if (column.kind === 'code' || column.kind === 'phone') softIdx.push(index);
      else hardIdx.push(index);
    });
    function distribute(extra, targets) {
      if (!targets.length || extra <= 0) return extra;
      const share = Math.floor(extra / targets.length);
      targets.forEach(index => { widths[index] += share; });
      extra -= share * targets.length;
      for (let n = 0; extra > 0; n++, extra--) widths[targets[n % targets.length]] += 1;
      return 0;
    }
    function shrink(indices) {
      let overflow = sum(widths) - avail;
      if (overflow <= 0 || !indices.length) return;
      const surplus = indices.map(index => Math.max(0, widths[index] - list[index].floor));
      const totalSurplus = sum(surplus);
      if (totalSurplus <= 0) return;
      const take = Math.min(overflow, totalSurplus);
      let used = 0;
      indices.forEach((index, n) => {
        const cut = n === indices.length - 1 ? take - used : Math.floor(take * surplus[n] / totalSurplus);
        const actual = Math.min(surplus[n], Math.max(0, cut));
        widths[index] -= actual;
        used += actual;
      });
      overflow = sum(widths) - avail;
      for (let n = 0; overflow > 0 && n < indices.length * 4; n++) {
        const index = indices[n % indices.length];
        if (widths[index] > list[index].floor) {
          widths[index] -= 1;
          overflow -= 1;
        }
      }
    }
    if (!(avail > 0)) return { widths, tight: false };
    if (sum(widths) <= avail) {
      distribute(avail - sum(widths), flexIdx.length ? flexIdx : widths.map((_, index) => index));
      return { widths, tight: false };
    }
    shrink(flexIdx);
    if (sum(widths) > avail) shrink(softIdx);
    if (sum(widths) > avail) shrink(hardIdx);
    const tight = sum(widths) > avail;
    if (!tight && sum(widths) < avail) distribute(avail - sum(widths), flexIdx.length ? flexIdx : widths.map((_, index) => index));
    return { widths, tight };
  }

  function phoneList() {
    return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 600px)').matches;
  }

  function labelListCells(table) {
    if (!table) return;
    const heads = [...table.querySelectorAll('thead tr:first-child th')].map(th => String(th.textContent || '').replace(/[▲▼]/g, '').trim());
    table.querySelectorAll('tbody tr').forEach(row => {
      [...row.cells].forEach((cell, index) => {
        if (heads[index]) cell.setAttribute('data-label', heads[index]);
        else cell.removeAttribute('data-label');
      });
    });
  }

  function fitList(table) {
    if (!table || typeof window === 'undefined') return;
    table.classList.add('list-table');
    labelListCells(table);
    if (phoneList()) {
      table.style.minWidth = '';
      table.querySelectorAll('thead th').forEach(th => { th.style.width = ''; });
      if (typeof layoutTableScrolls === 'function') layoutTableScrolls();
      return;
    }
    const wrap = table.closest('.table-scroll') || table.parentElement;
    const heads = [...table.querySelectorAll('thead tr:first-child th')];
    if (!heads.length) return;
    const compact = table.id === 'orders-table' && table._list && table._list.rowMode !== 'lines';
    if (table.id === 'orders-table') table.classList.toggle('orders-collated-compact', !!compact);
    const paddingSaving = compact ? 6 : 0;
    const wrapStyle = wrap ? getComputedStyle(wrap) : null;
    const avail = wrap ? wrap.clientWidth - parseFloat(wrapStyle.paddingLeft || 0) - parseFloat(wrapStyle.paddingRight || 0) : 0;
    const preserve = th => th.dataset.sort === 'works_orders'
      || (table.id === 'orders-table' && th.dataset.sort === 'description');
    const customerWidth = table.id === 'orders-table' ? customerColumnWidth(compact) : 0;
    const columns = heads.map((th, index) => {
      const found = [...th.classList].find(name => name.indexOf('col-') === 0);
      const kind = found ? found.slice(4) : 'flex';
      if (kind === 'customer' && customerWidth) {
        return { kind, need: customerWidth, floor: customerWidth };
      }
      const rawNeed = columnNeed(table, index, kind);
      const filter = table.querySelectorAll('tr.filters th')[index];
      const need = compact ? Math.max((KIND_FLOOR[kind] || 48), filterNeed(filter), rawNeed - paddingSaving) : rawNeed;
      const keepContent = kind !== 'flex' || preserve(th);
      return { kind, need, floor: keepContent ? need : (KIND_FLOOR[kind] || 48) };
    });
    const plan = planColumnWidths(columns, avail);
    function applyWidths(widths, tight) {
      table.style.minWidth = tight ? Math.ceil(widths.reduce((total, width) => total + width, 0)) + 'px' : '';
      heads.forEach((th, index) => {
        const width = widths[index] + 'px';
        th.style.width = width;
        const filter = table.querySelectorAll('tr.filters th')[index];
        if (filter) filter.style.width = width;
      });
    }
    applyWidths(plan.widths, plan.tight);
    const refined = columns.map((column, index) => ({ kind: column.kind, need: column.need, floor: column.floor }));
    const body = table.tBodies && table.tBodies[0];
    if (body) {
      heads.forEach((th, index) => {
        if (refined[index].kind === 'customer') return;
        if (refined[index].kind === 'flex' && !preserve(th)) return;
        let need = refined[index].need;
        for (let r = 0; r < body.rows.length; r++) {
          const row = body.rows[r];
          if (row.hidden || row.cells.length !== heads.length) continue;
          const cell = row.cells[index];
          need = Math.max(need, cell.scrollWidth);
          const button = cell.querySelector('button');
          if (button) need = Math.max(need, Math.ceil(button.getBoundingClientRect().width + CELL_PAD));
        }
        refined[index].need = need;
        if (refined[index].kind !== 'flex' || preserve(th)) refined[index].floor = need;
      });
    }
    const next = planColumnWidths(refined, avail);
    applyWidths(next.widths, next.tight);
    if (typeof layoutTableScrolls === 'function') layoutTableScrolls();
  }

  function renderBody(table) {
    const spec = table._list;
    const columns = visibleColumns(spec.columns, spec.settings);
    const rows = apply(spec.rows || [], spec.columns, spec.settings);
    let body = table.querySelector('tbody');
    if (!body) {
      body = document.createElement('tbody');
      table.appendChild(body);
    }
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="${Math.max(columns.length, 1)}">None</td></tr>`;
      fitList(table);
      return;
    }
    body.innerHTML = rows.map(row => {
      const cells = columns.map(column => {
        const kind = columnKind(column);
        const align = column.type === 'number' ? ' right' : '';
        const title = String(cellValue(column, row) == null ? '' : cellValue(column, row));
        let bodyHtml = !column.html && column.type === 'status' ? statusPill(cellValue(column, row)) : (column.html ? column.html(row) : esc(cellValue(column, row)));
        if (kind === 'customer' && title && bodyHtml.indexOf(' title=') === -1) {
          bodyHtml = bodyHtml.replace(/<a\b/, '<a title="' + esc(title) + '"');
        }
        return `<td class="col-${kind}${align}" title="${esc(title)}">${bodyHtml}</td>`;
      }).join('');
      return `<tr>${cells}</tr>`;
    }).join('');
    labelListCells(table);
    fitList(table);
  }

  function renderHead(table) {
    const spec = table._list;
    const columns = visibleColumns(spec.columns, spec.settings);
    const filters = spec.settings.filters;
    let head = table.querySelector('thead');
    if (!head) {
      head = document.createElement('thead');
      table.insertBefore(head, table.firstChild);
    }
    head.innerHTML = `<tr>${columns.map(column => {
      const mark = spec.settings.sortKey === column.key ? (spec.settings.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
      return `<th class="sortable col-${columnKind(column)}${column.type === 'number' ? ' right' : ''}" data-sort="${esc(column.key)}">${esc(column.label)}${mark}</th>`;
    }).join('')}</tr><tr class="filters">${columns.map(column => {
      if (column.type === 'date') {
        const from = filters[column.key + ':from'] || '';
        const to = filters[column.key + ':to'] || '';
        return `<th class="col-${columnKind(column)}"><div class="date-filter"><input type="date" data-filter="${esc(column.key)}:from" value="${esc(from)}" aria-label="${esc(column.label)} from"><input type="date" data-filter="${esc(column.key)}:to" value="${esc(to)}" aria-label="${esc(column.label)} to"></div></th>`;
      }
      if (column.type === 'status') {
        const current = filters[column.key] || '';
        const seen = new Set(column.statuses || []);
        (spec.rows || []).forEach(row => {
          const value = String(cellValue(column, row) || '');
          if (value) seen.add(value);
        });
        if (current) seen.add(current);
        const options = Array.from(seen).sort().map(status => `<option value="${esc(status)}"${status === current ? ' selected' : ''}>${esc(status)}</option>`).join('');
        return `<th class="col-${columnKind(column)}"><select data-filter="${esc(column.key)}" aria-label="${esc(column.label)}"><option value="">All</option>${options}</select></th>`;
      }
      return `<th class="col-${columnKind(column)}"><input data-filter="${esc(column.key)}" value="${esc(filters[column.key] || '')}" placeholder="Contains" aria-label="${esc(column.label)}"></th>`;
    }).join('')}</tr>`;
  }

  function renderToolbar(table) {
    const spec = table._list;
    let tools = table._tools;
    if (!tools) {
      tools = document.createElement('div');
      tools.className = 'list-toolbar';
      table.parentNode.insertBefore(tools, table);
      table._tools = tools;
    }
    const nameFocus = tools.querySelector('.view-name');
    const nameValue = nameFocus ? nameFocus.value : '';
    const options = (spec.views || []).map(view => `<option value="${esc(view.id)}"${String(view.id) === String(spec.viewId) ? ' selected' : ''}>${esc(view.name)}${view.is_default ? ' (default)' : ''}</option>`).join('');
    const mode = spec.settings.mode === 'lines' ? 'lines' : 'collated';
    const toggle = spec.columnSets ? `<div class="mode-toggle" role="group" aria-label="List layout"><button type="button" data-mode="collated" class="${mode === 'collated' ? 'active' : ''}" aria-pressed="${mode === 'collated'}">Collated</button><button type="button" data-mode="lines" class="${mode === 'lines' ? 'active' : ''}" aria-pressed="${mode === 'lines'}">By line item</button></div>` : '';
    tools.innerHTML = `${toggle}<button type="button" class="phone-filters" data-filters-toggle aria-expanded="${table.classList.contains('filters-open') ? 'true' : 'false'}">Filters</button><label>View <select class="view-pick" aria-label="Saved views"><option value="">Current filters</option>${options}</select></label>
      <input class="view-name" placeholder="View name" value="${esc(nameValue)}" aria-label="View name">
      <button type="button" class="btn-small" data-view="save">Save view</button>
      <button type="button" class="btn-small btn-secondary" data-view="rename">Rename</button>
      <button type="button" class="btn-small btn-secondary" data-view="default">Set as default</button>
      <button type="button" class="btn-small btn-danger" data-view="delete">Delete</button>
      <button type="button" class="btn-small btn-secondary" data-view="clear">Clear filters</button>
      <details class="columns-menu"><summary>Columns</summary>${spec.columns.map(column => `<label class="check"><input type="checkbox" data-column="${esc(column.key)}"${spec.settings.hidden.includes(column.key) ? '' : ' checked'}> ${esc(column.label)}</label>`).join('')}</details>`;
  }

  function note(table, message, isError) {
    if (table._list && table._list.onStatus) table._list.onStatus(message, isError);
  }

  async function refreshViews(table) {
    const spec = table._list;
    spec.views = await spec.api.list(spec.module);
    renderToolbar(table);
  }

  async function onViewClick(event) {
    const button = event.target.closest('[data-view]');
    if (!button) return;
    const tools = button.closest('.list-toolbar');
    const table = tools && tools.nextElementSibling;
    if (!table || !table._list) return;
    const spec = table._list;
    const action = button.dataset.view;
    if (action === 'clear') {
      spec.settings.filters = {};
      spec.viewId = '';
      remember(table);
      repaint(table);
      renderToolbar(table);
      return;
    }
    if (action === 'save') {
      const name = tools.querySelector('.view-name').value.trim();
      if (!name) { note(table, 'Enter a name for this view.', true); return; }
      try {
        const saved = await spec.api.save({ module: spec.module, name, settings: spec.settings, is_default: false });
        spec.viewId = String(saved.id);
        spec.touched = true;
        writeSession(spec.module, { touched: true, settings: spec.settings, viewId: spec.viewId });
        await refreshViews(table);
        note(table, 'Saved view ' + saved.name);
      } catch (err) { note(table, err.message, true); }
      return;
    }
    const selected = (spec.views || []).find(view => String(view.id) === String(spec.viewId));
    if (!selected) { note(table, 'Choose a saved view first.', true); return; }
    if (action === 'rename') {
      const name = tools.querySelector('.view-name').value.trim();
      if (!name) { note(table, 'Enter the new name.', true); return; }
      try {
        await spec.api.update(selected.id, { name });
        await refreshViews(table);
        note(table, 'Renamed view to ' + name);
      } catch (err) { note(table, err.message, true); }
      return;
    }
    if (action === 'default') {
      try {
        await spec.api.update(selected.id, { is_default: true });
        await refreshViews(table);
        note(table, selected.name + ' is the default for this list');
      } catch (err) { note(table, err.message, true); }
      return;
    }
    if (action === 'delete') {
      try {
        await spec.api.remove(selected.id);
        spec.viewId = '';
        remember(table);
        await refreshViews(table);
        note(table, 'Deleted view ' + selected.name);
      } catch (err) { note(table, err.message, true); }
    }
  }

  function onFilter(event) {
    const input = event.target.closest && event.target.closest('[data-filter]');
    if (!input) return;
    const table = input.closest('table');
    if (!table || !table._list) return;
    table._list.settings.filters[input.dataset.filter] = input.value;
    remember(table);
    renderBody(table);
  }

  function onColumnToggle(event) {
    const input = event.target.closest && event.target.closest('[data-column]');
    if (!input) return;
    const tools = input.closest('.list-toolbar');
    const table = tools && tools.nextElementSibling;
    if (!table || !table._list) return;
    const hidden = new Set(table._list.settings.hidden);
    if (input.checked) hidden.delete(input.dataset.column);
    else hidden.add(input.dataset.column);
    if (hidden.size >= table._list.columns.length) {
      input.checked = true;
      return;
    }
    table._list.settings.hidden = Array.from(hidden);
    remember(table);
    repaint(table);
  }

  function repaint(table) {
    if (table._static && table._list === table._static) {
      const filters = table._static.settings.filters || {};
      table.querySelectorAll('[data-static-filter]').forEach(input => {
        input.value = filters[input.dataset.staticFilter] || '';
      });
      applyStatic(table);
      return;
    }
    renderHead(table);
    renderBody(table);
  }

  function onSort(event) {
    const th = event.target.closest && event.target.closest('th.sortable');
    if (!th || th.dataset.staticSort || event.target.closest('input, select, button, a')) return;
    const table = th.closest('table');
    if (!table || !table._list) return;
    const key = th.dataset.sort;
    const settings = table._list.settings;
    if (settings.sortKey === key) settings.sortDir = settings.sortDir === 'asc' ? 'desc' : 'asc';
    else { settings.sortKey = key; settings.sortDir = 'asc'; }
    remember(table);
    renderHead(table);
    renderBody(table);
  }

  function onModeClick(event) {
    const button = event.target.closest && event.target.closest('[data-mode]');
    if (!button) return;
    const tools = button.closest('.list-toolbar');
    const table = tools && tools.nextElementSibling;
    if (!table || !table._list || !table._list.columnSets) return;
    const mode = button.dataset.mode === 'lines' ? 'lines' : 'collated';
    if ((table._list.settings.mode === 'lines' ? 'lines' : 'collated') === mode) return;
    const settings = Object.assign({}, table._list.settings, { mode });
    useMode(table, mode, settings, true);
  }

  function onPick(event) {
    const select = event.target.closest && event.target.closest('.view-pick');
    if (!select) return;
    const tools = select.closest('.list-toolbar');
    const table = tools && tools.nextElementSibling;
    if (!table || !table._list) return;
    const spec = table._list;
    spec.viewId = select.value;
    if (!spec.viewId) return;
    const view = (spec.views || []).find(item => String(item.id) === String(spec.viewId));
    if (!view) return;
    const mode = spec.columnSets ? listMode(view.settings) : '';
    if (spec.columnSets) {
      useMode(table, mode, view.settings, true).then(() => {
        const name = tools.querySelector('.view-name');
        if (name) name.value = view.name;
      });
      return;
    }
    spec.settings = adaptSettings(view.settings, spec.columns);
    remember(table);
    repaint(table);
    const name = tools.querySelector('.view-name');
    if (name) name.value = view.name;
  }

  function listen() {
    if (listening || typeof document === 'undefined') return;
    listening = true;
    document.addEventListener('input', onFilter);
    document.addEventListener('change', event => {
      onColumnToggle(event);
      onPick(event);
    });
    document.addEventListener('click', event => {
      onSort(event);
      onViewClick(event);
      const filterToggle = event.target.closest && event.target.closest('[data-filters-toggle]');
      if (filterToggle) {
        const tools = filterToggle.closest('.list-toolbar');
        const table = tools && tools.nextElementSibling;
        if (table) {
          const open = table.classList.toggle('filters-open');
          filterToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
      }
    });
  }

  function mount(table, spec) {
    if (!table) return null;
    listen();
    const session = readSession(spec.module);
    const touched = !!(session && session.touched);
    const starting = spec.columnSets ? listMode(touched ? session.settings : { mode: spec.mode }) : '';
    const columns = spec.columnSets ? columnsFor(spec, starting) : spec.columns;
    const settings = adaptSettings(touched ? session.settings : { mode: starting }, columns);
    if (spec.columnSets) settings.mode = starting;
    table._static = null;
    table._list = {
      module: spec.module,
      columns,
      columnSets: spec.columnSets || null,
      rows: spec.rows || [],
      rowMode: starting,
      fetchRows: spec.fetchRows,
      onMode: spec.onMode,
      openHash: spec.openHash,
      onOpen: spec.onOpen,
      onStatus: spec.onStatus,
      api: spec.api,
      settings,
      viewId: touched ? (session.viewId || '') : '',
      views: [],
      touched,
    };
    renderToolbar(table);
    table.classList.add('list-table');
    renderHead(table);
    renderBody(table);
    if (!fitList.listening && typeof window !== 'undefined') {
      fitList.listening = true;
      window.addEventListener('resize', () => {
        document.querySelectorAll('table.list-table').forEach(fitList);
      });
    }
    const viewsReady = Array.isArray(spec.views) ? Promise.resolve(spec.views) : spec.api.list(spec.module);
    viewsReady.then(views => {
      if (!table._list || table._list.module !== spec.module) return;
      table._list.views = views || [];
if (!table._list.touched) {
          const def = (views || []).find(view => view.is_default);
          if (def) {
            table._list.viewId = String(def.id);
            const mode = table._list.columnSets ? listMode(def.settings) : '';
            if (table._list.columnSets && mode !== table._list.rowMode) useMode(table, mode, def.settings, false);
            else {
              if (table._list.columnSets) table._list.columns = columnsFor(table._list, mode);
              table._list.settings = adaptSettings(def.settings, table._list.columns);
              if (table._list.columnSets) table._list.settings.mode = mode;
              repaint(table);
            }
          }
        }
      renderToolbar(table);
      const selected = (table._list.views || []).find(view => String(view.id) === String(table._list.viewId));
      const name = table._tools && table._tools.querySelector('.view-name');
      if (name && selected && !name.value) name.value = selected.name;
    }).catch(() => {});
    return table._list;
  }

  function staticText(cell) {
    if (!cell) return '';
    const field = cell.querySelector('input, select, textarea');
    if (!field) return cell.textContent || '';
    if (field.type === 'checkbox') return field.checked ? 'yes' : 'no';
    return field.value || '';
  }

  function applyStatic(table) {
    const spec = table._static;
    const filters = spec.settings.filters;
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    rows.forEach(row => {
      const cells = Array.from(row.children);
      const ok = spec.columns.every(column => {
        const filter = String(filters[column.key] || '').trim().toLowerCase();
        if (!filter) return true;
        return staticText(cells[column.index]).toLowerCase().includes(filter);
      });
      row.hidden = !ok;
    });
    if (spec.settings.sortKey) {
      const column = spec.columns.find(item => item.key === spec.settings.sortKey);
      if (column) {
        const dir = spec.settings.sortDir === 'desc' ? -1 : 1;
        const body = table.querySelector('tbody');
        rows.slice().sort((a, b) => staticText(a.children[column.index]).localeCompare(staticText(b.children[column.index]), undefined, { numeric: true, sensitivity: 'base' }) * dir)
          .forEach(row => body.appendChild(row));
      }
    }
    const titleRow = table.querySelector('thead tr:first-child');
    const filterRow = table.querySelector('thead tr.filters');
    spec.columns.forEach(column => {
      const hide = spec.settings.hidden.includes(column.key);
      if (titleRow && titleRow.children[column.index]) titleRow.children[column.index].classList.toggle('col-hidden', hide);
      if (filterRow && filterRow.children[column.index]) filterRow.children[column.index].classList.toggle('col-hidden', hide);
      rows.forEach(row => {
        if (row.children[column.index]) row.children[column.index].classList.toggle('col-hidden', hide);
      });
    });
    labelListCells(table);
  }

  function attachStatic(table, spec) {
    if (!table) return;
    listen();
    const session = readSession(spec.module);
    const touched = !!(session && session.touched);
    const headers = Array.from(table.querySelectorAll('thead tr:first-child th')).slice(0, spec.skipLast ? -spec.skipLast : undefined);
    const columns = headers.map((th, index) => ({ key: 'c' + index, label: th.textContent.trim() || ('Column ' + (index + 1)), index }));
    table._static = {
      module: spec.module,
      columns,
      settings: touched ? normalized(session.settings) : normalized(null),
      viewId: touched ? (session.viewId || '') : '',
      views: [],
      touched,
      api: spec.api,
      onStatus: spec.onStatus,
    };
    table._list = null;
    let head = table.querySelector('thead');
    let filterRow = head.querySelector('tr.filters');
    if (!filterRow) {
      filterRow = document.createElement('tr');
      filterRow.className = 'filters';
      head.appendChild(filterRow);
    }
    const filters = table._static.settings.filters;
    filterRow.innerHTML = columns.map(column => `<th><input data-static-filter="${esc(column.key)}" value="${esc(filters[column.key] || '')}" placeholder="Contains" aria-label="${esc(column.label)}"></th>`).join('') + (spec.skipLast ? '<th></th>' : '');
    headers.forEach((th, index) => {
      th.classList.add('sortable');
      th.dataset.staticSort = columns[index].key;
      th.dataset.tableId = spec.module;
    });
    let tools = table._tools;
    if (!tools || !table.parentNode.contains(tools)) {
      tools = document.createElement('div');
      tools.className = 'list-toolbar';
      table.parentNode.insertBefore(tools, table);
      table._tools = tools;
    }
    table._list = table._static;
    table._list.rows = [];
    table._list.openHash = null;
    renderToolbar(table);
    applyStatic(table);
    spec.api.list(spec.module).then(views => {
      if (!table._static) return;
      table._static.views = views || [];
      table._list = table._static;
      if (!table._static.touched) {
        const def = (views || []).find(view => view.is_default);
        if (def) {
          table._static.settings = normalized(def.settings);
          table._static.viewId = String(def.id);
          table._list = table._static;
          repaint(table);
        }
      }
      renderToolbar(table);
    }).catch(() => {});
  }

  const originalOnFilter = onFilter;
  function onAnyFilter(event) {
    const input = event.target.closest && event.target.closest('[data-static-filter]');
    if (input) {
      const table = input.closest('table');
      if (!table || !table._static) return;
      table._static.settings.filters[input.dataset.staticFilter] = input.value;
      table._list = table._static;
      remember(table);
      applyStatic(table);
      return;
    }
    originalOnFilter(event);
  }

  function onStaticSort(event) {
    const th = event.target.closest && event.target.closest('th[data-static-sort]');
    if (!th) return;
    const table = th.closest('table');
    if (!table || !table._static) return;
    const key = th.dataset.staticSort;
    const settings = table._static.settings;
    if (settings.sortKey === key) settings.sortDir = settings.sortDir === 'asc' ? 'desc' : 'asc';
    else { settings.sortKey = key; settings.sortDir = 'asc'; }
    table._list = table._static;
    remember(table);
    applyStatic(table);
  }

  // Replace the filter listener with one that also handles static tables.
  function listenBoth() {
    if (listening || typeof document === 'undefined') return;
    listening = true;
    document.addEventListener('input', onAnyFilter);
    document.addEventListener('change', event => { onColumnToggle(event); onPick(event); });
    document.addEventListener('click', event => {
      onStaticSort(event); onSort(event); onViewClick(event); onModeClick(event);
      const filterToggle = event.target.closest && event.target.closest('[data-filters-toggle]');
      if (filterToggle) {
        const tools = filterToggle.closest('.list-toolbar');
        const next = tools && tools.nextElementSibling;
        const table = next && (next.matches('table') ? next : next.querySelector('table'));
        if (table) {
          const open = table.classList.toggle('filters-open');
          filterToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
      }
    });
  }
  // listen() was used above; point it at the combined listener.
  function listen() { listenBoth(); }

  return { esc, apply, normalized, adaptSettings, listMode, readSession, writeSession, mount, attachStatic, statusPill, columnKind, fitList, planColumnWidths };
});
