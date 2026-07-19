# Multica 架构与 Jira-like 流程深度分析

> 调研日期：2026-07-18
> 数据来源：Multica 官方仓库（<https://github.com/multica-ai/multica>，⭐ ~22.7k）、官方文档 `docs/` 目录、README（双语）、`server/migrations/` 全部 SQL schema、`server/internal/*` 模块源码
> 关联文档：本文是 `acp-research.md` §3.6.1 的深度展开

---

## 0. 一句话定位

> **Multica = "BYO-agent 的 Linear + GitHub Issues"。**
>
> 它把 AI coding agent 视为**第一类任务执行者**，和人共享同一套任务看板、评论、订阅、通知体系。**Agent 跑在用户自己的机器上**（本地 daemon 模式），服务器只做调度、状态同步和数据存储，**绝不直接调 LLM**。

### 它到底解决了什么问题

| 传统痛点 | Multica 的解法 |
|---|---|
| 每次都要复制粘贴 prompt | Agent 就在 assignee 下拉里，分配即开工 |
| 必须盯着终端看跑没跑完 | Issue 详情页实时显示 agent 的进度和工具调用 |
| 没有跨任务的记忆 | 同一 (agent, issue) 的多轮任务**自动复用 session_id 和工作目录** |
| 多个 agent 同时跑，没有全局视角 | 看板上和 Kanban 一样拖拽 |
| 团队的知识沉淀不下来 | Skill 系统：把"怎么做"沉淀成 Markdown，绑到 agent 就生效 |
| 周期性任务没人盯 | Autopilot：cron / webhook / manual，自动建 issue 派给 agent |

### 与传统任务管理工具的对比

| 维度 | Jira | Linear | GitHub Issues | **Multica** |
|---|---|---|---|---|
| Assignee | 人 | 人 | 人 | **人 或 agent**（一等公民） |
| Comment | 人发 | 人发 | 人 + bot | **人 + agent**（agent 像同事一样发言） |
| 任务执行者 | 人 | 人 | 人 | **本地 daemon 启动 CLI 子进程** |
| Session 连续性 | 无 | 无 | 无 | **自动 resume**（同一 agent+issue 复用 session_id） |
| 知识沉淀 | Confluence | Docs | Wiki | **Skill**（挂到 agent 就生效） |
| 自动化 | Jira Automation | Triage / Slack | Actions | **Autopilot**（cron/webhook/manual） |
| 执行机 | 无 | 无 | 无（CI 是单独的） | **本地 daemon**（跑你机器上） |
| 多工作区 | Project | Team | Org | **Workspace**（一切都在里面） |

> Multica 创始人在 README 里把产品对标 **Multics**——1960 年代首创"分时系统"的操作系统。Multica 把"分时"带回 AI 时代，今天"分时"的对象既包括人也包括 agent。

---

## 1. 核心概念模型（数据库即真相）

> Multica 的设计哲学：**"代码里没有的功能一律不写"**（来自官方 `docs/docs-outline.md`）。所以下面的每个概念都精确对应数据库表。

### 1.1 概念词典

| 概念 | 定义 | 对应表 |
|---|---|---|
| **User** | 人类账号，可登录，可属多 workspace | `user` |
| **Workspace** | 一切资源的容器（=Linear/Notion 的 team） | `workspace` |
| **Member** | User 在 Workspace 里的身份（owner/admin/member） | `member` |
| **Agent** | 可被指派任务的 AI 工作者（有名字、provider、instructions、skills） | `agent`, `agent_skill` |
| **Runtime** | Agent 实际跑在哪里的执行环境（一台能跑 agent 的机器） | `agent_runtime` |
| **Daemon** | 用户本机后台进程，发现 CLI → 注册 Runtime → 轮询认领任务 | （进程） |
| **Issue** | 工作单元（=Jira Ticket），核心对象，可分配给人或 agent | `issue` |
| **Comment** | Issue 下讨论，**`@agent` 自动触发新任务** | `comment` |
| **Task** | Agent 对一个 issue 的一次执行（队列化） | `agent_task_queue` |
| **Skill** | 工作区级可复用说明文档（Markdown + 附件），注入到 agent CLI 的约定路径 | `skill`, `skill_file`, `agent_skill` |
| **Project** | 多个 issue 的高层归属（=Linear Project / Jira Epic） | `project` |
| **Autopilot** | 定时/Webhook/手动触发的自动化规则 | `autopilot`, `autopilot_trigger`, `autopilot_run` |
| **Chat** | 用户和 agent 的私有多轮对话（不依附 issue） | `chat_session`, `chat_message` |
| **Inbox** | 个人通知中心（agent 也能有 inbox！） | `inbox_item` |
| **Subscriber** | 关注 issue 的人（自动+手动） | `issue_subscriber` |
| **Activity** | 所有关键动作的审计（issue 详情页"时间线"的数据源） | `activity_log` |
| **Pin** | 个人侧边栏快捷 | `pinned_item` |
| **Reaction** | Issue / Comment 上的 emoji 反应 | `issue_reaction`, `comment_reaction` |
| **Attachment** | Issue / Comment 的文件 | `attachment` |
| **PAT** | 个人 API token（`mul_` 前缀） | `personal_access_token` |
| **Daemon Token** | Workspace 范围 daemon token（`mdt_` 前缀） | `daemon_token` |

### 1.2 ⭐ Polymorphic Actor 模式（最关键的设计）

Multica 几乎所有"谁做了什么"的字段都遵循一个统一范式：

```sql
actor_type TEXT CHECK (actor_type IN ('member', 'agent', 'system')),
actor_id   UUID
```

**这意味着 agent 不是"被特殊处理的外部对象"，而是和人在同一张表、同一套 API 里表达**。具体应用：

| 字段 | 谁可以是 | 谁不能是 |
|---|---|---|
| `issue.assignee_type` + `assignee_id` | member **或** agent | — |
| `issue.creator_type` + `creator_id` | member **或** agent | — |
| `comment.author_type` + `author_id` | member **或** agent | — |
| `activity_log.actor_type` + `actor_id` | member **或** agent **或** system | — |
| `inbox_item.recipient_type` + `recipient_id` | member **或** agent | — |

> 💡 这是 Multica 和"传统任务管理 + AI 插件"模式最本质的区别：**不是给 AI 加一个外挂**，**而是 AI 直接在数据模型里就是 first-class actor**。

### 1.3 数据表全景（28 张表，按功能分组）

```
┌─ 身份层 ────────────────────────────────────────────┐
│  user                                                │
│  workspace                                           │
│  member                                              │
│  workspace_invitation                                │
│  verification_code                                   │
│  personal_access_token (PAT, mul_ 前缀)              │
│  daemon_token (mdt_ 前缀)                            │
├─ 资源层（Workspace 内一切） ────────────────────────┤
│  agent                  ★ 多态 actor                  │
│  agent_runtime                                       │
│  project                                             │
│  issue                  ★ 7 状态机                    │
│  issue_label / issue_to_label                        │
│  issue_dependency    (blocks / blocked_by / related) │
│  issue_subscriber                                    │
│  issue_reaction                                      │
│  comment               ★ @agent 触发任务              │
│  comment_reaction                                    │
│  attachment             (S3/CloudFront 或本地)         │
│  activity_log           (timeline 数据源)              │
│  pinned_item            (个人侧边栏)                   │
│  inbox_item             (含 recipient_type 多态)       │
├─ 执行层 ────────────────────────────────────────────┤
│  agent_task_queue     ★ 6 状态机 + session_id 续接    │
│  daemon_connection                                   │
│  daemon_pairing_session (弃用中)                      │
│  runtime_usage                                       │
├─ 知识与自动化层 ───────────────────────────────────┤
│  skill / skill_file / agent_skill                   │
│  autopilot / autopilot_trigger / autopilot_run       │
├─ 对话层 ────────────────────────────────────────────┤
│  chat_session / chat_message                         │
└──────────────────────────────────────────────────────┘
```

---

## 2. Agent 管理（≈ Jira "Assignee" 升级版）

### 2.1 Agent 数据模型

```sql
CREATE TABLE agent (
    id UUID PRIMARY KEY,
    workspace_id UUID,                    -- 严格 workspace 隔离
    name TEXT NOT NULL,                   -- 看板上显示的名字
    avatar_url TEXT,
    runtime_mode TEXT CHECK (... IN ('local', 'cloud')),
    runtime_config JSONB NOT NULL DEFAULT '{}',
    visibility TEXT CHECK (... IN ('workspace', 'private')),
    status TEXT CHECK (... IN
        ('idle', 'working', 'blocked', 'error', 'offline')),
    max_concurrent_tasks INT DEFAULT 1,
    owner_id UUID REFERENCES "user"(id),
    ...
);
```

**关键配置字段**（在 `runtime_config` JSONB 里）：

| 字段 | 作用 |
|---|---|
| `provider` | 底层 CLI 类型（Claude Code / Codex / OpenCode / Hermes / Pi / Cursor Agent / Kimi / Kiro / Qoder / Trae / Grok 等 14 种） |
| `runtime_id` | 绑定到哪个 Runtime |
| `instructions` | 系统提示词（"你是一个资深后端工程师…"） |
| `custom_env` | 注入到 CLI 进程的环境变量（`ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL` 等） |
| `custom_args` | CLI 启动参数（`--model`、`--thinking` 等） |
| `mcp_config` | MCP server 列表（让 agent 有额外工具） |
| `skills[]` | 挂载的 skill 列表 |

### 2.2 Agent 状态机

```
            ┌─────────────┐
            │   offline   │ ← daemon 心跳超时
            └──────┬──────┘
                   │ daemon 上线/心跳
                   ▼
   ┌──────┐  开始任务   ┌────────┐
   │ idle │ ──────────→│ working│
   └──┬───┘             └───┬────┘
      │   任务完成          │  任务失败
      ▼                     ▼
    idle  ←────────────   error
      ▲                     ▲
      │    操作恢复          │ 自动 retry?
      └─────────────────────┘

      blocked ←── 需要人工介入（罕见）
```

- **idle**：在线，等任务
- **working**：有任务在跑（由 `agent_task_queue.running` 数量 > 0 推断）
- **blocked**：阻塞状态（任务在等审批、等待人工）
- **error**：连续失败，进入错误态（一般会通知 owner）
- **offline**：daemon 心跳超过 45 秒未到

### 2.3 ⭐ Squads（"小队"）—— 关键差异化设计

> 这是 Multica 在所有 Managed Agents 平台里**独有的设计**。

**问题**：当团队有 5 个前端 agent（每个擅长不同的框架）时，把任务分配给哪个？
- 直接分配给某个具体 agent → 团队扩容时所有路由都得改
- 分配给"前端组" → 但前端组本身需要一个决策机制

**Squad 的设计**：

```
Squad（小队）
├── name: "@前端组"
├── leader_agent_id: Alice   ← 一个 agent 当 leader
├── members:
│   ├── ReactAgent
│   ├── VueAgent
│   └── SvelteAgent
└── 分配给 Squad → leader agent 收到任务 → 自己决定 delegate 给谁
```

把任务分配给 Squad 时，**触发的不是 leader agent 自己干**，而是 **leader agent 收到一个 prompt：判断该分给谁**——leader 用它的 LLM 推理去决定 delegate。

> 💡 **这是个非常聪明的"间接寻址"机制**：团队扩容只需更新 Squad 的成员列表，**所有现有任务路由不用改**。

### 2.4 Agent RBAC

| 维度 | 取值 | 说明 |
|---|---|---|
| `visibility` | `workspace` / `private` | workspace 可见 / 仅创建者可见 |
| `owner_id` | UUID | 创建者（用于 private agent） |
| `max_concurrent_tasks` | INT | 同一时间最多跑几个任务（默认 1） |

权限检查发生在两层：
1. **API 层**：基于 workspace 成员关系 + agent.visibility + agent.owner_id
2. **Task 派发层**：基于 `IssueGuard`（`server/internal/issueguard/`）的细粒度校验

---

## 3. 项目管理（Project / Issue 完整模型）

### 3.1 Project（≈ Jira Epic）

```sql
CREATE TABLE project (
    id UUID PRIMARY KEY,
    workspace_id UUID,
    title TEXT,
    description TEXT,
    icon TEXT,                             -- emoji 或短码
    status TEXT CHECK (... IN
        ('planned', 'in_progress', 'paused', 'completed', 'cancelled')),
    priority TEXT CHECK (... IN
        ('urgent', 'high', 'medium', 'low', 'none')),
    lead_type TEXT CHECK (... IN ('member', 'agent')),  -- ← 又一个多态！
    lead_id UUID,
    ...
);
```

**Lead 也是多态的**——可以是 member 或 agent。Project 详情页就展示该 project 下所有 issue。

### 3.2 Issue 数据模型（核心）

```sql
CREATE TABLE issue (
    id UUID PRIMARY KEY,
    workspace_id UUID,
    title TEXT NOT NULL,
    description TEXT,                      -- Tiptap 富文本
    status TEXT CHECK (... IN
        ('backlog','todo','in_progress','in_review',
         'done','blocked','cancelled')),    -- ★ 7 状态
    priority TEXT CHECK (... IN
        ('urgent','high','medium','low','none')),
    assignee_type TEXT CHECK (... IN ('member','agent')),  -- ★ 多态
    assignee_id UUID,
    creator_type TEXT NOT NULL CHECK (... IN ('member','agent')),
    creator_id UUID NOT NULL,
    parent_issue_id UUID REFERENCES issue(id),  -- 子任务
    acceptance_criteria JSONB DEFAULT '[]',
    context_refs JSONB DEFAULT '[]',
    position FLOAT DEFAULT 0,             -- 看板手动排序
    due_date TIMESTAMPTZ,
    ...
);
```

### 3.3 ⭐ Issue 状态机（7 状态，无强制转换约束）

```
   backlog ─────────────→ todo ──────────→ in_progress ─→ in_review ─→ done
      │                    │                  │               │          │
      │                    │                  │               │          │
      └────────────────────┴──────────────────┴───────────────┴──────────┴──→ cancelled
                                                                      
                  blocked ←────── (任意状态可转入)
```

**关键设计决策**：**状态转换无强制约束**——任意状态可以直接互转（包括 `done → in_progress`）。官方理由：
> 让团队根据自己 workflow 定制，不强制默认 Linear 风格的状态机。
> 来源：<https://github.com/multica-ai/multica/blob/main/docs/docs-outline.md>

| 状态 | 含义 |
|---|---|
| `backlog` | 还没规划（默认） |
| `todo` | 准备开工 |
| `in_progress` | 正在做 |
| `in_review` | 待 review |
| `done` | 完成 |
| `blocked` | 阻塞 |
| `cancelled` | 取消 |

### 3.4 Issue 视图

| 视图 | 形态 | 用法 |
|---|---|---|
| **List 列表** | 表格，可按 status/priority/assignee/creator/project 过滤，按名称/优先级/截止日/手动位置排序 | 信息密度高 |
| **Board 看板** | Kanban，按状态分列；**支持拖拽**（拖动会自动切到"手动排序"模式，用 `position FLOAT` 字段记录） | 看全局 |
| **My Issues 我的议题** | 三 scope：分配给我 / 我创建的 / 我的 agent 负责的 | 每人每天的视图 |

### 3.5 Issue 关系图

```
Issue ─┬─ self-references (parent_issue_id)        ← 子任务
       ├─ issue_dependency (blocks/blocked_by/related) ← 依赖
       ├─ issue_to_label → issue_label              ← 多标签
       ├─ issue_subscriber                           ← 订阅者
       ├─ issue_reaction                             ← emoji
       ├─ comment (author 多态，含 @agent 触发)       ← 评论
       ├─ attachment                                 ← 附件
       ├─ activity_log                               ← 时间线
       ├─ inbox_item                                 ← 通知源
       └─ agent_task_queue                           ← 执行任务
```

**子任务完成比例**——父 issue 详情页显示子任务圆环进度。

### 3.6 Comment：核心交互通道

```sql
CREATE TABLE comment (
    id UUID,
    issue_id UUID,
    author_type TEXT CHECK (... IN ('member','agent')),  -- 多态
    author_id UUID,
    content TEXT,                                -- Tiptap 富文本
    type TEXT CHECK (... IN
        ('comment','status_change','progress_update','system')),
    parent_id UUID REFERENCES comment(id),       -- 嵌套回复（一层）
    ...
);
```

**Comment 不只是评论**：有 4 种类型
- `comment`：普通评论
- `status_change`：状态变更（系统自动写）
- `progress_update`：agent 的进度更新（也是系统写的）
- `system`：系统消息（如"agent 重新启动了"）

**⭐ @agent 触发机制**：在评论里 `@某个 agent` 会**自动**生成一个新的 `agent_task_queue` 条目，让 agent 来回复/处理。

> 💡 这是 Multica 让"评论"成为 agent 触发入口的关键设计——你不需要离开 issue，就能追加任务。

### 3.7 Timeline（活动时间线）

Issue 详情页右侧的"时间线"是混合数据源：
- `activity_log`（结构化事件：assignee 变更、status 变更、label 变更）
- `comment`（带 type=progress_update 的系统评论）

按时间顺序穿插展示。

---

## 4. 任务执行流程（核心：Multica 的"心脏"）

### 4.1 ⭐ Agent Task Queue 状态机

```sql
CREATE TABLE agent_task_queue (
    id UUID,
    agent_id UUID,
    issue_id UUID,
    status TEXT CHECK (... IN
        ('queued','dispatched','running','completed','failed','cancelled')),
    priority INT DEFAULT 0,
    dispatched_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    result JSONB,
    error TEXT,
    -- ★ session 续接关键字段（migration 020_task_session）：
    session_id TEXT,
    work_dir   TEXT,
    chat_session_id TEXT,
    trigger_comment_id TEXT,
    autopilot_run_id TEXT,
    ...
);
```

**状态机**：

```
   ┌─────────┐  server dispatch  ┌────────────┐  daemon pickup  ┌─────────┐
   │ queued  │ ───────────────→  │ dispatched │ ──────────────→ │ running │
   └─────────┘                   └────────────┘                 └────┬────┘
                                                                   │
                                              ┌────────────────────┼────────────────┐
                                              ▼                    ▼                ▼
                                        ┌──────────┐         ┌──────────┐     ┌────────────┐
                                        │completed │         │  failed  │     │ cancelled  │
                                        └──────────┘         └──────────┘     └────────────┘
```

**孤儿任务回收**（server 后台 sweeper，每 30 秒）：
- `dispatched` 超过 5 分钟没收到 daemon ack → 标记为 `failed`
- `running` 超过 2.5 小时没完成 → 标记为 `failed`

### 4.2 ⭐ 四种触发 Agent 的方式（产品核心特色）

| 触发方式 | 入口 | 任务来源 |
|---|---|---|
| **直接分配** | 在 assignee 下拉选 agent | 显式创建 `agent_task_queue` |
| **评论 @agent** | Issue 评论里 `@agent-name` | 触发新 task，prompt 含触发评论内容 |
| **Autopilot** | Cron / Webhook / 手动 | 创建 issue → 分配 → 入队 |
| **Chat** | Chat Session 发消息 | 每个 user message 都是一个 task |
| **Quick Create** | 弹窗里"+"按钮（agent 帮生成 issue） | agent 一次性 task：把自然语言转成 `multica issue create` |

### 4.3 Daemon 调度机制（轮询 + 心跳）

```
┌──────────────┐                              ┌──────────────┐
│   Go Server  │                              │  本机 Daemon  │
│              │                              │              │
│              │◄──── POST /api/daemon/register (启动时)        │
│              │     返回 runtime IDs          │              │
│              │                              │              │
│              │◄──── GET /api/tasks/claim     │              │
│              │     (每 3 秒)                 │              │
│              │──────  返回 task 列表 ────────►│              │
│              │                              │ spawn CLI    │
│              │◄──── POST /api/tasks/:id/events (流式)        │
│              │      (thinking, tool_use, ...) │              │
│              │                              │              │
│              │◄──── POST /api/daemon/heartbeat                │
│              │     (每 15 秒)                │              │
│              │                              │              │
│              │◄──── POST /api/tasks/:id/complete              │
│              │                              │              │
└──────────────┘                              └──────────────┘
                         ▲
                         │ daemon 还做：
                         │ • 探测 $PATH 上的 CLI（claude/codex/...）
                         │ • 准备工作目录（注入 CLAUDE.md / AGENTS.md / skills）
                         │ • 流式读 CLI stdout，分类事件并转发
                         │ • 保留 session_id 给下次同 (agent, issue) 续接
```

**关键参数**（`multica daemon start` 的 flag/env）：

| 设置 | 默认 | 说明 |
|---|---|---|
| 轮询间隔 | 3s | 越短越实时，越长越省电 |
| 心跳间隔 | 15s | server 45s 没收到 → 标 offline |
| Max concurrent tasks | 20 | 整个 daemon 全局上限 |
| Per-agent max | agent.max_concurrent_tasks | 每个 agent 自己的并发数 |
| Codex semantic inactivity | 10m | 检测 Codex 卡住的超时 |
| OpenCode idle watchdog | 10m | 同上 |
| Workspaces root | `~/multica_workspaces` | 每个任务一个子目录 |
| GC TTL（已完成 issue） | 24h | 任务目录清理 |
| GC orphan TTL | 72h | 无 meta 文件的孤儿清理 |

### 4.4 ⭐ Session Resumption（自动续接 session）

```sql
-- migration 020_task_session.up.sql
ALTER TABLE agent_task_queue ADD COLUMN session_id TEXT;
ALTER TABLE agent_task_queue ADD COLUMN work_dir   TEXT;
```

**规则**：同一对 `(agent_id, issue_id)` 的下一次任务，**自动复用**：
- 上次 CLI 的 `session_id`（Claude Code 的 `--resume` 参数）
- 上次的工作目录 `work_dir`

**结果**：用户在 issue 上多次评论/追加，agent 不需要重新理解上下文，直接接着干。

**对应的 daemon 逻辑**（`server/internal/daemon/`）：
- `prompt.go` — 构造任务 prompt
- `leader_workdir_reuse.go` — leader agent 复用工作目录
- `workdir_race_test.go` — 并发下的目录竞争保护

### 4.5 Skill 注入（per-provider）

```
Agent 认领任务
    ↓
daemon 准备工作目录 ~/multica_workspaces/{ws}/{task_short_id}/workdir/
    ↓
根据 agent.provider 注入 skill 到对应约定路径：
    ├─ Claude Code       → .claude/skills/{name}/SKILL.md
    ├─ Codex             → CODEX_HOME/skills/{name}/
    ├─ OpenCode          → .opencode/skills/{name}/SKILL.md
    ├─ Pi                → .pi/skills/{name}/SKILL.md
    ├─ Cursor            → .cursor/skills/{name}/SKILL.md
    ├─ GitHub Copilot    → .github/skills/{name}/SKILL.md
    └─ 其他              → .agent_context/skills/{name}/SKILL.md
    ↓
注入 CLAUDE.md / AGENTS.md（runtime workflow 文件）
    ↓
注入 workspace.context（工作区级系统提示）
    ↓
注入 agent.instructions（agent 个性化提示）
    ↓
spawn CLI 子进程（claude/codex/opencode ...）
```

> 💡 **关键设计**：Skill 不参与执行逻辑，只参与**上下文注入**。它在任务生命周期里只出现一次——在 daemon 启动 CLI 之前的环境准备阶段。这意味着 **agent 自己不感知 Skill 是 Multica 注入的**，它以为这是 CLI 原生机制。

### 4.6 ⭐ Dispatch Reason 决策树

`server/internal/dispatch/reason.go` 定义了跨层统一的 ReasonCode：

```go
const (
    // 成功路径
    ReasonQueued    ReasonCode = "queued"           // 正常入队
    ReasonCoalesced ReasonCode = "coalesced"        // 合并到现有 run
    ReasonDeferred  ReasonCode = "deferred"         // 推迟（如 agent 在忙）

    // 拒绝路径
    ReasonInvocationNotAllowed = "invocation_not_allowed"
        // 调用者没权限触发这个 target。**故意泛化**——不区分"agent 是 private"还是"不存在"。
    ReasonTargetUnavailable    = "target_unavailable"
        // target 不可用（archived agent / deleted squad / unresolvable leader）
    ReasonRuntimeOffline       = "runtime_offline"
        // target OK 但 runtime 没绑定或没在线
    ReasonAttributionBlocked   = "attribution_blocked"
        // fail-closed workspace 找不到责任人
    ReasonAlreadyActive        = "already_active"
        // target 已有 active run，未合并
    ReasonSelfTriggerSuppressed = "self_trigger_suppressed"
        // 自触发抑制（如 squad leader @自己的 squad）
    ReasonInternalError        = "internal_error"
)
```

**为什么 ReasonCode 是设计重点？**
> *"A code never reveals whether a private agent exists, its name, or its owner."*
>
> ReasonCode 是稳定的、本地化友好的、枚举安全的——service 层做决策、handler 层序列化，二者共享同一枚举，**绝不会因为把字符串反向解析而泄露存在性信息**。

### 4.7 实时进度推送（WebSocket）

事件流转：

```
CLI stdout (NDJSON) 
    ↓ daemon 解析分类
    ↓
server/internal/realtime/broadcaster.go
    ↓
sharded_stream_relay.go (按 workspace 分片)
    ↓
可选 redis_relay.go (跨实例扩展)
    ↓
hub.go → WebSocket 客户端
```

**WebSocket 事件类型**（共 60+ 个）：

| 分类 | 事件 |
|---|---|
| Issue | `issue:created` / `issue:updated` / `issue:deleted` |
| Comment | `comment:created/updated/deleted` + `reaction:added` + `issue_reaction:added` |
| Agent | `agent:created` / `agent:status` / `agent:archived` |
| Task | `task:dispatch` / `task:progress` / `task:message` / `task:completed` / `task:failed` / `task:cancelled` |
| Inbox | `inbox:new` / `inbox:read` / `inbox:archived` / `inbox:batch-*` |
| Workspace | `workspace:updated/deleted` + `member:added/updated/removed` |
| Invitation | `invitation:created/accepted/declined/revoked` |
| Chat | `chat:message` / `chat:done` / `chat:session_read` |
| Skill | `skill:created/updated/deleted` |
| Project | `project:created/updated/deleted` |
| Autopilot | `autopilot:created/updated/run_start/run_done` |
| Subscriber | `subscriber:added` |
| Activity | `activity:created` |
| Daemon | `daemon:heartbeat` / `daemon:register` |

---

## 5. Skill 系统（关键差异化）

### 5.1 数据形态

```
skill
  ├─ id, workspace_id, name, description
  ├─ content (Markdown 主文档)
  └─ files (一对多)：
       ├─ examples/hooks.md
       ├─ examples/useState.jsx
       └─ templates/pr-template.md
```

### 5.2 ⭐ Skill 是"agent 的 SOP / playbook"

> *"Skill 不是代码，不是 prompt 模板，而是给 agent CLI 读的说明文档。"*
> —— 官方文档原话

**对比**：

| 维度 | Prompt Template | MCP Tool | **Multica Skill** |
|---|---|---|---|
| 形态 | 字符串模板 | 带 schema 的 RPC | Markdown 文档 + 附件 |
| 注入时机 | 每次调用 | 每次工具发现 | 任务开始前写入约定目录 |
| 谁读 | LLM | LLM | LLM（通过 CLI 原生机制） |
| 跨厂商 | ❌ 自己适配 | ✅ 标准 | ✅ 通过 provider 路径映射 |

**Skill 的特点**：
1. **静态**——不随执行变化（当前版本，未来可能 AI 自动沉淀）
2. **挂载式**——绑到 agent 即生效
3. **跨 CLI 通用**——通过路径映射覆盖所有 provider
4. **可导入**——支持从 URL（如 clawhub.ai、skills.sh）导入

### 5.3 CLI 对应命令

```bash
multica skill list
multica skill get <id>
multica skill create --title ...
multica skill import --url https://...
multica skill files upsert <skill-id> --path ...
```

---

## 6. Autopilot 自动化

### 6.1 数据模型

```
autopilot
  ├─ id, workspace_id, title, description
  ├─ assignee_id (agent_id)
  ├─ execution_mode: create_issue | run_only
  ├─ issue_title_template: "Daily triage - {{date}}"
  ├─ concurrency_policy: skip | queue | replace
  └─ triggers[]:
       ├─ kind: schedule | webhook | api
       ├─ cron_expression
       ├─ timezone
       └─ webhook_token
```

### 6.2 三种触发方式

| 触发 | 机制 |
|---|---|
| **Schedule（cron）** | Server 后台每 30s 扫 `autopilot_trigger`，到点触发 |
| **Webhook** | 给带 `webhook_token` 的 URL，外部 POST 即可触发 |
| **Manual** | UI 上点"立即运行"，或 CLI `multica autopilot trigger <id>` |

### 6.3 两种执行模式

| 模式 | 行为 |
|---|---|
| `create_issue`（默认） | 先创建 issue（用 `issue_title_template` 渲染标题），再分配给 agent |
| `run_only` | 直接创建 task，不创建 issue（适合"只执行不留 ticket"） |

### 6.4 三种并发策略

| 策略 | 行为 |
|---|---|
| `skip` | 上次没跑完就跳过这次（**去重**） |
| `queue` | 排队等上次跑完 |
| `replace` | 中止上次，换成这次 |

### 6.5 内置模板

- Daily news digest（每天 9:00）
- PR review reminder（工作日 10:00）
- Bug triage（工作日 9:00）
- Weekly progress report（每周 17:00）
- Dependency audit（每周 10:00）
- Security scan（每周 02:00）

---

## 7. Chat、Inbox、通知

### 7.1 Chat Session（独立对话）

```sql
CREATE TABLE chat_session (
    id, agent_id, user_id, unread_since, archived
);
CREATE TABLE chat_message (
    id, session_id, role, content, ...
);
```

**特点**：
- 不依附于 issue（私有 1-1 对话）
- 每条 user message 都是一个 `agent_task_queue`（`chat_session_id` 字段标记）
- 复用同一 session_id → 多轮上下文保持

### 7.2 Inbox（通知中心）

```sql
CREATE TABLE inbox_item (
    id, workspace_id,
    recipient_type TEXT CHECK (... IN ('member', 'agent')),  -- ★ agent 也能收通知！
    recipient_id UUID,
    type TEXT,                            -- issue_assigned / comment_mention / task_completed / ...
    severity TEXT CHECK (... IN ('action_required', 'attention', 'info')),
    issue_id UUID,
    title, body,
    read, archived,
    ...
);
```

**触发场景**：
- Issue 被分配给你
- 被 @ 提到
- 订阅的 issue 有新评论
- 工作区邀请
- **你的 agent 任务完成/失败** ← 注意是双向的

### 7.3 自动订阅机制

Server 的 subscriber listener 自动把以下人加入 `issue_subscriber`：
- issue creator
- 当前 assignee（变更会同步更新）
- 评论里被 @ 的人
- 手动订阅的人

---

## 8. 技术架构

### 8.1 总体分层

```
┌─────────────────────────────────────────────────────────────┐
│ 客户端层                                                      │
│  • Next.js Web (apps/web)      - SSR + URL 路由                │
│  • Electron Desktop (apps/desktop) - 多标签 + WindowOverlay   │
│  • iOS Mobile (apps/mobile)    - 移动接管                       │
│  • multica CLI (server/cmd/)   - 终端操作                      │
└──────────────────────┬──────────────────────────────────────┘
                       │ HTTP + WebSocket
┌──────────────────────▼──────────────────────────────────────┐
│ Go 后端 (server/)                                              │
│  • Chi HTTP router                                              │
│  • gorilla/websocket hub                                       │
│  • sqlc 生成的查询                                              │
│  • 内存事件总线                                                  │
│  • 后台 goroutine: sweeper / scheduler / db-stats               │
└──────────────────────┬──────────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────────┐
│ PostgreSQL 17 (+ pgcrypto, 28 张表)                            │
└─────────────────────────────────────────────────────────────┘
                       ▲
                       │ HTTPS poll + heartbeat
┌──────────────────────┴──────────────────────────────────────┐
│ Local Daemon (用户机器)                                          │
│  • 3s 轮询任务  • 15s 心跳                                       │
│  • 探测并启动 CLI 子进程                                          │
│  • 任务隔离工作目录                                                │
└──────────────────────┬──────────────────────────────────────┘
                       │ spawns
        ┌──────────────┼──────────────┐
        ▼              ▼              ▼
   Claude Code     Codex       OpenCode/Hermes/Pi/Cursor/...
```

### 8.2 Go 后端模块（`server/internal/*`）

| 模块 | 职责 |
|---|---|
| `auth` | 邮箱验证码 / Google OAuth / PAT / daemon token 校验 |
| `cli` | `multica` CLI 子命令实现 |
| `agenttmpl` | Agent 模板（loader.go + templates/） |
| `daemon` | Daemon 协议：register / claim / heartbeat / events / complete |
| `daemonws` | Daemon ↔ Server 之间的 WebSocket |
| `dispatch` | **任务派发决策** + 跨层 ReasonCode 枚举 |
| `events` | 内部事件总线 |
| `handler` | HTTP handlers |
| `integrations` | GitHub / Slack / Lark / Telegram / S3 / Resend 等 |
| `issueguard` | Issue 访问控制 |
| `issueposition` | 看板拖拽的位置管理 |
| `realtime` | **WebSocket hub + 跨实例扩展（Redis relay / sharded relay）** |
| `runtimeapps` | Runtime app 管理（custom runtime profiles） |
| `scheduler` | Autopilot 调度器 |
| `selfexec` | 自执行（云端 runtime） |
| `service` | 业务逻辑 service 层 |
| `skill` | Skill CRUD + 内容管理 |
| `storage` | 存储抽象（S3 / 本地） |
| `cloudruntime` | 云端 runtime 执行（Multica 托管的容器） |
| `middleware` | HTTP 中间件 |
| `migrations` | 数据库迁移（24 个 up/down 配对） |
| `analytics` / `metrics` / `logger` | 可观测性 |
| `featureflags` | 特性开关（StaticProvider + EnvProvider + ChainProvider） |
| `attribution` / `attributionbackfill` | 任务归属追溯 |
| `taskusagebackfill` | 用量数据回填 |
| `util` | 工具函数 |

### 8.3 实时层（WebSocket Hub + 扩展）

`server/internal/realtime/` 包含 4 层架构：

1. **`hub.go`** — WebSocket 连接管理
   - 鉴权：URL 参数 JWT 或 PAT + workspace_slug
   - Origin 检查（same-origin + 代理支持）
   - 房间模型：按 workspace 分房间
   - 心跳：server 54s ping，client 60s 内必须 pong

2. **`broadcaster.go`** — 事件广播器

3. **`sharded_stream_relay.go`** — 按 workspace 分片的事件流中继

4. **`redis_relay.go`** — **跨实例扩展**：多 server 部署时通过 Redis pub/sub 同步事件

> 💡 这是 Multica 能水平扩展的关键——单机用 sharded relay，多机用 Redis relay。

### 8.4 客户端技术栈

**Next.js 16 App Router**：
- 状态管理：**Zustand**（本地客户端状态）
- 服务端状态缓存：**TanStack Query**
- WebSocket 订阅：自定义 hooks + Query invalidation
- 富文本：**Tiptap**
- UI 组件：55 个 shadcn 组件 + shadcn token 系统
- 主题：CSS 变量 + OKLCh 色空间，支持 light/dark

**Electron Desktop**：
- 共享 `packages/views/` 组件（绝大部分 UI 复用）
- 多标签：每个 workspace 独立标签组
- WindowOverlay：邀请接受、创建工作区等不走路由，用原生窗口层
- 自动更新
- 深链接：`multica://auth/callback?token=...` 和 `multica://invite/{id}`

**iOS Mobile**（`apps/mobile/`）：
- iOS 客户端，可以接管 daemon

### 8.5 后台任务

Server 启动 3 个常驻 goroutine：

1. **Runtime Sweeper**（每 30s）
   - 标记离线 runtime（45s 没心跳）
   - 回收孤儿任务（dispatched > 5min / running > 2.5h → failed）
   - 长期离线 GC（7 天没心跳且没活跃 agent → 回收）

2. **Autopilot Scheduler**（每 30s）
   - 扫 `autopilot_trigger`，到点 dispatch

3. **DB Stats Logger**
   - 周期性打印 pgxpool 连接池状态

### 8.6 ⭐ 任务生命周期完整路径（端到端）

```
用户创建 Issue 并分配给 agent
    ↓
server/internal/dispatch/reason.go 决策 → ReasonQueued
    ↓
插入 agent_task_queue (status=queued, priority=...)
    ↓
WebSocket 广播 task:dispatch 事件
    ↓
daemon (3s 轮询) GET /api/tasks/claim
    ↓
server 改 status=dispatched, 写 dispatched_at
    ↓
daemon 准备工作目录 ~/multica_workspaces/{ws}/{task_id}/workdir/
    ├── 注入 CLAUDE.md / AGENTS.md
    ├── 注入 workspace.context
    ├── 注入 agent.instructions
    ├── 写入 skill 到 provider 约定路径
    ├── 如果有 session_id → 复用
    └── 创建 .gc_meta.json
    ↓
spawn CLI 子进程 (claude/codex/opencode/...) with custom_env, custom_args
    ↓
stream CLI stdout
    ↓
daemon 解析事件 → POST /api/tasks/:id/events (流式)
    ↓
server 写入 activity_log / inbox_item / WebSocket 广播
    ↓
CLI 结束
    ↓
daemon POST /api/tasks/:id/complete
    ↓
server 改 status=completed, 写 completed_at, result, 保留 session_id + work_dir
    ↓
daemon kill CLI 子进程
    ↓
server 触发自动订阅通知、Inbox 推送
    ↓
后续任务时 → 同 (agent, issue) 复用 session_id 和 work_dir
```

---

## 9. 部署架构

### 9.1 Docker Compose（默认）

```
┌────────────────────────────────────────┐
│  multica-postgres  (pgvector/pg17)     │
│  multica-backend   (Go API + WS)       │
│  multica-web       (Next.js 16)        │
│  multica-daemon    (用户机器，不在容器)  │
└────────────────────────────────────────┘
```

```bash
curl -fsSL https://raw.githubusercontent.com/multica-ai/multica/main/scripts/install.sh | bash -s -- --with-server
multica setup self-host
```

打开 http://localhost:3000。

### 9.2 Kubernetes（Helm Chart）

```bash
helm install multica oci://ghcr.io/multica-ai/charts/multica \
  --version 0.3.5 -n multica
```

Chart 创建的资源：
- `multica-postgres` (pgvector/pg17, 10Gi PVC)
- `multica-backend` (Go API/WS, 5Gi uploads PVC)
- `multica-frontend` (Next.js standalone)
- 2 个 Ingress（web + backend）
- `multica-config` ConfigMap
- `multica-secrets` Secret（**用户自建，不进 git**）

### 9.3 桌面端（Electron）

每个用户独立下载，连接到自己部署或 Multica Cloud 的 server。

---

## 10. 关键启示与可借鉴模式

> 这一节是给"想自己实现类似产品"的人的总结——Multica 的设计里哪些值得抄、哪些不值得。

### 10.1 ⭐ 5 个对自建系统的关键启发

#### 启发 1：**Polymorphic Actor 模式**（最值得抄）

把"人/agent"做成数据层面的多态 actor，而不是 UI 层的特殊对象。

**实现要点**：
```sql
-- 几乎所有"谁"字段都这样
actor_type TEXT CHECK (... IN ('member', 'agent', 'system')),
actor_id UUID NOT NULL
```

**好处**：
- UI 层一视同仁：assignee 下拉、评论作者、订阅者列表，agent 和人混排
- 权限模型一套：基于 workspace 成员关系 + actor.visibility
- 通知模型一套：inbox_item.recipient_type 多态
- 未来扩展容易：加一个 `system` 类型就是系统消息

**对比**：
- ❌ 把 agent 放在 `ai_agent` 单独表，UI 到处 if-else
- ✅ Polymorphic Actor，从数据层就统一

#### 启发 2：**Daemon 模式 ≠ 远程命令执行**

Multica 的 daemon 设计**不是**"server SSH 到用户机器跑命令"——它是**用户机器主动拉取任务**。

**为什么这样做**：
- ✅ 计算在用户控制下（不需要把代码推到云端）
- ✅ 用户的 CLI / MCP / API Key 不出本机
- ✅ 用户机器有特定环境（GPU、特殊硬件、本地服务）
- ✅ 跨网络/NAT 问题不存在

**轮询 vs WebSocket 选择**：
- Multica 用 **3 秒轮询**（不是 WebSocket 反向）
- 因为 daemon 是被动等待任务的一方，轮询足够
- WebSocket 留给"server 推送任务进度"用

#### 启发 3：**Session Resumption 是用户体验的关键**

同一个 `(agent, issue)` 多次对话时，**自动复用 session_id 和 work_dir**。

**对比**：
- ❌ 每次都从零开始（用户得复述上下文）
- ✅ agent 像同事一样"接上次继续"

**实现**：在 `agent_task_queue` 加 `session_id` 和 `work_dir` 字段（migration 020_task_session）

#### 启发 4：**Skill 的"路径映射"是跨 CLI 抽象的关键**

不同 CLI 有不同的约定路径（`.claude/skills/` vs `.cursor/skills/`），但**内容是一致的 Markdown**。

**Multica 的解法**：**在 daemon 层做映射**，把同一份 Markdown 写到对应 CLI 约定路径下。

**为什么不定义一个统一 schema？**
- 因为你不可能让所有 CLI 都改
- 把"适配"做在一处（daemon），所有 CLI 立即可用

#### 启发 5：**Dispatch ReasonCode 是健壮 API 的关键**

`server/internal/dispatch/reason.go` 是个只有 50 行的文件，但它是整个系统的**稳定性基石**。

**为什么需要它？**
- service 层做决策，handler 层序列化——两层不能各自发明 reason
- reason code 是稳定的、本地化友好的、枚举安全的
- **不能从字符串反向解析**——会泄露 private agent 的存在性

**应用到任何 API**：
```go
// ✅ 推荐
type ReasonCode string
const (
    ReasonQueued    ReasonCode = "queued"
    ReasonRuntimeOffline ReasonCode = "runtime_offline"
)

// ❌ 避免
return fmt.Errorf("agent not found")
```

### 10.2 ⚠️ 不要照搬的部分

| 设计 | 为什么不建议照搬 |
|---|---|
| **28 张表的 Schema** | Multica 已经走了 24 个 migration，**新项目应该用更小的初始 schema** |
| **Polymorphic Actor 全部枚举 CHECK** | CHECK constraint 写死 `('member', 'agent')` 后续加 `system` 要迁移；可以用单独的 `actor_type` 表 |
| **Squad 设计** | 优秀但复杂。如果团队只有 5 个 agent，不需要 squad，直接分配即可 |
| **WebSocket 60+ 事件类型** | Multica 演化出来的，新项目**先做 5-10 个核心事件** |
| **Docker Compose 强制** | 对自部署用户不友好，botmux / Claude Squad 都是"零 Docker"路线 |
| **每个任务一个独立工作目录** | 简单但浪费。如果 task 量大，可以做 work_dir 池 |

### 10.3 替代方案的适用场景

| 你的需求 | 推荐方案 | 理由 |
|---|---|---|
| **个人用 + IM 指挥 + 单 CLI** | botmux / Claude Code Channels | 5 分钟能用，无需 server |
| **TUI 多 session** | Claude Squad | 单二进制，零部署 |
| **小团队协作（3-10 人）+ 多 CLI + Web UI** | **Multica 自托管** | 本节详述 |
| **多 agent 编排 + 自定义 pipeline** | acp-bridge | task graph |
| **企业级、强隔离、跨厂商** | Multica 自托管 + 自建 front + Claude Tag | 完整 RBAC + 审计 |

---

## 11. 与 `acp-research.md` 中其他方案的关系

| 方案 | 与 Multica 的关系 |
|---|---|
| **ACP（Zed）** | Multica **不用 ACP**——它直接通过 daemon spawn 各家 CLI 子进程 |
| **MCP** | Multica **支持 MCP**（每个 agent 可配自己的 MCP server） |
| **A2A** | 暂未集成 |
| **botmux** | 同类思路（CLI bridge 范式）但**做 IM 桥**，Multica 做 **Web 看板** |
| **Claude Squad** | TUI 端的多 session 编排，Multica 是 Web 端 |
| **broodlink** | 单二进制本地优先，Multica 是 server + 多 daemon |

**Multica 的独特定位**：把"agent 是 first-class actor"做到 **生产可用 + 多用户 + 完整 RBAC + 自托管** 的开源 Managed Agents 平台。

---

## 12. 参考链接

### Multica 官方
- 主仓库：<https://github.com/multica-ai/multica>
- 官网：<https://multica.ai>
- 中文 README：<https://github.com/multica-ai/multica/blob/main/README.zh-CN.md>
- CLI & Daemon 指南：<https://github.com/multica-ai/multica/blob/main/CLI_AND_DAEMON.md>
- 自部署指南：<https://github.com/multica-ai/multica/blob/main/SELF_HOSTING.md>
- 自部署高级配置：<https://github.com/multica-ai/multica/blob/main/SELF_HOSTING_ADVANCED.md>
- Self-Hosting AI 配置：<https://github.com/multica-ai/multica/blob/main/SELF_HOSTING_AI.md>
- 贡献指南：<https://github.com/multica-ai/multica/blob/main/CONTRIBUTING.md>

### Multica 内部文档（项目内 `docs/` 目录）
- 产品全景：<https://github.com/multica-ai/multica/blob/main/docs/product-overview.md>
- Design System：<https://github.com/multica-ai/multica/blob/main/docs/design.md>
- 文档执行大纲：<https://github.com/multica-ai/multica/blob/main/docs/docs-outline.md>
- Feature Flags：<https://github.com/multica-ai/multica/blob/main/docs/feature-flags.md>
- Custom Runtimes：<https://github.com/multica-ai/multica/blob/main/docs/custom-runtimes.md>
- Analytics：<https://github.com/multica-ai/multica/blob/main/docs/analytics.md>
- Onboarding 重构方案：<https://github.com/multica-ai/multica/blob/main/docs/onboarding-refactor-plan.md>
- Timezone 架构 RFC：<https://github.com/multica-ai/multica/blob/main/docs/timezone-architecture-rfc.md>
- UI Consistency Audit：<https://github.com/multica-ai/multica/blob/main/docs/ui-consistency-audit.md>
- Agent Quick Create 方案：<https://github.com/multica-ai/multica/blob/main/docs/agent-quick-create-plan.md>
- Codex Sandbox 排错：<https://github.com/multica-ai/multica/blob/main/docs/codex-sandbox-troubleshooting.md>
- Codex Usage Cache Backfill：<https://github.com/multica-ai/multica/blob/main/docs/codex-usage-cache-backfill.md>

### 源码模块（`server/internal/*`）
- 任务派发决策：`server/internal/dispatch/reason.go`
- Daemon 协议：`server/internal/daemon/`
- WebSocket Hub：`server/internal/realtime/hub.go`
- 任务 Prompt 构建：`server/internal/daemon/prompt.go`
- Issue Guard：`server/internal/issueguard/`
- 调度器：`server/internal/scheduler/`
- Skill 管理：`server/internal/skill/`
- Cloud Runtime：`server/internal/cloudruntime/`
- 自执行：`server/internal/selfexec/`

### 数据库（`server/migrations/`）
- 001 init：28 张基础表
- 002-024：24 个增量迁移（agent_config / task_context / agent_runtime_loop / workspace_context / structured_skills / verification_code / personal_access_tokens / inbox_actor / runtime_usage / workspace_repos / issue_subscriber / comment_parent_id / inbox_details / issue_number / task_session / agent_instructions / task_lifecycle_guards / agent_concurrency_default 等）

### 部署
- Docker Compose：<https://github.com/multica-ai/multica/blob/main/docker-compose.selfhost.yml>
- Helm Chart：<https://github.com/multica-ai/multica/tree/main/deploy/helm/multica/>
- GHCR 镜像：`ghcr.io/multica-ai/multica-backend`、`ghcr.io/multica-ai/multica-web`
- Helm OCI：`oci://ghcr.io/multica-ai/charts/multica`

### 相关项目（在 `acp-research.md` 中已详述）
- ACP（Agent Client Protocol）：<https://agentclientprotocol.com>
- botmux（飞书 + CLI 桥）：<https://github.com/deepcoldy/botmux>
- Claude Squad（TUI 多 session）：<https://github.com/smtg-ai/claude-squad>
- broodlink（Rust 本地优先）：<https://github.com/nevenkordic/broodlink>
- Ruflo（Claude Code 增强）：<https://github.com/ruvnet/ruflo>
- allvegetable/acp-bridge（多 agent ACP 编排）：<https://github.com/allvegetable/acp-bridge>

---

## 附录 A：完整的状态机速查

### Issue 状态机（7 状态，无强制转换约束）

```
backlog ←→ todo ←→ in_progress ←→ in_review ←→ done
              ↓                          ↑
              blocked ←──────────────────┘
              cancelled (任意状态可达)
```

### Agent 状态机（5 状态）

```
offline ⇄ idle ⇄ working ⇄ error / blocked
```

### Task Queue 状态机（6 状态）

```
queued → dispatched → running → completed / failed / cancelled
                              ↑
                  (孤儿回收：dispatched > 5min / running > 2.5h → failed)
```

### Dispatch Reason Codes（9 种）

```
成功路径：queued / coalesced / deferred
失败路径：invocation_not_allowed / target_unavailable / runtime_offline /
         attribution_blocked / already_active / self_trigger_suppressed /
         internal_error
```

### Runtime 生命周期

```
daemon start → register → online (heartbeat 15s)
                              ↓ (45s 无心跳)
                            offline → GC (7 天无活跃 → 删除)
```

## 附录 B：14 种 CLI Provider 矩阵

| Provider | 命令 | ACP 原生 | 模型路由 | 备注 |
|---|---|---|---|---|
| Claude Code | `claude` | ❌（社区适配器） | `--model` | Anthropic 官方 |
| Codex | `codex` | ❌（社区适配器） | `--model` | OpenAI 官方 |
| GitHub Copilot CLI | `copilot` | ❌ | GitHub entitlement 决定 | |
| OpenCode | `opencode` | ✅ 原生 | `--model` | |
| OpenClaw | `openclaw` | ✅ 原生 | `--model` | |
| Hermes | `hermes` | ✅ 原生 | `--model` | Nous Research |
| Gemini | `gemini` | ✅ 原生 | `--model` | Google 官方 |
| Pi | `pi` | ✅ 原生 | `--model` | <https://pi.dev/> |
| Cursor Agent | `cursor-agent` | ❌ | `--model` | Cursor 官方 |
| Kimi | `kimi` | ❌ | `--model` | Moonshot |
| Kiro CLI | `kiro-cli` | ✅ 原生（ACP） | `--model` | AWS Kiro |
| Qoder CLI | `qodercli` | ✅ 原生（ACP） | `--model` | 阿里 Qoder |
| Trae CLI | `traecli` | ✅ 原生（`acp serve`） | catalog 模型 | ByteDance TRAE |
| Grok Build | `grok` | ✅ 原生（`agent stdio`） | `--model` | xAI |

---

> **文档版本**：2026-07-18
> **下次更新建议**：Multica v0.4 发布后同步更新（重点关注 Squad 模式的成熟度、WebSocket 事件类型变化、Skill 自动沉淀功能是否 GA）