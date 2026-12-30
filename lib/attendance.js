const bcrypt = require('bcryptjs');
const { httpError, nextId } = require('./records');

const ZONE = 'Australia/Melbourne';
const PIN_WINDOW_MS = 15 * 60 * 1000;
const PIN_MAX_FAILURES = 5;
const pinFailures = new Map();

function melbourneParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(date instanceof Date ? date : new Date(date));
  const map = {};
  parts.forEach(part => { map[part.type] = part.value; });
  const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[map.weekday] || 1;
  return {
    date: map.year + '-' + map.month + '-' + map.day,
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    weekday,
  };
}

function melbourneDate(date) {
  return melbourneParts(date || new Date()).date;
}

function addDays(dateString, days) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function melbourneInstant(dateString, hhmm) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const [hour, minute] = String(hhmm || '00:00').split(':').map(Number);
  let utc = Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0);
  for (let i = 0; i < 4; i += 1) {
    const clock = melbourneParts(new Date(utc));
    const seen = Date.UTC(
      Number(clock.date.slice(0, 4)),
      Number(clock.date.slice(5, 7)) - 1,
      Number(clock.date.slice(8, 10)),
      clock.hour,
      clock.minute,
      clock.second
    );
    const wanted = Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0);
    utc += wanted - seen;
  }
  return new Date(utc);
}

function validTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));
}

const LEAVE_CODES = {
  AL: 'Annual leave',
  PL: 'Personal leave',
  LIL: 'Leave in lieu',
  LOP: 'Leave without pay',
};

function defaultHours() {
  return [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
    id: weekday,
    weekday,
    is_work_day: weekday <= 5,
    start_time: '06:30',
    end_time: weekday === 5 ? '12:06' : '15:06',
    unpaid_break_min: weekday >= 1 && weekday <= 4 ? 30 : 0,
  }));
}

function minutesOf(hhmm) {
  const [hour, minute] = String(hhmm || '00:00').split(':').map(Number);
  return (hour || 0) * 60 + (minute || 0);
}

function normalHoursOf(day) {
  if (!day || !day.is_work_day) return 0;
  const span = minutesOf(day.end_time) - minutesOf(day.start_time) - (Number(day.unpaid_break_min) || 0);
  return Math.max(0, Math.round((span / 60) * 100) / 100);
}

function weekdayOf(dateString) {
  return melbourneParts(melbourneInstant(dateString, '12:00')).weekday;
}

function ensureAttendance(data) {
  if (!Array.isArray(data.employees)) data.employees = [];
  if (!Array.isArray(data.working_hours) || !data.working_hours.length) data.working_hours = defaultHours();
  data.working_hours.forEach(row => {
    if (row.unpaid_break_min == null || row.unpaid_break_min === '') row.unpaid_break_min = 0;
    else row.unpaid_break_min = Math.max(0, Math.round(Number(row.unpaid_break_min) || 0));
  });
  if (!data.attendance_settings || typeof data.attendance_settings !== 'object') data.attendance_settings = { job_cutoff: '18:00' };
  if (!validTime(data.attendance_settings.job_cutoff)) data.attendance_settings.job_cutoff = '18:00';
  if (!Array.isArray(data.attendance_entries)) data.attendance_entries = [];
  if (!Array.isArray(data.job_timers)) data.job_timers = [];
  if (!Array.isArray(data.attendance_audit)) data.attendance_audit = [];
  if (!Array.isArray(data.leave_entries)) data.leave_entries = [];
  if (!Array.isArray(data.public_holidays)) data.public_holidays = [];
}

function hoursPayload(data) {
  ensureAttendance(data);
  const days = data.working_hours.slice().sort((a, b) => a.weekday - b.weekday).map(day => Object.assign({}, day, {
    unpaid_break_min: Number(day.unpaid_break_min) || 0,
    normal_hours: normalHoursOf(day),
  }));
  const weekly = Math.round(days.reduce((sum, day) => sum + day.normal_hours, 0) * 100) / 100;
  return { days, job_cutoff: data.attendance_settings.job_cutoff || '18:00', weekly_normal_hours: weekly, leave_codes: LEAVE_CODES };
}

function hoursFor(data, weekday) {
  ensureAttendance(data);
  return data.working_hours.find(row => Number(row.weekday) === Number(weekday)) || defaultHours()[weekday - 1];
}

function endInstantFor(data, when) {
  const clock = melbourneParts(when);
  const hours = hoursFor(data, clock.weekday);
  if (!hours || !hours.is_work_day) return null;
  return melbourneInstant(clock.date, hours.end_time);
}

function nextCutoff(data, startedAt) {
  ensureAttendance(data);
  const cutoff = data.attendance_settings.job_cutoff || '18:00';
  const day = melbourneDate(startedAt);
  let instant = melbourneInstant(day, cutoff);
  if (instant.getTime() <= new Date(startedAt).getTime()) instant = melbourneInstant(addDays(day, 1), cutoff);
  return instant;
}

function audit(data, entity, entityId, action, detail, actor) {
  ensureAttendance(data);
  data.attendance_audit.push({
    id: nextId(data.attendance_audit),
    entity,
    entity_id: entityId || null,
    action,
    detail: detail || '',
    actor: actor || '',
    created_at: new Date().toISOString(),
  });
}

function openWork(data, employeeId) {
  return (data.attendance_entries || []).find(row => row.employee_id === employeeId && row.kind === 'work' && !row.ended_at) || null;
}

function openBreak(data, employeeId) {
  return (data.attendance_entries || []).find(row => row.employee_id === employeeId && row.kind === 'break' && !row.ended_at) || null;
}

function runningJob(data, employeeId) {
  return (data.job_timers || []).find(row => row.employee_id === employeeId && !row.ended_at) || null;
}

function applyRules(data, now) {
  ensureAttendance(data);
  const at = now instanceof Date ? now : new Date(now || Date.now());
  let changed = false;
  (data.attendance_entries || []).forEach(entry => {
    if (entry.kind !== 'work' || entry.ended_at) return;
    const end = endInstantFor(data, entry.started_at);
    if (!end || at.getTime() < end.getTime()) return;
    const open = openBreak(data, entry.employee_id);
    if (open && new Date(open.started_at).getTime() < end.getTime()) {
      open.ended_at = end.toISOString();
      changed = true;
    }
    entry.ended_at = end.toISOString();
    entry.auto_clock_out = true;
    changed = true;
  });
  (data.job_timers || []).forEach(job => {
    if (job.ended_at) return;
    const stopAt = nextCutoff(data, job.started_at);
    if (at.getTime() < stopAt.getTime()) return;
    job.ended_at = stopAt.toISOString();
    job.cutoff_stopped = true;
    job.needs_fix = true;
    changed = true;
  });
  return changed;
}

function rulesDue(data, now) {
  const copy = JSON.parse(JSON.stringify({
    employees: data.employees || [],
    working_hours: data.working_hours || [],
    attendance_settings: data.attendance_settings || { job_cutoff: '18:00' },
    attendance_entries: data.attendance_entries || [],
    job_timers: data.job_timers || [],
    attendance_audit: [],
  }));
  return applyRules(copy, now);
}

function overlapMs(startA, endA, startB, endB) {
  const start = Math.max(startA, startB);
  const end = Math.min(endA, endB);
  return Math.max(0, end - start);
}

function msBetween(start, end) {
  return Math.max(0, new Date(end).getTime() - new Date(start).getTime());
}

function hoursOf(ms) {
  return Math.round((ms / 3600000) * 100) / 100;
}

function employeeBreaks(data, employeeId) {
  return (data.attendance_entries || []).filter(row => row.employee_id === employeeId && row.kind === 'break');
}

function jobMs(data, job, now) {
  const start = new Date(job.started_at).getTime();
  const end = new Date(job.ended_at || now || Date.now()).getTime();
  let ms = Math.max(0, end - start);
  employeeBreaks(data, job.employee_id).forEach(pause => {
    const breakEnd = pause.ended_at ? new Date(pause.ended_at).getTime() : end;
    ms -= overlapMs(start, end, new Date(pause.started_at).getTime(), breakEnd);
  });
  return Math.max(0, ms);
}

function shiftStartFor(data, when) {
  const clock = melbourneParts(when);
  const hours = hoursFor(data, clock.weekday);
  if (!hours || !hours.is_work_day || !validTime(hours.start_time)) return null;
  return melbourneInstant(clock.date, hours.start_time);
}

function attendanceMs(data, entry, now) {
  let start = new Date(entry.started_at).getTime();
  const floor = shiftStartFor(data, entry.started_at);
  if (floor) start = Math.max(start, floor.getTime());
  let end = new Date(entry.ended_at || now || Date.now()).getTime();
  const cap = endInstantFor(data, entry.started_at);
  if (cap) end = Math.min(end, cap.getTime());
  let ms = Math.max(0, end - start);
  employeeBreaks(data, entry.employee_id).forEach(pause => {
    const breakEnd = pause.ended_at ? new Date(pause.ended_at).getTime() : end;
    ms -= overlapMs(start, end, new Date(pause.started_at).getTime(), Math.min(breakEnd, end));
  });
  return Math.max(0, ms);
}

function breakMs(entry, now) {
  return msBetween(entry.started_at, entry.ended_at || now || new Date());
}

function publicEmployee(row) {
  return { id: row.id, name: row.name || '', active: row.active !== false };
}

function hashPin(pin) {
  const value = String(pin || '');
  if (!/^\d{4}$/.test(value)) throw httpError(400, 'PIN must be 4 digits');
  return bcrypt.hashSync(value, 10);
}

function checkPin(employee, pin) {
  return !!(employee && employee.pin_hash && bcrypt.compareSync(String(pin || ''), employee.pin_hash));
}

function pinKey(employeeId, ip) {
  return String(employeeId) + '|' + String(ip || '');
}

function pinBlocked(employeeId, ip) {
  const row = pinFailures.get(pinKey(employeeId, ip));
  if (!row) return false;
  if (Date.now() - row.started > PIN_WINDOW_MS) {
    pinFailures.delete(pinKey(employeeId, ip));
    return false;
  }
  return row.count >= PIN_MAX_FAILURES;
}

function notePinFailure(employeeId, ip) {
  const key = pinKey(employeeId, ip);
  const row = pinFailures.get(key);
  if (!row || Date.now() - row.started > PIN_WINDOW_MS) pinFailures.set(key, { count: 1, started: Date.now() });
  else row.count += 1;
}

function clearPinFailures(employeeId, ip) {
  pinFailures.delete(pinKey(employeeId, ip));
}

function resetPinFailures() {
  pinFailures.clear();
}

function requireEmployee(data, id) {
  const employee = (data.employees || []).find(row => row.id === Number(id));
  if (!employee || employee.active === false) throw httpError(404, 'Employee not found');
  return employee;
}

function clockIn(data, employeeId, now) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  if (openWork(data, employee.id)) throw httpError(400, 'Already clocked in');
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const clock = melbourneParts(at);
  const hours = hoursFor(data, clock.weekday);
  if (!hours.is_work_day) throw httpError(400, 'Today is not a work day');
  const end = melbourneInstant(clock.date, hours.end_time);
  if (at.getTime() >= end.getTime()) throw httpError(400, 'The working day has ended');
  const entry = {
    id: nextId(data.attendance_entries),
    employee_id: employee.id,
    kind: 'work',
    started_at: at.toISOString(),
    ended_at: null,
    auto_clock_out: false,
    notes: '',
    created_at: at.toISOString(),
    updated_at: null,
    updated_by: '',
  };
  data.attendance_entries.push(entry);
  return entry;
}

function clockOut(data, employeeId, now, auto) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  const work = openWork(data, employee.id);
  if (!work) throw httpError(400, 'Not clocked in');
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const pause = openBreak(data, employee.id);
  if (pause) pause.ended_at = at.toISOString();
  const end = endInstantFor(data, work.started_at);
  let ended = at;
  if (end && at.getTime() > end.getTime()) ended = end;
  work.ended_at = ended.toISOString();
  work.auto_clock_out = !!auto;
  const job = runningJob(data, employee.id);
  if (job && !auto) job.ended_at = at.toISOString();
  return work;
}

function startBreak(data, employeeId, now) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  if (!openWork(data, employee.id)) throw httpError(400, 'Clock in before starting a break');
  if (openBreak(data, employee.id)) throw httpError(400, 'Already on break');
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const entry = {
    id: nextId(data.attendance_entries),
    employee_id: employee.id,
    kind: 'break',
    started_at: at.toISOString(),
    ended_at: null,
    auto_clock_out: false,
    notes: '',
    created_at: at.toISOString(),
    updated_at: null,
    updated_by: '',
  };
  data.attendance_entries.push(entry);
  return entry;
}

function endBreak(data, employeeId, now) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  const pause = openBreak(data, employee.id);
  if (!pause) throw httpError(400, 'Not on break');
  const at = now instanceof Date ? now : new Date(now || Date.now());
  pause.ended_at = at.toISOString();
  return pause;
}

function releasedWorks(data) {
  return (data.works_orders || []).filter(row => row.status !== 'finished' && row.status !== 'cancelled');
}

function startJob(data, employeeId, worksOrderId, operationId, now) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  if (!openWork(data, employee.id)) throw httpError(400, 'Clock in before starting a job');
  if (openBreak(data, employee.id)) throw httpError(400, 'Clock back on before starting a job');
  const works = releasedWorks(data).find(row => row.id === Number(worksOrderId));
  if (!works) throw httpError(400, 'Choose a released works order');
  const operation = (works.operations || []).find(row => row.id === Number(operationId));
  if (!operation) throw httpError(400, 'Choose an operation');
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const previous = runningJob(data, employee.id);
  if (previous) previous.ended_at = at.toISOString();
  const job = {
    id: nextId(data.job_timers),
    employee_id: employee.id,
    works_order_id: works.id,
    operation_id: operation.id,
    started_at: at.toISOString(),
    ended_at: null,
    finished_qty: null,
    cutoff_stopped: false,
    needs_fix: false,
    created_at: at.toISOString(),
    updated_at: null,
    updated_by: '',
  };
  data.job_timers.push(job);
  return job;
}

function finishJob(data, employeeId, finishedQty, now) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  const job = runningJob(data, employee.id);
  if (!job) throw httpError(400, 'No job is running');
  const at = now instanceof Date ? now : new Date(now || Date.now());
  job.ended_at = at.toISOString();
  if (finishedQty !== '' && finishedQty != null) job.finished_qty = Number(finishedQty);
  return job;
}

function clockStatus(data, employeeId, now) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  const work = openWork(data, employee.id);
  const pause = openBreak(data, employee.id);
  const job = runningJob(data, employee.id);
  const works = job ? (data.works_orders || []).find(row => row.id === job.works_order_id) : null;
  const operation = works && job ? (works.operations || []).find(row => row.id === job.operation_id) : null;
  return {
    employee: publicEmployee(employee),
    state: !work ? 'out' : (pause ? 'break' : 'in'),
    job: job ? {
      id: job.id,
      works_order_id: job.works_order_id,
      works_number: works ? works.number : '',
      operation_id: job.operation_id,
      operation: operation ? operation.description : '',
      paused: !!pause,
    } : null,
    works: releasedWorks(data).map(row => ({
      id: row.id,
      number: row.number,
      part_number: row.part_number || '',
      operations: (row.operations || []).map(op => ({ id: op.id, description: op.description || '' })),
    })),
  };
}

function liveBoard(data, now) {
  applyRules(data, now);
  return (data.employees || []).filter(row => row.active !== false).map(employee => {
    const status = clockStatus(data, employee.id, now);
    return {
      id: employee.id,
      name: employee.name,
      state: status.state,
      job: status.job,
    };
  });
}

function inRange(iso, from, to) {
  const day = melbourneDate(iso);
  return day >= from && day <= to;
}

function timesheet(data, employeeId, from, to, now) {
  applyRules(data, now);
  const employee = requireEmployee(data, employeeId);
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const work = (data.attendance_entries || []).filter(row => row.employee_id === employee.id && row.kind === 'work' && inRange(row.started_at, from, to));
  const breaks = (data.attendance_entries || []).filter(row => row.employee_id === employee.id && row.kind === 'break' && inRange(row.started_at, from, to));
  const jobs = (data.job_timers || []).filter(row => row.employee_id === employee.id && inRange(row.started_at, from, to));
  const attendance = work.reduce((sum, row) => sum + attendanceMs(data, row, at), 0);
  const breakTime = breaks.reduce((sum, row) => sum + breakMs(row, at), 0);
  const jobRows = jobs.map(job => {
    const works = (data.works_orders || []).find(row => row.id === job.works_order_id);
    const operation = works ? (works.operations || []).find(row => row.id === job.operation_id) : null;
    return {
      id: job.id,
      works_number: works ? works.number : '',
      operation: operation ? operation.description : '',
      hours: hoursOf(jobMs(data, job, at)),
      needs_fix: !!job.needs_fix,
      started_at: job.started_at,
      ended_at: job.ended_at,
    };
  });
  const jobTime = jobs.reduce((sum, job) => sum + jobMs(data, job, at), 0);
  let covered = 0;
  work.forEach(entry => {
    let start = new Date(entry.started_at).getTime();
    const floor = shiftStartFor(data, entry.started_at);
    if (floor) start = Math.max(start, floor.getTime());
    let end = new Date(entry.ended_at || at).getTime();
    const cap = endInstantFor(data, entry.started_at);
    if (cap) end = Math.min(end, cap.getTime());
    jobs.forEach(job => {
      const jobStart = new Date(job.started_at).getTime();
      const jobEnd = new Date(job.ended_at || at).getTime();
      let piece = overlapMs(start, end, jobStart, jobEnd);
      employeeBreaks(data, employee.id).forEach(pause => {
        const breakEnd = pause.ended_at ? new Date(pause.ended_at).getTime() : end;
        piece -= overlapMs(Math.max(start, jobStart), Math.min(end, jobEnd), new Date(pause.started_at).getTime(), breakEnd);
      });
      covered += Math.max(0, piece);
    });
  });
  const leave = leaveForTimesheet(data, employee, from, to);
  return {
    employee: publicEmployee(employee),
    from,
    to,
    attendance_hours: hoursOf(attendance),
    break_hours: hoursOf(breakTime),
    job_hours: hoursOf(jobTime),
    unallocated_hours: hoursOf(Math.max(0, attendance - covered)),
    leave_hours: leave.leave_hours,
    leave_by_code: leave.leave_by_code,
    public_holiday_hours: leave.public_holiday_hours,
    days: leave.days,
    entries: work.concat(breaks),
    jobs: jobRows,
  };
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function holidayOn(data, date) {
  return (data.public_holidays || []).find(row => row.date === date) || null;
}

function leaveOn(data, employeeId, date) {
  return (data.leave_entries || []).find(row => row.employee_id === employeeId && row.date === date) || null;
}

function eachDate(from, to) {
  const days = [];
  let day = from;
  while (day <= to) {
    days.push(day);
    day = addDays(day, 1);
    if (days.length > 400) break;
  }
  return days;
}

function currentWeek(now) {
  const clock = melbourneParts(now instanceof Date ? now : new Date(now || Date.now()));
  const from = addDays(clock.date, 1 - clock.weekday);
  return { from, to: addDays(from, 6) };
}

function dayWorkedHours(data, employeeId, date, now) {
  const hours = hoursFor(data, weekdayOf(date));
  if (!hours || !hours.is_work_day) return 0;
  const windowStart = melbourneInstant(date, hours.start_time).getTime();
  const windowEnd = melbourneInstant(date, hours.end_time).getTime();
  const at = now instanceof Date ? now.getTime() : new Date(now || Date.now()).getTime();
  let ms = 0;
  (data.attendance_entries || []).forEach(entry => {
    if (entry.employee_id !== employeeId || entry.kind !== 'work') return;
    if (melbourneDate(entry.started_at) !== date) return;
    const start = Math.max(new Date(entry.started_at).getTime(), windowStart);
    const end = Math.min(new Date(entry.ended_at || at).getTime(), windowEnd);
    if (end <= start) return;
    let piece = end - start;
    employeeBreaks(data, employeeId).forEach(pause => {
      const breakEnd = pause.ended_at ? new Date(pause.ended_at).getTime() : end;
      piece -= overlapMs(start, end, new Date(pause.started_at).getTime(), breakEnd);
    });
    ms += Math.max(0, piece);
  });
  return hoursOf(ms);
}

function dayAttendance(data, employeeId, date) {
  return (data.attendance_entries || []).filter(row => row.employee_id === employeeId && row.kind === 'work' && melbourneDate(row.started_at) === date);
}

function employedOn(employee, date) {
  if (!employee || !employee.created_at) return true;
  return melbourneDate(employee.created_at) <= date;
}

function leaveSuggestionHours(data, employeeId, date, now) {
  const normal = normalHoursOf(hoursFor(data, weekdayOf(date)));
  const worked = dayWorkedHours(data, employeeId, date, now);
  return { normal_hours: normal, worked_hours: worked, leave_hours: Math.max(0, Math.round((normal - worked) * 100) / 100) };
}

function shortDayReason(data, employeeId, date, hours) {
  const entries = dayAttendance(data, employeeId, date).slice().sort((a, b) => new Date(a.started_at) - new Date(b.started_at));
  if (!entries.length) return { kind: 'missed', reason: 'Missed day' };
  const startAt = melbourneInstant(date, hours.start_time).getTime();
  const endAt = melbourneInstant(date, hours.end_time).getTime();
  const firstStart = new Date(entries[0].started_at).getTime();
  const lastEnd = entries.reduce((latest, row) => Math.max(latest, row.ended_at ? new Date(row.ended_at).getTime() : 0), 0);
  const late = firstStart > startAt;
  const early = lastEnd > 0 && lastEnd < endAt;
  let gap = false;
  for (let i = 1; i < entries.length; i += 1) {
    const previousEnd = entries[i - 1].ended_at ? new Date(entries[i - 1].ended_at).getTime() : 0;
    if (previousEnd && new Date(entries[i].started_at).getTime() > previousEnd) gap = true;
  }
  let breakMs = 0;
  employeeBreaks(data, employeeId).forEach(pause => {
    const breakEnd = pause.ended_at ? new Date(pause.ended_at).getTime() : endAt;
    breakMs += overlapMs(startAt, endAt, new Date(pause.started_at).getTime(), breakEnd);
  });
  const away = gap || breakMs > (Number(hours.unpaid_break_min) || 0) * 60000;
  const reasons = [];
  if (late) reasons.push('Late start');
  if (early) reasons.push('Early finish');
  if (away) reasons.push('Time away');
  if (reasons.length === 1) {
    const reason = reasons[0];
    const kind = reason === 'Late start' ? 'late' : reason === 'Early finish' ? 'early' : 'away';
    return { kind, reason };
  }
  return { kind: 'short', reason: 'Short day' };
}

function leaveSuggestions(data, from, to, now) {
  ensureAttendance(data);
  applyRules(data, now);
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const today = melbourneDate(at);
  const start = validDate(from) ? from : currentWeek(at).from;
  const end = validDate(to) ? to : currentWeek(at).to;
  const rows = [];
  (data.employees || []).filter(row => row.active !== false).forEach(employee => {
    eachDate(start, end).forEach(date => {
      if (!employedOn(employee, date)) return;
      const hours = hoursFor(data, weekdayOf(date));
      const holiday = holidayOn(data, date);
      const existing = leaveOn(data, employee.id, date);
      const calc = leaveSuggestionHours(data, employee.id, date, at);
      if (holiday) {
        if (existing) {
          rows.push({
            employee_id: employee.id,
            employee_name: employee.name,
            date,
            kind: 'overridden',
            reason: 'Public holiday overrides leave',
            worked_hours: calc.worked_hours,
            normal_hours: calc.normal_hours,
            default_hours: existing.hours,
            leave: existing,
            holiday: { id: holiday.id, name: holiday.name },
          });
        }
        return;
      }
      if (existing) {
        rows.push({
          employee_id: employee.id,
          employee_name: employee.name,
          date,
          kind: 'recorded',
          reason: 'Leave recorded',
          worked_hours: calc.worked_hours,
          normal_hours: calc.normal_hours,
          default_hours: existing.hours,
          leave: existing,
        });
        return;
      }
      if (!hours || !hours.is_work_day || date > today) return;
      const endAt = melbourneInstant(date, hours.end_time);
      if (at.getTime() < endAt.getTime()) return;
      if (calc.leave_hours <= 0) return;
      const label = shortDayReason(data, employee.id, date, hours);
      rows.push({
        employee_id: employee.id,
        employee_name: employee.name,
        date,
        kind: label.kind,
        reason: label.reason,
        worked_hours: calc.worked_hours,
        normal_hours: calc.normal_hours,
        default_hours: calc.leave_hours,
        leave: null,
      });
    });
  });
  return { from: start, to: end, rows, leave_codes: LEAVE_CODES };
}

function leaveForTimesheet(data, employee, from, to) {
  const days = [];
  const byCode = {};
  let leaveHours = 0;
  let holidayHours = 0;
  eachDate(from, to).forEach(date => {
    if (!employedOn(employee, date)) return;
    const hours = hoursFor(data, weekdayOf(date));
    const holiday = holidayOn(data, date);
    const existing = leaveOn(data, employee.id, date);
    if (holiday && hours && hours.is_work_day) {
      const ph = normalHoursOf(hours);
      holidayHours += ph;
      days.push({
        date,
        public_holiday: holiday.name || 'Public holiday',
        public_holiday_hours: ph,
        leave: existing ? { code: existing.code, hours: existing.hours, overridden: true } : null,
      });
      return;
    }
    if (existing) {
      leaveHours += Number(existing.hours) || 0;
      byCode[existing.code] = Math.round(((byCode[existing.code] || 0) + (Number(existing.hours) || 0)) * 100) / 100;
      days.push({
        date,
        leave: { code: existing.code, name: LEAVE_CODES[existing.code] || existing.code, hours: Number(existing.hours) || 0, overridden: false },
      });
    }
  });
  return {
    leave_hours: Math.round(leaveHours * 100) / 100,
    leave_by_code: byCode,
    public_holiday_hours: Math.round(holidayHours * 100) / 100,
    days,
  };
}

function saveLeave(data, body, actor) {
  ensureAttendance(data);
  const employee = requireEmployee(data, body.employee_id);
  const date = String(body.date || '');
  if (!validDate(date)) throw httpError(400, 'Enter a leave date');
  if (holidayOn(data, date)) throw httpError(400, 'Leave cannot be recorded on a public holiday');
  const code = String(body.code || '').toUpperCase();
  if (!LEAVE_CODES[code]) throw httpError(400, 'Choose a leave code');
  const hours = Math.round(Number(body.hours) * 100) / 100;
  const normal = normalHoursOf(hoursFor(data, weekdayOf(date)));
  if (!(hours > 0) || hours > normal) throw httpError(400, 'Leave hours must be greater than 0 and at most the normal hours for that day');
  let row = body.id ? data.leave_entries.find(item => item.id === Number(body.id)) : null;
  if (body.id && !row) throw httpError(404, 'Leave not found');
  const clash = data.leave_entries.find(item => item.employee_id === employee.id && item.date === date && (!row || item.id !== row.id));
  if (clash) throw httpError(400, 'Leave is already recorded for that employee on that day');
  const notes = String(body.notes || '');
  if (!row) {
    row = {
      id: nextId(data.leave_entries),
      employee_id: employee.id,
      date,
      code,
      hours,
      notes,
      created_at: new Date().toISOString(),
      updated_at: null,
      updated_by: actor || '',
    };
    data.leave_entries.push(row);
    audit(data, 'leave', row.id, 'create', 'Recorded ' + code + ' ' + hours + ' h for ' + employee.name + ' on ' + date, actor);
  } else {
    const before = row.code + ' ' + row.hours + ' h on ' + row.date;
    row.employee_id = employee.id;
    row.date = date;
    row.code = code;
    row.hours = hours;
    row.notes = notes;
    row.updated_at = new Date().toISOString();
    row.updated_by = actor || '';
    audit(data, 'leave', row.id, 'update', 'Updated leave from ' + before + ' to ' + code + ' ' + hours + ' h on ' + date, actor);
  }
  return row;
}

function deleteLeave(data, id, actor) {
  ensureAttendance(data);
  const row = data.leave_entries.find(item => item.id === Number(id));
  if (!row) throw httpError(404, 'Leave not found');
  data.leave_entries = data.leave_entries.filter(item => item.id !== row.id);
  audit(data, 'leave', row.id, 'delete', 'Deleted ' + row.code + ' ' + row.hours + ' h on ' + row.date, actor);
}

function saveHoliday(data, body, actor) {
  ensureAttendance(data);
  const date = String(body.date || '');
  const name = String(body.name || '').trim();
  if (!validDate(date)) throw httpError(400, 'Enter a public holiday date');
  if (!name) throw httpError(400, 'Public holiday name is required');
  if (holidayOn(data, date)) throw httpError(400, 'That date is already a public holiday');
  const row = {
    id: nextId(data.public_holidays),
    date,
    name,
    created_at: new Date().toISOString(),
  };
  data.public_holidays.push(row);
  audit(data, 'holiday', row.id, 'create', 'Added public holiday ' + name + ' on ' + date, actor);
  return row;
}

function deleteHoliday(data, id, actor) {
  ensureAttendance(data);
  const row = data.public_holidays.find(item => item.id === Number(id));
  if (!row) throw httpError(404, 'Public holiday not found');
  data.public_holidays = data.public_holidays.filter(item => item.id !== row.id);
  audit(data, 'holiday', row.id, 'delete', 'Deleted public holiday ' + row.name + ' on ' + row.date, actor);
}

function worksActuals(data, worksOrderId, now) {
  const copy = JSON.parse(JSON.stringify({
    employees: data.employees || [],
    working_hours: data.working_hours || [],
    attendance_settings: data.attendance_settings || { job_cutoff: '18:00' },
    attendance_entries: data.attendance_entries || [],
    job_timers: data.job_timers || [],
    attendance_audit: [],
    works_orders: data.works_orders || [],
  }));
  applyRules(copy, now);
  data = copy;
  const works = (data.works_orders || []).find(row => row.id === Number(worksOrderId));
  if (!works) throw httpError(404, 'Works order not found');
  const at = now instanceof Date ? now : new Date(now || Date.now());
  return (works.operations || []).map(operation => {
    const jobs = (data.job_timers || []).filter(job => job.works_order_id === works.id && job.operation_id === operation.id);
    const actual = jobs.reduce((sum, job) => sum + jobMs(data, job, at), 0);
    const quoted = (Number(operation.setup_min) || 0) + (Number(operation.cycle_min) || 0) * (Number(works.quantity) || 0);
    return {
      operation_id: operation.id,
      description: operation.description || '',
      quoted_hours: hoursOf(quoted * 60000),
      actual_hours: hoursOf(actual),
      needs_fix: jobs.some(job => job.needs_fix),
    };
  });
}

function saveEmployee(data, body, actor) {
  ensureAttendance(data);
  const name = String((body && body.name) || '').trim();
  if (!name) throw httpError(400, 'Employee name is required');
  let employee = body.id ? data.employees.find(row => row.id === Number(body.id)) : null;
  if (body.id && !employee) throw httpError(404, 'Employee not found');
  if (!employee) {
    employee = {
      id: nextId(data.employees),
      name,
      pin_hash: hashPin(body.pin),
      active: body.active !== false,
      created_at: new Date().toISOString(),
    };
    data.employees.push(employee);
    audit(data, 'employee', employee.id, 'create', 'Created employee ' + name, actor);
  } else {
    const before = employee.name + (employee.active === false ? ' inactive' : ' active');
    employee.name = name;
    employee.active = body.active !== false;
    if (body.pin) employee.pin_hash = hashPin(body.pin);
    audit(data, 'employee', employee.id, 'update', 'Updated employee from ' + before + ' to ' + employee.name + (employee.active === false ? ' inactive' : ' active') + (body.pin ? ' and changed PIN' : ''), actor);
  }
  return publicEmployee(employee);
}

function saveHours(data, body, actor) {
  ensureAttendance(data);
  const days = Array.isArray(body && body.days) ? body.days : [];
  if (days.length !== 7) throw httpError(400, 'Set hours for each weekday');
  data.working_hours = days.map(day => {
    const weekday = Number(day.weekday);
    if (weekday < 1 || weekday > 7) throw httpError(400, 'Weekday must be Monday to Sunday');
    if (!validTime(day.start_time) || !validTime(day.end_time)) throw httpError(400, 'Use times as HH:MM');
    if (day.is_work_day && day.end_time <= day.start_time) throw httpError(400, 'End time must be after start time');
    const unpaid = day.unpaid_break_min == null || day.unpaid_break_min === '' ? 0 : Number(day.unpaid_break_min);
    if (!Number.isInteger(unpaid) || unpaid < 0) throw httpError(400, 'Unpaid break must be a whole number of minutes');
    return {
      id: weekday,
      weekday,
      is_work_day: !!day.is_work_day,
      start_time: day.start_time,
      end_time: day.end_time,
      unpaid_break_min: unpaid,
    };
  }).sort((a, b) => a.weekday - b.weekday);
  const cutoff = body.job_cutoff == null || body.job_cutoff === '' ? '18:00' : String(body.job_cutoff);
  if (!validTime(cutoff)) throw httpError(400, 'Cut-off must be HH:MM');
  data.attendance_settings.job_cutoff = cutoff;
  audit(data, 'hours', null, 'update', 'Updated working hours and job cut-off ' + cutoff, actor);
  return hoursPayload(data);
}

function saveEntry(data, body, actor) {
  ensureAttendance(data);
  const kind = body.kind === 'break' ? 'break' : 'work';
  const employee = requireEmployee(data, body.employee_id);
  if (!body.started_at) throw httpError(400, 'Start time is required');
  let entry = body.id ? data.attendance_entries.find(row => row.id === Number(body.id)) : null;
  if (body.id && !entry) throw httpError(404, 'Entry not found');
  const started = new Date(body.started_at);
  const ended = body.ended_at ? new Date(body.ended_at) : null;
  if (Number.isNaN(started.getTime()) || (ended && Number.isNaN(ended.getTime()))) throw httpError(400, 'Enter valid times');
  if (ended && ended.getTime() < started.getTime()) throw httpError(400, 'End time must be after start time');
  if (!entry) {
    entry = {
      id: nextId(data.attendance_entries),
      employee_id: employee.id,
      kind,
      started_at: started.toISOString(),
      ended_at: ended ? ended.toISOString() : null,
      auto_clock_out: false,
      notes: String(body.notes || ''),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      updated_by: actor || '',
    };
    data.attendance_entries.push(entry);
    audit(data, kind, entry.id, 'create', 'Added ' + kind + ' for ' + employee.name, actor);
  } else {
    const before = entry.kind + ' ' + entry.started_at + ' to ' + (entry.ended_at || 'open');
    entry.employee_id = employee.id;
    entry.kind = kind;
    entry.started_at = started.toISOString();
    entry.ended_at = ended ? ended.toISOString() : null;
    entry.notes = String(body.notes || '');
    entry.auto_clock_out = !!body.auto_clock_out;
    entry.updated_at = new Date().toISOString();
    entry.updated_by = actor || '';
    audit(data, kind, entry.id, 'update', 'Changed ' + before + ' to ' + entry.kind + ' ' + entry.started_at + ' to ' + (entry.ended_at || 'open'), actor);
  }
  return entry;
}

function deleteEntry(data, id, actor) {
  const index = (data.attendance_entries || []).findIndex(row => row.id === Number(id));
  if (index < 0) throw httpError(404, 'Entry not found');
  const entry = data.attendance_entries[index];
  data.attendance_entries.splice(index, 1);
  audit(data, entry.kind, entry.id, 'delete', 'Deleted ' + entry.kind + ' ' + entry.started_at, actor);
}

function saveJob(data, body, actor) {
  ensureAttendance(data);
  const employee = requireEmployee(data, body.employee_id);
  const works = (data.works_orders || []).find(row => row.id === Number(body.works_order_id));
  if (!works) throw httpError(400, 'Works order not found');
  const operation = (works.operations || []).find(row => row.id === Number(body.operation_id));
  if (!operation) throw httpError(400, 'Operation not found');
  if (!body.started_at) throw httpError(400, 'Start time is required');
  let job = body.id ? data.job_timers.find(row => row.id === Number(body.id)) : null;
  if (body.id && !job) throw httpError(404, 'Job entry not found');
  const started = new Date(body.started_at);
  const ended = body.ended_at ? new Date(body.ended_at) : null;
  if (Number.isNaN(started.getTime()) || (ended && Number.isNaN(ended.getTime()))) throw httpError(400, 'Enter valid times');
  if (!job) {
    if (runningJob(data, employee.id) && !ended) throw httpError(400, 'That employee already has a running job');
    job = {
      id: nextId(data.job_timers),
      employee_id: employee.id,
      works_order_id: works.id,
      operation_id: operation.id,
      started_at: started.toISOString(),
      ended_at: ended ? ended.toISOString() : null,
      finished_qty: body.finished_qty == null || body.finished_qty === '' ? null : Number(body.finished_qty),
      cutoff_stopped: false,
      needs_fix: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      updated_by: actor || '',
    };
    data.job_timers.push(job);
    audit(data, 'job', job.id, 'create', 'Added job for ' + employee.name + ' on ' + works.number, actor);
  } else {
    const before = job.started_at + ' to ' + (job.ended_at || 'open');
    job.employee_id = employee.id;
    job.works_order_id = works.id;
    job.operation_id = operation.id;
    job.started_at = started.toISOString();
    job.ended_at = ended ? ended.toISOString() : null;
    job.finished_qty = body.finished_qty == null || body.finished_qty === '' ? null : Number(body.finished_qty);
    if (body.needs_fix === false) job.needs_fix = false;
    job.updated_at = new Date().toISOString();
    job.updated_by = actor || '';
    audit(data, 'job', job.id, 'update', 'Changed job ' + before + ' to ' + job.started_at + ' to ' + (job.ended_at || 'open'), actor);
  }
  return job;
}

function deleteJob(data, id, actor) {
  const index = (data.job_timers || []).findIndex(row => row.id === Number(id));
  if (index < 0) throw httpError(404, 'Job entry not found');
  const job = data.job_timers[index];
  data.job_timers.splice(index, 1);
  audit(data, 'job', job.id, 'delete', 'Deleted job ' + job.started_at, actor);
}

module.exports = {
  melbourneDate,
  melbourneInstant,
  melbourneParts,
  ensureAttendance,
  applyRules,
  rulesDue,
  clockIn,
  clockOut,
  startBreak,
  endBreak,
  startJob,
  finishJob,
  clockStatus,
  liveBoard,
  timesheet,
  worksActuals,
  jobMs,
  attendanceMs,
  hoursOf,
  hoursPayload,
  normalHoursOf,
  defaultHours,
  currentWeek,
  leaveSuggestions,
  saveLeave,
  deleteLeave,
  saveHoliday,
  deleteHoliday,
  dayWorkedHours,
  LEAVE_CODES,
  saveEmployee,
  saveHours,
  saveEntry,
  deleteEntry,
  saveJob,
  deleteJob,
  publicEmployee,
  checkPin,
  pinBlocked,
  notePinFailure,
  clearPinFailures,
  resetPinFailures,
  hashPin,
  openWork,
  runningJob,
};
