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
  {
    version: 12,
    name: "012_issue_execution_mode",
    sql: `ALTER TABLE issue ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'change' CHECK (execution_mode IN ('change','read_only'));
    CREATE INDEX idx_issue_execution_mode ON issue(execution_mode, deleted_at, updated_at DESC);`,
  },
  {
    version: 13,
    name: "013_primary_agent_conversations",
    sql: `ALTER TABLE agent ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1));
    CREATE UNIQUE INDEX idx_agent_workspace_primary ON agent(workspace_id) WHERE is_primary=1 AND deleted_at IS NULL;
    CREATE TABLE main_agent_message (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace(id),
      agent_id TEXT NOT NULL REFERENCES agent(id),
      role TEXT NOT NULL CHECK (role IN ('user','assistant')),
      content TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','completed','failed')),
      session_id TEXT,
      error TEXT,
      created_at DATETIME NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE main_agent_tool_call (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES main_agent_message(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      arguments_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT,
      status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      completed_at DATETIME
    );
    CREATE INDEX idx_main_agent_message_workspace_created ON main_agent_message(workspace_id, created_at);
    CREATE INDEX idx_main_agent_tool_message_created ON main_agent_tool_call(message_id, created_at);`,
  },
  {
    version: 14,
    name: "014_agent_conversation_guidance",
    sql: `ALTER TABLE main_agent_message ADD COLUMN issue_id TEXT REFERENCES issue(id) ON DELETE SET NULL;
    ALTER TABLE main_agent_message ADD COLUMN task_id TEXT REFERENCES task(id) ON DELETE SET NULL;
    ALTER TABLE main_agent_message ADD COLUMN delivery_state TEXT CHECK (delivery_state IN ('queued','delivered','responded'));
    CREATE INDEX idx_agent_conversation_task_delivery ON main_agent_message(task_id, delivery_state, created_at);
    CREATE INDEX idx_agent_conversation_workspace_created ON main_agent_message(workspace_id, created_at);`,
  },
  {
    version: 15,
    name: "015_persistent_multi_agent_chat",
    sql: `CREATE TABLE chat_room (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES project(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK (kind IN ('lobby','project')),
      title TEXT NOT NULL,
      archived_at DATETIME,
      created_at DATETIME NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX idx_chat_room_lobby ON chat_room(workspace_id) WHERE kind='lobby';
    CREATE UNIQUE INDEX idx_chat_room_project ON chat_room(project_id) WHERE project_id IS NOT NULL;
    CREATE INDEX idx_chat_room_workspace ON chat_room(workspace_id, archived_at, created_at);

    CREATE TABLE chat_participant (
      room_id TEXT NOT NULL REFERENCES chat_room(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
      joined_at DATETIME NOT NULL DEFAULT (datetime('now')),
      removed_at DATETIME,
      PRIMARY KEY (room_id, agent_id)
    );
    CREATE INDEX idx_chat_participant_agent ON chat_participant(agent_id, removed_at);

    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES chat_room(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      author_type TEXT NOT NULL CHECK (author_type IN ('user','agent','system')),
      author_agent_id TEXT REFERENCES agent(id) ON DELETE SET NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','awaiting_selection')),
      reply_to_id TEXT REFERENCES chat_message(id) ON DELETE SET NULL,
      root_message_id TEXT NOT NULL,
      issue_id TEXT REFERENCES issue(id) ON DELETE SET NULL,
      task_id TEXT REFERENCES task(id) ON DELETE SET NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      updated_at DATETIME NOT NULL DEFAULT (datetime('now')),
      UNIQUE(room_id, sequence)
    );
    CREATE INDEX idx_chat_message_room_sequence ON chat_message(room_id, sequence DESC);
    CREATE INDEX idx_chat_message_root_sequence ON chat_message(root_message_id, sequence);
    CREATE INDEX idx_chat_message_issue ON chat_message(issue_id, sequence);

    CREATE TABLE chat_mention (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES chat_message(id) ON DELETE CASCADE,
      agent_id TEXT REFERENCES agent(id) ON DELETE SET NULL,
      position INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','skipped')),
      response_message_id TEXT REFERENCES chat_message(id) ON DELETE SET NULL,
      error TEXT,
      hop_count INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      updated_at DATETIME NOT NULL DEFAULT (datetime('now')),
      UNIQUE(message_id, position)
    );
    CREATE INDEX idx_chat_mention_queue ON chat_mention(status, created_at, position);

    CREATE TABLE chat_tool_call (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES chat_message(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      arguments_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT,
      status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      completed_at DATETIME
    );
    CREATE INDEX idx_chat_tool_message_created ON chat_tool_call(message_id, created_at);

    CREATE TABLE chat_agent_state (
      room_id TEXT NOT NULL REFERENCES chat_room(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
      provider_session_id TEXT,
      last_seen_sequence INTEGER NOT NULL DEFAULT 0,
      memory_summary TEXT,
      updated_at DATETIME NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (room_id, agent_id)
    );

    INSERT INTO chat_room (id,workspace_id,kind,title,created_at)
      SELECT 'lobby-' || id,id,'lobby','工作区大厅',created_at FROM workspace;
    INSERT INTO chat_participant (room_id,agent_id,joined_at)
      SELECT 'lobby-' || workspace_id,id,created_at FROM agent WHERE deleted_at IS NULL;
    INSERT INTO chat_message
      (id,room_id,sequence,author_type,author_agent_id,content,status,root_message_id,issue_id,task_id,metadata_json,created_at,updated_at)
      SELECT 'legacy-' || id,
        'lobby-' || workspace_id,
        ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY created_at,rowid),
        CASE role WHEN 'user' THEN 'user' ELSE 'agent' END,
        CASE role WHEN 'assistant' THEN agent_id ELSE NULL END,
        content,
        CASE status WHEN 'pending' THEN 'running' ELSE status END,
        'legacy-' || id,
        issue_id,
        task_id,
        json_object('legacyMainAgentMessageId',id,'sessionId',session_id,'error',error,'deliveryState',delivery_state),
        created_at,
        created_at
      FROM main_agent_message;
    INSERT INTO chat_tool_call (id,message_id,name,arguments_json,result_json,status,created_at,completed_at)
      SELECT 'legacy-' || id,'legacy-' || message_id,name,arguments_json,result_json,status,created_at,completed_at
      FROM main_agent_tool_call;
    UPDATE agent SET is_primary=0;`,
  },
  {
    version: 16,
    name: "016_chat_tool_confirmation",
    sql: `ALTER TABLE chat_tool_call RENAME TO chat_tool_call_legacy;
    CREATE TABLE chat_tool_call (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES chat_message(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      arguments_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT,
      status TEXT NOT NULL CHECK (status IN ('awaiting_confirmation','running','completed','failed','cancelled')),
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      completed_at DATETIME
    );
    INSERT INTO chat_tool_call (id,message_id,name,arguments_json,result_json,status,created_at,completed_at)
      SELECT id,message_id,name,arguments_json,result_json,status,created_at,completed_at FROM chat_tool_call_legacy;
    DROP TABLE chat_tool_call_legacy;
    CREATE INDEX idx_chat_tool_message_created ON chat_tool_call(message_id, created_at);`,
  },
  {
    version: 17,
    name: "017_chat_session_mode_project_context",
    sql: `ALTER TABLE chat_room ADD COLUMN mode TEXT NOT NULL DEFAULT('conversation') CHECK (mode IN ('conversation','discussion','planning','execution','monitoring','review'));
    ALTER TABLE chat_room ADD COLUMN mode_state TEXT NOT NULL DEFAULT('{}');
    ALTER TABLE chat_message ADD COLUMN mode TEXT;
    CREATE TABLE project_context (
      project_id TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
      compressed_summary TEXT NOT NULL DEFAULT '',
      message_count INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME NOT NULL DEFAULT (datetime('now'))
    );`,
  },
  {
    version: 18,
    name: "018_primary_agent_orchestration",
    sql: `CREATE TABLE primary_agent_config (
      agent_id TEXT PRIMARY KEY REFERENCES agent(id) ON DELETE CASCADE,
      system_context TEXT NOT NULL DEFAULT '',
      skills_json TEXT NOT NULL DEFAULT '[]',
      tools_json TEXT NOT NULL DEFAULT '{}',
      discussion_json TEXT NOT NULL DEFAULT '{}',
      planning_json TEXT NOT NULL DEFAULT '{}',
      review_json TEXT NOT NULL DEFAULT '{}',
      monitoring_json TEXT NOT NULL DEFAULT '{}',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at DATETIME NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE orchestration_run (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      primary_agent_id TEXT NOT NULL REFERENCES agent(id),
      source_message_id TEXT REFERENCES main_agent_message(id) ON DELETE SET NULL,
      status TEXT NOT NULL CHECK (status IN ('planning','queued','running','paused','blocked','completed','failed','cancelled')),
      phase TEXT NOT NULL CHECK (phase IN ('discussion','planning','execution','review','completed')),
      summary TEXT,
      error TEXT,
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      updated_at DATETIME NOT NULL DEFAULT (datetime('now')),
      completed_at DATETIME
    );
    CREATE TABLE orchestration_node (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES orchestration_run(id) ON DELETE CASCADE,
      issue_id TEXT REFERENCES issue(id) ON DELETE SET NULL,
      task_id TEXT REFERENCES task(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT,
      type TEXT NOT NULL CHECK (type IN ('plan','task','review','milestone')),
      status TEXT NOT NULL CHECK (status IN ('discussing','planned','blocked','ready','running','review','completed','failed','cancelled')),
      priority INTEGER NOT NULL DEFAULT 0,
      agent_id TEXT REFERENCES agent(id) ON DELETE SET NULL,
      review_status TEXT NOT NULL CHECK (review_status IN ('pending','passed','failed','skipped')) DEFAULT 'pending',
      retry_count INTEGER NOT NULL DEFAULT 0,
      parallel INTEGER NOT NULL DEFAULT 0 CHECK (parallel IN (0,1)),
      error TEXT,
      result TEXT,
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      updated_at DATETIME NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE orchestration_edge (
      run_id TEXT NOT NULL REFERENCES orchestration_run(id) ON DELETE CASCADE,
      from_node_id TEXT NOT NULL REFERENCES orchestration_node(id) ON DELETE CASCADE,
      to_node_id TEXT NOT NULL REFERENCES orchestration_node(id) ON DELETE CASCADE,
      PRIMARY KEY (run_id, from_node_id, to_node_id),
      CHECK (from_node_id != to_node_id)
    );
    CREATE INDEX idx_orchestration_run_workspace_status ON orchestration_run(workspace_id, status, updated_at DESC);
    CREATE INDEX idx_orchestration_node_run_status ON orchestration_node(run_id, status, priority DESC);
    CREATE INDEX idx_orchestration_node_task ON orchestration_node(task_id);
    INSERT INTO primary_agent_config (agent_id, system_context, skills_json, tools_json, discussion_json, planning_json, review_json, monitoring_json)
      SELECT id, '', '[]', '{}', '{"requiredQuestions":[],"cutoff":"用户目标、范围和验收标准明确后进入执行","autoProceed":true}', '{"defaultConcurrency":"serial","requiredFields":["title","description","priority","agentId"]}', '{"nodeReview":"always","finalReview":true,"maxRetries":1}', '{"timeoutMinutes":60,"escalateAfterFailures":2,"pauseOnBlocked":true}' FROM agent WHERE is_primary=1;`,
  },
] as const;
