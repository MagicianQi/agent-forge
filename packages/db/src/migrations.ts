export const migrations = [
  {
    version: 1,
    name: "001_init",
    sql: `
CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, avatar_url TEXT, created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS member_workspace (member_id TEXT NOT NULL REFERENCES member(id), workspace_id TEXT NOT NULL REFERENCES workspace(id), role TEXT NOT NULL CHECK (role IN ('owner','admin','member')) DEFAULT 'member', PRIMARY KEY (member_id, workspace_id));
CREATE TABLE IF NOT EXISTS agent (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id), name TEXT NOT NULL, provider TEXT NOT NULL CHECK (provider IN ('claude','codex')), model TEXT NOT NULL, context_window INTEGER NOT NULL, instructions TEXT, task_affinity TEXT, status TEXT NOT NULL CHECK (status IN ('idle','working','blocked','error','offline')) DEFAULT 'idle', runtime_config TEXT NOT NULL DEFAULT '{}', owner_id TEXT REFERENCES member(id), created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS agent_quota (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), plan_type TEXT NOT NULL CHECK (plan_type IN ('token_pool','five_hour','weekly','unlimited')), quota_limit INTEGER, quota_used INTEGER NOT NULL DEFAULT 0, window_start DATETIME, window_end DATETIME, updated_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS project (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id), title TEXT NOT NULL, description TEXT, status TEXT NOT NULL CHECK (status IN ('planned','in_progress','paused','completed','cancelled')) DEFAULT 'planned', lead_type TEXT CHECK (lead_type IN ('member','agent')), lead_id TEXT, created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS issue (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id), project_id TEXT REFERENCES project(id), title TEXT NOT NULL, description TEXT, status TEXT NOT NULL CHECK (status IN ('backlog','todo','in_progress','in_review','done','blocked','cancelled')) DEFAULT 'backlog', priority TEXT NOT NULL CHECK (priority IN ('urgent','high','medium','low','none')) DEFAULT 'medium', assignee_type TEXT CHECK (assignee_type IN ('member','agent')), assignee_id TEXT, creator_type TEXT NOT NULL CHECK (creator_type IN ('member','agent','system')), creator_id TEXT NOT NULL, parent_issue_id TEXT REFERENCES issue(id), position REAL DEFAULT 0, due_date DATETIME, acceptance_criteria TEXT DEFAULT '[]', created_at DATETIME NOT NULL DEFAULT (datetime('now')), updated_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS task (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent(id), issue_id TEXT NOT NULL REFERENCES issue(id), status TEXT NOT NULL CHECK (status IN ('queued','dispatched','running','completed','failed','cancelled')) DEFAULT 'queued', priority INTEGER DEFAULT 0, trigger_comment_id TEXT REFERENCES comment(id), session_id TEXT, work_dir TEXT, dispatched_at DATETIME, started_at DATETIME, completed_at DATETIME, error TEXT, result TEXT, created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS task_event (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES task(id), event_type TEXT NOT NULL, payload TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS comment (id TEXT PRIMARY KEY, issue_id TEXT NOT NULL REFERENCES issue(id), author_type TEXT NOT NULL CHECK (author_type IN ('member','agent','system')), author_id TEXT NOT NULL, content TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('comment','status_change','progress_update','system')) DEFAULT 'comment', parent_id TEXT REFERENCES comment(id), created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS issue_subscriber (issue_id TEXT NOT NULL REFERENCES issue(id), member_id TEXT NOT NULL REFERENCES member(id), PRIMARY KEY (issue_id, member_id));
CREATE TABLE IF NOT EXISTS activity_log (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id), issue_id TEXT REFERENCES issue(id), actor_type TEXT NOT NULL CHECK (actor_type IN ('member','agent','system')), actor_id TEXT NOT NULL, action TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at DATETIME NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_agent_workspace ON agent(workspace_id); CREATE INDEX IF NOT EXISTS idx_agent_status ON agent(status); CREATE INDEX IF NOT EXISTS idx_issue_workspace ON issue(workspace_id); CREATE INDEX IF NOT EXISTS idx_issue_status ON issue(status); CREATE INDEX IF NOT EXISTS idx_issue_assignee ON issue(assignee_type, assignee_id); CREATE INDEX IF NOT EXISTS idx_task_agent ON task(agent_id); CREATE INDEX IF NOT EXISTS idx_task_issue ON task(issue_id); CREATE INDEX IF NOT EXISTS idx_task_status ON task(status); CREATE INDEX IF NOT EXISTS idx_comment_issue ON comment(issue_id); CREATE INDEX IF NOT EXISTS idx_activity_issue ON activity_log(issue_id); CREATE INDEX IF NOT EXISTS idx_task_event_task ON task_event(task_id);`,
  },
  { version: 2, name: "002_node_baseline", sql: `CREATE INDEX IF NOT EXISTS idx_project_workspace ON project(workspace_id); CREATE INDEX IF NOT EXISTS idx_activity_workspace ON activity_log(workspace_id, created_at DESC); CREATE INDEX IF NOT EXISTS idx_task_active ON task(agent_id, issue_id, status);` },
  { version: 3, name: "003_max_agent_context_window", sql: "UPDATE agent SET context_window = 1000000;" },
  { version: 4, name: "004_soft_delete_agents", sql: "ALTER TABLE agent ADD COLUMN deleted_at DATETIME; CREATE INDEX IF NOT EXISTS idx_agent_workspace_deleted ON agent(workspace_id, deleted_at, created_at DESC);" },
  {
    version: 5,
    name: "005_agent_greeting_history",
    sql: `CREATE TABLE agent_greeting (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agent(id),
      prompt TEXT NOT NULL,
      response TEXT,
      error TEXT,
      ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
      duration_ms INTEGER NOT NULL,
      created_at DATETIME NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX idx_agent_greeting_agent_created ON agent_greeting(agent_id, created_at DESC);`,
  },
  { version: 6, name: "006_project_source_path", sql: "ALTER TABLE project ADD COLUMN source_path TEXT;" },
  {
    version: 7,
    name: "007_issue_reviews",
    sql: `CREATE TABLE issue_review (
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
    CREATE INDEX idx_issue_review_issue_created ON issue_review(issue_id, created_at DESC);`,
  },
  {
    version: 8,
    name: "008_git_project_lifecycle",
    sql: `ALTER TABLE project ADD COLUMN repository_mode TEXT CHECK (repository_mode IN ('managed','loaded'));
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
    CREATE TABLE task_git_commit (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES task(id), commit_sha TEXT NOT NULL, ordinal INTEGER NOT NULL, subject TEXT NOT NULL, author_name TEXT, authored_at DATETIME, system_generated INTEGER NOT NULL DEFAULT 0 CHECK (system_generated IN (0,1)), created_at DATETIME NOT NULL DEFAULT (datetime('now')), UNIQUE(task_id, commit_sha));
    CREATE TABLE git_operation (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id), issue_id TEXT REFERENCES issue(id), task_id TEXT REFERENCES task(id), kind TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','interrupted')), cwd TEXT NOT NULL, command_json TEXT NOT NULL DEFAULT '[]', stdout TEXT, stderr TEXT, head_before TEXT, head_after TEXT, created_at DATETIME NOT NULL DEFAULT (datetime('now')), completed_at DATETIME);
    CREATE INDEX idx_project_workspace_deleted ON project(workspace_id, deleted_at, created_at DESC);
    CREATE INDEX idx_issue_workspace_deleted ON issue(workspace_id, deleted_at, updated_at DESC);
    CREATE INDEX idx_task_deleted ON task(deleted_at, created_at DESC);
    CREATE INDEX idx_task_git_commit_task ON task_git_commit(task_id, ordinal);
    CREATE INDEX idx_git_operation_project_created ON git_operation(project_id, created_at DESC);
    CREATE INDEX idx_git_operation_issue ON git_operation(issue_id, created_at DESC);
    UPDATE project SET repository_mode = CASE WHEN source_path IS NOT NULL THEN 'loaded' ELSE NULL END WHERE repository_mode IS NULL;`,
  },
  {
    version: 9,
    name: "009_runtime_cache",
    sql: `CREATE TABLE runtime_cache (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at DATETIME NOT NULL
    );`,
  },
  {
    version: 10,
    name: "010_default_agent_permissions",
    sql: `UPDATE agent
      SET runtime_config = CASE provider
        WHEN 'codex' THEN '{"permissionMode":"yolo"}'
        ELSE '{"permissionMode":"bypassPermissions"}'
      END
      WHERE runtime_config = '{}';`,
  },
  {
    version: 11,
    name: "011_acceptance_evidence_snapshot",
    sql: "ALTER TABLE issue_review ADD COLUMN evidence_json TEXT;",
  },
] as const;
