CREATE TABLE agent_greeting (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agent(id),
  prompt TEXT NOT NULL,
  response TEXT,
  error TEXT,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  duration_ms INTEGER NOT NULL,
  created_at DATETIME NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_agent_greeting_agent_created
  ON agent_greeting(agent_id, created_at DESC);
