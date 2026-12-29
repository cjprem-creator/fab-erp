-- Shop-floor employees, working hours, attendance and job timers.
-- Employees are separate from login users. PINs are stored only as hashes.

CREATE TABLE IF NOT EXISTS employees (
  id integer PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  pin_hash text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS working_hours (
  id integer PRIMARY KEY,
  weekday integer NOT NULL UNIQUE,
  is_work_day boolean NOT NULL DEFAULT true,
  start_time text NOT NULL DEFAULT '07:00',
  end_time text NOT NULL DEFAULT '16:00'
);

CREATE TABLE IF NOT EXISTS attendance_settings (
  key text PRIMARY KEY,
  value text NOT NULL DEFAULT ''
);

INSERT INTO working_hours (id, weekday, is_work_day, start_time, end_time) VALUES
  (1, 1, true, '07:00', '16:00'),
  (2, 2, true, '07:00', '16:00'),
  (3, 3, true, '07:00', '16:00'),
  (4, 4, true, '07:00', '16:00'),
  (5, 5, true, '07:00', '16:00'),
  (6, 6, false, '07:00', '16:00'),
  (7, 7, false, '07:00', '16:00')
ON CONFLICT (id) DO NOTHING;

INSERT INTO attendance_settings (key, value) VALUES
  ('job_cutoff', '18:00')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS attendance_entries (
  id integer PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees (id),
  kind text NOT NULL DEFAULT 'work',
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  auto_clock_out boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz,
  updated_by text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS job_timers (
  id integer PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees (id),
  works_order_id integer NOT NULL,
  operation_id integer NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  finished_qty numeric,
  cutoff_stopped boolean NOT NULL DEFAULT false,
  needs_fix boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz,
  updated_by text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS attendance_audit (
  id integer PRIMARY KEY,
  entity text NOT NULL DEFAULT '',
  entity_id integer,
  action text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  actor text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
