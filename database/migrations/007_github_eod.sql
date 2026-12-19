CREATE TABLE IF NOT EXISTS github_eod_summaries (
  workspace_id UUID NOT NULL REFERENCES tracker_workspace(id),
  reporting_day DATE NOT NULL,
  repository TEXT NOT NULL,
  cutoff TIMESTAMPTZ NOT NULL,
  commits JSONB NOT NULL,
  PRIMARY KEY (workspace_id, reporting_day)
);
