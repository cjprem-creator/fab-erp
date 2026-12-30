-- Working-hour defaults, unpaid breaks, leave, and public holidays.
-- Does not change the forgotten-job cut-off.

ALTER TABLE working_hours ADD COLUMN IF NOT EXISTS unpaid_break_min integer NOT NULL DEFAULT 0;

ALTER TABLE working_hours ALTER COLUMN start_time SET DEFAULT '06:30';
ALTER TABLE working_hours ALTER COLUMN end_time SET DEFAULT '15:06';

UPDATE working_hours
SET start_time = '06:30', end_time = '15:06', unpaid_break_min = 30, is_work_day = true
WHERE weekday BETWEEN 1 AND 4;

UPDATE working_hours
SET start_time = '06:30', end_time = '12:06', unpaid_break_min = 0, is_work_day = true
WHERE weekday = 5;

UPDATE working_hours
SET is_work_day = false, unpaid_break_min = 0
WHERE weekday IN (6, 7);

CREATE TABLE IF NOT EXISTS leave_entries (
  id integer PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  date text NOT NULL,
  code text NOT NULL,
  hours numeric NOT NULL DEFAULT 0,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz,
  updated_by text NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS leave_entries_employee_date
  ON leave_entries (employee_id, date);

CREATE TABLE IF NOT EXISTS public_holidays (
  id integer PRIMARY KEY,
  date text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
