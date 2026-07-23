import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentForgeRepository } from "@agentforge/db";
import { EventHub } from "./events.js";
import type { ProviderModelCatalog } from "./model-catalog.js";
import { Orchestrator } from "./orchestrator.js";
import { GitManager } from "./git-manager.js";
import { AgentForgeWorkflow } from "./workflow.js";

const directories: string[] = [];
const originalPath = process.env.PATH;
const originalAgentForgeDir = process.env.AGENTFORGE_DIR;
afterEach(() => {
  process.env.PATH = originalPath;
  if (originalAgentForgeDir === undefined) delete process.env.AGENTFORGE_DIR;
  else process.env.AGENTFORGE_DIR = originalAgentForgeDir;
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

const catalog: ProviderModelCatalog = {
  list: () => [{ id: "test-model", label: "Test", description: null }],
  resolve: (_provider, selection) => ({ model: selection }),
};

describe("orchestrator event persistence", () => {
  it("keeps read-only Issues on the project root and fails any repository mutation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-read-only-"));
    directories.push(directory);
    const executable = join(directory, "codex");
    const source = join(directory, "repo"); mkdirSync(source);
    writeFileSync(executable, `#!/bin/sh
printf '%s\n' "$@" > "${executable}.args"
printf '%s\n' 'forbidden' > "$PWD/forbidden.txt"
printf '%s\n' '{"type":"item.completed","item":{"id":"message","type":"agent_message","text":"done"}}'
exit 0
`);
    chmodSync(executable, 0o755);
    execFileSync("git", ["init", "-q", "-b", "main", source]);
    execFileSync("git", ["-C", source, "config", "user.email", "agentforge@example.invalid"]);
    execFileSync("git", ["-C", source, "config", "user.name", "AgentForge Test"]);
    execFileSync("git", ["-C", source, "commit", "--allow-empty", "-qm", "baseline"]);
    process.env.PATH = `${directory}:${originalPath ?? ""}`;
    process.env.AGENTFORGE_DIR = directory;

    const repository = new AgentForgeRepository({ path: join(directory, "state", "agentforge.db") });
    const git = new GitManager(repository); const workflow = new AgentForgeWorkflow(repository, git);
    const workspace = repository.ensureDefaultWorkspace();
    const project = repository.createGitProject({ workspaceId: workspace.id, title: "Read only", sourcePath: realpathSync(source), repositoryMode: "loaded", baseBranch: "main" });
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "reader", provider: "codex", model: "test-model" });
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Inspect only", executionMode: "read_only", assigneeId: agent.id });
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    const orchestrator = new Orchestrator(repository, new EventHub(), { intervalMs: 10 }, catalog, git);
    orchestrator.start();
    await waitFor(() => ["completed", "failed"].includes(repository.getTask(task.id).status));
    await orchestrator.stop();

    const failed = repository.getTask(task.id, true);
    expect(failed).toMatchObject({ status: "failed", workDir: realpathSync(source) });
    expect(failed.error).toContain("只读查询修改了项目文件");
    expect(failed.events?.find((event) => event.eventType === "delivery_evidence")?.payload).toMatchObject({ files: [{ path: "forbidden.txt", change: "added" }] });
    expect(issue.gitBranch).toBeNull();
    expect(execFileSync("git", ["-C", source, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("main");
    expect(execFileSync("sh", ["-c", `grep -F -- '--sandbox' '${executable}.args' && grep -F -- 'read-only' '${executable}.args'`], { encoding: "utf8" })).toContain("read-only");
    repository.close();
  });

  it("persists prompt, lifecycle, normalized events, raw JSON and stderr", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-provider-"));
    directories.push(directory);
    const executable = join(directory, "codex");
    const source = join(directory, "repo"); mkdirSync(source);
    writeFileSync(executable, `#!/bin/sh
printf '%s\n' '{"type":"thread.started","thread_id":"session-e2e"}'
printf '%s\n' '{"type":"item.reasoning.delta","delta":"thinking carefully"}'
printf '%s\n' '{"type":"item.started","item":{"id":"tool-1","type":"command_execution","command":"pwd"}}'
printf '%s\n' '{"type":"item.completed","item":{"id":"tool-1","type":"command_execution","aggregated_output":"/tmp"}}'
printf '%s\n' '{"type":"item.completed","item":{"id":"message-1","type":"agent_message","text":"done"}}'
printf '%s\n' '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15}}'
printf '%s\n' 'delivered by agent' > "$PWD/delivered.txt"
printf '%s\n' 'provider diagnostic' >&2
exit 0
`);
    chmodSync(executable, 0o755);
    writeFileSync(join(source, "seed.txt"), "baseline\n");
    execFileSync("git", ["init", "-q", "-b", "main", source]);
    execFileSync("git", ["-C", source, "config", "user.email", "agentforge@example.invalid"]);
    execFileSync("git", ["-C", source, "config", "user.name", "AgentForge Test"]);
    execFileSync("git", ["-C", source, "add", "seed.txt"]);
    execFileSync("git", ["-C", source, "commit", "-qm", "baseline"]);
    process.env.PATH = `${directory}:${originalPath ?? ""}`;
    process.env.AGENTFORGE_DIR = directory;

    const repository = new AgentForgeRepository({ path: join(directory, "state", "agentforge.db") });
    const git = new GitManager(repository); const workflow = new AgentForgeWorkflow(repository, git);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "executor", provider: "codex", model: "test-model" });
    const project = repository.createGitProject({ workspaceId: workspace.id, title: "Local source", sourcePath: realpathSync(source), repositoryMode: "loaded", baseBranch: "main" });
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Persist all events", description: "Run the fake provider", assigneeId: agent.id });
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    const orchestrator = new Orchestrator(repository, new EventHub(), { intervalMs: 10 }, catalog, git);
    orchestrator.start();
    await waitFor(() => ["completed", "failed"].includes(repository.getTask(task.id).status));
    await orchestrator.stop();

    const completed = repository.getTask(task.id, true);
    expect(completed.status).toBe("completed");
    expect(completed.sessionId).toBe("session-e2e");
    expect(completed.workDir).toBe(realpathSync(source));
    expect(repository.getIssue(issue.id).gitWorktreePath).toBeNull();
    expect(repository.getIssue(issue.id).status).toBe("in_review");
    const types = completed.events!.map((event) => event.eventType);
    expect(types).toEqual(expect.arrayContaining(["user_message", "task_lifecycle", "raw_provider_event", "session", "thinking", "tool_call", "tool_call_update", "message_chunk", "usage_update", "stderr", "delivery_evidence"]));
    expect(completed.events!.find((event) => event.eventType === "stderr")?.payload).toMatchObject({ text: "provider diagnostic" });
    expect(completed.events!.find((event) => event.eventType === "delivery_evidence")?.payload).toMatchObject({
      kind: "git",
      dirtyBefore: false,
      dirtyAfter: false,
      files: [{ path: "delivered.txt", change: "committed" }],
    });
    expect(completed.gitCommits).toHaveLength(1);
    expect(completed.events!.filter((event) => event.eventType === "raw_provider_event")).toHaveLength(6);
    repository.close();
  });

  it("delivers guidance sent during execution by resuming the same Agent session", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-guidance-"));
    directories.push(directory);
    const executable = join(directory, "codex");
    const counter = join(directory, "calls");
    const source = join(directory, "repo"); mkdirSync(source);
    writeFileSync(executable, `#!/bin/sh
count=0
[ -f "${counter}" ] && count=$(cat "${counter}")
count=$((count + 1))
printf '%s' "$count" > "${counter}"
if [ "$count" -eq 1 ]; then
  sleep 0.2
  printf '%s\n' '{"type":"thread.started","thread_id":"guided-session"}'
  printf '%s\n' '{"type":"item.completed","item":{"id":"message-1","type":"agent_message","text":"first step"}}'
else
  printf '%s\n' '{"type":"item.completed","item":{"id":"message-2","type":"agent_message","text":"已按补充指令继续处理"}}'
fi
exit 0
`);
    chmodSync(executable, 0o755);
    execFileSync("git", ["init", "-q", "-b", "main", source]);
    execFileSync("git", ["-C", source, "config", "user.email", "agentforge@example.invalid"]);
    execFileSync("git", ["-C", source, "config", "user.name", "AgentForge Test"]);
    execFileSync("git", ["-C", source, "commit", "--allow-empty", "-qm", "baseline"]);
    process.env.PATH = `${directory}:${originalPath ?? ""}`;
    process.env.AGENTFORGE_DIR = directory;

    const repository = new AgentForgeRepository({ path: join(directory, "state", "agentforge.db") });
    const git = new GitManager(repository); const workflow = new AgentForgeWorkflow(repository, git);
    const workspace = repository.ensureDefaultWorkspace();
    repository.createAgent({ workspaceId: workspace.id, name: "primary", provider: "codex", model: "test-model", isPrimary: true });
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "worker", provider: "codex", model: "test-model" });
    const project = repository.createGitProject({ workspaceId: workspace.id, title: "Guided", sourcePath: realpathSync(source), repositoryMode: "loaded", baseBranch: "main" });
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Continue live", assigneeId: agent.id });
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    const orchestrator = new Orchestrator(repository, new EventHub(), { intervalMs: 10 }, catalog, git);
    orchestrator.start();
    await waitFor(() => repository.getTask(task.id).status === "running");
    repository.createAgentConversationMessage(workspace.id, agent.id, issue.id, "补充失败路径测试");
    await waitFor(() => ["completed", "failed"].includes(repository.getTask(task.id).status));
    await orchestrator.stop();

    expect(repository.getTask(task.id)).toMatchObject({ status: "completed", sessionId: "guided-session" });
    expect(Number(execFileSync("cat", [counter], { encoding: "utf8" }))).toBe(2);
    expect(repository.listTaskEvents(task.id).filter((event) => event.eventType === "user_message").map((event) => JSON.stringify(event.payload)).join("\n")).toContain("补充失败路径测试");
    expect(repository.getMainAgentWorkspace(workspace.id).messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", deliveryState: "delivered", content: "补充失败路径测试" }),
      expect.objectContaining({ role: "assistant", deliveryState: "responded", content: "已按补充指令继续处理" }),
    ]));
    repository.close();
  });

  it("uses a project-local worktree only for concurrent Agents", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-shared-source-"));
    directories.push(directory);
    const executable = join(directory, "codex");
    const source = join(directory, "repo"); mkdirSync(source);
    writeFileSync(executable, `#!/bin/sh
if ! mkdir "$PWD/.agentforge-test-lock" 2>/dev/null; then
  printf '%s\n' 'concurrent write detected' >&2
  exit 7
fi
sleep 0.15
rmdir "$PWD/.agentforge-test-lock"
printf '%s\n' '{"type":"item.completed","item":{"id":"message","type":"agent_message","text":"done"}}'
exit 0
`);
    chmodSync(executable, 0o755);
    process.env.PATH = `${directory}:${originalPath ?? ""}`;
    process.env.AGENTFORGE_DIR = directory;

    execFileSync("git", ["init", "-q", "-b", "main", source]);
    execFileSync("git", ["-C", source, "config", "user.email", "agentforge@example.invalid"]);
    execFileSync("git", ["-C", source, "config", "user.name", "AgentForge Test"]);
    execFileSync("git", ["-C", source, "commit", "--allow-empty", "-qm", "baseline"]);
    const repository = new AgentForgeRepository({ path: join(directory, "state", "agentforge.db") });
    const git = new GitManager(repository); const workflow = new AgentForgeWorkflow(repository, git);
    const workspace = repository.ensureDefaultWorkspace();
    const project = repository.createGitProject({ workspaceId: workspace.id, title: "Shared repo", sourcePath: realpathSync(source), repositoryMode: "loaded", baseBranch: "main" });
    const firstAgent = repository.createAgent({ workspaceId: workspace.id, name: "first", provider: "codex", model: "test-model" });
    const secondAgent = repository.createAgent({ workspaceId: workspace.id, name: "second", provider: "codex", model: "test-model" });
    const firstIssue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "First", assigneeId: firstAgent.id });
    const secondIssue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Second", assigneeId: secondAgent.id });
    const firstTask = repository.listTasks({ issueId: firstIssue.id })[0]!;
    const secondTask = repository.listTasks({ issueId: secondIssue.id })[0]!;
    const orchestrator = new Orchestrator(repository, new EventHub(), { intervalMs: 10, maxConcurrent: 10 }, catalog, git);
    orchestrator.start();
    await waitFor(() => [firstTask.id, secondTask.id].every((id) => ["completed", "failed"].includes(repository.getTask(id).status)));
    await orchestrator.stop();

    expect(repository.getTask(firstTask.id).status, repository.getTask(firstTask.id).error ?? undefined).toBe("completed");
    expect(repository.getTask(secondTask.id).status, repository.getTask(secondTask.id).error ?? undefined).toBe("completed");
    const firstWorkDir = repository.getTask(firstTask.id).workDir!;
    const secondWorkDir = repository.getTask(secondTask.id).workDir!;
    expect(firstWorkDir).toBe(realpathSync(source));
    expect(secondWorkDir).toContain(join(source, ".agentforge", "worktrees"));
    expect(firstWorkDir).not.toBe(secondWorkDir);
    expect(repository.getIssue(firstIssue.id).gitWorktreePath).toBeNull();
    expect(repository.getIssue(secondIssue.id).gitWorktreePath).toBeNull();
    repository.close();
  });

  it("moves one Agent between project roots for sequential Tasks", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-multi-project-"));
    directories.push(directory);
    const executable = join(directory, "codex");
    writeFileSync(executable, `#!/bin/sh
printf '%s\n' "$PWD" > "$PWD/agent-cwd.txt"
printf '%s\n' '{"type":"item.completed","item":{"id":"message","type":"agent_message","text":"done"}}'
exit 0
`);
    chmodSync(executable, 0o755);
    process.env.PATH = `${directory}:${originalPath ?? ""}`;
    process.env.AGENTFORGE_DIR = directory;

    const sources = [join(directory, "first-repo"), join(directory, "second-repo")];
    for (const source of sources) {
      mkdirSync(source);
      execFileSync("git", ["init", "-q", "-b", "main", source]);
      execFileSync("git", ["-C", source, "config", "user.email", "agentforge@example.invalid"]);
      execFileSync("git", ["-C", source, "config", "user.name", "AgentForge Test"]);
      execFileSync("git", ["-C", source, "commit", "--allow-empty", "-qm", "baseline"]);
    }
    const repository = new AgentForgeRepository({ path: join(directory, "state", "agentforge.db") });
    const git = new GitManager(repository); const workflow = new AgentForgeWorkflow(repository, git);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "traveler", provider: "codex", model: "test-model" });
    const projects = sources.map((source, index) => repository.createGitProject({ workspaceId: workspace.id, title: `Project ${index + 1}`, sourcePath: realpathSync(source), repositoryMode: "loaded", baseBranch: "main" }));
    const issues = await Promise.all(projects.map((project, index) => workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: `Work ${index + 1}`, assigneeId: agent.id })));
    const tasks = issues.map((issue) => repository.listTasks({ issueId: issue.id })[0]!);
    const orchestrator = new Orchestrator(repository, new EventHub(), { intervalMs: 10, maxConcurrent: 10 }, catalog, git);
    orchestrator.start();
    await waitFor(() => tasks.every((task) => ["completed", "failed"].includes(repository.getTask(task.id).status)));
    await orchestrator.stop();

    expect(tasks.map((task) => repository.getTask(task.id).status)).toEqual(["completed", "completed"]);
    expect(tasks.map((task) => repository.getTask(task.id).workDir).sort()).toEqual(sources.map((source) => realpathSync(source)).sort());
    for (const [index, source] of sources.entries()) {
      const content = execFileSync("git", ["-C", source, "show", `${issues[index]!.gitBranch}:agent-cwd.txt`], { encoding: "utf8" }).trim();
      expect(content).toBe(realpathSync(source));
    }
    repository.close();
  });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for task completion");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
