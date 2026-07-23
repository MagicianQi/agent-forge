import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentForgeRepository } from "@agentforge/db";
import { GitManager } from "./git-manager.js";
import { AgentForgeWorkflow } from "./workflow.js";

const directories: string[] = [];
afterEach(() => { while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true }); });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "agentforge-git-manager-")); directories.push(root);
  const repository = new AgentForgeRepository({ path: join(root, "agentforge.db") });
  const git = new GitManager(repository);
  return { root, repository, git, workflow: new AgentForgeWorkflow(repository, git), workspace: repository.ensureDefaultWorkspace() };
}

describe("Git project lifecycle", () => {
  it("runs read-only Issues on the base branch without creating or merging a branch", async () => {
    const { repository, git, workflow, workspace } = setup();
    const project = await workflow.createProject({ workspaceId: workspace.id, mode: "create", title: "Read Only Repo" });
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "reader", provider: "codex", model: "test" });
    const branchesBefore = execFileSync("git", ["-C", project.sourcePath!, "branch", "--format=%(refname:short)"], { encoding: "utf8" });
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Explain architecture", executionMode: "read_only", assigneeId: agent.id });

    expect(issue).toMatchObject({ executionMode: "read_only", gitBranch: null, gitBaseCommit: null });
    expect(await git.prepareReadOnlyWorkspace(project)).toBe(realpathSync(project.sourcePath!));
    expect(execFileSync("git", ["-C", project.sourcePath!, "branch", "--format=%(refname:short)"], { encoding: "utf8" })).toBe(branchesBefore);

    const task = repository.listTasks({ issueId: issue.id })[0]!;
    repository.updateTaskStatus(task.id, "completed");
    const headBefore = await git.currentHead(project.sourcePath!);
    const accepted = await workflow.acceptIssue(issue.id, "analysis verified", []);
    expect(accepted.issue).toMatchObject({ status: "done", gitMergedCommit: null });
    expect(await git.currentHead(project.sourcePath!)).toBe(headBefore);
    expect(execFileSync("git", ["-C", project.sourcePath!, "branch", "--format=%(refname:short)"], { encoding: "utf8" })).toBe(branchesBefore);
    repository.close();
  });

  it("creates a managed repository, commits Task work and merges an accepted Issue", async () => {
    const { repository, git, workflow, workspace } = setup();
    const project = await workflow.createProject({ workspaceId: workspace.id, mode: "create", title: "Delivery Repo" });
    expect(project.sourcePath).toBe(realpathSync(join(repository.managedWorkspacesRoot(), "Delivery Repo")));
    expect(project).toMatchObject({ repositoryMode: "managed", baseBranch: "main", gitReady: true });
    expect((await git.preflight(project.sourcePath!))).toMatchObject({ isGit: true, branch: "main", clean: true });

    const agent = repository.createAgent({ workspaceId: workspace.id, name: "builder", provider: "codex", model: "test" });
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Add feature", assigneeId: agent.id, acceptanceCriteria: ["file exists"] });
    expect(issue.gitBranch).toMatch(/^agentforge\/issue-/);
    expect(issue.gitWorktreePath).toBeNull();
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    const workDir = await git.prepareTaskWorkspace(project, issue, false);
    expect(workDir).toBe(realpathSync(project.sourcePath!));
    expect(execFileSync("git", ["-C", project.sourcePath!, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe(issue.gitBranch);
    writeFileSync(join(workDir, "feature.txt"), "delivered\n");
    const before = await git.currentHead(workDir);
    const finalized = await git.finalizeTask(project, issue, task, workDir, true, before);
    expect(finalized.commits).toHaveLength(1);
    expect(finalized.commits[0]!.systemGenerated).toBe(true);
    await git.releaseTaskWorkspace(project, issue, workDir);
    expect(execFileSync("git", ["-C", project.sourcePath!, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("main");
    repository.updateTaskStatus(task.id, "completed");

    const accepted = await workflow.acceptIssue(issue.id, "done", ["file exists"]);
    expect(accepted.issue.gitMergedCommit).toBeTruthy();
    expect(repository.getIssue(issue.id).gitWorktreePath).toBeNull();
    expect(existsSync(join(project.sourcePath!, "feature.txt"))).toBe(true);
    expect(execFileSync("git", ["-C", project.sourcePath!, "log", "-1", "--pretty=%P"], { encoding: "utf8" }).trim().split(/\s+/)).toHaveLength(2);
    expect(execFileSync("git", ["-C", project.sourcePath!, "branch", "--list", issue.gitBranch!], { encoding: "utf8" }).trim()).toBe("");
    expect(repository.listGitOperations(project.id, 20, 0).items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "issue.branch.delete", status: "succeeded", issueId: issue.id })]));
    repository.close();
  });

  it("requires confirmation for non-Git directories and imports a clean repository", async () => {
    const { root, repository, git, workflow, workspace } = setup();
    const source = join(root, "existing-app");
    await import("node:fs/promises").then((fs) => fs.mkdir(source));
    writeFileSync(join(source, "README.md"), "existing\n");
    expect(await git.preflight(source)).toMatchObject({ isGit: false, initializationRequired: true, suggestedTitle: "existing-app" });
    await expect(workflow.createProject({ workspaceId: workspace.id, mode: "load", sourcePath: source })).rejects.toThrow("确认初始化");
    const project = await workflow.createProject({ workspaceId: workspace.id, mode: "load", sourcePath: source, initializeNonGit: true });
    expect(project).toMatchObject({ title: "existing-app", repositoryMode: "loaded", baseBranch: "main" });
    expect(execFileSync("git", ["-C", source, "status", "--porcelain"], { encoding: "utf8" })).toBe("");
    repository.close();
  });

  it("initializes an unborn Git repository before importing it", async () => {
    const { root, repository, git, workflow, workspace } = setup();
    const source = join(root, "unborn-repository");
    await import("node:fs/promises").then((fs) => fs.mkdir(source));
    execFileSync("git", ["init", source]);
    writeFileSync(join(source, "README.md"), "baseline\n");

    expect(await git.preflight(source)).toMatchObject({ isGit: true, initializationRequired: true, head: null });
    await expect(workflow.createProject({ workspaceId: workspace.id, mode: "load", sourcePath: source })).rejects.toThrow("尚无基线提交");
    const project = await workflow.createProject({ workspaceId: workspace.id, mode: "load", sourcePath: source, initializeNonGit: true });
    expect(await git.currentHead(source)).toBeTruthy();
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "First issue" });
    expect(issue.gitBranch).toMatch(/^agentforge\/issue-/);
    repository.close();
  });

  it("repairs a previously imported clean unborn repository when creating an Issue", async () => {
    const { root, repository, git, workflow, workspace } = setup();
    const source = join(root, "legacy-unborn-repository");
    await import("node:fs/promises").then((fs) => fs.mkdir(source));
    execFileSync("git", ["init", source]);
    const branch = execFileSync("git", ["-C", source, "symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const project = repository.createGitProject({ workspaceId: workspace.id, title: "Legacy unborn", sourcePath: realpathSync(source), repositoryMode: "loaded", baseBranch: branch });

    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Repair baseline" });

    expect(await git.currentHead(source)).toBe(issue.gitBaseCommit);
    expect(repository.listGitOperations(project.id, 10, 0).items.some((operation) => operation.kind === "project.baseline.create" && operation.status === "succeeded")).toBe(true);
    repository.close();
  });

  it("moves a dirty legacy worktree into its project during startup reconciliation", async () => {
    const { root, repository, git, workflow, workspace } = setup();
    const project = await workflow.createProject({ workspaceId: workspace.id, mode: "create", title: "Legacy Worktree" });
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Preserve work" });
    const legacyPath = join(root, "old-global-worktree");
    execFileSync("git", ["-C", project.sourcePath!, "worktree", "add", legacyPath, issue.gitBranch!]);
    writeFileSync(join(legacyPath, "unfinished.txt"), "keep me\n");
    repository.setIssueWorktreePath(issue.id, realpathSync(legacyPath));

    await git.reconcileLegacyWorktrees();

    const migrated = repository.getIssue(issue.id).gitWorktreePath;
    expect(migrated).toBe(realpathSync(join(project.sourcePath!, ".agentforge", "worktrees", issue.id)));
    expect(existsSync(legacyPath)).toBe(false);
    expect(existsSync(join(migrated!, "unfinished.txt"))).toBe(true);
    repository.close();
  });

  it("cascades soft deletion and restores only the matching batch", async () => {
    const { repository, workflow, workspace } = setup();
    const project = await workflow.createProject({ workspaceId: workspace.id, mode: "create", title: "Trash Flow" });
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "worker", provider: "codex", model: "test" });
    const issue = await workflow.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Delete tree", assigneeId: agent.id });
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    repository.updateTaskStatus(task.id, "cancelled");
    repository.deleteTask(task.id);
    repository.deleteProject(project.id);
    expect(repository.listProjects(workspace.id)).toHaveLength(0);
    expect(repository.listProjects(workspace.id, true)[0]).toMatchObject({ issueCount: 1, completedCount: 0 });
    expect(repository.listIssues(workspace.id, { deleted: true })[0]).toMatchObject({ deletedByType: "project" });
    expect(repository.getIssueDetail(issue.id).tasks[0]).toMatchObject({ id: task.id, deletedByType: "task" });
    repository.restoreProject(project.id);
    expect(repository.getIssue(issue.id).deletedAt).toBeNull();
    expect(repository.getTask(task.id).deletedAt).toBeTruthy();
    repository.close();
  });
});
