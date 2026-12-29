const test = require('node:test');
const assert = require('node:assert/strict');
const attendance = require('../lib/attendance');

function sample(nowStart) {
  const data = {
    employees: [{ id: 1, name: 'Alex', pin_hash: attendance.hashPin('1234'), active: true }],
    working_hours: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
      weekday, is_work_day: weekday <= 5, start_time: '07:00', end_time: '16:00',
    })),
    attendance_settings: { job_cutoff: '18:00' },
    attendance_entries: [],
    job_timers: [],
    attendance_audit: [],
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
const end = attendance.melbourneInstant('2026-12-30', '16:00');

test('auto clock-out happens at the working-day end and overtime is not counted', () => {
  const data = sample();
  attendance.clockIn(data, 1, morning);
  attendance.applyRules(data, afterEnd);
  const entry = data.attendance_entries[0];
  assert.equal(entry.ended_at, end.toISOString());
  assert.equal(entry.auto_clock_out, true);
  assert.equal(attendance.hoursOf(attendance.attendanceMs(data, entry, afterEnd)), 8);
  const early = sample();
  attendance.clockIn(early, 1, morning);
  attendance.clockOut(early, 1, afternoon, false);
  assert.equal(early.attendance_entries[0].ended_at, afternoon.toISOString());
  assert.equal(attendance.hoursOf(attendance.attendanceMs(early, early.attendance_entries[0], afternoon)), 7);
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
