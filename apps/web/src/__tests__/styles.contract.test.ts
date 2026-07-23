import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const webRoot = process.cwd().endsWith("apps/web") ? process.cwd() : resolve(process.cwd(), "apps/web");
const styles = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");

describe("WebUI style contracts", () => {
  it.each([
    ".project-hero",
    ".project-summary",
    ".project-flow",
    ".work-topology",
    ".topology-track",
    ".git-details",
    ".agent-hero",
    ".agent-metrics",
    ".agent-history-layout",
    ".session-sidebar",
    ".execution-timeline",
    ".timeline-bubble",
    ".delivery-evidence",
    ".issue-detail-grid",
    ".properties-panel",
    ".acceptance-card",
    ".task-detail",
    ".command-center-layout",
    ".main-agent-console",
    ".main-agent-message",
    ".workspace-runtime",
    ".run-card",
    ".run-drawer",
    ".run-tool",
    ".debug-drawer",
    ".topbar-tools",
  ])("keeps the critical selector %s", (selector) => {
    expect(styles).toContain(selector);
  });

  it("keeps board cards constrained to their columns", () => {
    expect(styles).toMatch(/\.board\s*\{[^}]*align-items:\s*stretch/s);
    expect(styles).toMatch(/\.board-column\s*\{[^}]*height:\s*760px[^}]*min-width:\s*0[^}]*overflow:\s*hidden/s);
    expect(styles).toMatch(/\.issue-card\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0/s);
    expect(styles).toMatch(/\.board-cards\s*\{[^}]*grid-auto-rows:\s*136px[^}]*align-content:\s*start[^}]*overflow-y:\s*auto[^}]*overscroll-behavior:\s*contain[^}]*scrollbar-gutter:\s*stable/s);
    expect(styles).not.toContain(".column-toggle");
  });

  it("keeps click feedback on cards instead of scaling the whole column", () => {
    expect(styles).not.toContain(".board-column.is-over");
    expect(styles).toMatch(/\.issue-card:active\s*\{[^}]*scale\(1\.018\)/s);
  });

  it("keeps the primary Agent conversation as a lightweight two-sided flow", () => {
    expect(styles).toMatch(/\.main-agent-message\s*\{[^}]*width:\s*min\(100%,720px\)[^}]*margin:\s*0 0 26px/s);
    expect(styles).toMatch(/\.main-agent-message\.user\s*\{[^}]*margin:\s*0 0 18px auto[^}]*align-items:\s*flex-end/s);
    expect(styles).toMatch(/\.main-agent-message\.user \.message-content\s*\{[^}]*width:\s*fit-content[^}]*max-width:\s*min\(60vw,520px\)/s);
    expect(styles).toMatch(/\.message-content\s*\{[^}]*font-size:\s*11px[^}]*overflow-wrap:\s*anywhere/s);
    expect(styles).toMatch(/\.main-agent-composer textarea\s*\{[^}]*font-family:\s*inherit[^}]*font-size:\s*10px[^}]*line-height:\s*1\.55/s);
    expect(styles).toMatch(/\.mention-autocomplete\s*\{[^}]*left:\s*8px/s);
    expect(styles).not.toMatch(/\.main-agent-message\s*\{[^}]*animation:/s);
  });
});
