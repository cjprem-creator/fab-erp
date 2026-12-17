const records = require('./records');

const DEFAULT_TERMS = [
  'EXW - Ex Works Hallam (customer collect)',
  'Delivered - freight included',
  'Delivered - freight extra',
  'Courier - freight extra',
  'FIS - Free into store',
];

function listDeliveryTerms(data) {
  return (data.delivery_terms || []).slice().sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
}

function replaceDeliveryTerms(data, items) {
  const incoming = Array.isArray(items) ? items : [];
  const seen = new Set();
  const rows = [];
  incoming.forEach(item => {
    const label = String(item && item.label != null ? item.label : '').trim();
    if (!label) throw records.httpError(400, 'A delivery term needs a name');
    if (seen.has(label)) throw records.httpError(400, 'Delivery terms must be unique');
    seen.add(label);
    rows.push({ id: item && item.id ? Number(item.id) : null, label });
  });
  const existing = new Set((data.delivery_terms || []).map(row => row.id));
  const used = new Set();
  let next = records.nextId(data.delivery_terms || []);
  data.delivery_terms = rows.map((row, index) => {
    let id = row.id && existing.has(row.id) && !used.has(row.id) ? row.id : null;
    if (!id) id = next++;
    used.add(id);
    return { id, label: row.label, sort_order: index + 1 };
  });
  return listDeliveryTerms(data);
}

module.exports = { DEFAULT_TERMS, listDeliveryTerms, replaceDeliveryTerms };
