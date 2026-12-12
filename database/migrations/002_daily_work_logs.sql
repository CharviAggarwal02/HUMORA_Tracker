BEGIN;

CREATE TABLE IF NOT EXISTS task_work_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  work_date DATE NOT NULL,
  minutes SMALLINT NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  note TEXT NOT NULL CHECK (char_length(btrim(note)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_task_work_logs_task_date ON task_work_logs(task_id, work_date);

COMMIT;
