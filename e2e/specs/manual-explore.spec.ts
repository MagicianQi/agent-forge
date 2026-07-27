import { test, expect } from "@playwright/test";
import { seedAgent, seedIssue, seedProject, seedWorkspace } from "../fixtures/seed.js";

/**
 * 模拟人类操作的详细功能测试
 * 按照真实用户路径逐步操作，每个测试包含多个步骤和详细断言
 */

test.describe("模拟人类操作 - 完整功能探索", () => {
  test.beforeAll(async ({ baseURL }) => {
    // 预置工作区
    const ctx = await (
      await import("@playwright/test")
    ).request.newContext({ baseURL });
    const res = await ctx.get(`${baseURL}/api/v1/workspaces`);
    const workspaces = await res.json();
    if (!workspaces.length) throw new Error("No workspace");
    await ctx.dispose();
  });

  test("1. 首次打开 - 概览页面与空状态", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    // 验证顶部栏
    await expect(page.locator("text=AgentForge").first()).toBeVisible();
    await expect(page.getByLabel("全局搜索")).toBeVisible();
    await expect(page.getByLabel("切换主题")).toBeVisible();

    // 验证侧边栏导航
    await expect(page.getByRole("link", { name: "概览" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Issue" })).toBeVisible();
    await expect(page.getByRole("link", { name: "项目" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Agents" })).toBeVisible();

    // 验证聊天界面
    await expect(page.getByLabel("选择聊天室")).toHaveText(/工作区大厅/);
    await expect(page.getByLabel("发送聊天室消息")).toBeVisible();
    await expect(page.getByRole("button", { name: "发送" })).toBeVisible();

    // 概览页保持单一工作台，不再渲染运行状态侧栏
    await expect(page.locator(".workspace-runtime")).toHaveCount(0);
  });

  test("2. 聊天 - 自动路由并发送消息", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "测试助手", instructions: "你是一个测试助手" });

    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    await expect(page.getByLabel("切换会话模式")).toHaveCount(0);
    await expect(page.getByLabel("选择响应 Agent")).toHaveCount(0);

    // 输入唯一消息，避免共享 E2E 数据库中的历史消息造成定位歧义
    const greeting = "你好，请介绍一下你自己（选择 Agent）";
    const input = page.getByLabel("发送聊天室消息");
    await input.fill(greeting);

    // 发送
    await page.getByRole("button", { name: "发送" }).click();

    // 验证消息出现在时间线
    await expect(page.getByText(greeting)).toBeVisible();

    // 等待回复
    await expect(page.getByText(/已回复/).first()).toBeVisible({ timeout: 15_000 });
  });

  test("3. 聊天 - 自动路由", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "自动Agent" });

    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    // 直接发送消息（自动模式）
    const input = page.getByLabel("发送聊天室消息");
    await input.fill("自动路由测试");
    await page.getByRole("button", { name: "发送" }).click();

    // 验证消息和回复
    await expect(page.getByText("自动路由测试")).toBeVisible();
    await expect(page.getByText(/已回复/).first()).toBeVisible({ timeout: 15_000 });
  });

  test("4. 聊天 - @ 提及功能", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "提及目标" });

    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    const input = page.getByLabel("发送聊天室消息");
    await input.click();
    await input.type("@", { delay: 50 });

    // 验证建议列表出现
    await expect(page.locator('.mention-autocomplete [role="option"]', { hasText: "提及目标" })).toBeVisible();

    // 选择 Agent
    await page.locator('.mention-autocomplete [role="option"]', { hasText: "提及目标" }).click();

    // 验证输入框中插入了 Agent 名
    await expect(input).toHaveValue(/@提及目标/);

    // 继续输入消息
    await input.fill("@提及目标 请处理这个任务");
    await page.getByRole("button", { name: "发送" }).click();

    // 验证发送成功
    await expect(page.getByText(/@提及目标 请处理这个任务/)).toBeVisible();
  });

  test("5. 聊天 - 项目面板切换", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedProject(baseURL!, workspaceId, { title: "新项目" });

    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    // 验证大厅在主会话
    await expect(page.getByLabel("选择聊天室")).toHaveText(/工作区大厅/);

    // 通过聊天室范围选择器切换项目会话
    await page.getByLabel("选择聊天室").click();
    await page.getByRole("menuitem", { name: "新项目" }).click();
    await expect(page.getByLabel("选择聊天室")).toHaveText(/新项目/);
  });

  test("6. Issue - 看板视图创建和浏览", async ({ page, baseURL }) => {
    await seedWorkspace(baseURL!);

    await page.goto("/issues");
    await expect(page.getByText("待办")).toBeVisible({ timeout: 15_000 });

    // 验证看板列
    await expect(page.getByText("进行中")).toBeVisible();

    // 点击新建
    await page.getByRole("button", { name: "新建 Issue" }).click();

    // 填写表单
    await page.getByLabel("标题").fill("我的第一个 Issue");
    await page.getByLabel("描述").fill("这是一个测试 Issue 的描述");

    // 保存
    const submit = page.getByRole("button", { name: "保存" });
    await expect(submit).toBeEnabled({ timeout: 15_000 });
    await submit.click();

    // 验证 Issue 出现在看板
    await expect(page.getByText("我的第一个 Issue")).toBeVisible({ timeout: 15_000 });
  });

  test("7. Issue - 列表视图和搜索", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "搜索测试A" });
    await seedIssue(baseURL!, workspaceId, { title: "搜索测试B" });

    await page.goto("/issues");
    await expect(page.getByText("待办")).toBeVisible({ timeout: 15_000 });

    // 切换到列表视图
    await page.getByRole("button", { name: "列表", exact: true }).click();

    // 验证 Issue 显示
    await expect(page.getByText("搜索测试A")).toBeVisible();
    await expect(page.getByText("搜索测试B")).toBeVisible();

    // 搜索
    await page.getByPlaceholder("搜索标题或描述…").fill("搜索测试A");
    await expect(page.getByText("搜索测试A")).toBeVisible();
    await expect(page.getByText("搜索测试B")).toHaveCount(0);
  });

  test("8. Issue - 从列表点击进入详情", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "详情评论测试", description: "描述内容" });

    await page.goto("/issues");
    await expect(page.getByText("详情评论测试")).toBeVisible({ timeout: 15_000 });

    // 双击进入详情
    await page.getByText("详情评论测试").dblclick();
    await expect(page).toHaveURL(/\/issues\/.+/, { timeout: 15_000 });

    // 验证详情页渲染
    await expect(page.getByText("活动")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("验收标准")).toBeVisible();
  });

  test("9. Project - 创建和列表", async ({ page, baseURL }) => {
    await seedWorkspace(baseURL!);

    await page.goto("/projects");
    await page.waitForSelector("h1", { timeout: 15_000 });

    // 创建项目
    await page.getByRole("button", { name: "新建仓库" }).click();
    await page.getByLabel("项目名称").fill("我的新项目");
    await page.getByLabel("描述").fill("项目描述文字");

    const submit = page.getByRole("button", { name: "保存" });
    await expect(submit).toBeEnabled({ timeout: 15_000 });
    await submit.click();

    // 验证项目出现
    await expect(page.getByText("我的新项目")).toBeVisible({ timeout: 15_000 });
  });

  test("10. Agent - 列表和创建对话框", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "已有Agent" });

    await page.goto("/agents");
    await page.waitForSelector("h1", { timeout: 15_000 });

    // 验证已有 Agent 显示
    await expect(page.getByText("已有Agent")).toBeVisible();

    // 打开创建对话框
    await page.getByRole("button", { name: "新建 Agent" }).click();
    await expect(page.getByRole("heading", { name: "新建 Agent" })).toBeVisible();

    // 验证表单字段
    await expect(page.getByLabel("名称")).toBeVisible();
    await expect(page.getByLabel("Provider")).toBeVisible();
    await expect(page.getByText("工作说明", { exact: true })).toBeVisible();

    // 关闭对话框
    await page.getByLabel("关闭新建 Agent").click();
  });

  test("11. 全局搜索功能", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "搜索唯一词" });
    await seedProject(baseURL!, workspaceId, { title: "搜索项目" });
    await seedAgent(baseURL!, workspaceId, { name: "搜索Agent" });

    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    // 打开搜索
    await page.getByLabel("全局搜索").click();
    await expect(page.getByRole("dialog")).toBeVisible();

    // 搜索
    await page.getByPlaceholder("搜索 Issue、项目或 Agent…").fill("搜索唯一词");

    // 验证结果
    await expect(page.getByText("搜索唯一词")).toBeVisible({ timeout: 15_000 });
  });

  test("12. 主题切换", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    // 获取初始主题
    const initial = await page.evaluate(() => localStorage.getItem("agentforge-theme"));

    // 切换
    await page.getByLabel("切换主题").click();

    // 验证变化
    const updated = await page.evaluate(() => localStorage.getItem("agentforge-theme"));
    expect(updated).not.toBe(initial);
  });

  test("13. 侧栏折叠", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    // 折叠侧栏
    await page.getByLabel("切换侧栏").click();

    // 验证 collapsed class
    await expect(page.locator(".app-shell")).toHaveClass(/sidebar-collapsed/);

    // 展开
    await page.getByLabel("切换侧栏").click();
    await expect(page.locator(".app-shell")).not.toHaveClass(/sidebar-collapsed/);
  });

  test("14. 聊天 - 回复消息", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "回复Agent" });

    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    // 发送消息
    await page.getByLabel("发送聊天室消息").fill("原始消息");
    await page.getByRole("button", { name: "发送" }).click();

    // 等待回复
    await expect(page.getByText(/已回复/).first()).toBeVisible({ timeout: 15_000 });

    // 点击回复按钮
    await page.getByRole("button", { name: /回复/ }).first().click();

    // 验证回复标记
    await expect(page.getByText(/延续上一条对话/).first()).toBeVisible();
  });

  test("15. 聊天 - 多 Agent 接力", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "第一棒" });
    await seedAgent(baseURL!, workspaceId, { name: "第二棒" });

    await page.goto("/");
    await page.waitForSelector("[aria-label='选择聊天室']", { timeout: 15_000 });

    const input = page.getByLabel("发送聊天室消息");
    await input.click();
    await input.type("@", { delay: 100 });
    await page.locator('.mention-autocomplete [role="option"]', { hasText: "第一棒" }).click();
    await input.type("@", { delay: 100 });
    await page.locator('.mention-autocomplete [role="option"]', { hasText: "第二棒" }).click();

    await expect(input).toHaveValue("@第一棒 @第二棒 ");
  });
});
