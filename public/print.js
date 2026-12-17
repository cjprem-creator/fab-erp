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
    return (list || []).map(row => {
      const vendor = row.label === 'Vendor' ? ' vendor' : '';
      return `<div class="pair${vendor}"><span class="lbl">${esc(row.label)}</span><span class="val">${esc(row.value || '')}</span></div>`;
    }).join('');
  }

  function titleBlock(doc) {
    const full = String(doc.title || '');
    const number = String(doc.docNumber || '');
    const name = number && full.endsWith(number) ? full.slice(0, full.length - number.length).trim() : full;
    return `<div class="doc-heading"><h1>${esc(name)}</h1>${number ? `<div class="doc-number">${esc(number)}</div>` : ''}</div>`;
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
        ${titleBlock(doc)}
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

  const PAGE_CSS = `
    @page { size: A4 landscape; margin: 0; }
    html, body { margin: 0; padding: 0; background: white; }
    body { font-family: Helvetica, Arial, sans-serif; color: #111; }
    .aston-doc { box-sizing: border-box; width: 297mm; background: white; padding: 10mm; font-size: 7pt; line-height: 1.25; font-family: Helvetica, Arial, sans-serif; }
    .doc-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8pt; }
    .doc-heading h1 { margin: 0; font-size: 16pt; font-weight: 700; line-height: 1.15; }
    .doc-number { font-size: 9pt; line-height: 1.25; }
    .doc-top img { max-height: 45pt; width: auto; }
    .doc-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 8pt; margin: 6pt 0 8pt; }
    .pair { display: grid; grid-template-columns: 68pt 1fr; gap: 3pt; margin: 0; font-size: 7pt; line-height: 1.25; }
    .pair .lbl { font-weight: 700; }
    .pair .val { white-space: pre-line; }
    .pair.vendor .val { font-size: 9pt; font-weight: 700; }
    .doc-lines { width: 100%; border-collapse: collapse; font-size: 7pt; line-height: 1.25; }
    .doc-lines th { background: #ececec; text-align: left; font-weight: 700; padding: 2pt 3pt; }
    .doc-lines td { padding: 2pt 3pt; border-bottom: 0.4pt solid #e4e4e4; vertical-align: top; }
    .doc-lines .num, .doc-lines th.num { text-align: right; white-space: nowrap; }
    .doc-lines tr.section td { font-weight: 700; background: #f7f7f7; }
    .doc-totals { margin-left: auto; width: 240pt; margin-top: 4pt; break-inside: avoid; page-break-inside: avoid; }
    .total-row { display: grid; grid-template-columns: 1fr auto auto; gap: 8pt; padding: 2pt 3pt; font-size: 8pt; line-height: 1.25; }
    .total-row:nth-child(odd) { background: #f3f3f3; }
    .total-row.bold { font-weight: 700; }
    .signs { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10pt; margin-top: 8pt; font-size: 7pt; break-inside: avoid; page-break-inside: avoid; }
    .sign-line { border-bottom: 0.6pt solid #222; height: 14pt; margin-top: 3pt; }
    .doc-foot { display: flex; justify-content: space-between; gap: 8pt; margin-top: 8pt; font-size: 7pt; line-height: 1.25; break-inside: avoid; page-break-inside: avoid; }
    .doc-foot .thanks { font-weight: 700; }
    .page-no::after { content: counter(page) " of " counter(pages); }
  `;

  function pageHtml(model) {
    const number = (model && model.docNumber) || '';
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(number || 'Document')}</title><style>${PAGE_CSS}</style></head><body>${documentHtml(model)}</body></html>`;
  }

  function fileName(number) {
    const clean = String(number || 'document').replace(/[\\/:*?"<>|]+/g, '').trim();
    return (clean || 'document') + '.pdf';
  }

  function firstName(value) {
    return String(value || '').trim().split(/\s+/)[0] || '';
  }

  function recipient(kind, party) {
    const row = party || {};
    if (kind === 'invoice') return { email: row.accounts_email || row.email || '', name: row.accounts_name || row.contact || '' };
    if (kind === 'docket') return { email: row.purchasing_email || row.email || '', name: row.purchasing_name || row.contact || '' };
    if (kind === 'po') return { email: row.sales_email || row.email || '', name: row.sales_name || row.contact || '' };
    return { email: row.email || '', name: row.contact || '' };
  }

  const MAIL_LABELS = {
    quote: 'Quotation',
    order: 'Order confirmation',
    invoice: 'Tax Invoice',
    docket: 'Delivery docket',
    po: 'Purchase order',
  };

  function emailDraft(options) {
    const opts = options || {};
    const label = MAIL_LABELS[opts.kind] || 'Document';
    const number = opts.number || '';
    let subject;
    let body;
    if (opts.kind === 'invoice') {
      subject = 'Invoice ' + number + ' from Aston Precision PTY LTD';
      const po = String(opts.customerPo || '').trim();
      const named = po ? 'Invoice ' + number + ' (' + po + ')' : 'Invoice ' + number;
      body = 'Aston Precision PTY LTD has sent you ' + named + '.\nWe genuinely thank you for your support!';
    } else {
      subject = label + ' ' + number + ' - Aston Precision';
      const who = firstName(opts.contactName);
      const lines = [who ? 'Hello ' + who + ',' : 'Hello,', '', 'Please find ' + label.toLowerCase() + ' ' + number + ' attached.'];
      if (opts.total) lines.push('The total including GST is ' + opts.total + '.');
      lines.push('The PDF is attached.');
      body = lines.join('\n');
    }
    const params = new URLSearchParams();
    params.set('view', 'cm');
    params.set('fs', '1');
    if (opts.to) params.set('to', opts.to);
    params.set('su', subject);
    params.set('body', body);
    return { to: opts.to || '', subject, body, url: 'https://mail.google.com/mail/?' + params.toString() };
  }

  return { esc, money, documentHtml, pageHtml, PAGE_CSS, fileName, recipient, emailDraft };
});
