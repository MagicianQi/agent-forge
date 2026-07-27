import { test, expect } from "@playwright/test";
import { ChatPage } from "../support/helpers.js";
import { seedAgent, seedWorkspace } from "../fixtures/seed.js";

test.describe("Agent 自动协作路由", () => {
  test("概览页不暴露模式和响应 Agent 控件", async ({ page, baseURL }) => {
    await seedWorkspace(baseURL!);
    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();

    await expect(page.getByLabel("切换会话模式")).toHaveCount(0);
    await expect(page.getByLabel("选择响应 Agent")).toHaveCount(0);
    await expect(page.locator(".workspace-runtime")).toHaveCount(0);
    await expect(page.locator(".project-session-panel")).toHaveCount(0);
  });

  test("发送消息时统一使用自动路由", async ({ page, baseURL }) => {
    await seedWorkspace(baseURL!);
    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();

    const requestPromise = page.waitForRequest(
      (request) => request.url().includes("/chat/rooms/") && request.url().endsWith("/messages") && request.method() === "POST",
      { timeout: 10_000 },
    );
    await chat.sendMessage("请检查当前项目状态");
    const request = await requestPromise;
    expect(request.postDataJSON()).toMatchObject({ routing: { mode: "auto" } });
  });

  test("支持用文本提及 Agent，而不是通过独立选择器路由", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    const agentName = `探索测试 Agent ${Date.now()}`;
    await seedAgent(baseURL!, workspaceId, { name: agentName });
    const chat = new ChatPage(page);
    await chat.goto();
    await chat.waitForChatReady();

    const input = page.getByLabel("发送聊天室消息");
    await input.fill("@");
    await expect(page.locator('.mention-autocomplete [role="option"]', { hasText: agentName })).toBeVisible();
    await page.locator('.mention-autocomplete [role="option"]', { hasText: agentName }).click();
    await input.fill(`${await input.inputValue()}请检查页面`);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "发送" }).click();
    await expect(page.getByText(new RegExp(`@${agentName} 请检查页面`))).toBeVisible();
  });
});
