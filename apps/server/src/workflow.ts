import { existsSync } from "node:fs";
import { AgentForgeRepository, ConflictError } from "@agentforge/db";
import type { AcceptanceCriterionResult, IssueCreateInput, IssueUpdateInput, PermanentDeleteResult, Project, ProjectCreateInput } from "@agentforge/shared";
import { GitManager } from "./git-manager.js";

export class AgentForgeWorkflow {
  constructor(readonly repository: AgentForgeRepository, readonly git: GitManager) {}

  async createProject(input: ProjectCreateInput): Promise<Project> {
    if ((input.mode ?? (input.sourcePath ? "load" : "create")) === "load") {
      if (!input.sourcePath) throw new ConflictError("请填写要加载的项目目录");
      return this.git.loadProject({ workspaceId: input.workspaceId, sourcePath: input.sourcePath, description: input.description, initializeNonGit: input.initializeNonGit });
    }
    if (!input.title) throw new ConflictError("请填写项目名称");
    return this.git.createManagedProject({ workspaceId: input.workspaceId, title: input.title, description: input.description });
  }

  async createIssue(input: IssueCreateInput) {
    if (!input.projectId) {
      if (input.assigneeId) throw new ConflictError("无项目 Issue 不能分配 Agent；请先选择 Git 项目");
      return this.repository.createIssue(input);
    }
    const project = this.repository.getProject(input.projectId);
    if (!project.gitReady) throw new ConflictError("项目尚未完成 Git 设置");
    if ((input.executionMode ?? "change") === "read_only") return this.repository.createIssue(input);
    const id = crypto.randomUUID();
    const prepared = await this.git.prepareIssue(project, id, input.title);
    try { return this.repository.createIssue(input, { id, ...prepared }); }
    catch (error) { await this.git.rollbackPreparedIssue(project, prepared); throw error; }
  }

  async updateIssue(id: string, input: IssueUpdateInput) {
    const current = this.repository.getIssue(id);
    if (input.assigneeId && !(input.projectId ?? current.projectId)) throw new ConflictError("无项目 Issue 不能分配 Agent；请先选择 Git 项目");
    if (input.projectId && input.projectId !== current.projectId) {
      const project = this.repository.getProject(input.projectId);
      if ((input.executionMode ?? current.executionMode) === "read_only") return this.repository.updateIssue(id, input);
      const prepared = await this.git.prepareIssue(project, current.id, input.title ?? current.title);
      try {
        const updated = this.repository.updateIssue(id, input);
        return this.repository.setIssueGit(updated.id, prepared);
      } catch (error) { await this.git.rollbackPreparedIssue(project, prepared); throw error; }
    }
    if (input.executionMode && input.executionMode !== current.executionMode && current.projectId) {
      const project = this.repository.getProject(current.projectId);
      if (input.executionMode === "change") {
        const prepared = await this.git.prepareIssue(project, current.id, input.title ?? current.title);
        try {
          const updated = this.repository.updateIssue(id, input);
          return this.repository.setIssueGit(updated.id, prepared);
        } catch (error) { await this.git.rollbackPreparedIssue(project, prepared); throw error; }
      }
      await this.git.removeUnstartedIssueBranch(project, current);
      const updated = this.repository.updateIssue(id, input);
      return this.repository.clearIssueGit(updated.id);
    }
    return this.repository.updateIssue(id, input);
  }

  async acceptIssue(id: string, note: string | undefined, criteria: string[], results?: AcceptanceCriterionResult[]) {
    const issue = this.repository.getIssue(id);
    if (!issue.projectId) throw new ConflictError("无项目 Issue 不能执行 Git 验收");
    const project = this.repository.getProject(issue.projectId);
    if (this.repository.hasActiveProjectTask(project.id)) throw new ConflictError("项目仍有排队或执行中的 Task，请等待完成后再验收合并");
    const prepared = this.repository.prepareIssueAcceptance(id, results, criteria, note);
    if (issue.executionMode === "read_only") return this.repository.acceptIssue(id, note, criteria, null, results, prepared);
    const merged = await this.git.mergeIssue(project, issue);
    let result;
    try {
      result = this.repository.acceptIssue(id, note, criteria, merged.mergeCommit, results, prepared);
    } catch (error) {
      await this.git.compensateMerge(project, merged.mergeCommit, merged.before);
      throw error;
    }
    try {
      await this.git.removeIssueWorktree(project, result.issue, false);
      await this.git.deleteMergedBranch(project, result.issue);
    } catch (error) {
      this.repository.logActivity(issue.workspaceId, issue.id, "system", "git", "issue.git_cleanup_failed", { message: error instanceof Error ? error.message : String(error), branch: issue.gitBranch });
    }
    return result;
  }

  async restoreProject(id: string) {
    const project = this.repository.getProject(id);
    if (!project.sourcePath || !existsSync(project.sourcePath)) throw new ConflictError("项目 Git 仓库不存在，不能恢复");
    const state = await this.git.preflight(project.sourcePath);
    if (!state.isGit || state.branch !== project.baseBranch || !state.clean) throw new ConflictError("项目仓库必须存在、干净且位于原基准分支才能恢复");
    return this.repository.restoreProject(id);
  }

  async restoreIssue(id: string) {
    const issue = this.repository.getIssue(id);
    if (issue.deletedByType === "project") throw new ConflictError("请从已删除项目恢复该 Issue");
    if (issue.executionMode === "change" && issue.projectId && !issue.gitMergedCommit) await this.git.assertIssueBranch(this.repository.getProject(issue.projectId), issue);
    return this.repository.restoreIssue(id);
  }

  async permanentlyDeleteIssue(id: string, discardDirtyWorktrees = false): Promise<PermanentDeleteResult> {
    const issue = this.repository.getIssue(id);
    if (!issue.projectId) return this.repository.permanentlyDeleteIssueRecord(id);
    const project = this.repository.getProject(issue.projectId);
    const removed = await this.git.removeIssueWorktree(project, issue, discardDirtyWorktrees);
    const branchDeleted = await this.git.deleteMergedBranch(project, issue);
    const result = this.repository.permanentlyDeleteIssueRecord(id);
    return { ...result, removedWorktreeCount: removed ? 1 : 0, preservedBranches: branchDeleted || !issue.gitBranch ? [] : [issue.gitBranch] };
  }

  async permanentlyDeleteProject(id: string, options: { discardDirtyWorktrees?: boolean; deleteRepository?: boolean }): Promise<PermanentDeleteResult> {
    const project = this.repository.getProject(id);
    if (!project.deletedAt) throw new ConflictError("请先删除项目，再执行彻底删除");
    if (options.deleteRepository && project.repositoryMode !== "managed") throw new ConflictError("外部加载仓库不能由 AgentForge 删除");
    const issues = this.repository.listIssues(project.workspaceId, { projectId: id, deleted: true });
    let removedWorktreeCount = 0;
    const preservedBranches: string[] = [];
    for (const issue of issues) {
      if (await this.git.removeIssueWorktree(project, issue, Boolean(options.discardDirtyWorktrees))) removedWorktreeCount += 1;
      if (!(await this.git.deleteMergedBranch(project, issue)) && issue.gitBranch) preservedBranches.push(issue.gitBranch);
    }
    const result = this.repository.permanentlyDeleteProjectRecord(id);
    const repositoryDeleted = options.deleteRepository ? await this.git.removeManagedRepository(project) : false;
    return { ...result, removedWorktreeCount, repositoryDeleted, preservedBranches: repositoryDeleted ? [] : preservedBranches };
  }
}
