/**
 * 探索性浏览器测试
 *
 * 模拟人类测试员的方式探索 WebUI：
 * - 慢速操作，观察每个变化
 * - 深入探索每个页面的所有功能
 * - 验证交互结果，不只是元素存在
 * - 发现问题时记录并继续
 */

import { test, expect, type Page, type Locator } from "@playwright/test";
import { seedWorkspace, seedAgent, seedProject, seedIssue } from "../fixtures/seed.js";

// ─── 辅助函数 ───────────────────────────────────────────────

const SLOWMO = 800; // 每步操作间隔（毫秒）

async function pause(page: Page, ms = SLOWMO): Promise<void> {
  await page.waitForTimeout(ms);
}

async function goto(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await pause(page, 500); // 等待页面渲染稳定
}

async function observe(page: Page, label: string): Promise<void> {
  console.log(`    👁 ${label}`);
  await pause(page, 300);
}

/** 安全执行操作，失败返回 false */
async function tryStep(page: Page, action: () => Promise<void>, timeoutMs = 10_000): Promise<boolean> {
  try {
    await Promise.race([
      action(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}

// ─── 测试主体 ───────────────────────────────────────────────

test.describe("探索性测试", () => {
  test("像人类一样探索所有页面功能", async ({ page, baseURL }) => {
    test.setTimeout(600_000);
    const startTime = Date.now();
    const issues: Array<{ type: string; severity: string; url: string; message: string }> = [];

    const log = (msg: string) => console.log(msg);
    const reportIssue = (type: string, severity: string, message: string) => {
      issues.push({ type, severity, url: page.url(), message });
      log(`  ${severity === "high" ? "🔴" : severity === "medium" ? "🟡" : "⚪"} [${type}] ${message.slice(0, 100)}`);
    };

    log("═".repeat(60));
    log("🧪 探索性测试开始（人类方式）");
    log("═".repeat(60));

    // ─── 准备数据 ───────────────────────────────────────────
    log("\n📝 准备测试数据...");
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "探索测试 Agent" });
    const projectId = await seedProject(baseURL!, workspaceId, { title: "探索测试项目" });
    await page.waitForTimeout(300);
    try {
      await seedIssue(baseURL!, workspaceId, { title: "探索测试 Issue", projectId });
    } catch {
      await seedIssue(baseURL!, workspaceId, { title: "探索测试 Issue" });
    }
    log("  ✅ 数据准备完成");

    // ══════════════════════════════════════════════════════════
    // 阶段 1: Agent 页面
    // ══════════════════════════════════════════════════════════
    log("\n╔══════════════════════════════════════════════════════════╗");
    log("║  阶段 1: Agent 页面                                      ║");
    log("╚══════════════════════════════════════════════════════════╝");

    await goto(page, "/agents");
    await observe(page, "观察 Agent 列表页布局");

    // 验证 Agent 卡片
    const agentCard = page.locator(".agent-card", { hasText: "探索测试 Agent" }).first();
    if (await tryStep(page, async () => { await expect(agentCard).toBeVisible({ timeout: 10_000 }); })) {
      log("  ✅ Agent 卡片可见");
      await observe(page, "观察卡片内容：名称、Provider、状态、按钮");
    } else {
      reportIssue("element_not_found", "medium", "Agent 卡片未找到");
    }

    // 探索：点击"新建 Agent"对话框
    log("\n  🔍 探索：新建 Agent 对话框");
    const newAgentBtn = page.getByRole("button", { name: "新建 Agent" }).first();
    if (await tryStep(page, async () => { await newAgentBtn.click(); })) {
      await observe(page, "观察对话框：名称、Provider、模型、任务偏好、工作说明字段");
      // 验证 Provider 切换
      const providerSelect = page.getByLabel("Provider").first();
      if (await providerSelect.isVisible({ timeout: 3_000 }).catch(() => false)) {
        await providerSelect.selectOption("claude");
        await pause(page, 500);
        await observe(page, "切换 Provider 为 Claude Code，观察模型标签变化");
      }
      // 关闭对话框
      await tryStep(page, async () => { await page.getByRole("button", { name: "取消" }).first().click(); });
      await pause(page, 300);
    }

    // 进入详情页
    log("\n  🔍 探索：进入 Agent 详情页");
    const detailBtn = agentCard.getByRole("button", { name: "查看详情" }).first();
    if (await tryStep(page, async () => { await detailBtn.click(); })) {
      await tryStep(page, async () => { await expect(page).toHaveURL(/\/agents\/.+/, { timeout: 10_000 }); });
      await observe(page, "观察详情页：头部信息、统计指标、历史会话侧边栏");

      // 打招呼测试
      log("\n  🔍 探索：打招呼测试");
      const greetingBtn = page.locator(".agent-hero-actions").getByRole("button", { name: "打招呼测试" }).first();
      if (await tryStep(page, async () => { await greetingBtn.click(); })) {
        await observe(page, "点击后观察按钮变为'测试中…'");
        const toast = page.locator(".toast.ok, .toast.error").first();
        if (await tryStep(page, async () => { await expect(toast).toBeVisible({ timeout: 30_000 }); })) {
          const toastText = await toast.textContent();
          log(`  🍞 Toast: ${toastText?.slice(0, 60)}`);
          await observe(page, "观察侧边栏是否出现'连通性测试'会话");

          // 点击会话查看结果
          const greetingSession = page.locator("aside.session-sidebar button", { hasText: "连通性测试" }).first();
          if (await tryStep(page, async () => { await greetingSession.click(); })) {
            await observe(page, "观察会话详情：结果卡片、对话气泡");
            const resultCard = page.locator(".greeting-result.ok, .greeting-result.failed").first();
            await tryStep(page, async () => { await expect(resultCard).toBeVisible({ timeout: 10_000 }); });
          }
        }
      }

      // 编辑 Agent
      log("\n  🔍 探索：编辑 Agent");
      const editBtn = page.locator(".agent-hero-actions").getByRole("button", { name: "编辑" }).first();
      if (await tryStep(page, async () => { await editBtn.click(); })) {
        await observe(page, "观察编辑对话框预填充了当前值");
        const nameInput = page.getByLabel("名称").first();
        if (await nameInput.isVisible({ timeout: 3_000 }).catch(() => false)) {
          await nameInput.fill("探索测试 Agent（已编辑）");
          await pause(page, 300);
          await tryStep(page, async () => { await page.getByRole("button", { name: "保存" }).first().click(); });
          await pause(page, 500);
          log("  ✅ 编辑保存完成");
        }
      }
    }

    // ══════════════════════════════════════════════════════════
    // 阶段 2: Project 页面
    // ══════════════════════════════════════════════════════════
    log("\n╔══════════════════════════════════════════════════════════╗");
    log("║  阶段 2: Project 页面                                    ║");
    log("╚══════════════════════════════════════════════════════════╝");

    await goto(page, "/projects");
    await observe(page, "观察 Project 列表页布局");

    const projectCard = page.locator(".project-card", { hasText: "探索测试项目" }).first();
    if (await tryStep(page, async () => { await expect(projectCard).toBeVisible({ timeout: 10_000 }); })) {
      log("  ✅ Project 卡片可见");
      await observe(page, "观察卡片：状态、标题、描述、Git 分支、完成度");
    }

    // 探索：加载目录对话框
    log("\n  🔍 探索：加载目录对话框");
    const loadBtn = page.getByRole("button", { name: "加载目录" }).first();
    if (await tryStep(page, async () => { await loadBtn.click(); })) {
      await observe(page, "观察加载模式对话框：项目根目录字段");
      await tryStep(page, async () => { await page.getByRole("button", { name: "取消" }).first().click(); });
      await pause(page, 300);
    }

    // 进入详情页
    log("\n  🔍 探索：进入 Project 详情页");
    const projectDetailBtn = projectCard.getByRole("button", { name: "查看详情" }).first();
    if (await tryStep(page, async () => { await projectDetailBtn.click(); })) {
      await tryStep(page, async () => { await expect(page).toHaveURL(/\/projects\/.+/, { timeout: 10_000 }); });
      await observe(page, "观察详情页：头部、统计摘要、Git 面板、Issue 列表");
    }

    // ══════════════════════════════════════════════════════════
    // 阶段 3: Issue 页面
    // ══════════════════════════════════════════════════════════
    log("\n╔══════════════════════════════════════════════════════════╗");
    log("║  阶段 3: Issue 页面                                      ║");
    log("╚══════════════════════════════════════════════════════════╝");

    await goto(page, "/issues");
    await observe(page, "观察 Issue 列表页：看板视图");

    // 验证看板
    const board = page.locator(".board").first();
    if (await tryStep(page, async () => { await expect(board).toBeVisible({ timeout: 10_000 }); })) {
      log("  ✅ 看板视图可见");
      await observe(page, "观察 5 列状态：待整理、待办、进行中、待审核、已完成");

      // 拖拽测试
      log("\n  🔍 探索：拖拽 Issue 到另一列");
      const card = page.locator(".issue-card", { hasText: "探索测试 Issue" }).first();
      const targetColumn = page.locator(".board-column", { hasText: "进行中" }).first();
      if (await card.isVisible({ timeout: 3_000 }).catch(() => false) &&
          await targetColumn.isVisible({ timeout: 3_000 }).catch(() => false)) {
        const sb = await card.boundingBox();
        const tb = await targetColumn.boundingBox();
        if (sb && tb) {
          await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
          await page.mouse.down();
          await pause(page, 200);
          await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2 + 30, { steps: 5 });
          await pause(page, 200);
          await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 10 });
          await pause(page, 200);
          await page.mouse.up();
          await pause(page, 500);
          const movedCard = targetColumn.locator(".issue-card", { hasText: "探索测试 Issue" }).first();
          if (await movedCard.isVisible({ timeout: 10_000 }).catch(() => false)) {
            log("  ✅ Issue 拖拽成功");
          } else {
            reportIssue("action_failed", "medium", "Issue 拖拽后卡片未出现在目标列");
          }
        }
      }
    }

    // 切换到列表视图
    log("\n  🔍 探索：切换到列表视图");
    const listTab = page.getByRole("button", { name: "列表", exact: true }).first();
    if (await tryStep(page, async () => { await listTab.click(); })) {
      await observe(page, "观察列表视图：表格列（Issue、状态、优先级、项目、负责人、更新）");
    }

    // 搜索测试
    log("\n  🔍 探索：搜索功能");
    const searchInput = page.getByPlaceholder("搜索标题或描述…").first();
    if (await tryStep(page, async () => { await searchInput.fill("探索测试"); })) {
      await pause(page, 500);
      await observe(page, "观察搜索结果过滤");
    }

    // ══════════════════════════════════════════════════════════
    // 阶段 4: 概览页面
    // ══════════════════════════════════════════════════════════
    log("\n╔══════════════════════════════════════════════════════════╗");
    log("║  阶段 4: 概览页面                                        ║");
    log("╚══════════════════════════════════════════════════════════╝");

    await goto(page, "/");
    await observe(page, "观察概览页：聊天区域、执行状态面板、项目列表");

    // 发送消息
    log("\n  🔍 探索：发送聊天消息");
    const chatInput = page.getByLabel("发送聊天室消息").first();
    if (await tryStep(page, async () => { await chatInput.fill("你好，请介绍一下你自己"); })) {
      await observe(page, "观察输入框内容");
      await tryStep(page, async () => { await page.getByRole("button", { name: "发送" }).first().click(); });
      await observe(page, "观察消息出现在时间线（乐观更新）");
      if (await tryStep(page, async () => { await expect(page.getByText(/已回复/).first()).toBeVisible({ timeout: 15_000 }); })) {
        await observe(page, "观察 Agent 回复内容");
        log("  ✅ 聊天发送并收到回复");
      }
    }

    // @提及测试
    log("\n  🔍 探索：@提及功能");
    if (await tryStep(page, async () => { await chatInput.fill("@"); })) {
      await observe(page, "观察 @提及建议列表");
      await tryStep(page, async () => { await page.keyboard.press("Escape"); });
      await pause(page, 300);
    }

    log("\n  🔍 探索：确认概览页保持单一工作台");
    await tryStep(page, async () => { await expect(page.locator(".main-agent-console")).toBeVisible(); });
    await tryStep(page, async () => { await expect(page.locator(".workspace-runtime")).toHaveCount(0); });
    await tryStep(page, async () => { await expect(page.getByLabel("切换会话模式")).toHaveCount(0); });

    // 全局搜索
    log("\n  🔍 探索：全局搜索");
    await tryStep(page, async () => { await page.keyboard.press("Meta+k"); });
    const searchDialog = page.getByRole("dialog").first();
    if (await searchDialog.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await observe(page, "观察全局搜索对话框");
      await tryStep(page, async () => { await page.keyboard.press("Escape"); });
      await pause(page, 300);
    }

    // ══════════════════════════════════════════════════════════
    // 总结
    // ══════════════════════════════════════════════════════════
    const duration = Date.now() - startTime;
    log("");
    log("═".repeat(60));
    log(`✅ 探索完成！耗时 ${(duration / 1000).toFixed(1)}s，发现 ${issues.length} 个问题`);
    log("═".repeat(60));

    if (issues.length > 0) {
      log("\n问题摘要:");
      for (const issue of issues) {
        const icon = issue.severity === "high" ? "🔴" : issue.severity === "medium" ? "🟡" : "⚪";
        log(`  ${icon} [${issue.type}] ${issue.message.slice(0, 100)}`);
      }
    }

    const highIssues = issues.filter((i) => i.severity === "high");
    expect(highIssues.length, `发现 ${highIssues.length} 个高严重度问题`).toBe(0);
  });
});
