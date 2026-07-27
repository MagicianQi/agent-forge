import { test, expect } from "@playwright/test";
import { ChatPage } from "../support/helpers.js";
import { seedAgent, seedProject, seedWorkspace } from "../fixtures/seed.js";

test.describe("聊天流程", () => {
  test("大厅房间渲染聊天界面", async ({ page }) => {
    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();
    await expect(page.getByLabel("选择聊天室")).toHaveText(/工作区大厅/);
  });

  test("自动选择 Agent 发送消息并收到回复", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "实现 Agent" });

    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();
    await chat.sendMessage("请检查页面");

    await chat.assertMessageVisible("请检查页面");
    await chat.waitForReply(/已回复/);
  });

  test("自动路由选中可用 Agent", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "自动 Agent" });

    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();
    await chat.sendMessage("你好");
    await chat.waitForReply(/已回复/);
  });


  test("@ 提及 Agent", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "提及 Agent" });

    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();
    const input = page.getByLabel("发送聊天室消息");
    await input.fill("@");
    const option = page.locator('.mention-autocomplete [role="option"]', { hasText: "提及 Agent" });
    await option.click();
    await input.fill("@");
    await page.keyboard.press("Escape");
    await input.fill("请帮忙处理");
    await page.getByRole("button", { name: "发送" }).click();
    await chat.waitForReply(/已回复/);
  });

  test("项目房间通过范围选择器发送消息", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    const projectId = await seedProject(baseURL!, workspaceId, { title: "界面项目" });
    await seedAgent(baseURL!, workspaceId, { name: "项目 Agent" });

    await page.goto("/");
    const chat = new ChatPage(page);
    await chat.waitForChatReady();
    await chat.selectRoom("界面项目");
    await chat.sendMessage("请检查");
    await chat.assertMessageVisible("请检查");
  });

  test("多 Agent 接力顺序", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "多Agent甲" });
    await seedAgent(baseURL!, workspaceId, { name: "多Agent乙" });

    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();
    const input = page.getByLabel("发送聊天室消息");
    await input.click();
    await input.type("@", { delay: 100 });
    await page.locator('.mention-autocomplete [role="option"]', { hasText: "多Agent甲" }).click();
    await input.type("@", { delay: 100 });
    await page.locator('.mention-autocomplete [role="option"]', { hasText: "多Agent乙" }).click();
    await expect(input).toHaveValue("@多Agent甲 @多Agent乙 ");
  });

  test("回复消息", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "回复 Agent" });

    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();
    await chat.sendMessage("测试回复功能");
    await chat.waitForReply(/已回复/);
    // 点击回复按钮
    await page.getByRole("button", { name: /回复/ }).first().click();
    await expect(page.getByText(/延续上一条对话/).first()).toBeVisible({ timeout: 15_000 });
  });

  test("房间切换", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedProject(baseURL!, workspaceId, { title: "测试项目房间" });

    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();
    await chat.selectRoom("测试项目房间");
    await expect(page.getByLabel("选择聊天室")).toHaveText(/测试项目房间/);
  });
});
