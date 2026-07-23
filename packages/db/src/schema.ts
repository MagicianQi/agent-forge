import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const workspaces = sqliteTable("workspace", {
  id: text("id").primaryKey(), name: text("name").notNull(), description: text("description"), createdAt: text("created_at").notNull(),
});
export const members = sqliteTable("member", {
  id: text("id").primaryKey(), name: text("name").notNull(), email: text("email"), avatarUrl: text("avatar_url"), createdAt: text("created_at").notNull(),
});
export const agents = sqliteTable("agent", {
  id: text("id").primaryKey(), workspaceId: text("workspace_id").notNull(), name: text("name").notNull(), provider: text("provider").notNull(), model: text("model").notNull(), contextWindow: integer("context_window").notNull(), instructions: text("instructions"), taskAffinity: text("task_affinity"), status: text("status").notNull(), runtimeConfig: text("runtime_config").notNull(), ownerId: text("owner_id"), createdAt: text("created_at").notNull(), deletedAt: text("deleted_at"), isPrimary: integer("is_primary").notNull(),
});

export const mainAgentMessages = sqliteTable("main_agent_message", {
  id: text("id").primaryKey(), workspaceId: text("workspace_id").notNull(), agentId: text("agent_id").notNull(), role: text("role").notNull(), content: text("content").notNull(), status: text("status").notNull(), sessionId: text("session_id"), error: text("error"), createdAt: text("created_at").notNull(),
});

export const mainAgentToolCalls = sqliteTable("main_agent_tool_call", {
  id: text("id").primaryKey(), messageId: text("message_id").notNull(), name: text("name").notNull(), argumentsJson: text("arguments_json").notNull(), resultJson: text("result_json"), status: text("status").notNull(), createdAt: text("created_at").notNull(), completedAt: text("completed_at"),
});
export const agentQuotas = sqliteTable("agent_quota", {
  id: text("id").primaryKey(), agentId: text("agent_id").notNull(), planType: text("plan_type").notNull(), quotaLimit: integer("quota_limit"), quotaUsed: integer("quota_used").notNull(), windowStart: text("window_start"), windowEnd: text("window_end"), updatedAt: text("updated_at").notNull(),
});
export const agentGreetings = sqliteTable("agent_greeting", {
  id: text("id").primaryKey(), agentId: text("agent_id").notNull(), prompt: text("prompt").notNull(), response: text("response"), error: text("error"), ok: integer("ok").notNull(), durationMs: integer("duration_ms").notNull(), createdAt: text("created_at").notNull(),
});
export const projects = sqliteTable("project", {
  id: text("id").primaryKey(), workspaceId: text("workspace_id").notNull(), title: text("title").notNull(), description: text("description"), sourcePath: text("source_path"), repositoryMode: text("repository_mode"), baseBranch: text("base_branch"), status: text("status").notNull(), leadType: text("lead_type"), leadId: text("lead_id"), createdAt: text("created_at").notNull(), deletedAt: text("deleted_at"), deleteBatchId: text("delete_batch_id"), deletedByType: text("deleted_by_type"),
});
export const issues = sqliteTable("issue", {
  id: text("id").primaryKey(), workspaceId: text("workspace_id").notNull(), projectId: text("project_id"), title: text("title").notNull(), description: text("description"), status: text("status").notNull(), priority: text("priority").notNull(), assigneeType: text("assignee_type"), assigneeId: text("assignee_id"), creatorType: text("creator_type").notNull(), creatorId: text("creator_id").notNull(), parentIssueId: text("parent_issue_id"), position: real("position"), dueDate: text("due_date"), acceptanceCriteria: text("acceptance_criteria").notNull(), executionMode: text("execution_mode").notNull(), gitBranch: text("git_branch"), gitWorktreePath: text("git_worktree_path"), gitBaseCommit: text("git_base_commit"), gitMergedCommit: text("git_merged_commit"), gitMergedAt: text("git_merged_at"), createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(), deletedAt: text("deleted_at"), deleteBatchId: text("delete_batch_id"), deletedByType: text("deleted_by_type"),
});
export const issueReviews = sqliteTable("issue_review", {
  id: text("id").primaryKey(), issueId: text("issue_id").notNull(), taskId: text("task_id"), retryTaskId: text("retry_task_id"), decision: text("decision").notNull(), criteria: text("criteria").notNull(), evidenceJson: text("evidence_json"), note: text("note"), actorType: text("actor_type").notNull(), actorId: text("actor_id").notNull(), createdAt: text("created_at").notNull(),
});
export const tasks = sqliteTable("task", {
  id: text("id").primaryKey(), agentId: text("agent_id").notNull(), issueId: text("issue_id").notNull(), status: text("status").notNull(), priority: integer("priority"), triggerCommentId: text("trigger_comment_id"), sessionId: text("session_id"), workDir: text("work_dir"), gitHeadBefore: text("git_head_before"), gitHeadAfter: text("git_head_after"), dispatchedAt: text("dispatched_at"), startedAt: text("started_at"), completedAt: text("completed_at"), error: text("error"), result: text("result"), createdAt: text("created_at").notNull(), deletedAt: text("deleted_at"), deleteBatchId: text("delete_batch_id"), deletedByType: text("deleted_by_type"),
});
export const taskGitCommits = sqliteTable("task_git_commit", {
  id: text("id").primaryKey(), taskId: text("task_id").notNull(), commitSha: text("commit_sha").notNull(), ordinal: integer("ordinal").notNull(), subject: text("subject").notNull(), authorName: text("author_name"), authoredAt: text("authored_at"), systemGenerated: integer("system_generated").notNull(), createdAt: text("created_at").notNull(),
});
export const gitOperations = sqliteTable("git_operation", {
  id: text("id").primaryKey(), projectId: text("project_id").notNull(), issueId: text("issue_id"), taskId: text("task_id"), kind: text("kind").notNull(), status: text("status").notNull(), cwd: text("cwd").notNull(), commandJson: text("command_json").notNull(), stdout: text("stdout"), stderr: text("stderr"), headBefore: text("head_before"), headAfter: text("head_after"), createdAt: text("created_at").notNull(), completedAt: text("completed_at"),
});
export const taskEvents = sqliteTable("task_event", {
  id: text("id").primaryKey(), taskId: text("task_id").notNull(), eventType: text("event_type").notNull(), payload: text("payload").notNull(), createdAt: text("created_at").notNull(),
});
export const comments = sqliteTable("comment", {
  id: text("id").primaryKey(), issueId: text("issue_id").notNull(), authorType: text("author_type").notNull(), authorId: text("author_id").notNull(), content: text("content").notNull(), type: text("type").notNull(), parentId: text("parent_id"), createdAt: text("created_at").notNull(),
});
export const activities = sqliteTable("activity_log", {
  id: text("id").primaryKey(), workspaceId: text("workspace_id").notNull(), issueId: text("issue_id"), actorType: text("actor_type").notNull(), actorId: text("actor_id").notNull(), action: text("action").notNull(), metadata: text("metadata").notNull(), createdAt: text("created_at").notNull(),
});
export const runtimeCaches = sqliteTable("runtime_cache", {
  key: text("key").primaryKey(), value: text("value").notNull(), updatedAt: text("updated_at").notNull(),
});
