---
name: exploratory-testing
description: 动态探索 AgentForge WebUI 的所有功能，发现交互问题。按依赖顺序遍历所有页面，验证每个功能的完整流程。
---

# 探索性浏览器测试

动态探索 AgentForge WebUI，发现交互问题。不是固定脚本——每次运行都根据描述自主探索。

## 测试原则

1. **按依赖顺序**：Agent → Project → Issue → 概览（后者的测试依赖前者创建的数据）
2. **先创建后探索**：每个阶段先创建实体，再探索该实体的所有功能
3. **Web-first 断言**：所有等待使用 `expect(locator).toBeVisible({ timeout: 15_000 })`，不固定 sleep
4. **深度优先**：进入详情页探索所有可交互元素，然后返回继续
5. **验证结果**：每个操作后验证状态变化（URL、文本、计数等）
6. **优雅降级**：发现问题时记录并继续，不中断整个测试

## 测试准备

```bash
export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
E2E_HEADED=true E2E_SLOWMO=150 pnpm test:e2e exploratory.spec.ts
```

测试服务器自动启动（端口 4318），使用临时数据库。

## 阶段 1：Agent 页面 (/agents)

### 创建 Agent
- 通过 API 创建：`POST /api/v1/agents`（noop 模型目录下 UI 表单不可用）
- 验证：`.agent-card` 可见

### 探索 Agent 列表
- 分段控件：切换"当前"/"已删除"视图
- 点击"新建 Agent"打开对话框
  - 验证表单字段：`getByLabel("名称")`、`getByLabel("Provider")`、`getByLabel("Codex 模型")` 或 `getByLabel("Claude 配置")`
  - 切换 Provider 验证模型标签变化
  - 点击取消关闭

### 进入 Agent 详情
- 点击"查看详情"进入详情页
- 验证 URL 匹配 `/\/agents\/.+/`

### Agent 详情功能
- **打招呼测试**：
  - 点击"打招呼测试"（`.agent-hero-actions` 内按钮）
  - 验证按钮变为"测试中…"（加载状态）
  - 等待 toast（`.toast.ok` 或 `.toast.error` 都接受）
  - 验证会话出现在侧边栏（含"连通性测试"文本）
  - 点击会话 → 验证 `.greeting-result` 卡片（ok/failed 都接受）
  - 验证对话气泡（`.timeline-bubble`）可见
- **会话历史**：
  - 点击侧边栏不同会话 → 验证内容切换
  - 验证会话分页（"上一页"/"下一页"）
  - 点击"刷新历史会话"按钮
  - 点击"调试信息"按钮 → 验证抽屉打开（"会话调试信息"）
- **编辑 Agent**：
  - 点击"编辑" → 修改名称/工作说明 → 保存
  - 验证更新后的名称显示
- **删除/恢复**：
  - 点击"删除" → 验证对话框 → 确认
  - 切换到"已删除"视图 → 验证 Agent 出现在回收站
  - 点击"恢复" → 验证回到当前列表
  - 验证"彻底删除"需要输入名称确认

## 阶段 2：Project 页面 (/projects)

### 创建 Project
- 点击"新建仓库" → 填写 `getByLabel("项目名称")` → 点击"保存"
- 验证：`.project-card` 可见

### 探索 Project 列表
- 分段控件：切换"当前"/"已删除"视图
- 点击"加载目录"打开加载模式对话框
  - 验证表单切换到"项目根目录"字段
  - 点击取消关闭
- 验证项目卡片信息：状态、标题、描述、Git 分支、完成度进度条、Issue 数量

### 进入 Project 详情
- 点击项目卡片进入详情页
- 验证 URL 匹配 `/\/projects\/.+/`

### Project 详情功能
- **编辑项目**：
  - 点击"编辑项目" → 修改标题/描述/状态 → 保存
  - 验证更新
- **项目会话**：
  - 在概览页侧边栏点击项目 chip（`.workspace-runtime .project-chip`）
  - 等待 `.project-session-panel`
  - 发送消息 → 验证回复出现在 `.project-session-messages`
  - 切换不同项目 chip 验证内容变化
- **新建 Issue**：
  - 点击"新建 Issue" → 填写标题 → 保存
  - 验证 Issue 出现在项目 Issue 列表
- **Git 面板**：
  - 验证仓库详情：基准分支、当前分支、HEAD
  - 验证 Issue 执行目录列表
  - 验证 Git 操作历史
  - 点击"复制工作目录路径"
- **删除/恢复/彻底删除**：验证生命周期操作

## 阶段 3：Issue 页面 (/issues)

### 创建 Issue
- 点击"新建 Issue" → 填写 `getByLabel("标题")` → 点击"保存"
- 验证：`.issue-card` 或 `.table-row` 可见

### Issue 列表功能
- **视图切换**：
  - 分段控件：点击"看板"/"列表" tab
  - 验证视图变化
- **搜索**：
  - 输入关键词（`getByPlaceholder("搜索标题或描述…")`）
  - 验证过滤结果
- **过滤器**：
  - 项目过滤下拉
  - 负责人过滤下拉
- **分段控件**：切换"当前"/"已删除"

### Issue 看板功能
- **拖拽测试**：
  - 在看板视图拖动卡片到另一列
  - dnd-kit 拖拽需要中间 mouse.move 步骤：
    ```
    card.boundingBox() → mouse.move(center) → mouse.down()
    → mouse.move(+30, steps:5) → mouse.move(target, steps:10) → mouse.up()
    ```
  - 验证卡片移动 + 计数变化 + `POST /api/v1/issues/reorder` 触发
  - 列标签：待整理(backlog)、待办(todo)、进行中(in_progress)、待审核(in_review)、已完成(done)

### Issue 列表视图
- 验证表格列：Issue、状态、优先级、项目、负责人、更新
- 点击行跳转详情

### Issue 详情功能
- 双击卡片或点击箭头进入详情
- 验证 URL 匹配 `/\/issues\/.+/`
- **标题编辑**：
  - 点击标题（`.inline-title`）→ 修改 → 失焦保存
  - 验证更新
- **状态流转**：
  - 使用 `.status-select` 下拉改变状态
  - 验证状态变化
- **验收标准**：
  - 添加/编辑/删除验收标准
  - 验证类型选择（功能/自动化测试/浏览器/人工检查）
- **评论**：
  - 在评论输入框输入文本 → 点击发送
  - 验证评论出现在活动时间线
  - 评论中的 @mention
- **验收面板**（仅 in_review 状态）：
  - 点击"一键确认验收"
  - 或"详细验收"：逐条确认标准、选择证据、填写备注
  - 验证验收成功 → Issue 状态变为已完成
- **驳回修改**：
  - 点击"驳回修改"
  - 选择未通过标准、填写原因
  - 验证 Issue 回到进行中状态
- **侧边栏属性**：
  - 负责人下拉
  - 优先级下拉（紧急/高/中/低/无）
  - 执行模式切换（代码变更/只读查询）
  - 项目切换
  - 截止日期选择
- **执行记录**：
  - 当前/已归档切换
  - Task 列表

## 阶段 4：概览页面 (/)

### 大厅聊天
- **选择响应 Agent**：
  - `getByLabel("选择响应 Agent")` → 点击 menuitem
  - 验证按钮文本变化
- **发送消息**：
  - `getByLabel("发送聊天室消息")` 输入 → `getByRole("button", { name: "发送" })`
  - 验证消息出现在时间线（乐观更新）
  - 验证收到回复（`getByText(/已回复/)`）
- **@提及**：
  - 输入 `@` → 等待建议列表 → 选择 Agent
  - 验证 mention 插入到输入框
  - 发送后验证 mention 状态（排队/回复中/已回复/失败）
- **#引用**：
  - 输入 `#` → 等待 Issue 建议 → 选择 Issue
  - 验证 Issue 引用插入
- **/快捷动作**：
  - 输入 `/` → 验证快捷动作列表（查看状态/创建 Issue/拆分需求/指派 Agent/检查交付/开始验收）
  - 选择动作验证执行
- **回复消息**：
  - 点击 `getByRole("button", { name: /回复/ })`
  - 验证"延续上一条对话"标记出现
  - 发送回复
- **工具确认**：
  - 如果 Agent 返回需要确认的工具调用
  - 点击"确认执行"或"取消"
  - 验证工具卡片状态变化

### 模式切换
- 点击 `getByLabel("切换会话模式")`
- 验证 6 种模式：对话/讨论/规划/执行/监控/评审
- 选择"规划" → 验证按钮文本变化
- 验证 `PATCH /chat/rooms/{id}/mode` 请求

### 项目房间
- 侧边栏点击项目 chip → 打开 `.project-session-panel`
- 发送消息 → 验证回复
- 验证压缩摘要展示
- 切换不同项目 chip

### 全局搜索
- 按 `⌘K` 或点击 `getByLabel("全局搜索")`
- 验证对话框打开
- 输入关键词 → 验证搜索结果（Issue/项目/Agent）
- 点击结果 → 验证导航到对应页面
- 按 ESC 关闭

### 成员管理
- 点击成员按钮（`getByRole("button", { name: /成员/ })`）
- 验证成员管理对话框
- 添加/移除参与者

### 执行状态面板
- 验证"正在运行"区域
- 验证"需要处理"区域
- 点击运行卡片 → 验证运行详情抽屉
- 取消/重试执行

## 全局功能

### 侧栏导航
- 点击"概览"/"Issue"/"项目"/"Agents" 验证页面切换
- 验证当前导航项高亮
- 点击"切换侧栏"验证折叠/展开
- 验证折叠后 `.app-shell.sidebar-collapsed` 类

### 主题切换
- 点击 `getByLabel("切换主题")`
- 验证 localStorage `agentforge-theme` 变化
- 验证 UI 主题变化

### 工作区选择器
- 如果有多个工作区，切换工作区验证数据变化

### Toast 通知
- 操作成功后验证 `.toast.ok` 出现
- 操作失败后验证 `.toast.error` 出现

### SSE 实时更新
- 在另一个标签页/窗口创建实体
- 验证当前页面自动刷新显示新实体

## 已验证选择器参考

| 功能 | 选择器 |
|------|--------|
| Agent 卡片 | `.agent-card` |
| Project 卡片 | `.project-card` |
| 项目 chip | `.workspace-runtime .project-chip` |
| 项目会话面板 | `.project-session-panel` |
| 项目消息列表 | `.project-session-messages` |
| 问候按钮 | `.agent-hero-actions` button "打招呼测试" |
| 问候会话 | `aside.session-sidebar` button 含 "连通性测试" |
| 问候结果 | `.greeting-result.ok` / `.greeting-result.failed` |
| 对话气泡 | `.timeline-bubble.agent` / `.timeline-bubble.user` |
| 看板 | `.board` |
| 看板列 | `.board-column`（header 含状态标签 + 计数 `<b>`） |
| Issue 卡片 | `.issue-card` |
| Issue 状态选择 | `.status-select` |
| 聊天输入 | `getByLabel("发送聊天室消息")` |
| 发送按钮 | `getByRole("button", { name: "发送" })` |
| Agent 选择 | `getByLabel("选择响应 Agent")` |
| 房间选择 | `getByLabel("选择聊天室")` |
| 模式切换 | `getByLabel("切换会话模式")` |
| 全局搜索 | `getByLabel("全局搜索")` |
| 主题切换 | `getByLabel("切换主题")` |
| 侧栏折叠 | `getByLabel("切换侧栏")` |
| 搜索框 | `getByPlaceholder("搜索标题或描述…")` |
| 表单字段 | `getByLabel("标题")` / `getByLabel("项目名称")` 等 |
| 保存按钮 | `getByRole("button", { name: "保存" })` |
| 查看详情 | `getByRole("button", { name: "查看详情" })` |
| Toast | `.toast.ok` / `.toast.error` |

## 注意事项

- **noop 模型目录**：测试服务器使用空模型目录，Agent 必须通过 API 创建
- **fake runner**：聊天回复返回 `"{agent} 已回复: {prompt前30字}"`，无延迟
- **SSE 连接**：页面有持久 SSE 连接，使用 `domcontentloaded` 而非 `networkidle`
- **Radix Dialog**：表单是模态框，通过 Portal 渲染，不在 `<main>` 内
- **dnd-kit 拖拽**：需要中间 mouse.move 步骤，不能直接用 `dragTo()`
- **破坏性操作**：跳过删除/永久删除等破坏性操作（除非专门测试生命周期）
- **数据依赖**：后续阶段依赖前一阶段创建的实体名称
- **表单联动**：Issue 表单选择项目后才可分配负责人；Agent 表单选择 Provider 后模型标签变化
- **乐观更新**：聊天消息发送后立即显示（乐观更新），然后被服务器响应替换

## 问题记录

发现问题时：
1. 记录到 IssueCollector（type, severity, url, element, message）
2. 截图保存
3. 继续测试，不中断

严重度分级：
- **high**：页面崩溃、React 错误边界、HTTP 500、功能完全不可用
- **medium**：操作失败、验证不通过、元素找不到
- **low**：样式问题、轻微布局异常
