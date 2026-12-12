BEGIN;
SELECT pg_advisory_xact_lock(103);
DO $migration$
BEGIN
IF to_regclass('tracker_workspace') IS NOT NULL THEN
  RETURN;
END IF;
CREATE TABLE IF NOT EXISTS tracker_workspace (
  id UUID PRIMARY KEY DEFAULT '00000000-0000-4000-8000-000000000001'
    CHECK (id = '00000000-0000-4000-8000-000000000001')
);
INSERT INTO tracker_workspace DEFAULT VALUES ON CONFLICT DO NOTHING;

ALTER TABLE projects ADD COLUMN IF NOT EXISTS primary_manager_id UUID;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS manager_id UUID;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE project_members ADD COLUMN project_visibility BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE project_members ADD COLUMN reporting_manager_id UUID;
ALTER TABLE project_members ADD CONSTRAINT reporting_manager_membership FOREIGN KEY (project_id, reporting_manager_id)
  REFERENCES project_members(project_id,user_id);
ALTER TABLE users ADD COLUMN can_create_projects BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE projects p SET primary_manager_id = (
  SELECT user_id FROM project_members m WHERE m.project_id=p.id AND m.role IN ('project_manager','owner')
  ORDER BY (m.role='project_manager') DESC, m.joined_at, m.user_id LIMIT 1
) WHERE primary_manager_id IS NULL;
UPDATE tasks t SET manager_id=p.primary_manager_id FROM projects p
WHERE p.id=t.project_id AND t.manager_id IS NULL AND t.version=0;

-- Existing projects without manager membership stay readable until an admin assigns ownership.
ALTER TABLE projects DROP CONSTRAINT IF EXISTS project_requires_primary_manager;
ALTER TABLE projects ADD CONSTRAINT project_requires_primary_manager
  CHECK (status = 'archived' OR primary_manager_id IS NOT NULL) NOT VALID;

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK
  (status IN ('todo','in_progress','in_review','blocked','changes_required','done','cancelled'));
ALTER TABLE projects DROP CONSTRAINT IF EXISTS primary_manager_membership;
ALTER TABLE projects ADD CONSTRAINT primary_manager_membership FOREIGN KEY (id,primary_manager_id)
  REFERENCES project_members(project_id,user_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS task_manager_membership;
ALTER TABLE tasks ADD CONSTRAINT task_manager_membership FOREIGN KEY (project_id,manager_id)
  REFERENCES project_members(project_id,user_id);
ALTER TABLE tasks ADD CONSTRAINT task_assignee_membership FOREIGN KEY (project_id,assignee_id)
  REFERENCES project_members(project_id,user_id) NOT VALID;

CREATE TABLE IF NOT EXISTS activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES tracker_workspace(id),
  project_id UUID,
  task_id UUID,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  actor_id UUID,
  action TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  previous_values JSONB,
  new_values JSONB,
  reason TEXT,
  correlation_id UUID NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_project_time ON activity_logs(project_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS activity_task_time ON activity_logs(task_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS task_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id),
  actor_id UUID NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('submitted','approved','changes_requested','overridden')),
  note TEXT,
  evidence_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS deadline_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id),
  requested_by UUID NOT NULL REFERENCES users(id),
  requested_date DATE NOT NULL,
  reason TEXT NOT NULL,
  decision TEXT CHECK (decision IN ('approved','rejected','superseded')),
  decided_by UUID REFERENCES users(id),
  decision_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_deadline_request ON deadline_requests(task_id) WHERE decision IS NULL;

CREATE TABLE task_action_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id),
  requested_by UUID NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('cancel','reopen')),
  reason TEXT NOT NULL,
  decision TEXT CHECK (decision IN ('approved','rejected','superseded')),
  decided_by UUID REFERENCES users(id),
  decision_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_pending_task_action_request ON task_action_requests(task_id) WHERE decision IS NULL;

CREATE TABLE task_dependencies (
  task_id UUID NOT NULL REFERENCES tasks(id),
  depends_on_task_id UUID NOT NULL REFERENCES tasks(id),
  PRIMARY KEY(task_id,depends_on_task_id),
  CHECK(task_id <> depends_on_task_id)
);

CREATE TABLE IF NOT EXISTS tracker_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL,
  project_id UUID REFERENCES projects(id),
  invited_by UUID NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '7 days',
  accepted_at TIMESTAMPTZ
);
END;
$migration$;
COMMIT;
