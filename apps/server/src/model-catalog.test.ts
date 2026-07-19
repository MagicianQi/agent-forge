import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalModelCatalog, ModelUnavailableError } from "./model-catalog.js";

const tempDirs: string[] = [];
afterEach(() => { while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true }); });

describe("LocalModelCatalog", () => {
  it("lists visible Codex models in priority order", () => {
    const root = temporaryDirectory();
    const codexHome = join(root, "codex");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "models_cache.json"), JSON.stringify({ models: [
      { slug: "hidden", display_name: "Hidden", visibility: "hide", priority: 0 },
      { slug: "fast", display_name: "Fast", visibility: "list", priority: 2 },
      { slug: "best", display_name: "Best", visibility: "list", priority: 1 },
    ] }));
    const catalog = new LocalModelCatalog({ codexHome });
    expect(catalog.list("codex").map((item) => item.id)).toEqual(["best", "fast"]);
    expect(catalog.resolve("codex", "best")).toEqual({ model: "best" });
    expect(() => catalog.resolve("codex", "hidden")).toThrow(ModelUnavailableError);
  });

  it("keeps only models that pass the startup probe", async () => {
    const root = temporaryDirectory();
    const codexHome = join(root, "codex");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "models_cache.json"), JSON.stringify({ models: [
      { slug: "gpt-5.6-sol", display_name: "GPT-5.6-Sol", visibility: "list", priority: 1 },
      { slug: "gpt-5.6-terra", display_name: "GPT-5.6-Terra", visibility: "list", priority: 2 },
      { slug: "gpt-5.5", display_name: "GPT-5.5", visibility: "list", priority: 7 },
      { slug: "gpt-5", display_name: "GPT-5", visibility: "list", priority: 8 },
    ] }));
    const catalog = new LocalModelCatalog({ codexHome, claudeModelsDir: join(root, "missing") });
    expect(catalog.list("codex").map((item) => item.id)).toEqual(["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.5", "gpt-5"]);
    const results = await catalog.probe(async (_provider, selection) => ({ ok: selection === "gpt-5.6-sol" || selection === "gpt-5.5", message: null, error: "unavailable", durationMs: 1 }));
    expect(results.filter((result) => result.ok).map((result) => result.selection)).toEqual(["gpt-5.6-sol", "gpt-5.5"]);
    expect(catalog.list("codex").map((item) => item.id)).toEqual(["gpt-5.6-sol", "gpt-5.5"]);
    expect(catalog.resolve("codex", "gpt-5.5")).toEqual({ model: "gpt-5.5" });
    expect(() => catalog.resolve("codex", "gpt-5")).toThrow(ModelUnavailableError);
  });

  it("exposes safe Claude config labels and resolves the settings file", () => {
    const root = temporaryDirectory();
    const modelsDir = join(root, "models");
    mkdirSync(modelsDir);
    writeFileSync(join(modelsDir, "vendor.json"), JSON.stringify({
      env: { ANTHROPIC_AUTH_TOKEN: "secret", ANTHROPIC_MODEL: "vendor-model" },
      model: "sonnet",
    }));
    const catalog = new LocalModelCatalog({ claudeModelsDir: modelsDir });
    expect(catalog.list("claude")).toEqual([{ id: "vendor", label: "vendor · vendor-model", description: "~/.claude/models/vendor.json" }]);
    expect(catalog.resolve("claude", "vendor")).toEqual({ settingsPath: join(modelsDir, "vendor.json") });
    expect(JSON.stringify(catalog.list("claude"))).not.toContain("secret");
  });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "agentforge-model-catalog-"));
  tempDirs.push(directory);
  return directory;
}
