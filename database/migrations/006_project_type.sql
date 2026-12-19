ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS project_type TEXT CHECK (project_type IN ('internal', 'client'));
