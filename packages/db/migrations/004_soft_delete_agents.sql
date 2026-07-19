ALTER TABLE agent ADD COLUMN deleted_at DATETIME;
CREATE INDEX IF NOT EXISTS idx_agent_workspace_deleted ON agent(workspace_id, deleted_at, created_at DESC);
