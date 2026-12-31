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

  const KEEP_LABELS = { Date: true, Customer: true, Order: true };

  function shownPairs(list) {
    return (list || []).filter(row => KEEP_LABELS[row.label] || String(row.value || '').trim());
  }

  function pairs(list) {
    return shownPairs(list).map(row => {
      const vendor = row.label === 'Vendor' ? ' vendor' : '';
      return `<div class="pair${vendor}"><span class="lbl">${esc(row.label)}</span><span class="val">${esc(row.value || '')}</span></div>`;
    }).join('');
  }

  function cells(row, columns) {
    return columns.map(column => {
      const raw = row[column.key];
      const text = column.money ? money(raw) : (raw == null ? '' : raw);
      const align = column.align === 'right' ? ' class="num"' : '';
      const notes = column.key === 'description' && row.notes ? `<div class="line-notes">${esc(row.notes)}</div>` : '';
      return `<td${align}>${esc(text)}${notes}</td>`;
    }).join('');
  }

  function colgroup(columns) {
    return '<colgroup>' + columns.map(column => {
      if (column.key === 'description') return '<col class="col-desc">';
      if (column.align === 'right' || column.money) return '<col class="col-num">';
      return '<col class="col-text">';
    }).join('') + '</colgroup>';
  }

  function theadHtml(columns) {
    return '<thead><tr>' + columns.map(column => `<th${column.align === 'right' ? ' class="num"' : ''}>${esc(column.label)}</th>`).join('') + '</tr></thead>';
  }

  function rowHtml(row, columns, zebra) {
    if (row.heading) return `<tr class="section"><td colspan="${columns.length}">${esc(row.heading)}</td></tr>`;
    return `<tr class="${zebra ? 'zebra' : 'plain'}">${cells(row, columns)}</tr>`;
  }

  function bodyHtml(rows, columns, start, end) {
    let dataIndex = 0;
    for (let i = 0; i < start; i++) if (!(rows[i] && rows[i].heading)) dataIndex += 1;
    let html = '';
    for (let i = start; i < end; i++) {
      const row = rows[i];
      const zebra = !(row && row.heading) && dataIndex % 2 === 1;
      if (!(row && row.heading)) dataIndex += 1;
      html += rowHtml(row, columns, zebra);
    }
    return html;
  }

  function totalsHtml(totals, columns) {
    const span = Math.max(1, columns.length - 2);
    return (totals || []).map(row => `<tr class="${row.bold ? 'grand' : 'tot'}"><td colspan="${span}">${esc(row.label)}</td><td class="num">${esc(row.mid || '')}</td><td class="num">${esc(row.amount || '')}</td></tr>`).join('');
  }

  function headHtml(doc) {
    return `<div class="doc-head-block">
      <div class="doc-top"><h1>${esc(doc.title || '')}</h1><img src="${esc(doc.logo || '/img/aston-logo.png')}" alt="${esc(doc.logoAlt || 'Aston Precision')}"></div>
      <div class="doc-meta"><div class="meta-col">${pairs(doc.left)}</div><div class="meta-col">${pairs(doc.right)}</div></div>
    </div>`;
  }

  function signsHtml(doc) {
    if (!doc || !doc.signatures) return '';
    const signed = doc.signed;
    if (signed && signed.image) {
      return `<div class="signs signed"><div><span>Received by (name)</span><div class="sign-slot"><div class="sign-text">${esc(signed.name || '')}</div></div></div><div><span>Signature</span><div class="sign-slot"><img class="sign-image" src="${esc(signed.image)}" alt="Signature"></div></div><div><span>Date</span><div class="sign-slot"><div class="sign-text">${esc(signed.date || '')}</div></div></div></div>`;
    }
    return `<div class="signs"><div><span>Received by (name)</span><div class="sign-line"></div></div><div><span>Signature</span><div class="sign-line"></div></div><div><span>Date</span><div class="sign-line"></div></div></div>`;
  }

  function photosHtml(doc) {
    const url = String((doc && doc.photosUrl) || '').trim();
    if (!/^https:\/\/drive\.google\.com\//.test(url)) return '';
    return `<div class="photos-link"><a href="${esc(url)}">Photos</a></div>`;
  }

  function tailHtml(doc, columns) {
    const signs = signsHtml(doc);
    const photos = photosHtml(doc);
    const thanks = doc.footerThanks ? `<div class="thanks">${esc(doc.footerThanks)}</div>` : '';
    const totals = (doc.totals || []).length ? `<table class="doc-lines totals">${colgroup(columns)}<tbody>${totalsHtml(doc.totals, columns)}</tbody></table>` : '';
    return `<div class="doc-tail">${totals}${signs}${photos}<footer class="doc-foot"><div>${esc(doc.footerTerms || '')}</div>${thanks}</footer></div>`;
  }

  function planSlices(rowHeights, firstRoom, nextRoom, tailHeight) {
    const slices = [];
    let index = 0;
    let room = firstRoom;
    const heights = rowHeights || [];
    if (!heights.length) return [{ start: 0, end: 0, tail: true }];
    while (index < heights.length) {
      const start = index;
      let used = 0;
      while (index < heights.length && used + heights[index] <= room + 0.5) {
        used += heights[index];
        index += 1;
      }
      if (index === start) index += 1;
      const finished = index >= heights.length;
      if (finished && used + tailHeight <= room + 0.5) slices.push({ start, end: index, tail: true });
      else if (finished) {
        slices.push({ start, end: index, tail: false });
        slices.push({ start: index, end: index, tail: true });
      } else slices.push({ start, end: index, tail: false });
      room = nextRoom;
    }
    return slices;
  }

  function pagesHtml(model, slices) {
    const doc = model || {};
    const columns = doc.columns || [];
    const rows = doc.rows || [];
    const parts = slices && slices.length ? slices : [{ start: 0, end: rows.length, tail: true }];
    return parts.map((slice, pageIndex) => {
      const table = `<table class="doc-lines${pageIndex === 0 ? ' after-head' : ''}">${colgroup(columns)}${theadHtml(columns)}<tbody>${bodyHtml(rows, columns, slice.start, slice.end)}${slice.tail ? totalsHtml(doc.totals, columns) : ''}</tbody></table>`;
      const signs = slice.tail ? signsHtml(doc) : '';
      const photos = slice.tail ? photosHtml(doc) : '';
      const thanks = doc.footerThanks ? `<div class="thanks">${esc(doc.footerThanks)}</div>` : '';
      const foot = slice.tail ? `<footer class="doc-foot"><div>${esc(doc.footerTerms || '')}</div>${thanks}</footer>` : '';
      return `<section class="sheet-page">${pageIndex === 0 ? headHtml(doc) : ''}${table}${signs}${photos}${foot}<div class="gen">Generated by <b>FABER-<span>X</span></b></div><div class="page-num">${pageIndex + 1} / ${parts.length}</div></section>`;
    }).join('');
  }

  function measureHtml(model) {
    const doc = model || {};
    const columns = doc.columns || [];
    const rows = doc.rows || [];
    return `<div class="mm-probe"></div>${headHtml(doc)}<table class="doc-lines after-head">${colgroup(columns)}${theadHtml(columns)}<tbody>${rows.map((row, index) => rowHtml(row, columns, false).replace('<tr', `<tr data-row="${index}"`)).join('')}</tbody></table>${tailHtml(doc, columns)}`;
  }

  function documentHtml(model) {
    const rows = (model && model.rows) || [];
    return pagesHtml(model, [{ start: 0, end: rows.length, tail: true }]);
  }

  const PAGE_CSS = `
    @page { size: A4 landscape; margin: 0; }
    html, body { margin: 0; padding: 0; background: white; }
    body, .sheet-page { font-family: Helvetica, Arial, sans-serif; color: #111; }
    .sheet-page { box-sizing: border-box; width: 297mm; height: 210mm; padding: 10mm; position: relative; background: white; overflow: hidden; font-size: 7pt; line-height: 1.25; break-after: page; page-break-after: always; }
    .sheet-page:last-child { break-after: auto; page-break-after: auto; }
    .doc-top { display: flex; justify-content: space-between; align-items: flex-start; }
    .doc-top h1 { margin: 0; font-size: 18pt; font-weight: 400; line-height: 1; }
    .doc-top img { height: 40pt; width: auto; display: block; }
    .doc-meta { display: grid; grid-template-columns: 1fr 1fr; column-gap: 8mm; margin-top: 12mm; align-items: start; }
    .pair { display: grid; grid-template-columns: 30mm 1fr; column-gap: 2mm; margin: 0 0 5pt; font-size: 7pt; line-height: 1.25; align-items: start; }
    .pair .lbl { font-weight: 700; }
    .pair .val { white-space: pre-line; }
    .pair.vendor .val { font-size: 9pt; font-weight: 700; }
    .doc-lines { width: 100%; border-collapse: collapse; font-size: 7pt; line-height: 1.25; }
    .doc-lines.after-head { margin-top: 8mm; }
    .doc-lines col.col-desc { width: auto; }
    .line-notes { display: block; margin-top: 2pt; white-space: pre-wrap; }
    .doc-lines col.col-num { width: 28mm; }
    .doc-lines col.col-text { width: 32mm; }
    .doc-lines th { background: #ececec; text-align: left; font-weight: 700; font-size: 7pt; padding: 3pt; border-bottom: 1px solid #222; }
    .doc-lines td { padding: 3pt; vertical-align: top; }
    .doc-lines tbody tr.zebra td { background: #f3f3f3; }
    .doc-lines .num, .doc-lines th.num { text-align: right; white-space: nowrap; }
    .doc-lines tr.section td { font-weight: 700; background: #f7f7f7; }
    .doc-lines tr.tot td { font-size: 7pt; }
    .doc-lines tr.grand td { font-size: 8pt; font-weight: 700; background: #ececec; }
    .doc-lines.totals { margin-top: 0; }
    tr, .doc-foot, .signs { break-inside: avoid; page-break-inside: avoid; }
    thead { display: table-header-group; }
    .signs { display: grid; grid-template-columns: 1fr 1.4fr 1fr; gap: 10pt; margin-top: 8pt; font-size: 7pt; }
    .signs > div { min-width: 0; }
    .signs span { display: block; }
    .sign-line { border-bottom: 0.6pt solid #222; height: 14pt; margin-top: 3pt; }
    .sign-value { border-bottom: 0.6pt solid #222; min-height: 14pt; margin-top: 3pt; }
    .signs.signed { align-items: end; }
    .sign-slot { border-bottom: 0.8pt solid #222; min-height: 42pt; display: flex; align-items: flex-end; margin-top: 3pt; }
    .sign-text { padding-bottom: 2pt; }
    .sign-image { display: block; height: 38pt; width: auto; max-width: 100%; object-fit: contain; object-position: left bottom; }
    .photos-link { margin-top: 8pt; font-size: 8pt; }
    .photos-link a { color: #0F6E6E; }
    .doc-foot { margin-top: 8pt; font-size: 7pt; line-height: 1.25; }
    .doc-foot .thanks { font-weight: 700; }
    .page-num { position: absolute; left: 0; right: 0; bottom: 3mm; text-align: center; font-size: 7pt; }
    .mm-probe { height: 10mm; width: 10mm; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body, .sheet-page { color: #14302F; }
    .sheet-page::before { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 5mm; background: #0E3438; border-bottom: 2.2mm solid #FFCD00; }
    .sheet-page { padding-top: 14mm; }
    .doc-top { align-items: center; }
    .doc-top h1 { color: #0E3438; font-weight: 700; border-left: 2.5mm solid #FFCD00; padding: 2mm 0 2mm 3.5mm; }
    .doc-meta { margin-top: 7mm; }
    .meta-col { background: #EEF6F4; border-left: 1.8mm solid #FFCD00; border-radius: 2mm; padding: 4mm 4mm 2mm; }
    .pair .lbl { color: #0F6E6E; }
    .pair.vendor .val { color: #0E3438; }
    .doc-lines.after-head { margin-top: 7mm; }
    .doc-lines th { background: #0E3438; color: #fff; border-bottom: 1.3mm solid #FFCD00; padding: 5pt 4pt; }
    .doc-lines td { padding: 4pt; }
    .doc-lines tbody tr.zebra td { background: #EEF6F4; }
    .doc-lines tr.section td { background: #CFE5E0; color: #0E3438; }
    .line-notes { color: #4F6B6A; }
    .doc-lines tr.tot td { border-bottom: 0.5pt solid #CFE5E0; }
    .doc-lines tr.grand td { background: #0E3438; color: #fff; font-size: 10pt; padding: 7pt 5pt; }
    .doc-foot { border-top: 1mm solid #FFCD00; padding-top: 6pt; margin-top: 10pt; }
    .doc-foot .thanks { color: #0F6E6E; margin-top: 2pt; }
    .page-num { color: #4F6B6A; bottom: 4mm; }
    .gen { position: absolute; right: 10mm; bottom: 4mm; font-size: 7pt; color: #4F6B6A; }
    .gen b { color: #0E3438; letter-spacing: .04em; }
    .gen b span { background: #FFCD00; padding: 0 1.5pt; border-radius: 1.5pt; }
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

  const PO_DELIVERY_NOTE = [
    'Note the due date, and if you cannot deliver on the specified date, please contact us asap.',
    '',
    'All deliveries to-',
    'Tubes and Sections - Factory 5.',
    'Plates and Sheets - Factory 2.',
    'Load on passenger side and reverse into the driveway.',
    'Please note we take deliveries, between 6:30AM and 2:30 PM Monday to Thursday and until 12:00 PM on Fridays.',
    '',
    'We genuinely thank you for your continued support!',
  ].join('\n');

  function companyLegalName(company) {
    return String((company && company.name) || 'Aston Precision PTY LTD').trim() || 'Aston Precision PTY LTD';
  }

  function companyTradingName(company) {
    return String((company && (company.trading_name || company.name)) || 'Aston Precision').trim() || 'Aston Precision';
  }

  function emailDraft(options) {
    const opts = options || {};
    const company = opts.company || {};
    const legal = companyLegalName(company);
    const trading = companyTradingName(company);
    const label = MAIL_LABELS[opts.kind] || 'Document';
    const number = opts.number || '';
    let subject;
    let body;
    if (opts.kind === 'invoice') {
      subject = 'Invoice ' + number + ' from ' + legal;
      const po = String(opts.customerPo || '').trim();
      const named = po ? 'Invoice ' + number + ' (' + po + ')' : 'Invoice ' + number;
      body = legal + ' has sent you ' + named + '.\nWe genuinely thank you for your support!';
    } else {
      subject = label + ' ' + number + ' - ' + trading;
      const who = firstName(opts.contactName);
      const lines = [who ? 'Hello ' + who + ',' : 'Hello,', '', 'Please find ' + label.toLowerCase() + ' ' + number + ' attached.'];
      if (opts.total) lines.push('The total including GST is ' + opts.total + '.');
      lines.push('The PDF is attached.');
      body = lines.join('\n');
      if (opts.kind === 'po') body += '\n\n' + String(company.po_delivery_note || PO_DELIVERY_NOTE);
    }
    const params = new URLSearchParams();
    params.set('view', 'cm');
    params.set('fs', '1');
    if (opts.to) params.set('to', opts.to);
    if (opts.cc) params.set('cc', opts.cc);
    params.set('su', subject);
    params.set('body', body);
    return { to: opts.to || '', cc: opts.cc || '', subject, body, url: 'https://mail.google.com/mail/?' + params.toString() };
  }

  function docketCc(role, company) {
    if (role !== 'workshop') return '';
    return String((company && company.email) || '').trim();
  }

  return { esc, money, documentHtml, measureHtml, pagesHtml, planSlices, pageHtml, PAGE_CSS, fileName, recipient, emailDraft, docketCc };
});
