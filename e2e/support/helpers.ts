import { type Page, expect } from "@playwright/test";

export class ChatPage {
  constructor(private page: Page) {}

  async goto() {
    await this.page.goto("/");
  }

  async waitForChatReady() {
    await expect(this.page.getByLabel("选择聊天室")).toBeVisible({ timeout: 15_000 });
    await expect(this.page.getByLabel("发送聊天室消息")).toBeVisible();
  }

  async selectRoom(name: string) {
    await this.page.getByLabel("选择聊天室").click();
    await this.page.getByRole("menuitem", { name }).click();
    await expect(this.page.getByLabel("选择聊天室")).toHaveText(new RegExp(name));
  }

  async sendMessage(content: string) {
    const input = this.page.getByLabel("发送聊天室消息");
    await input.fill(content);
    await this.page.getByRole("button", { name: "发送" }).click();
  }

  async waitForReply(text: string | RegExp) {
    await expect(this.page.getByText(text).first()).toBeVisible({ timeout: 15_000 });
  }

  async assertMessageVisible(content: string) {
    await expect(this.page.getByText(content)).toBeVisible();
  }
}

export class IssuesPage {
  constructor(private page: Page) {}

  async goto() {
    await this.page.goto("/issues");
    await expect(this.page.locator("h1", { hasText: "Issues" })).toBeVisible({ timeout: 15_000 });
  }

  async createIssue(title: string) {
    await this.page.getByRole("button", { name: "新建 Issue" }).click();
    await this.page.getByLabel("标题").fill(title);
    const submit = this.page.getByRole("button", { name: "保存" });
    await expect(submit).toBeEnabled({ timeout: 15_000 });
    await submit.click();
  }

  async assertIssueVisible(title: string) {
    await expect(this.page.getByText(title)).toBeVisible();
  }
}

export class ProjectsPage {
  constructor(private page: Page) {}

  async goto() {
    await this.page.goto("/projects");
    await expect(this.page.locator("h1", { hasText: "项目" })).toBeVisible({ timeout: 15_000 });
  }

  async createProject(title: string) {
    await this.page.getByRole("button", { name: "新建仓库" }).click();
    await this.page.getByLabel("项目名称").fill(title);
    const submit = this.page.getByRole("button", { name: "保存" });
    await expect(submit).toBeEnabled({ timeout: 15_000 });
    await submit.click();
  }

  async assertProjectVisible(title: string) {
    await expect(this.page.getByText(title)).toBeVisible();
  }
}

export class AgentsPage {
  constructor(private page: Page) {}

  async goto() {
    await this.page.goto("/agents");
    await expect(this.page.locator("h1", { hasText: "Agents" })).toBeVisible({ timeout: 15_000 });
  }

  async assertCreateDialogOpen() {
    await this.page.getByRole("button", { name: "新建 Agent" }).click();
    await expect(this.page.getByRole("heading", { name: "新建 Agent" })).toBeVisible();
    await expect(this.page.getByLabel("名称")).toBeVisible();
  }

  async assertAgentVisible(name: string) {
    await expect(this.page.getByText(name)).toBeVisible();
  }
}
