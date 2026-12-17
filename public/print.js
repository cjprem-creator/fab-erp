// One A4 landscape document for quotations, order confirmations, tax invoices and delivery dockets.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.Print = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function money(value) {
    const n = Number(value);
    const amount = Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
    return 'AUD ' + amount.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function pairs(list) {
    return (list || []).map(row => `<div class="pair"><span class="lbl">${esc(row.label)}</span><span class="val">${esc(row.value || '')}</span></div>`).join('');
  }

  function cells(row, columns) {
    return columns.map(column => {
      const raw = row[column.key];
      const text = column.money ? money(raw) : (raw == null ? '' : raw);
      const align = column.align === 'right' ? ' class="num"' : '';
      return `<td${align}>${esc(text)}</td>`;
    }).join('');
  }

  function documentHtml(model) {
    const doc = model || {};
    const columns = doc.columns || [];
    let number = 0;
    const body = (doc.rows || []).map(row => {
      if (row.heading) {
        return `<tr class="section"><td></td><td colspan="${columns.length}">${esc(row.heading)}</td></tr>`;
      }
      number += 1;
      return `<tr><td class="num">${number}</td>${cells(row, columns)}</tr>`;
    }).join('');
    const totals = (doc.totals || []).map(row => `<div class="total-row${row.bold ? ' bold' : ''}"><span>${esc(row.label)}</span><span>${esc(row.mid || '')}</span><span>${esc(row.amount || '')}</span></div>`).join('');
    const signs = doc.signatures ? `<div class="signs">
      <div><span>Received by (name)</span><div class="sign-line"></div></div>
      <div><span>Signature</span><div class="sign-line"></div></div>
      <div><span>Date</span><div class="sign-line"></div></div>
    </div>` : '';
    const thanks = doc.footerThanks ? `<div class="thanks">${esc(doc.footerThanks)}</div>` : '';
    return `<article class="aston-doc">
      <header class="doc-top">
        <h1>${esc(doc.title || '')}</h1>
        <img src="${esc(doc.logo || '/img/aston-logo.png')}" alt="Aston Precision">
      </header>
      <div class="doc-meta">
        <div>${pairs(doc.left)}</div>
        <div>${pairs(doc.right)}</div>
      </div>
      <table class="doc-lines">
        <thead><tr><th class="num">#</th>${columns.map(column => `<th${column.align === 'right' ? ' class="num"' : ''}>${esc(column.label)}</th>`).join('')}</tr></thead>
        <tbody>${body}</tbody>
      </table>
      ${totals ? `<div class="doc-totals">${totals}</div>` : ''}
      ${signs}
      <footer class="doc-foot">
        <div><div>${esc(doc.footerTerms || '')}</div>${thanks}</div>
        <div class="page-no"></div>
      </footer>
    </article>`;
  }

  return { esc, money, documentHtml };
});
