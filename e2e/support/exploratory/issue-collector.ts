/**
 * 问题收集器
 *
 * 收集、去重、截图证据，测试结束后生成 Markdown 报告。
 */

import { type Page } from "@playwright/test";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export type IssueType =
  | "console_error"
  | "page_error"
  | "network_error"
  | "react_error"
  | "visual_overflow"
  | "unexpected_modal"
  | "action_failed"
  | "skipped_destructive";

export type Severity = "high" | "medium" | "low";

export interface Issue {
  type: IssueType;
  severity: Severity;
  url: string;
  element?: string;
  message: string;
  screenshot?: string;
  stack?: string;
  timestamp: number;
}

export class IssueCollector {
  private items: Issue[] = [];
  private seen = new Set<string>();
  private screenshotDir: string;

  constructor(screenshotDir: string) {
    this.screenshotDir = screenshotDir;
    if (!existsSync(screenshotDir)) {
      mkdirSync(screenshotDir, { recursive: true });
    }
  }

  /**
   * 添加一个问题（自动去重）
   */
  add(issue: Omit<Issue, "timestamp">): void {
    const key = `${issue.type}:${issue.element ?? ""}:${issue.message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.items.push({ ...issue, timestamp: Date.now() });
  }

  /**
   * 记录跳过的破坏性操作
   */
  recordSkip(element: string, reason: string): void {
    this.add({
      type: "skipped_destructive",
      severity: "low",
      url: "",
      element,
      message: `跳过破坏性操作: ${reason}`,
    });
  }

  /**
   * 获取所有问题
   */
  getItems(): Issue[] {
    return [...this.items];
  }

  /**
   * 按严重程度分组
   */
  bySeverity(): Record<Severity, Issue[]> {
    const groups: Record<Severity, Issue[]> = { high: [], medium: [], low: [] };
    for (const item of this.items) groups[item.severity].push(item);
    return groups;
  }

  /**
   * 截图并保存
   */
  async screenshot(page: Page, name: string): Promise<string | undefined> {
    try {
      const filename = `issue-${Date.now()}-${name}.png`;
      const filepath = join(this.screenshotDir, filename);
      await page.screenshot({ path: filepath, type: "png" });
      return filename;
    } catch {
      return undefined;
    }
  }

  /**
   * 生成 Markdown 报告
   */
  generateReport(durationMs: number): string {
    const groups = this.bySeverity();
    const lines: string[] = [];

    lines.push("# 探索性测试报告");
    lines.push("");
    lines.push(`**测试时间**: ${new Date().toLocaleString("zh-CN")}`);
    lines.push(`**耗时**: ${(durationMs / 1000).toFixed(1)}s`);
    lines.push(`**发现问题总数**: ${this.items.length}`);
    lines.push(`- 🔴 高: ${groups.high.length}`);
    lines.push(`- 🟡 中: ${groups.medium.length}`);
    lines.push(`- ⚪ 低: ${groups.low.length}`);
    lines.push("");

    if (this.items.length === 0) {
      lines.push("## ✅ 未发现问题");
      lines.push("");
      lines.push("所有探索路径均正常执行，无异常。");
      return lines.join("\n");
    }

    // 高严重度
    if (groups.high.length > 0) {
      lines.push("## 🔴 高严重度问题");
      lines.push("");
      for (const issue of groups.high) {
        lines.push(this.formatIssue(issue));
      }
    }

    // 中严重度
    if (groups.medium.length > 0) {
      lines.push("## 🟡 中严重度问题");
      lines.push("");
      for (const issue of groups.medium) {
        lines.push(this.formatIssue(issue));
      }
    }

    // 低严重度
    if (groups.low.length > 0) {
      lines.push("## ⚪ 低严重度（信息）");
      lines.push("");
      for (const issue of groups.low) {
        lines.push(this.formatIssue(issue));
      }
    }

    return lines.join("\n");
  }

  private formatIssue(issue: Issue): string {
    const lines: string[] = [];
    lines.push(`### [${issue.type}] ${issue.message}`);
    lines.push("");
    if (issue.element) lines.push(`- **元素**: \`${issue.element}\``);
    lines.push(`- **URL**: \`${issue.url}\``);
    if (issue.stack) lines.push(`- **堆栈**:\n\`\`\`\n${issue.stack}\n\`\`\``);
    if (issue.screenshot) lines.push(`- **截图**: ![${issue.message}](screenshots/${issue.screenshot})`);
    lines.push("");
    return lines.join("\n");
  }

  /**
   * 保存报告到文件
   */
  saveReport(outputDir: string, durationMs: number): string {
    const report = this.generateReport(durationMs);
    const filepath = join(outputDir, "exploratory-report.md");
    if (!existsSync(outputDir)) {
      mkdirSync(outputDir, { recursive: true });
    }
    writeFileSync(filepath, report, "utf-8");
    return filepath;
  }
}
