import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { lstat, readFile, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import type { DeliveryEvidence, DeliveryFileChange } from "@agentforge/shared";

interface FileState { path: string; status: string; hash: string | null; previousPath: string | null }
interface WorkspaceSnapshot {
  kind: "git" | "filesystem";
  workDir: string;
  repositoryRoot: string | null;
  branch: string | null;
  head: string | null;
  files: FileState[];
  truncated: boolean;
}

const MAX_FILES = 10_000;
const MAX_HASH_BYTES = 2 * 1024 * 1024;
const IGNORED_DIRECTORIES = new Set([".git", "node_modules"]);

export async function captureWorkspaceSnapshot(workDir: string): Promise<WorkspaceSnapshot> {
  const repositoryRoot = (await runGit(workDir, ["rev-parse", "--show-toplevel"]))?.trim() || null;
  if (!repositoryRoot) return captureFilesystemSnapshot(workDir);
  const [branchText, headText, statusText] = await Promise.all([
    runGit(workDir, ["branch", "--show-current"]),
    runGit(workDir, ["rev-parse", "HEAD"]),
    runGit(workDir, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."]),
  ]);
  const entries = parseGitStatus(statusText ?? "");
  const files: FileState[] = [];
  for (const entry of entries) files.push({ ...entry, hash: await hashPath(join(workDir, entry.path)) });
  return { kind: "git", workDir, repositoryRoot, branch: branchText?.trim() || null, head: headText?.trim() || null, files, truncated: false };
}

export async function buildDeliveryEvidence(before: WorkspaceSnapshot, after: WorkspaceSnapshot): Promise<DeliveryEvidence> {
  const beforeMap = new Map(before.files.map((file) => [file.path, file]));
  const afterMap = new Map(after.files.map((file) => [file.path, file]));
  const committedPaths = before.kind === "git" && before.head && after.head && before.head !== after.head
    ? parseNullList(await runGit(after.workDir, ["diff", "--name-only", "-z", `${before.head}..${after.head}`, "--", "."]) ?? "")
    : [];
  const paths = new Set([...beforeMap.keys(), ...afterMap.keys(), ...committedPaths]);
  const files: DeliveryFileChange[] = [];
  for (const path of paths) {
    const previous = beforeMap.get(path);
    const current = afterMap.get(path);
    if (sameFileState(previous, current) && !committedPaths.includes(path)) continue;
    files.push({
      path,
      previousPath: current?.previousPath ?? previous?.previousPath ?? null,
      change: classifyChange(previous, current, committedPaths.includes(path)),
      beforeStatus: previous?.status ?? null,
      afterStatus: current?.status ?? null,
    });
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  return {
    kind: before.kind === "git" && after.kind === "git" ? "git" : "filesystem",
    workDir: after.workDir,
    repositoryRoot: after.repositoryRoot,
    branchBefore: before.branch,
    branchAfter: after.branch,
    headBefore: before.head,
    headAfter: after.head,
    dirtyBefore: before.kind === "git" && before.files.length > 0,
    dirtyAfter: after.kind === "git" && after.files.length > 0,
    truncated: before.truncated || after.truncated,
    files,
    workingTreeBefore: before.files.map(({ path, status }) => ({ path, status })),
    workingTreeAfter: after.files.map(({ path, status }) => ({ path, status })),
  };
}

async function captureFilesystemSnapshot(workDir: string): Promise<WorkspaceSnapshot> {
  const files: FileState[] = [];
  let truncated = false;
  const visit = async (directory: string, prefix: string): Promise<void> => {
    if (truncated) return;
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (files.length >= MAX_FILES) { truncated = true; return; }
      if (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)) continue;
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolutePath, relativePath);
      else files.push({ path: relativePath, status: "present", hash: await hashPath(absolutePath), previousPath: null });
    }
  };
  await visit(workDir, "");
  return { kind: "filesystem", workDir, repositoryRoot: null, branch: null, head: null, files, truncated };
}

function parseGitStatus(value: string): Array<Omit<FileState, "hash">> {
  const tokens = value.split("\0");
  const result: Array<Omit<FileState, "hash">> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.length < 4) continue;
    const status = token.slice(0, 2);
    const path = token.slice(3);
    const renamed = status.includes("R") || status.includes("C");
    const previousPath = renamed ? tokens[++index] || null : null;
    result.push({ path, status, previousPath });
  }
  return result;
}

function parseNullList(value: string): string[] { return value.split("\0").filter(Boolean); }
function sameFileState(left: FileState | undefined, right: FileState | undefined): boolean {
  if (!left || !right) return left === right;
  return left.status === right.status && left.hash === right.hash && left.previousPath === right.previousPath;
}
function classifyChange(before: FileState | undefined, after: FileState | undefined, committed: boolean): DeliveryFileChange["change"] {
  if (after?.previousPath || after?.status.includes("R")) return "renamed";
  if (after?.status.includes("D")) return "deleted";
  if (!before && after) return after.status === "present" || after.status.includes("?") || after.status.includes("A") ? "added" : "modified";
  if (before && !after) return committed ? "committed" : "reverted";
  if (committed && before?.hash === after?.hash && before?.status === after?.status) return "committed";
  return "modified";
}

async function hashPath(path: string): Promise<string | null> {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) return `link:${await readlink(path)}`;
    if (!stats.isFile()) return null;
    if (stats.size > MAX_HASH_BYTES) return `large:${stats.size}:${Math.round(stats.mtimeMs)}`;
    return createHash("sha256").update(await readFile(path)).digest("hex");
  } catch { return null; }
}

async function runGit(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = "";
    const child = spawn("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout?.on("data", (chunk) => { if (stdout.length < 4 * 1024 * 1024) stdout += String(chunk); });
    child.once("error", () => resolve(null));
    child.once("close", (code) => resolve(code === 0 ? stdout : null));
  });
}
