ALTER TABLE github_eod_summaries
  ADD COLUMN IF NOT EXISTS pull_requests JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS brief JSONB,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'legacy'
    CHECK (status IN ('legacy', 'pending', 'generated', 'no_activity')),
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
