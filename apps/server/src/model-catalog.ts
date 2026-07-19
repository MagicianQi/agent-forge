import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { PROVIDERS, type AgentProvider, type AgentTestResult, type ProviderModelOption } from "@agentforge/shared";

export interface ProviderLaunchConfig {
  model?: string;
  settingsPath?: string;
}

export interface ProviderModelCatalog {
  list(provider: AgentProvider): ProviderModelOption[];
  resolve(provider: AgentProvider, selection: string): ProviderLaunchConfig;
  probe?(runner: ProviderModelProbe): Promise<ModelProbeResult[]>;
  probeSignature?(): string;
  restoreProbeResults?(results: ModelProbeResult[]): void;
}

export type ProviderModelProbe = (provider: AgentProvider, selection: string) => Promise<AgentTestResult>;
export interface ModelProbeResult extends AgentTestResult { provider: AgentProvider; selection: string }
export interface DailyModelProbeCache { localDate: string; signature: string; results: ModelProbeResult[] }
export interface DailyModelProbeOutcome { results: ModelProbeResult[]; fromCache: boolean; cache: DailyModelProbeCache | null }

export class ModelUnavailableError extends Error {}

interface ClaudeConfigOption extends ProviderModelOption {
  settingsPath: string;
}

export class LocalModelCatalog implements ProviderModelCatalog {
  private available: Map<AgentProvider, Set<string>> | null = null;

  constructor(readonly options: { codexHome?: string; claudeModelsDir?: string } = {}) {}

  list(provider: AgentProvider): ProviderModelOption[] {
    const candidates = this.listCandidates(provider);
    const available = this.available?.get(provider);
    return available ? candidates.filter((option) => available.has(option.id)) : candidates;
  }

  resolve(provider: AgentProvider, selection: string): ProviderLaunchConfig {
    if (provider === "codex") {
      const option = this.list("codex").find((item) => item.id === selection);
      if (!option) throw new ModelUnavailableError(`Codex 模型“${selection}”当前不可用，请重新选择`);
      return { model: option.id };
    }
    const option = this.listClaudeConfigs().find((item) => item.id === selection && (!this.available || this.available.get("claude")?.has(item.id)));
    if (!option) throw new ModelUnavailableError(`Claude Code 配置“${selection}”不存在，请重新选择`);
    return { settingsPath: option.settingsPath };
  }

  async probe(runner: ProviderModelProbe): Promise<ModelProbeResult[]> {
    const candidates = PROVIDERS.flatMap((provider) => this.listCandidates(provider).map((option) => ({ provider, selection: option.id })));
    const results = await mapWithConcurrency(candidates, 2, async ({ provider, selection }) => ({
      provider,
      selection,
      ...await runner(provider, selection),
    }));
    this.restoreProbeResults(results);
    return results;
  }

  probeSignature(): string {
    const candidates = PROVIDERS.flatMap((provider) => this.listCandidates(provider).map((option) => ({ provider, ...option })));
    return createHash("sha256").update(JSON.stringify(candidates)).digest("hex");
  }

  restoreProbeResults(results: ModelProbeResult[]): void {
    const available = new Map<AgentProvider, Set<string>>(PROVIDERS.map((provider) => [provider, new Set<string>()]));
    for (const result of results) if (result.ok) available.get(result.provider)?.add(result.selection);
    this.available = available;
  }

  private listCandidates(provider: AgentProvider): ProviderModelOption[] {
    return provider === "codex" ? this.listCodexModels() : this.listClaudeConfigs().map(stripSettingsPath);
  }

  private listCodexModels(): ProviderModelOption[] {
    const codexHome = this.options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
    const payload = readJson(join(codexHome, "models_cache.json"));
    const models = Array.isArray(payload?.models) ? payload.models : [];
    const visible = models
      .filter((value): value is Record<string, unknown> => isObject(value))
      .filter((value) => typeof value.slug === "string" && value.visibility !== "hide")
      .sort((left, right) => numberValue(left.priority) - numberValue(right.priority));
    return visible
      .map((value) => ({
        id: String(value.slug),
        label: typeof value.display_name === "string" ? value.display_name : String(value.slug),
        description: null,
      }));
  }

  private listClaudeConfigs(): ClaudeConfigOption[] {
    const modelsDir = this.options.claudeModelsDir ?? process.env.CLAUDE_MODELS_DIR ?? join(homedir(), ".claude", "models");
    let entries;
    try {
      entries = readdirSync(modelsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .sort((left, right) => left.name.localeCompare(right.name))
      .flatMap((entry): ClaudeConfigOption[] => {
        const settingsPath = join(modelsDir, entry.name);
        const payload = readJson(settingsPath);
        if (!payload) return [];
        const env = isObject(payload.env) ? payload.env : {};
        const configuredModel = stringValue(env.ANTHROPIC_MODEL) ?? stringValue(payload.model);
        const id = basename(entry.name, ".json");
        return [{
          id,
          label: configuredModel ? `${id} · ${configuredModel}` : id,
          description: `~/.claude/models/${entry.name}`,
          settingsPath,
        }];
      });
  }
}

export async function probeModelsDaily(catalog: ProviderModelCatalog, runner: ProviderModelProbe, cached: DailyModelProbeCache | null, now = new Date()): Promise<DailyModelProbeOutcome> {
  if (!catalog.probe) return { results: [], fromCache: false, cache: null };
  const localDate = localDateKey(now);
  const signature = catalog.probeSignature?.() ?? "";
  if (signature && catalog.restoreProbeResults && cached?.localDate === localDate && cached.signature === signature && isProbeResults(cached.results)) {
    catalog.restoreProbeResults(cached.results);
    return { results: cached.results, fromCache: true, cache: cached };
  }
  const results = await catalog.probe(runner);
  const cache = signature ? { localDate, signature, results } : null;
  return { results, fromCache: false, cache };
}

function localDateKey(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isProbeResults(value: unknown): value is ModelProbeResult[] {
  return Array.isArray(value) && value.every((item) => isObject(item) && PROVIDERS.includes(item.provider as AgentProvider) && typeof item.selection === "string" && typeof item.ok === "boolean" && typeof item.durationMs === "number");
}

function stripSettingsPath(option: ClaudeConfigOption): ProviderModelOption {
  return { id: option.id, label: option.label, description: option.description };
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
}

async function mapWithConcurrency<T, R>(values: T[], concurrency: number, worker: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (index < values.length) {
      const current = index++;
      results[current] = await worker(values[current]!);
    }
  }));
  return results;
}
