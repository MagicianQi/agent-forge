import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProvider, type ProviderAdapter } from "@agentforge/providers";
import type { Agent, AgentProvider, AgentTestResult } from "@agentforge/shared";
import type { ProviderModelCatalog } from "./model-catalog.js";

export const AGENT_GREETING_PROMPT = "你好！请不要调用任何工具，只用一句简短的话回应，确认你可以正常工作。";
const PROBE_PROMPT = "不要调用任何工具，只回复 OK。";

export type AgentTestRunner = (agent: Agent, catalog: ProviderModelCatalog) => Promise<AgentTestResult>;

export async function testAgentAvailability(
  agent: Agent,
  catalog: ProviderModelCatalog,
  timeoutMs = 60_000,
): Promise<AgentTestResult> {
  return testProviderSelection(agent.provider, agent.model, catalog, timeoutMs, AGENT_GREETING_PROMPT, agent.provider === "codex" ? "yolo" : "bypassPermissions");
}

export async function testProviderSelection(
  providerName: AgentProvider,
  selection: string,
  catalog: ProviderModelCatalog,
  timeoutMs = 30_000,
  prompt = PROBE_PROMPT,
  permissionMode?: "yolo" | "bypassPermissions",
): Promise<AgentTestResult> {
  const startedAt = Date.now();
  const workDir = mkdtempSync(join(tmpdir(), "agentforge-agent-test-"));
  try {
    const launch = catalog.resolve(providerName, selection);
    const provider = getProvider(providerName);
    const command = provider.buildCommand({ prompt, workDir, ...launch, permissionMode, test: true });
    const child = spawn(command.command, command.args, {
      cwd: command.cwd,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.on("data", (chunk) => { stdout = tail(stdout + String(chunk), 128_000); });
    child.stderr?.on("data", (chunk) => { stderr = tail(stderr + String(chunk), 16_000); });
    let forceTimer: NodeJS.Timeout | null = null;
    const timer = setTimeout(() => {
      timedOut = true;
      terminate(child.pid, "SIGTERM");
      forceTimer = setTimeout(() => terminate(child.pid, "SIGKILL"), 1500);
    }, timeoutMs);
    const result = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      child.once("error", (error) => resolve({ code: null, error }));
      child.once("close", (code) => resolve({ code }));
    });
    clearTimeout(timer);
    if (forceTimer) clearTimeout(forceTimer);

    const parsed = parseOutput(stdout, provider.parseLine);
    if (!timedOut && !result.error && result.code === 0 && !parsed.error) {
      return {
        ok: true,
        message: parsed.message || "Agent 已成功响应",
        error: null,
        durationMs: Date.now() - startedAt,
      };
    }
    const error = timedOut
      ? `测试超时（${Math.round(timeoutMs / 1000)} 秒）`
      : result.error?.message || parsed.error || lastUsefulLine(stderr) || `进程退出码 ${result.code}`;
    return { ok: false, message: parsed.message || null, error, durationMs: Date.now() - startedAt };
  } catch (error) {
    return {
      ok: false,
      message: null,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function parseOutput(stdout: string, parseLine: ProviderAdapter["parseLine"]): { message: string; error: string | null } {
  const messages: string[] = [];
  let error: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      for (const event of parseLine(line)) {
        if (event.type === "message_chunk" && typeof event.payload.text === "string") messages.push(event.payload.text);
        if (event.type === "error" && typeof event.payload.message === "string") error = event.payload.message;
      }
    } catch {
      // Ignore non-JSON diagnostic lines; stderr is used when the process fails.
    }
  }
  return { message: messages.join("").trim(), error };
}

function terminate(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  if (process.platform === "win32") {
    try { process.kill(pid, signal); } catch {}
    return;
  }
  try { process.kill(-pid, signal); } catch { try { process.kill(pid, signal); } catch {} }
}

function lastUsefulLine(value: string): string | null {
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.at(-1) ?? null;
}

function tail(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(-maxLength) : value;
}
