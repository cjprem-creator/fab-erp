-- Clock-in and clock-out allowance, plus per-employee day resolutions.

INSERT INTO attendance_settings (key, value) VALUES
  ('grace_minutes', '15')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS attendance_day_reviews (
  id integer PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  date text NOT NULL,
  resolution text NOT NULL DEFAULT '',
  start_time text NOT NULL DEFAULT '',
  end_time text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz,
  updated_by text NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS attendance_day_reviews_employee_date
  ON attendance_day_reviews (employee_id, date);
