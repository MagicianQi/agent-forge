import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildDeliveryEvidence, captureWorkspaceSnapshot } from "./delivery-evidence.js";

const directories: string[] = [];
afterEach(() => { while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true }); });

describe("delivery evidence", () => {
  it("separates changes made during a task from pre-existing Git dirt", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-evidence-git-"));
    directories.push(directory);
    writeFileSync(join(directory, "existing.txt"), "baseline\n");
    execFileSync("git", ["init", "-q", directory]);
    execFileSync("git", ["-C", directory, "config", "user.email", "agentforge@example.invalid"]);
    execFileSync("git", ["-C", directory, "config", "user.name", "AgentForge Test"]);
    execFileSync("git", ["-C", directory, "add", "existing.txt"]);
    execFileSync("git", ["-C", directory, "commit", "-qm", "baseline"]);
    writeFileSync(join(directory, "existing.txt"), "dirty before task\n");
    const before = await captureWorkspaceSnapshot(directory);

    writeFileSync(join(directory, "existing.txt"), "changed by task\n");
    writeFileSync(join(directory, "added.txt"), "new delivery\n");
    const evidence = await buildDeliveryEvidence(before, await captureWorkspaceSnapshot(directory));

    expect(evidence).toMatchObject({ kind: "git", dirtyBefore: true, dirtyAfter: true });
    expect(evidence.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "added.txt", change: "added" }),
      expect.objectContaining({ path: "existing.txt", change: "modified" }),
    ]));
  });

  it("reports files committed by the task even when the worktree ends clean", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-evidence-commit-"));
    directories.push(directory);
    writeFileSync(join(directory, "README.md"), "baseline\n");
    execFileSync("git", ["init", "-q", directory]);
    execFileSync("git", ["-C", directory, "config", "user.email", "agentforge@example.invalid"]);
    execFileSync("git", ["-C", directory, "config", "user.name", "AgentForge Test"]);
    execFileSync("git", ["-C", directory, "add", "README.md"]);
    execFileSync("git", ["-C", directory, "commit", "-qm", "baseline"]);
    const before = await captureWorkspaceSnapshot(directory);

    writeFileSync(join(directory, "delivered.ts"), "export const delivered = true;\n");
    execFileSync("git", ["-C", directory, "add", "delivered.ts"]);
    execFileSync("git", ["-C", directory, "commit", "-qm", "deliver"]);
    const evidence = await buildDeliveryEvidence(before, await captureWorkspaceSnapshot(directory));

    expect(evidence.dirtyAfter).toBe(false);
    expect(evidence.headAfter).not.toBe(evidence.headBefore);
    expect(evidence.files).toContainEqual(expect.objectContaining({ path: "delivered.ts", change: "committed" }));
  });

  it("falls back to file snapshots outside Git repositories", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-evidence-files-"));
    directories.push(directory);
    writeFileSync(join(directory, "before.txt"), "before\n");
    const before = await captureWorkspaceSnapshot(directory);
    writeFileSync(join(directory, "before.txt"), "after\n");
    writeFileSync(join(directory, "new.txt"), "new\n");
    const evidence = await buildDeliveryEvidence(before, await captureWorkspaceSnapshot(directory));

    expect(evidence.kind).toBe("filesystem");
    expect(evidence.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "before.txt", change: "modified" }),
      expect.objectContaining({ path: "new.txt", change: "added" }),
    ]));
  });
});
