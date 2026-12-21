const QUOTES = require('./quotes');

function melbourneDate(now) {
  const date = now instanceof Date ? now : new Date(now || Date.now());
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Melbourne',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function dayNumber(dateString) {
  const [year, month, day] = String(dateString || '').split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function quoteForDate(dateString, quotes) {
  const list = quotes || QUOTES;
  const index = ((dayNumber(dateString) % list.length) + list.length) % list.length;
  const row = list[index];
  return { text: row.text, author: row.author, date: dateString };
}

function addDays(dateString, days) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function endOfWeek(dateString) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const untilSunday = weekday === 0 ? 0 : 7 - weekday;
  return addDays(dateString, untilSunday);
}

function isOpen(row) {
  return row && row.status !== 'finished' && row.status !== 'cancelled';
}

function dueDay(row) {
  return String((row && row.due_date) || '').slice(0, 10);
}

function inBucket(row, bucket, today) {
  if (!isOpen(row)) return false;
  const due = dueDay(row);
  if (bucket === 'overdue') return !!due && due < today;
  if (bucket === 'due_today') return due === today;
  if (bucket === 'due_week') return !!due && due > today && due <= endOfWeek(today);
  if (bucket === 'in_progress') return row.status === 'in_progress';
  if (bucket === 'not_started') return row.status === 'not_started';
  return false;
}

function snapshot(works, today) {
  const open = (works || []).filter(isOpen);
  const counts = { overdue: 0, due_today: 0, due_week: 0, in_progress: 0, not_started: 0 };
  open.forEach(row => {
    Object.keys(counts).forEach(bucket => {
      if (inBucket(row, bucket, today)) counts[bucket] += 1;
    });
  });
  const rows = open.slice().sort((a, b) => {
    const left = dueDay(a) || '9999-99-99';
    const right = dueDay(b) || '9999-99-99';
    if (left !== right) return left < right ? -1 : 1;
    return String(a.number || '').localeCompare(String(b.number || ''));
  }).map(row => ({
    id: row.id,
    number: row.number || '',
    part_id: row.part_id || null,
    order_id: row.order_id || null,
    part_number: row.part_number || '',
    part_name: row.part_name || '',
    quantity: row.quantity,
    finished_qty: row.finished_qty || 0,
    customer_id: row.customer_id || null,
    customer_number: row.customer_number || '',
    customer_name: row.customer_name || '',
    order_number: row.order_number || '',
    status: row.status || '',
    due_date: dueDay(row),
    overdue: !!(dueDay(row) && dueDay(row) < today),
  }));
  return { today, week_end: endOfWeek(today), counts, works: rows };
}

module.exports = {
  QUOTES,
  melbourneDate,
  quoteForDate,
  endOfWeek,
  inBucket,
  snapshot,
};
