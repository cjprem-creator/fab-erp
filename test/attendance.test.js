const test = require('node:test');
const assert = require('node:assert/strict');
const attendance = require('../lib/attendance');

function sample(nowStart) {
  const data = {
    employees: [{ id: 1, name: 'Alex', pin_hash: attendance.hashPin('1234'), active: true, created_at: '2026-01-01T00:00:00.000Z' }],
    working_hours: attendance.defaultHours(),
    attendance_settings: { job_cutoff: '18:00' },
    attendance_entries: [],
    job_timers: [],
    attendance_audit: [],
    leave_entries: [],
    public_holidays: [],
    works_orders: [{
      id: 9, number: 'WO00009', status: 'not_started', quantity: 2,
      operations: [
        { id: 21, description: 'Cut', setup_min: 10, cycle_min: 5 },
        { id: 22, description: 'Weld', setup_min: 8, cycle_min: 4 },
      ],
    }],
  };
  attendance.ensureAttendance(data);
  return data;
}

// Wednesday 30 Dec 2026 is a work day. Melbourne is AEDT (UTC+11).
const morning = attendance.melbourneInstant('2026-12-30', '08:00');
const afternoon = attendance.melbourneInstant('2026-12-30', '15:00');
const afterEnd = attendance.melbourneInstant('2026-12-30', '17:30');
const end = attendance.melbourneInstant('2026-12-30', '15:21');

test('auto clock-out happens at the working-day end and overtime is not counted', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  attendance.applyRules(data, afterEnd);
  const entry = data.attendance_entries[0];
  assert.equal(entry.ended_at, end.toISOString());
  assert.equal(entry.auto_clock_out, true);
  assert.equal(attendance.hoursOf(attendance.attendanceMs(data, entry, afterEnd)), 7.1);
  const early = sample();
  attendance.clockIn(early, 1, morning);
  attendance.clockOut(early, 1, afternoon, false);
  assert.equal(early.attendance_entries[0].ended_at, afternoon.toISOString());
  assert.equal(attendance.hoursOf(attendance.attendanceMs(early, early.attendance_entries[0], afternoon)), 7.1);
});

test('lazy apply after a restart clocks the employee out at the end time', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  assert.equal(data.attendance_entries[0].ended_at, null);
  const restarted = JSON.parse(JSON.stringify(data));
  assert.equal(attendance.rulesDue(restarted, afterEnd), true);
  attendance.applyRules(restarted, afterEnd);
  assert.equal(restarted.attendance_entries[0].ended_at, end.toISOString());
  assert.equal(restarted.attendance_entries[0].auto_clock_out, true);
});

test('a job keeps running after the automatic attendance clock-out', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  attendance.startJob(data, 1, 9, 21, afternoon);
  attendance.applyRules(data, afterEnd);
  assert.equal(data.attendance_entries[0].auto_clock_out, true);
  assert.equal(data.job_timers[0].ended_at, null);
  const later = attendance.melbourneInstant('2026-12-30', '18:00');
  assert.equal(attendance.hoursOf(attendance.jobMs(data, data.job_timers[0], later)), 3);
});

test('a break pauses the job and clocking back on resumes it', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  attendance.startJob(data, 1, 9, 21, morning);
  const breakStart = attendance.melbourneInstant('2026-12-30', '10:00');
  const breakEnd = attendance.melbourneInstant('2026-12-30', '10:30');
  attendance.startBreak(data, 1, breakStart);
  assert.equal(attendance.clockStatus(data, 1, breakStart).job.paused, true);
  attendance.endBreak(data, 1, breakEnd);
  const finish = attendance.melbourneInstant('2026-12-30', '11:00');
  attendance.finishJob(data, 1, 2, finish);
  assert.equal(attendance.hoursOf(attendance.jobMs(data, data.job_timers[0], finish)), 2.5);
});

test('a manually added break reduces job time without editing the job', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  attendance.startJob(data, 1, 9, 21, morning);
  const finish = attendance.melbourneInstant('2026-12-30', '11:00');
  attendance.finishJob(data, 1, '', finish);
  const before = attendance.jobMs(data, data.job_timers[0], finish);
  attendance.saveEntry(data, {
    employee_id: 1,
    kind: 'break',
    started_at: attendance.melbourneInstant('2026-12-30', '09:00').toISOString(),
    ended_at: attendance.melbourneInstant('2026-12-30', '09:30').toISOString(),
  }, 'Admin');
  const after = attendance.jobMs(data, data.job_timers[0], finish);
  assert.equal(attendance.hoursOf(before), 3);
  assert.equal(attendance.hoursOf(after), 2.5);
  assert.equal(data.job_timers[0].ended_at, finish.toISOString());
});

test('starting a new job finishes the previous running job', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  attendance.startJob(data, 1, 9, 21, morning);
  const second = attendance.melbourneInstant('2026-12-30', '09:00');
  attendance.startJob(data, 1, 9, 22, second);
  assert.equal(data.job_timers.filter(job => !job.ended_at).length, 1);
  assert.equal(data.job_timers[0].ended_at, second.toISOString());
  assert.equal(data.job_timers[1].operation_id, 22);
});

test('a job still running at the 18:00 cut-off is stopped and flagged', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  attendance.startJob(data, 1, 9, 21, afternoon);
  attendance.applyRules(data, afterEnd);
  const cutoff = attendance.melbourneInstant('2026-12-30', '18:00');
  attendance.applyRules(data, cutoff);
  assert.equal(data.job_timers[0].ended_at, cutoff.toISOString());
  assert.equal(data.job_timers[0].cutoff_stopped, true);
  assert.equal(data.job_timers[0].needs_fix, true);
});

test('a job started after 18:00 stops at the next day cut-off', () => {
  const data = sample();
  const started = attendance.melbourneInstant('2026-12-30', '19:00');
  data.job_timers.push({
    id: 1,
    employee_id: 1,
    works_order_id: 9,
    operation_id: 21,
    started_at: started.toISOString(),
    ended_at: null,
    finished_qty: null,
    cutoff_stopped: false,
    needs_fix: false,
  });
  const sameEvening = attendance.melbourneInstant('2026-12-30', '20:00');
  attendance.applyRules(data, sameEvening);
  assert.equal(data.job_timers[0].ended_at, null);
  const nextCutoff = attendance.melbourneInstant('2026-12-31', '18:00');
  attendance.applyRules(data, nextCutoff);
  assert.equal(data.job_timers[0].ended_at, nextCutoff.toISOString());
  assert.equal(data.job_timers[0].cutoff_stopped, true);
  assert.equal(data.job_timers[0].needs_fix, true);
});

test('the default week is 38 normal hours', () => {
  const data = sample();
  const payload = attendance.hoursPayload(data);
  assert.equal(payload.days[0].start_time, '06:30');
  assert.equal(payload.days[0].end_time, '15:06');
  assert.equal(payload.days[0].unpaid_break_min, 30);
  assert.equal(payload.days[0].normal_hours, 8.1);
  assert.equal(payload.days[4].end_time, '12:06');
  assert.equal(payload.days[4].unpaid_break_min, 0);
  assert.equal(payload.days[4].normal_hours, 5.6);
  assert.equal(payload.days[5].is_work_day, false);
  assert.equal(payload.weekly_normal_hours, 38);
  assert.equal(payload.job_cutoff, '18:00');
  assert.equal(payload.grace_minutes, 15);
  attendance.saveHours(data, {
    days: data.working_hours,
    job_cutoff: '18:00',
    grace_minutes: 20,
  }, 'Admin');
  attendance.saveHours(data, { days: data.working_hours, job_cutoff: '18:00' }, 'Admin');
  assert.equal(data.attendance_settings.grace_minutes, 20);
});

test('attendance counts from the start time while the tap time stays stored', () => {
  const data = sample();
  const tapped = attendance.melbourneInstant('2026-12-30', '06:15');
  attendance.clockIn(data, 1, tapped);
  const left = attendance.melbourneInstant('2026-12-30', '11:30');
  attendance.clockOut(data, 1, left, false);
  assert.equal(data.attendance_entries[0].started_at, tapped.toISOString());
  assert.equal(attendance.hoursOf(attendance.attendanceMs(data, data.attendance_entries[0], left)), 5);
  const jobData = sample();
  attendance.clockIn(jobData, 1, tapped);
  attendance.startJob(jobData, 1, 9, 21, tapped);
  attendance.finishJob(jobData, 1, '', left);
  assert.equal(jobData.job_timers[0].started_at, tapped.toISOString());
  assert.equal(attendance.hoursOf(attendance.jobMs(jobData, jobData.job_timers[0], left)), 5.25);
});

test('leave defaults match the early-finish examples', () => {
  const monday = sample();
  attendance.clockIn(monday, 1, attendance.melbourneInstant('2026-12-28', '06:30'));
  attendance.clockOut(monday, 1, attendance.melbourneInstant('2026-12-28', '11:30'), false);
  const mondayRows = attendance.leaveSuggestions(monday, '2026-12-28', '2026-12-28', attendance.melbourneInstant('2026-12-28', '16:00')).rows;
  assert.equal(mondayRows.length, 1);
  assert.equal(mondayRows[0].worked_hours, 5);
  assert.equal(mondayRows[0].default_hours, 3.1);
  assert.equal(mondayRows[0].reason, 'Early finish');

  const withBreak = sample();
  attendance.clockIn(withBreak, 1, attendance.melbourneInstant('2026-12-28', '06:30'));
  attendance.startBreak(withBreak, 1, attendance.melbourneInstant('2026-12-28', '12:00'));
  attendance.endBreak(withBreak, 1, attendance.melbourneInstant('2026-12-28', '12:30'));
  attendance.clockOut(withBreak, 1, attendance.melbourneInstant('2026-12-28', '13:36'), false);
  const breakRows = attendance.leaveSuggestions(withBreak, '2026-12-28', '2026-12-28', attendance.melbourneInstant('2026-12-28', '16:00')).rows;
  assert.equal(breakRows[0].worked_hours, 6.6);
  assert.equal(breakRows[0].default_hours, 1.5);
  assert.equal(breakRows[0].reason, 'Early finish');

  const friday = sample();
  attendance.clockIn(friday, 1, attendance.melbourneInstant('2027-01-01', '06:30'));
  attendance.clockOut(friday, 1, attendance.melbourneInstant('2027-01-01', '10:30'), false);
  const fridayRows = attendance.leaveSuggestions(friday, '2027-01-01', '2027-01-01', attendance.melbourneInstant('2027-01-01', '13:00')).rows;
  assert.equal(fridayRows[0].worked_hours, 4);
  assert.equal(fridayRows[0].default_hours, 1.6);
  assert.equal(fridayRows[0].reason, 'Early finish');
});

test('short days are listed only after the end time, including time away and late starts', () => {
  const afterEnd = attendance.melbourneInstant('2026-12-28', '16:00');
  const steppedOut = sample();
  attendance.clockIn(steppedOut, 1, attendance.melbourneInstant('2026-12-28', '06:30'));
  attendance.clockOut(steppedOut, 1, attendance.melbourneInstant('2026-12-28', '08:00'), false);
  attendance.clockIn(steppedOut, 1, attendance.melbourneInstant('2026-12-28', '10:00'));
  attendance.startBreak(steppedOut, 1, attendance.melbourneInstant('2026-12-28', '12:00'));
  attendance.endBreak(steppedOut, 1, attendance.melbourneInstant('2026-12-28', '12:30'));
  const steppedRows = attendance.leaveSuggestions(steppedOut, '2026-12-28', '2026-12-28', afterEnd).rows;
  assert.equal(steppedRows.length, 1);
  assert.equal(steppedRows[0].worked_hours, 6.1);
  assert.equal(steppedRows[0].default_hours, 2);
  assert.equal(steppedRows[0].reason, 'Time away');

  const longBreak = sample();
  attendance.clockIn(longBreak, 1, attendance.melbourneInstant('2026-12-28', '06:30'));
  attendance.startBreak(longBreak, 1, attendance.melbourneInstant('2026-12-28', '08:00'));
  attendance.endBreak(longBreak, 1, attendance.melbourneInstant('2026-12-28', '10:00'));
  attendance.startBreak(longBreak, 1, attendance.melbourneInstant('2026-12-28', '12:00'));
  attendance.endBreak(longBreak, 1, attendance.melbourneInstant('2026-12-28', '12:30'));
  const breakRows = attendance.leaveSuggestions(longBreak, '2026-12-28', '2026-12-28', afterEnd).rows;
  assert.equal(breakRows[0].worked_hours, 6.1);
  assert.equal(breakRows[0].default_hours, 2);
  assert.equal(breakRows[0].reason, 'Time away');

  const midday = sample();
  attendance.clockIn(midday, 1, attendance.melbourneInstant('2026-12-28', '06:30'));
  attendance.clockOut(midday, 1, attendance.melbourneInstant('2026-12-28', '08:00'), false);
  const during = attendance.leaveSuggestions(midday, '2026-12-28', '2026-12-28', attendance.melbourneInstant('2026-12-28', '09:00')).rows;
  assert.equal(during.length, 0);

  const late = sample();
  attendance.clockIn(late, 1, attendance.melbourneInstant('2026-12-28', '08:00'));
  const lateRows = attendance.leaveSuggestions(late, '2026-12-28', '2026-12-28', afterEnd).rows;
  assert.equal(lateRows.length, 1);
  assert.equal(lateRows[0].reason, 'Late start');
  assert.equal(lateRows[0].worked_hours, 7.1);
  assert.equal(lateRows[0].default_hours, 1);

  const full = sample();
  attendance.clockIn(full, 1, attendance.melbourneInstant('2026-12-28', '06:30'));
  attendance.startBreak(full, 1, attendance.melbourneInstant('2026-12-28', '12:00'));
  attendance.endBreak(full, 1, attendance.melbourneInstant('2026-12-28', '12:30'));
  const fullRows = attendance.leaveSuggestions(full, '2026-12-28', '2026-12-28', afterEnd).rows;
  assert.equal(fullRows.length, 0);
});

test('a full missed day can be recorded as leave and a public holiday overrides it', () => {
  const data = sample();
  const now = attendance.melbourneInstant('2026-12-30', '16:00');
  const missed = attendance.leaveSuggestions(data, '2026-12-30', '2026-12-30', now).rows;
  assert.equal(missed.length, 1);
  assert.equal(missed[0].kind, 'missed');
  assert.equal(missed[0].default_hours, 8.1);
  const saved = attendance.saveLeave(data, { employee_id: 1, date: '2026-12-30', code: 'AL', hours: 8.1 }, 'Admin');
  assert.equal(saved.code, 'AL');
  let sheet = attendance.timesheet(data, 1, '2026-12-30', '2026-12-30', now);
  assert.equal(sheet.attendance_hours, 0);
  assert.equal(sheet.leave_hours, 8.1);
  assert.equal(sheet.leave_by_code.AL, 8.1);

  attendance.saveHoliday(data, { date: '2026-12-30', name: 'Test holiday' }, 'Admin');
  assert.throws(() => attendance.saveLeave(data, { id: saved.id, employee_id: 1, date: '2026-12-30', code: 'PL', hours: 8.1 }, 'Admin'), /public holiday/);
  const overridden = attendance.leaveSuggestions(data, '2026-12-30', '2026-12-30', now).rows;
  assert.equal(overridden[0].kind, 'overridden');
  sheet = attendance.timesheet(data, 1, '2026-12-30', '2026-12-30', now);
  assert.equal(sheet.leave_hours, 0);
  assert.equal(sheet.public_holiday_hours, 8.1);
  assert.equal(sheet.days[0].leave.overridden, true);
  attendance.clockIn(data, 1, attendance.melbourneInstant('2026-12-30', '08:00'));
  assert.equal(data.attendance_entries[0].kind, 'work');
});

function workedOn(data, date, now) {
  return attendance.dayWorkedHours(data, 1, date, now);
}

test('clock allowance snaps the first in and last out and leaves gaps and breaks alone', () => {
  const monday = '2026-12-28';
  const after = attendance.melbourneInstant(monday, '16:00');
  const snapped = sample();
  attendance.clockIn(snapped, 1, attendance.melbourneInstant(monday, '06:40'));
  attendance.startBreak(snapped, 1, attendance.melbourneInstant(monday, '12:00'));
  attendance.endBreak(snapped, 1, attendance.melbourneInstant(monday, '12:30'));
  attendance.clockOut(snapped, 1, attendance.melbourneInstant(monday, '14:55'), false);
  assert.equal(workedOn(snapped, monday, after), 8.1);

  const longBreak = sample();
  attendance.clockIn(longBreak, 1, attendance.melbourneInstant(monday, '06:40'));
  attendance.startBreak(longBreak, 1, attendance.melbourneInstant(monday, '12:00'));
  attendance.endBreak(longBreak, 1, attendance.melbourneInstant(monday, '12:45'));
  attendance.clockOut(longBreak, 1, attendance.melbourneInstant(monday, '14:55'), false);
  assert.equal(workedOn(longBreak, monday, after), 7.85);

  const gap = sample();
  attendance.clockIn(gap, 1, attendance.melbourneInstant(monday, '06:40'));
  attendance.clockOut(gap, 1, attendance.melbourneInstant(monday, '10:00'), false);
  attendance.clockIn(gap, 1, attendance.melbourneInstant(monday, '11:00'));
  attendance.startBreak(gap, 1, attendance.melbourneInstant(monday, '12:00'));
  attendance.endBreak(gap, 1, attendance.melbourneInstant(monday, '12:30'));
  attendance.clockOut(gap, 1, attendance.melbourneInstant(monday, '14:55'), false);
  assert.equal(workedOn(gap, monday, after), 7.1);

  const edge = sample();
  attendance.clockIn(edge, 1, attendance.melbourneInstant(monday, '06:15'));
  attendance.clockOut(edge, 1, attendance.melbourneInstant(monday, '14:51'), false);
  assert.equal(workedOn(edge, monday, after), 8.6);
  assert.equal(attendance.reviewList(edge, monday, monday, after).rows.length, 0);

  const lateEdge = sample();
  attendance.saveEntry(lateEdge, {
    employee_id: 1,
    kind: 'work',
    started_at: attendance.melbourneInstant(monday, '06:45').toISOString(),
    ended_at: attendance.melbourneInstant(monday, '15:21').toISOString(),
  }, 'Admin');
  assert.equal(workedOn(lateEdge, monday, after), 8.6);
  assert.equal(attendance.reviewList(lateEdge, monday, monday, after).rows.length, 0);

  const outside = sample();
  attendance.saveEntry(outside, {
    employee_id: 1,
    kind: 'work',
    started_at: attendance.melbourneInstant(monday, '06:14').toISOString(),
    ended_at: attendance.melbourneInstant(monday, '15:22').toISOString(),
  }, 'Admin');
  assert.equal(outside.attendance_entries[0].started_at, attendance.melbourneInstant(monday, '06:14').toISOString());
  assert.equal(workedOn(outside, monday, after), 8.6);
  assert.equal(attendance.reviewList(outside, monday, monday, after).rows.length, 1);
  assert.equal(attendance.leaveSuggestions(outside, monday, monday, attendance.melbourneInstant(monday, '15:10')).rows.length, 0);

  const lateStart = sample();
  attendance.saveEntry(lateStart, {
    employee_id: 1,
    kind: 'work',
    started_at: attendance.melbourneInstant(monday, '06:46').toISOString(),
    ended_at: attendance.melbourneInstant(monday, '14:50').toISOString(),
  }, 'Admin');
  assert.equal(workedOn(lateStart, monday, after), 8.07);
  assert.equal(attendance.reviewList(lateStart, monday, monday, after).rows.length, 1);
});

test('auto clock-out waits until the end plus the allowance and is counted as the scheduled end', () => {
  const data = sample();
  attendance.clockIn(data, 1, attendance.melbourneInstant('2026-12-28', '06:30'));
  attendance.applyRules(data, attendance.melbourneInstant('2026-12-28', '15:20'));
  assert.equal(data.attendance_entries[0].ended_at, null);
  attendance.applyRules(data, attendance.melbourneInstant('2026-12-28', '15:21'));
  assert.equal(data.attendance_entries[0].ended_at, attendance.melbourneInstant('2026-12-28', '15:21').toISOString());
  assert.equal(data.attendance_entries[0].auto_clock_out, true);
  assert.equal(workedOn(data, '2026-12-28', attendance.melbourneInstant('2026-12-28', '16:00')), 8.6);
});

test('an unresolved review day from a previous week is still returned', () => {
  const data = sample();
  attendance.saveEntry(data, {
    employee_id: 1,
    kind: 'work',
    started_at: attendance.melbourneInstant('2026-12-21', '06:46').toISOString(),
    ended_at: attendance.melbourneInstant('2026-12-21', '14:50').toISOString(),
  }, 'Admin');
  const later = attendance.melbourneInstant('2026-12-30', '16:00');
  const all = attendance.reviewList(data, '', '', later);
  assert.equal(all.rows.length, 1);
  assert.equal(all.rows[0].date, '2026-12-21');
  assert.equal(attendance.reviewList(data, '2026-12-28', '2027-01-03', later).rows.length, 0);
});

test('a rearranged day and an accepted day change the review and the counted hours', () => {
  const monday = '2026-12-28';
  const after = attendance.melbourneInstant(monday, '17:00');
  const rearranged = sample();
  attendance.saveReview(rearranged, { employee_id: 1, date: monday, resolution: 'rearranged', start_time: '08:00', end_time: '16:00' }, 'Admin');
  attendance.clockIn(rearranged, 1, attendance.melbourneInstant(monday, '08:05'));
  attendance.clockOut(rearranged, 1, attendance.melbourneInstant(monday, '15:50'), false);
  assert.equal(workedOn(rearranged, monday, after), 8);
  assert.equal(attendance.daySchedule(rearranged, 1, monday).normal_hours, 7.5);
  assert.equal(attendance.reviewList(rearranged, monday, monday, after).rows.length, 0);

  const accepted = sample();
  attendance.clockIn(accepted, 1, attendance.melbourneInstant(monday, '06:50'));
  attendance.clockOut(accepted, 1, attendance.melbourneInstant(monday, '14:40'), false);
  const before = workedOn(accepted, monday, after);
  assert.equal(attendance.reviewList(accepted, monday, monday, after).rows.length, 1);
  attendance.saveReview(accepted, { employee_id: 1, date: monday, resolution: 'accepted' }, 'Admin');
  assert.equal(attendance.reviewList(accepted, monday, monday, after).rows.length, 0);

  assert.equal(workedOn(accepted, monday, after), before);
  const leave = attendance.leaveSuggestions(accepted, monday, monday, after).rows;
  assert.equal(leave.length, 1);
  assert.ok(leave[0].default_hours > 0);

  const zero = sample();
  zero.attendance_settings.grace_minutes = 0;
  attendance.clockIn(zero, 1, attendance.melbourneInstant(monday, '06:40'));
  attendance.clockOut(zero, 1, attendance.melbourneInstant(monday, '14:55'), false);
  assert.equal(workedOn(zero, monday, after), 8.25);
  assert.equal(attendance.reviewList(zero, monday, monday, after).rows.length, 1);
  attendance.applyRules(zero, attendance.melbourneInstant(monday, '15:06'));
});
