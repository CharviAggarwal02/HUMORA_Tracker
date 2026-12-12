BEGIN;
SELECT pg_advisory_xact_lock(104);

CREATE TABLE IF NOT EXISTS monitoring_settings (
  workspace_id UUID PRIMARY KEY REFERENCES tracker_workspace(id),
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  working_days INTEGER[] NOT NULL DEFAULT '{1,2,3,4,5}',
  morning TIME NOT NULL DEFAULT '09:00',
  afternoon TIME NOT NULL DEFAULT '16:30',
  manager_eod TIME NOT NULL DEFAULT '18:00',
  admin_eod TIME NOT NULL DEFAULT '18:15',
  due_soon_days INTEGER NOT NULL DEFAULT 1 CHECK (due_soon_days BETWEEN 0 AND 30),
  blocker_hours INTEGER NOT NULL DEFAULT 24 CHECK (blocker_hours BETWEEN 1 AND 720),
  review_hours INTEGER NOT NULL DEFAULT 24 CHECK (review_hours BETWEEN 1 AND 720),
  overdue_hours INTEGER NOT NULL DEFAULT 48 CHECK (overdue_hours BETWEEN 1 AND 720),
  urgent_immediate BOOLEAN NOT NULL DEFAULT FALSE,
  in_app BOOLEAN NOT NULL DEFAULT TRUE,
  email BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  enabled_since TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO monitoring_settings(workspace_id) SELECT id FROM tracker_workspace ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS project_notification_rules (
  project_id UUID PRIMARY KEY REFERENCES projects(id),
  manager_configurable BOOLEAN NOT NULL DEFAULT FALSE,
  blocker_hours INTEGER CHECK (blocker_hours BETWEEN 1 AND 720),
  review_hours INTEGER CHECK (review_hours BETWEEN 1 AND 720),
  overdue_hours INTEGER CHECK (overdue_hours BETWEEN 1 AND 720),
  urgent_immediate BOOLEAN
);
ALTER TABLE monitoring_settings ADD COLUMN IF NOT EXISTS rules_enabled JSONB NOT NULL
  DEFAULT '{"eod":true,"reminders":true,"escalations":true,"events":true}';
ALTER TABLE monitoring_settings ADD COLUMN IF NOT EXISTS priority_thresholds JSONB NOT NULL DEFAULT '{}';
ALTER TABLE project_notification_rules ADD COLUMN IF NOT EXISTS priority_thresholds JSONB NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id),
  in_app BOOLEAN NOT NULL DEFAULT TRUE,
  email BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS daily_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('admin','manager')),
  reporting_day DATE NOT NULL,
  cutoff TIMESTAMPTZ NOT NULL,
  project_ids UUID[] NOT NULL,
  counts JSONB NOT NULL,
  actions JSONB NOT NULL,
  UNIQUE(recipient_id,role,reporting_day)
);
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key TEXT UNIQUE NOT NULL,
  recipient_id UUID NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('admin','manager','assignee')),
  project_id UUID REFERENCES projects(id),
  task_id UUID REFERENCES tasks(id),
  summary_id UUID REFERENCES daily_summaries(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  target TEXT NOT NULL,
  state JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ,
  inbox BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS notifications_recipient_created ON notifications(recipient_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS notification_deliveries (
  notification_id UUID NOT NULL REFERENCES notifications(id),
  channel TEXT NOT NULL CHECK (channel IN ('in_app','email')),
  status TEXT NOT NULL CHECK (status IN ('pending','sending','retry','sent','failed','suppressed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claim_id UUID,
  completed_at TIMESTAMPTZ,
  PRIMARY KEY(notification_id,channel)
);
CREATE INDEX IF NOT EXISTS notification_delivery_queue ON notification_deliveries(next_attempt_at) WHERE status IN ('pending','retry','sending');
CREATE TABLE IF NOT EXISTS monitored_events (
  event_id UUID PRIMARY KEY REFERENCES activity_logs(id)
);
CREATE INDEX IF NOT EXISTS monitoring_task_events_idx ON activity_logs(occurred_at,id)
  WHERE entity_type='task' AND action IN ('task_created','task_reassigned','block','submitted','changes_requested','approved','overridden');
CREATE OR REPLACE FUNCTION tracker_today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE coalesce((SELECT timezone FROM monitoring_settings LIMIT 1),'Asia/Kolkata'))::date
$$;
COMMIT;
