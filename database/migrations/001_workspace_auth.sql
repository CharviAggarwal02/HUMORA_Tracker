BEGIN;

ALTER TABLE users ADD COLUMN workspace_roles TEXT[] NOT NULL DEFAULT '{}'
  CHECK (workspace_roles IN (
    ARRAY[]::TEXT[], ARRAY['admin'], ARRAY['reporter'],
    ARRAY['project_manager'], ARRAY['reporter','project_manager']
  ));

CREATE UNIQUE INDEX users_single_admin ON users ((1))
  WHERE workspace_roles = ARRAY['admin'];

CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);

COMMIT;
