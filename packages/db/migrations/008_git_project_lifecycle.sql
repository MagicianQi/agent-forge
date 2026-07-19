ALTER TABLE project ADD COLUMN repository_mode TEXT CHECK (repository_mode IN ('managed','loaded'));
ALTER TABLE project ADD COLUMN base_branch TEXT;
ALTER TABLE project ADD COLUMN deleted_at DATETIME;
ALTER TABLE project ADD COLUMN delete_batch_id TEXT;
ALTER TABLE project ADD COLUMN deleted_by_type TEXT;

ALTER TABLE issue ADD COLUMN git_branch TEXT;
ALTER TABLE issue ADD COLUMN git_worktree_path TEXT;
ALTER TABLE issue ADD COLUMN git_base_commit TEXT;
ALTER TABLE issue ADD COLUMN git_merged_commit TEXT;
ALTER TABLE issue ADD COLUMN git_merged_at DATETIME;
ALTER TABLE issue ADD COLUMN deleted_at DATETIME;
ALTER TABLE issue ADD COLUMN delete_batch_id TEXT;
ALTER TABLE issue ADD COLUMN deleted_by_type TEXT;

ALTER TABLE task ADD COLUMN git_head_before TEXT;
ALTER TABLE task ADD COLUMN git_head_after TEXT;
ALTER TABLE task ADD COLUMN deleted_at DATETIME;
ALTER TABLE task ADD COLUMN delete_batch_id TEXT;
ALTER TABLE task ADD COLUMN deleted_by_type TEXT;

CREATE TABLE task_git_commit (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES task(id),
  commit_sha TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  subject TEXT NOT NULL,
  author_name TEXT,
  authored_at DATETIME,
  system_generated INTEGER NOT NULL DEFAULT 0 CHECK (system_generated IN (0,1)),
  created_at DATETIME NOT NULL DEFAULT (datetime('now')),
  UNIQUE(task_id, commit_sha)
);

CREATE TABLE git_operation (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id),
  issue_id TEXT REFERENCES issue(id),
  task_id TEXT REFERENCES task(id),
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','interrupted')),
  cwd TEXT NOT NULL,
  command_json TEXT NOT NULL DEFAULT '[]',
  stdout TEXT,
  stderr TEXT,
  head_before TEXT,
  head_after TEXT,
  created_at DATETIME NOT NULL DEFAULT (datetime('now')),
  completed_at DATETIME
);

CREATE INDEX idx_project_workspace_deleted ON project(workspace_id, deleted_at, created_at DESC);
CREATE INDEX idx_issue_workspace_deleted ON issue(workspace_id, deleted_at, updated_at DESC);
CREATE INDEX idx_task_deleted ON task(deleted_at, created_at DESC);
CREATE INDEX idx_task_git_commit_task ON task_git_commit(task_id, ordinal);
CREATE INDEX idx_git_operation_project_created ON git_operation(project_id, created_at DESC);
CREATE INDEX idx_git_operation_issue ON git_operation(issue_id, created_at DESC);

UPDATE project
SET repository_mode = CASE WHEN source_path IS NOT NULL THEN 'loaded' ELSE NULL END
WHERE repository_mode IS NULL;
