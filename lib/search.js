function text(value) {
  return String(value == null ? '' : value).toLowerCase();
}

function matchesQuery(query, values) {
  const needle = text(query).trim();
  if (!needle) return true;
  return (values || []).some(value => text(value).includes(needle));
}

// q filters to that field's own records. A query is capped so a large table is not sent whole.
// With no q and no limit, the full list is returned for the existing tables.
function applySearch(req, rows, pick) {
  const query = req.query || {};
  const q = query.q == null ? '' : String(query.q);
  const hasQuery = q.trim() !== '';
  const hasLimit = query.limit != null && query.limit !== '';
  let list = rows || [];
  if (hasQuery) list = list.filter(row => matchesQuery(q, pick(row)));
  if (hasLimit || hasQuery) {
    const requested = hasLimit ? parseInt(query.limit, 10) : 20;
    const limit = Math.min(Math.max(Number.isFinite(requested) ? requested : 20, 1), 50);
    list = list.slice(0, limit);
  }
  return list;
}

module.exports = { matchesQuery, applySearch };
