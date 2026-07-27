---
name: e2e-testing
description: 运行和管理 AgentForge 的 Playwright 浏览器自动化 E2E 测试
---

# E2E 浏览器测试

基于 Playwright 的端到端浏览器自动化测试，测试真实运行的 WebUI。

## 运行测试

```bash
pnpm test:e2e              # 运行全部 E2E 测试
pnpm test:e2e:ui           # 以 UI 模式运行（调试用）
pnpm test:e2e -- chat      # 只运行聊天测试
pnpm test:e2e -- --debug   # 单步调试模式
```

## 首次设置

```bash
# 安装浏览器到项目本地目录
mkdir -p e2e/.playwright-browsers
PLAYWRIGHT_BROWSERS_PATH="$(pwd)/e2e/.playwright-browsers" npx playwright install chromium
```

## 测试架构

- **Fake Provider**: 聊天流程使用 fake runner 返回确定性响应，不依赖外部 claude/codex CLI
- **数据库隔离**: 每次运行使用 `/tmp` 下的临时数据库，测试结束后自动清理
- **端口**: 默认使用 4318，避免与开发服务器 4317 冲突
- **服务启动**: Playwright webServer 自动启动完整应用（构建产物 + API + daemon）

## 编写新测试

- 测试文件放在 `e2e/specs/`，命名 `*.spec.ts`
- 使用 `e2e/support/helpers.ts` 中的页面对象（ChatPage, IssuesPage, ProjectsPage, AgentsPage）
- 预置数据用 `e2e/fixtures/seed.ts` 通过 API 创建
- 使用 `baseURL` fixture 获取服务地址，用 `seedWorkspace/seedAgent/seedProject/seedIssue` 预置数据

## 测试覆盖

共 25 个 E2E 测试，覆盖 5 大模块：

| 模块 | 测试数 | 覆盖内容 |
|------|--------|----------|
| 聊天 | 8 | 大厅/项目房间、指定/自动路由、@提及、多 Agent 接力、回复、房间切换 |
| Issue | 5 | 看板/列表视图、创建、搜索过滤、导航到详情 |
| Project | 3 | 列表、创建、导航到详情 |
| Agent | 4 | 列表、创建对话框、API 创建、导航到详情 |
| 导航 | 5 | 侧边栏导航、主题切换、侧栏折叠、全局搜索、搜索导航 |

## 注意事项

- 测试使用独立临时数据库（`/tmp/agentforge-e2e-*`），不影响真实数据
- 聊天流程使用 fake provider，返回确定性响应：`{agent.name} 已回复: {prompt前30字}`
- webServer 自动启动完整应用（API + WebUI + daemon）
- 浏览器安装在 `e2e/.playwright-browsers`，已 gitignore
- 所有测试串行执行（workers: 1），共享同一数据库
