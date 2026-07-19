CREATE TABLE issue_review (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES issue(id),
  task_id TEXT REFERENCES task(id) ON DELETE SET NULL,
  retry_task_id TEXT REFERENCES task(id) ON DELETE SET NULL,
  decision TEXT NOT NULL CHECK (decision IN ('accepted','rejected')),
  criteria TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('member','system')) DEFAULT 'system',
  actor_id TEXT NOT NULL DEFAULT 'web',
  created_at DATETIME NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_issue_review_issue_created ON issue_review(issue_id, created_at DESC);
