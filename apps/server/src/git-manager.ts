import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { AgentForgeRepository, ConflictError } from "@agentforge/db";
import type { GitPreflight, Issue, Project, ProjectGitDetail, Task } from "@agentforge/shared";

const execFileAsync = promisify(execFile);
const OUTPUT_LIMIT = 16_000;

export class GitConflictError extends ConflictError {
  readonly code = "GIT_CONFLICT";
}

export class GitManager {
  constructor(readonly repository: AgentForgeRepository) {}

  async checkAvailable(): Promise<string> {
    const result = await this.run(null, ["--version"]);
    return result.stdout.trim();
  }

  async reconcileLegacyWorktrees(): Promise<void> {
    for (const workspace of this.repository.listWorkspaces()) {
      for (const project of this.repository.listProjects(workspace.id)) {
        if (!project.sourcePath || !project.gitReady || !existsSync(project.sourcePath)) continue;
        for (const issue of this.repository.listIssues(workspace.id, { projectId: project.id })) {
          if (issue.gitWorktreePath) await this.normalizeLegacyWorktree(project, issue);
        }
      }
    }
  }

  async currentHead(cwd: string): Promise<string | null> { return this.head(cwd); }
  async requiresConcurrentWorkspace(project: Project, issue: Issue): Promise<boolean> {
    this.assertReadyProject(project);
    const status = await this.tryGit(project.sourcePath!, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (!status.ok || !status.stdout.trim()) return false;
    const branch = await this.tryGit(project.sourcePath!, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    return !branch.ok || branch.stdout.trim() !== issue.gitBranch;
  }
  async assertIssueBranch(project: Project, issue: Issue): Promise<void> {
    if (!project.sourcePath || !issue.gitBranch || !(await this.refExists(project.sourcePath, issue.gitBranch))) throw new ConflictError("Issue Git 分支不存在，不能恢复");
  }

  async preflight(sourcePath: string): Promise<GitPreflight> {
    const candidate = sourcePath.trim();
    if (!isAbsolute(candidate)) throw new ConflictError("项目目录必须使用绝对路径");
    if (!existsSync(candidate) || !statSync(candidate).isDirectory()) throw new ConflictError("项目目录不存在或不是文件夹");
    const actual = realpathSync(candidate);
    const rootResult = await this.tryGit(actual, ["rev-parse", "--show-toplevel"]);
    if (!rootResult.ok) return { sourcePath: actual, suggestedTitle: basename(actual), isGit: false, initializationRequired: true, repositoryRoot: null, branch: null, head: null, clean: true, detached: false };
    const root = realpathSync(rootResult.stdout.trim());
    if (root !== actual) throw new ConflictError(`请选择 Git 仓库根目录：${root}`);
    const branchResult = await this.tryGit(actual, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const headResult = await this.tryGit(actual, ["rev-parse", "HEAD"]);
    const status = await this.runGit(actual, ["status", "--porcelain=v1", "--untracked-files=all"]);
    return { sourcePath: actual, suggestedTitle: basename(actual), isGit: true, initializationRequired: !headResult.ok, repositoryRoot: root, branch: branchResult.ok ? branchResult.stdout.trim() : null, head: headResult.ok ? headResult.stdout.trim() : null, clean: status.stdout.trim() === "", detached: !branchResult.ok };
  }

  async createManagedProject(input: { workspaceId: string; title: string; description?: string }): Promise<Project> {
    const title = validateDirectoryName(input.title);
    const path = join(this.repository.managedWorkspacesRoot(), title);
    if (existsSync(path)) throw new ConflictError(`项目目录已存在，请改用“加载已有目录”：${path}`);
    mkdirSync(path, { recursive: false });
    try {
      await this.run(null, ["init", "-b", "main", path]);
      await this.commit(path, `Initialize ${title}`, true);
      const project = this.repository.createGitProject({ ...input, title, sourcePath: realpathSync(path), repositoryMode: "managed", baseBranch: "main" });
      this.recordCompleted(project.id, "project.init", path, ["git", "init", "-b", "main", path], await this.head(path));
      return project;
    } catch (error) {
      rmSync(path, { recursive: true, force: true });
      throw error;
    }
  }

  async loadProject(input: { workspaceId: string; sourcePath: string; description?: string; initializeNonGit?: boolean }): Promise<Project> {
    let state = await this.preflight(input.sourcePath);
    if (state.initializationRequired) {
      if (!input.initializeNonGit) throw new ConflictError(state.isGit ? "该 Git 仓库尚无基线提交，请确认初始化后重试" : "该目录尚未使用 Git，请确认初始化后重试");
      if (!state.isGit) await this.run(null, ["init", "-b", "main", state.sourcePath]);
      await this.runGit(state.sourcePath, ["add", "-A"]);
      await this.commit(state.sourcePath, `Initialize ${state.suggestedTitle}`, true);
      state = await this.preflight(state.sourcePath);
    }
    if (state.detached || !state.branch) throw new ConflictError("不能加载 detached HEAD 仓库，请先切换到正常分支");
    if (!state.clean) throw new ConflictError("仓库存在未提交改动，请先提交或清理后再加载");
    const project = this.repository.createGitProject({ workspaceId: input.workspaceId, title: state.suggestedTitle, description: input.description, sourcePath: state.sourcePath, repositoryMode: "loaded", baseBranch: state.branch });
    this.recordCompleted(project.id, "project.load", state.sourcePath, ["git", "status", "--porcelain=v1"], state.head);
    return project;
  }

  async prepareIssue(project: Project, issueId: string, title: string): Promise<{ branch: string; worktreePath: null; baseCommit: string }> {
    this.assertReadyProject(project);
    const sourcePath = project.sourcePath!;
    const baseResult = await this.tryGit(sourcePath, ["rev-parse", project.baseBranch!]);
    let baseCommit = baseResult.ok ? baseResult.stdout.trim() : "";
    if (!baseCommit) baseCommit = await this.createMissingBaseline(project);
    const branch = issueBranch(issueId, title);
    const args = ["branch", branch, project.baseBranch!];
    const operation = this.repository.startGitOperation({ projectId: project.id, kind: "issue.branch.create", cwd: sourcePath, command: ["git", ...args], headBefore: baseCommit });
    try {
      const result = await this.runGit(sourcePath, args);
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: baseCommit });
      return { branch, worktreePath: null, baseCommit };
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
      throw error;
    }
  }

  async prepareTaskWorkspace(project: Project, issue: Issue, concurrent: boolean): Promise<string> {
    this.assertReadyProject(project);
    if (!issue.gitBranch) throw new ConflictError("Issue 尚未完成 Git 分支设置");
    if (!(await this.refExists(project.sourcePath!, issue.gitBranch))) throw new ConflictError("Issue Git 分支不存在，不能重建 worktree");

    const preserved = await this.normalizeLegacyWorktree(project, issue);
    if (preserved) return preserved;
    if (concurrent) return this.createProjectWorktree(project, this.repository.getIssue(issue.id));

    const sourcePath = project.sourcePath!;
    const branch = await this.tryGit(sourcePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const currentBranch = branch.ok ? branch.stdout.trim() : null;
    const status = await this.runGit(sourcePath, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (status.stdout.trim() && currentBranch !== issue.gitBranch) throw new ConflictError(`项目根目录存在 ${currentBranch ?? "detached HEAD"} 的未提交改动，不能切换到 ${issue.gitBranch}`);
    if (currentBranch === issue.gitBranch) return realpathSync(sourcePath);
    const args = ["switch", issue.gitBranch];
    const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, kind: "issue.branch.checkout", cwd: sourcePath, command: ["git", ...args], headBefore: await this.head(sourcePath) });
    try {
      const result = await this.runGit(sourcePath, args);
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: await this.head(sourcePath) });
      this.repository.setIssueWorktreePath(issue.id, null);
      return realpathSync(sourcePath);
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
      throw error;
    }
  }

  async prepareReadOnlyWorkspace(project: Project): Promise<string> {
    this.assertReadyProject(project);
    const sourcePath = project.sourcePath!;
    const status = await this.runGit(sourcePath, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (status.stdout.trim()) throw new ConflictError("只读查询要求项目根目录工作树干净，请先提交或清理现有改动");
    const branch = await this.runGit(sourcePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (branch.stdout.trim() !== project.baseBranch) await this.runGit(sourcePath, ["switch", project.baseBranch!]);
    return realpathSync(sourcePath);
  }

  async removeUnstartedIssueBranch(project: Project, issue: Issue): Promise<void> {
    if (!project.sourcePath || !issue.gitBranch) return;
    if (issue.gitWorktreePath) throw new ConflictError("Issue 已有并发工作目录，不能切换为只读查询");
    const branchHead = await this.tryGit(project.sourcePath, ["rev-parse", issue.gitBranch]);
    if (!branchHead.ok) return;
    if (!issue.gitBaseCommit || branchHead.stdout.trim() !== issue.gitBaseCommit) throw new ConflictError("Issue 分支已有提交，不能切换为只读查询");
    const current = await this.tryGit(project.sourcePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (current.ok && current.stdout.trim() === issue.gitBranch) await this.runGit(project.sourcePath, ["switch", project.baseBranch!]);
    await this.runGit(project.sourcePath, ["branch", "-D", issue.gitBranch]);
  }

  async releaseTaskWorkspace(project: Project, issue: Issue, workDir: string): Promise<void> {
    if (!project.sourcePath || !existsSync(workDir)) return;
    const status = await this.tryGit(workDir, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (!status.ok || status.stdout.trim()) return;
    if (realpathSync(workDir) !== realpathSync(project.sourcePath)) {
      await this.removeIssueWorktree(project, this.repository.getIssue(issue.id), false);
      return;
    }
    const branch = await this.tryGit(project.sourcePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (!branch.ok || branch.stdout.trim() === project.baseBranch) return;
    const args = ["switch", project.baseBranch!];
    const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, kind: "issue.branch.release", cwd: project.sourcePath, command: ["git", ...args], headBefore: await this.head(project.sourcePath) });
    try {
      const result = await this.runGit(project.sourcePath, args);
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: await this.head(project.sourcePath) });
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
      throw error;
    }
  }

  async rollbackPreparedIssue(project: Project, git: { branch: string; worktreePath: string | null }): Promise<void> {
    if (project.sourcePath && git.worktreePath && existsSync(git.worktreePath)) await this.tryGit(project.sourcePath, ["worktree", "remove", "--force", git.worktreePath]);
    if (project.sourcePath) await this.tryGit(project.sourcePath, ["branch", "-D", git.branch]);
  }

  async finalizeTask(project: Project, issue: Issue, task: Task, worktree: string, succeeded: boolean, headBefore: string | null): Promise<{ headAfter: string | null; commits: Array<{ sha: string; subject: string; authorName: string | null; authoredAt: string | null; systemGenerated: boolean }> }> {
    let generatedCommit: string | null = null;
    if (succeeded) {
      const status = await this.runGit(worktree, ["status", "--porcelain=v1", "--untracked-files=all"]);
      if (status.stdout.trim()) {
        await this.runGit(worktree, ["add", "-A"]);
        const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, taskId: task.id, kind: "task.commit", cwd: worktree, command: ["git", "commit", "-m", taskCommitMessage(issue, task)], headBefore });
        try {
          const result = await this.commit(worktree, taskCommitMessage(issue, task), false);
          generatedCommit = await this.head(worktree);
          this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: generatedCommit });
        } catch (error) {
          this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
          throw error;
        }
      }
    }
    const headAfter = await this.head(worktree);
    const commits = headBefore && headAfter && headBefore !== headAfter ? await this.commitsBetween(worktree, headBefore, headAfter, generatedCommit) : [];
    this.repository.saveTaskGitResult(task.id, headBefore, headAfter, commits);
    return { headAfter, commits };
  }

  async mergeIssue(project: Project, issue: Issue): Promise<{ before: string; mergeCommit: string }> {
    this.assertReadyProject(project);
    if (!issue.gitBranch) throw new ConflictError("Issue 没有 Git 分支");
    const sourcePath = project.sourcePath!;
    const status = await this.runGit(sourcePath, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (status.stdout.trim()) throw new ConflictError("项目主工作树存在未提交改动，暂时不能验收合并");
    const currentBranch = (await this.runGit(sourcePath, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
    if (currentBranch !== project.baseBranch) await this.runGit(sourcePath, ["switch", project.baseBranch!]);
    const before = (await this.head(sourcePath))!;
    const args = ["merge", "--no-ff", issue.gitBranch, "-m", `Merge AgentForge Issue ${issue.id.slice(0, 8)}: ${issue.title}`];
    const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, kind: "issue.merge", cwd: sourcePath, command: ["git", ...args], headBefore: before });
    try {
      const result = await this.runGit(sourcePath, args);
      const mergeCommit = (await this.head(sourcePath))!;
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: mergeCommit });
      return { before, mergeCommit };
    } catch (error) {
      await this.tryGit(sourcePath, ["merge", "--abort"]);
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error), headAfter: await this.head(sourcePath) });
      throw new GitConflictError(`Git 合并失败：${errorMessage(error)}`);
    }
  }

  async compensateMerge(project: Project, expectedMergeCommit: string, before: string): Promise<void> {
    if (!project.sourcePath || await this.head(project.sourcePath) !== expectedMergeCommit) return;
    const status = await this.runGit(project.sourcePath, ["status", "--porcelain=v1"]);
    if (!status.stdout.trim()) await this.runGit(project.sourcePath, ["reset", "--hard", before]);
  }

  async removeIssueWorktree(project: Project, issue: Issue, discardDirty = false): Promise<boolean> {
    if (!project.sourcePath || !issue.gitWorktreePath) return false;
    if (!existsSync(issue.gitWorktreePath)) {
      this.repository.setIssueWorktreePath(issue.id, null);
      return false;
    }
    if (realpathSync(issue.gitWorktreePath) === realpathSync(project.sourcePath)) throw new ConflictError("拒绝将项目根目录当作 worktree 删除");
    const status = await this.tryGit(issue.gitWorktreePath, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (status.ok && status.stdout.trim() && !discardDirty) throw new ConflictError("Issue worktree 存在未提交改动；请明确确认丢弃后重试");
    const args = ["worktree", "remove", ...(discardDirty ? ["--force"] : []), issue.gitWorktreePath];
    const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, kind: "issue.worktree.remove", cwd: project.sourcePath, command: ["git", ...args] });
    try {
      const result = await this.runGit(project.sourcePath, args);
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: await this.head(project.sourcePath) });
      this.repository.setIssueWorktreePath(issue.id, null);
      return true;
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
      throw error;
    }
  }

  async deleteMergedBranch(project: Project, issue: Issue): Promise<boolean> {
    if (!project.sourcePath || !project.baseBranch || !issue.gitBranch || !(await this.refExists(project.sourcePath, issue.gitBranch))) return false;
    const ancestor = await this.tryGit(project.sourcePath, ["merge-base", "--is-ancestor", issue.gitBranch, project.baseBranch]);
    if (!ancestor.ok) return false;
    const args = ["branch", "-d", issue.gitBranch];
    const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, kind: "issue.branch.delete", cwd: project.sourcePath, command: ["git", ...args], headBefore: await this.head(project.sourcePath) });
    try {
      const result = await this.runGit(project.sourcePath, args);
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: await this.head(project.sourcePath) });
      return true;
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error), headAfter: await this.head(project.sourcePath) });
      throw error;
    }
  }

  async projectGitDetail(project: Project, limit = 30, offset = 0): Promise<ProjectGitDetail> {
    const operations = this.repository.listGitOperations(project.id, limit, offset);
    const activeWork = this.repository.listProjectActiveWork(project.id);
    const issues = [...this.repository.listIssues(project.workspaceId, { projectId: project.id }), ...this.repository.listIssues(project.workspaceId, { projectId: project.id, deleted: true })];
    if (!project.sourcePath || !existsSync(project.sourcePath)) return { available: false, sourcePath: project.sourcePath, repositoryMode: project.repositoryMode, baseBranch: project.baseBranch, currentBranch: null, head: null, clean: false, activeWork, issues: issues.map(issueGitSummary), operations: operations.items, totalOperations: operations.total, hasMore: offset + limit < operations.total };
    const branch = await this.tryGit(project.sourcePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const status = await this.tryGit(project.sourcePath, ["status", "--porcelain=v1", "--untracked-files=all"]);
    return { available: true, sourcePath: project.sourcePath, repositoryMode: project.repositoryMode, baseBranch: project.baseBranch, currentBranch: branch.ok ? branch.stdout.trim() : null, head: await this.head(project.sourcePath), clean: status.ok && !status.stdout.trim(), activeWork, issues: issues.map(issueGitSummary), operations: operations.items, totalOperations: operations.total, hasMore: offset + limit < operations.total };
  }

  async removeManagedRepository(project: Project): Promise<boolean> {
    if (project.repositoryMode !== "managed" || !project.sourcePath || !existsSync(project.sourcePath)) return false;
    const root = realpathSync(this.repository.managedWorkspacesRoot());
    const target = realpathSync(project.sourcePath);
    const fromRoot = relative(root, target);
    if (!fromRoot || fromRoot.startsWith("..") || isAbsolute(fromRoot)) throw new ConflictError("拒绝删除 AgentForge 工作区之外的仓库");
    rmSync(target, { recursive: true, force: true });
    return true;
  }

  private async createProjectWorktree(project: Project, issue: Issue): Promise<string> {
    const sourcePath = project.sourcePath!;
    const worktreePath = join(sourcePath, ".agentforge", "worktrees", issue.id);
    await this.ensureProjectWorktreeIgnored(sourcePath);
    mkdirSync(dirname(worktreePath), { recursive: true });
    if (existsSync(worktreePath)) throw new ConflictError(`项目内并发 worktree 路径已存在：${worktreePath}`);
    const args = ["worktree", "add", worktreePath, issue.gitBranch!];
    const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, kind: "issue.worktree.create", cwd: sourcePath, command: ["git", ...args], headBefore: await this.head(sourcePath) });
    try {
      const result = await this.runGit(sourcePath, args);
      const actual = realpathSync(worktreePath);
      this.repository.setIssueWorktreePath(issue.id, actual);
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: await this.head(actual) });
      return actual;
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
      throw error;
    }
  }

  private async normalizeLegacyWorktree(project: Project, issue: Issue): Promise<string | null> {
    if (!issue.gitWorktreePath) return null;
    if (!existsSync(issue.gitWorktreePath)) {
      this.repository.setIssueWorktreePath(issue.id, null);
      return null;
    }
    const sourcePath = project.sourcePath!;
    const stored = realpathSync(issue.gitWorktreePath);
    const localRoot = join(sourcePath, ".agentforge", "worktrees");
    if (isWithin(localRoot, stored)) return stored;
    const status = await this.tryGit(stored, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (!status.ok || !status.stdout.trim()) {
      await this.removeIssueWorktree(project, issue, false);
      return null;
    }
    await this.ensureProjectWorktreeIgnored(sourcePath);
    const target = join(localRoot, issue.id);
    mkdirSync(dirname(target), { recursive: true });
    if (existsSync(target)) throw new ConflictError(`项目内迁移目标已存在：${target}`);
    const args = ["worktree", "move", stored, target];
    const operation = this.repository.startGitOperation({ projectId: project.id, issueId: issue.id, kind: "issue.worktree.move", cwd: sourcePath, command: ["git", ...args], headBefore: await this.head(stored) });
    try {
      const result = await this.runGit(sourcePath, args);
      const actual = realpathSync(target);
      this.repository.setIssueWorktreePath(issue.id, actual);
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: await this.head(actual) });
      return actual;
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
      throw error;
    }
  }

  private async ensureProjectWorktreeIgnored(sourcePath: string): Promise<void> {
    const result = await this.runGit(sourcePath, ["rev-parse", "--git-path", "info/exclude"]);
    const exclude = isAbsolute(result.stdout.trim()) ? result.stdout.trim() : resolve(sourcePath, result.stdout.trim());
    mkdirSync(dirname(exclude), { recursive: true });
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!current.split(/\r?\n/).includes("/.agentforge/")) appendFileSync(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}/.agentforge/\n`);
  }

  private assertReadyProject(project: Project): void {
    if (project.deletedAt) throw new ConflictError("已删除项目不能执行 Git 操作");
    if (!project.gitReady || !project.sourcePath || !project.baseBranch) throw new ConflictError("项目尚未完成 Git 设置");
    if (!existsSync(project.sourcePath)) throw new ConflictError("项目 Git 仓库不存在");
  }

  private async commitsBetween(cwd: string, before: string, after: string, generated: string | null): Promise<Array<{ sha: string; subject: string; authorName: string | null; authoredAt: string | null; systemGenerated: boolean }>> {
    const list = await this.runGit(cwd, ["rev-list", "--reverse", `${before}..${after}`]);
    const result = [];
    for (const sha of list.stdout.trim().split(/\s+/).filter(Boolean)) {
      const shown = await this.runGit(cwd, ["show", "-s", "--format=%H%x00%s%x00%an%x00%aI", sha]);
      const [commitSha, subject, authorName, authoredAt] = shown.stdout.trim().split("\0");
      result.push({ sha: commitSha!, subject: subject ?? "", authorName: authorName || null, authoredAt: authoredAt || null, systemGenerated: commitSha === generated });
    }
    return result;
  }

  private async commit(cwd: string, message: string, allowEmpty: boolean): Promise<{ stdout: string; stderr: string }> {
    const name = await this.tryGit(cwd, ["config", "user.name"]);
    const email = await this.tryGit(cwd, ["config", "user.email"]);
    const identity = name.ok && name.stdout.trim() && email.ok && email.stdout.trim() ? [] : ["-c", "user.name=AgentForge", "-c", "user.email=agentforge@local"];
    return this.runGit(cwd, [...identity, "commit", ...(allowEmpty ? ["--allow-empty"] : []), "-m", message]);
  }

  private async createMissingBaseline(project: Project): Promise<string> {
    const sourcePath = project.sourcePath!;
    const branch = await this.tryGit(sourcePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (!branch.ok || branch.stdout.trim() !== project.baseBranch) throw new ConflictError(`Git 基准分支 ${project.baseBranch} 不存在，请先修复项目仓库`);
    const status = await this.runGit(sourcePath, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (status.stdout.trim()) throw new ConflictError("Git 仓库尚无基线提交且存在未提交文件，请先提交这些文件后再创建 Issue");
    const operation = this.repository.startGitOperation({ projectId: project.id, kind: "project.baseline.create", cwd: sourcePath, command: ["git", "commit", "--allow-empty", "-m", `Initialize ${project.title}`] });
    try {
      const result = await this.commit(sourcePath, `Initialize ${project.title}`, true);
      const head = await this.head(sourcePath);
      if (!head) throw new ConflictError("Git 仓库没有可用的基线提交");
      this.repository.finishGitOperation(operation, { ok: true, stdout: result.stdout, stderr: result.stderr, headAfter: head });
      return head;
    } catch (error) {
      this.repository.finishGitOperation(operation, { ok: false, stderr: errorMessage(error) });
      if (error instanceof ConflictError) throw error;
      throw new ConflictError(`创建 Git 基线提交失败：${errorMessage(error)}`);
    }
  }

  private recordCompleted(projectId: string, kind: string, cwd: string, command: string[], headAfter: string | null): void {
    const id = this.repository.startGitOperation({ projectId, kind, cwd, command });
    this.repository.finishGitOperation(id, { ok: true, headAfter });
  }

  private async refExists(cwd: string, ref: string): Promise<boolean> { return (await this.tryGit(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${ref}`])).ok; }
  private async head(cwd: string): Promise<string | null> { const result = await this.tryGit(cwd, ["rev-parse", "HEAD"]); return result.ok ? result.stdout.trim() : null; }
  private runGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> { return this.run(cwd, ["-C", cwd, ...args]); }
  private async tryGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    try { return { ok: true, ...await this.runGit(cwd, args) }; } catch (error) { const value = error as { stdout?: string; stderr?: string }; return { ok: false, stdout: value.stdout ?? "", stderr: value.stderr ?? errorMessage(error) }; }
  }
  private async run(_cwd: string | null, args: string[]): Promise<{ stdout: string; stderr: string }> {
    try {
      const result = await execFileAsync("git", args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
      return { stdout: String(result.stdout ?? "").slice(-OUTPUT_LIMIT), stderr: String(result.stderr ?? "").slice(-OUTPUT_LIMIT) };
    } catch (error) {
      const value = error as Error & { stdout?: string; stderr?: string };
      value.message = String(value.stderr || value.stdout || value.message).trim();
      throw value;
    }
  }
}

function validateDirectoryName(value: string): string {
  const name = value.trim();
  if (!name || name === "." || name === ".." || /[\/\\\0]/.test(name)) throw new ConflictError("项目名称不能包含路径分隔符或特殊目录名");
  return name;
}
function issueBranch(id: string, title: string): string { const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "work"; return `agentforge/issue-${id.replaceAll("-", "").slice(0, 8)}-${slug}`; }
function taskCommitMessage(issue: Issue, task: Task): string { return `agentforge(issue-${issue.id.slice(0, 8)}): ${issue.title}\n\nTask: ${task.id}`; }
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function issueGitSummary(issue: Issue): ProjectGitDetail["issues"][number] {
  const worktreeExists = Boolean(issue.gitWorktreePath && existsSync(issue.gitWorktreePath));
  return { id: issue.id, title: issue.title, executionMode: issue.executionMode, branch: issue.gitBranch, worktreePath: worktreeExists ? issue.gitWorktreePath : null, worktreeExists, mergedCommit: issue.gitMergedCommit };
}
function isWithin(root: string, target: string): boolean { const value = relative(resolve(root), resolve(target)); return value === "" || (!value.startsWith("..") && !isAbsolute(value)); }
