# ACP 协议全景与多 Agent 远程聊天指挥方案调研

> 调研日期：2026-07-18（基于官方文档 <https://agentclientprotocol.com> 全面刷新）
> 覆盖产品：Claude Code、OpenAI Codex CLI、Gemini CLI、Aider，以及把上述 agent 装进聊天软件 / 自建 App 的桥接方案
> 说明：本文涉及的"ACP"在不同语境下指两种不同协议，开篇先消歧。

---

## 0. 一句话结论

- **"ACP" 有两个不同的协议**，名字撞车，要先分清：
  - **Agent Client Protocol (ACP)** — Zed Industries / JetBrains 主导（**Sergey Ignatov 于 2026-02-18 加入担任 Lead Maintainer**），"编辑器/IDE ↔ coding agent"，JSON-RPC over stdio，定位是 **"编码 agent 领域的 LSP"**。本文档 §1 详述。
  - **Agent Communication Protocol (ACP)** — IBM/BeeAI/Linux Foundation 主导，"agent ↔ agent"，REST-first，**已于 2025-08 合并进 Google 的 A2A 协议**，作为独立规范基本停止演进。本文 §1 简述。
- **ACP 生态在 2026 年 H1 显著扩张**：
  - **协议稳定化**：2026 年 Q1 集中 stabilization 了 `session/list`、`session/resume`、`session/close`、`session/config_options`、`logout`、`authenticate`、`session/info_update`、ACP Registry 等多个 method/notification。
  - **生态数量**：ACP Registry 上 40+ 个 agent（Claude Code、Codex、Cursor、Gemini CLI、Cline、Junie、OpenCode、Qwen Code、Stakpak、GLM Agent、Devin CLI 等）；client 列表涵盖 6 类 60+ 个项目，**包括 8+ 个聊天/Messaging 客户端**（Telegram、Slack、Discord、飞书、QQ、Matrix、WeChat）。
  - **LangChain/LangGraph、Pydantic AI、LlamaIndex、Mastra、Koog** 等主流 agent framework 都已通过 adapter 接入 ACP。
  - **mobile 客户端**已出现：Happy（iOS/Android/Web）、Mobvibe、Agmente、Ferngeist。
- **聊天软件 → agent 的最佳方案 ≠ ACP**。ACP 设计假设是 IDE 长连接 + stdio，跟 IM 场景的"跨网络 / 多客户端 / 审批 UI"三项需求冲突。但 **2026 年的新变化**是 ACP 生态**原生出现了多个聊天/Messaging bridge**（Telegram-ACP、ACP Router、OpenACP、Lark ACP、Sniptail），说明这个需求正在被协议层吸收。聊天场景的路径选择：
  - **Anthropic 官方三件套**：Claude in Slack、Claude Code Channels（Telegram/Discord/iMessage 插件）、Claude Code Remote Control（手机接管本地 CLI）。
  - **OpenAI 官方路径**：`codex remote-control`（手机/ChatGPT app 接管 Mac 上的 Codex）+ Codex SDK / `codex app-server`（自建前端）。
  - **ACP 生态现成方案**：Telegram-ACP / ACP Router（Telegram 桥）、OpenACP（Telegram/Discord/Slack）、Lark ACP（飞书桥，与 botmux 直接竞争）、Sniptail（Discord/Slack 团队协作）、qq-ai-bot（QQ）。
  - **多 agent 编排参考实现**：**Multica**（商业级，~22.7k stars）、**Claude Squad**（TUI 多 session）、**botmux**（飞书多 CLI）、**broodlink**（Rust 单二进制 + 本地 LLM）、**Ruflo**（Claude Code 增强，~45k stars）。
  - **底层协议用 MCP**，把 agent 暴露成 MCP server，给 LibreChat / Open WebUI / Claude Desktop / 自建 UI 调用。
- **CLI 桥接的三层范式**（本次新增）：
  - **L1 PTY 字节流**：botmux、Claude Squad 都用 tmux + xterm-headless，把 CLI 视为黑盒；**零适配**但**结构化数据丢失**。
  - **L2 结构化输出**：Claude Code `--output-format stream-json`、Codex `app-server`（JSON-RPC）、Gemini CLI `--output-format json`；保留 CLI 进程但拿到 JSON 事件流。
  - **L3 ACP 协议**：Zed 主导的标准化协议；跨厂商统一 + 官方 SDK 5 套，但 Claude Code/Codex 都没原生支持，需要社区适配器。
- **结论**：ACP 在"聊天指挥 agent"场景下仍是"中间件可选项"，但相比 2025 年，**生态已显著成熟**——特别是 LangChain 框架层 + Telegram/飞书 IM 桥层都有了官方级 adapter；**2026 年 H2 值得重新评估**。推荐组合见 §6。

---

## 1. ACP 协议本身：两种 ACP 的区别

### 1.1 Agent Client Protocol (ACP, Zed)

| 维度 | 内容 |
|---|---|
| 发起方 | Zed Industries + JetBrains（独立 GitHub 组织 `agentclientprotocol`） |
| 站点 | <https://agentclientprotocol.com> |
| 主仓库 | <https://github.com/agentclientprotocol/agent-client-protocol> |
| 许可证 | Apache-2.0 |
| 定位 | "AI coding agent 领域的 LSP" — 把 IDE↔Agent 的 N×M 矩阵降为 N+M；对标语：*"MCP gives the agent tools. ACP gives the agent an editor."* |
| 传输 | **stdio（已稳定，是唯一稳定 transport）**；Streamable HTTP 与 WebSocket transport 处于 **draft proposal** 阶段（Transports Working Group 于 2026-04-22 成立推进） |
| 规范版本 | wire protocol major = 1（`protocolVersion: 1`）；最新 schema tag **v1.19.0**（2026-07-06） |
| 官方 SDK（5 套） | Kotlin `acp-kotlin`、Java `java-sdk`、Python `python-sdk`、Rust `rust-sdk`、TypeScript `@agentclientprotocol/sdk` |
| Launch partners | Anthropic、JetBrains、Google（Gemini CLI native） |
| 发布日期 | 2025-08（首篇博客 + Gemini CLI 集成） |
| 治理 | Zed Industries + JetBrains 联合主导；Lead Maintainers: **Agus Zubiaga（Zed）+ Sergey Ignatov（JetBrains，2026-02-18 加入）**；Anna Zhdan（Core Maintainer，Transports WG）+ Alex Hancock（Goose team） |
| 核心消息 | `initialize`（能力协商）→ `authenticate`（可选）→ `session/new`（返回 sessionId）→ `session/prompt` → 流式 `session/update` → `session/cancel` / `session/close`；同连接可多 session 并发 |

**2026 H1 协议稳定化里程碑**（按时间顺序）：

| 日期 | 事件 |
|---|---|
| 2026-02-18 | Sergey Ignatov（JetBrains）加入担任 Lead Maintainer |
| 2026-03-09 | **ACP Registry** RFD 完成、registry 稳定化（[announcement](https://agentclientprotocol.com/announcements/acp-agent-registry-stabilized)） |
| 2026-Q1 | `session/config_options` 稳定化 |
| 2026-Q1 | `session/info_update` notification 稳定化 |
| 2026-Q1 | `session/list` 稳定化 |
| 2026-Q1 | `session/resume` 稳定化（[announcement](https://agentclientprotocol.com/announcements/session-resume-stabilized)） |
| 2026-Q1 | `session/close` 稳定化 |
| 2026-Q1 | `logout` method 稳定化 |
| 2026-04-22 | **Transports Working Group** 成立（Anna Zhdan + Alex Hancock 主导，目标：稳定 HTTP/WebSocket transport） |

**规范细节要点**（基于官方文档刷新）：
- 属性键 `camelCase`，discriminator `snake_case`；路径绝对路径；行号 1-based。
- **JSON-RPC 2.0 消息模型**：
  - **Methods**（请求-响应，含 `id`）
  - **Notifications**（单向，无 `id`，用于流式 `session/update`）
- **Client 端 baseline 方法**（必须实现）：
  - `session/request_permission` — 请求用户授权工具调用；选项 `allow_once / allow_always / reject_once / reject_always`
- **Client 端可选方法**：
  - `fs/read_text_file`（需 `fs.readTextFile` capability）
  - `fs/write_text_file`（需 `fs.writeTextFile` capability）
  - `terminal/create`（需 `terminal` capability）
- **Agent 端 baseline 方法**（必须实现）：
  - `initialize` / `authenticate`（可选）/ `session/new` / `session/prompt`
- **Agent 端可选方法**：
  - `session/load`（需 `loadSession` capability）
  - `session/set_mode`（将被 `session/config_options` 替代）
  - `logout`（需 `auth.logout` capability）
  - `session/list` / `session/resume` / `session/close` / `session/fork` / `session/delete`（均已稳定化）
- **能力协商**（基于官方 Initialization 文档）：
  - **ClientCapabilities**：`fs.{readTextFile,writeTextFile}` / `terminal` / `session.configOptions.boolean`
  - **AgentCapabilities**：`loadSession` / `promptCapabilities.{image,audio,embeddedContext}` / `mcpCapabilities.{http,sse}` / `auth.logout` / `session.*`
  - 能力声明是**可选**的；省略的能力 = **不支持**
  - 非破坏性新功能通过**新增 capability** 引入，不增加 protocolVersion
  - 自定义 capability 通过 `_meta` 字段声明
- **认证流程**（基于官方 Authentication 文档）：
  - Agent 在 `initialize` 响应的 `authMethods[]` 中声明可用认证方法（每项含 `id`、`name`、`description`）
  - 默认 type 为 `agent`（Agent 自己处理认证）；未来可扩展其他 type
  - Client 调用 `authenticate` method 传 `methodId`，Agent 返回空结果表示成功
  - 支持 logout 的 Agent 声明 `agentCapabilities.auth.logout`
- **流式事件 `session/update` 的 SessionUpdate 联合类型**：
  - `plan` — Agent 执行计划
  - `agent_message_chunk`（共享 `messageId`，跨 chunk 拼接）
  - `tool_call`（创建）— 字段：`toolCallId` / `title` / `kind`（enum）/ `status` / `content[]` / `locations[]` / `rawInput` / `rawOutput`
  - `tool_call_update`（更新进度和结果）
  - `usage_update`（含可选 `Cost`）
  - `available_commands_update`（slash commands 列表）
  - `current_mode_update`（session mode 切换）
  - `config_option_update`（config option 值变化）
- **ToolCallKind 枚举**：`read` / `edit` / `delete` / `move` / `search` / `execute` / `think` / `fetch` / `other`
- **ToolCallStatus**：`pending` / `in_progress` / `completed` / `failed`
- **Slash Commands**：Agent 通过 `available_commands_update` notification 声明可用的命令（含 `name`、`description`、`input.hint`）；用户像普通 prompt 一样发送 `/web xxx`
- **Session Modes**：`session/new` 响应中可返回 `modes: { currentModeId, availableModes[] }`；**官方文档明确："Dedicated session mode methods will be removed in a future version of the protocol. Until then, you can offer both to clients for backwards compatibility."**（新代码应使用 `session/config_options`）
- **Session Config Options**：稳定的 session 级配置选择器（替代 session modes），含 `boolean` 类型支持
- **StopReason**：`end_turn` / `max_tokens` / `max_turn_requests` / `refusal` / `cancelled`
- **错误码**（JSON-RPC 2.0 标准 + ACP 扩展）：`-32700 Parse` / `-32600 Invalid Request` / `-32601 Method Not Found` / `-32602 Invalid Params` / `-32603 Internal` / `-32800 Request Cancelled` / `-32000 Authentication Required` / `-32002 Resource Not Found`
- **扩展机制**：
  - 自定义 method 名以 `_` 前缀（如 `_zed.dev/workspace/buffers`）
  - 自定义数据走 `_meta` 字段（`{ [key: string]: unknown }`，可附加在 requests/responses/notifications/嵌套类型上）
  - **W3C trace context 保留字段**（用于 MCP 互操作 + OTel 兼容）：`traceparent` / `tracestate` / `baggage`
  - **禁止**在 spec 类型的 root 加自定义字段（所有名字保留给未来协议版本）
- **MCP 嵌入**：
  - **MCP-over-ACP** RFD 推进中（MCP transport via ACP channels）
  - Agent 通过 `mcpCapabilities.{http,sse}` 声明对 MCP transport 的支持
  - SSE 已 deprecated，但仍支持
- **Transport 现状（重要更新）**：
  - **stdio 是唯一稳定的 transport**
  - **Streamable HTTP 处于 draft proposal 阶段**（Transports WG 主导中）
  - **WebSocket 同样在 draft RFD 阶段**
  - 自定义 transport 允许，但必须保留 JSON-RPC 消息格式与生命周期

**Claude Code 没有原生 ACP**。官方 issue #6686（2025-08-27 开启）已被 Anthropic **关闭为 "not planned"**。需要适配器：
- **官方**（由 `agentclientprotocol` 组织维护，`@agentclientprotocol/claude-agent-acp`，已发布到 ACP Registry v0.59.0）：基于 Zed 的 SDK adapter 模式 — 仓库 <https://github.com/agentclientprotocol/claude-agent-acp>
- **第三方 Zed 版**：`@zed-industries/claude-code-acp`
- **Python**：`yazelin/claude-code-acp-py`（pip：`claude-code-acp`）
- **社区版**：`coder/claude-code-acp`（Coder 公司）、`Xuanwo/acp-claude-code`、`sudocode-ai/claude-code-acp`、`nuwax-ai/claude-code-acp-ts`、`harukitosa/claude-code-acp`

**OpenAI Codex CLI ACP 支持现状**：ACP Registry 中 **Codex v1.1.4 已收录**（通过 Zed's adapter），npm 包 `@agentclientprotocol/codex-acp`、社区 Rust 版 `cola-io/codex-acp`（支持 session mode `read-only/auto/full-access`、slash command、内置 MCP filesystem server）、Go 版 `beyond5959/acp-adapter`（多后端：Codex / Claude Code / Pi）。

**ACP 客户端生态**（基于官方 Clients 页面，2026-07）：
- **编辑器/IDE**：Chrome ACP 扩展、Emacs（agent-shell.el）、**JetBrains（原生）**、Neovim（CodeCompanion / agentic.nvim / avante.nvim / hermes.nvim）、Obsidian（Agent Client + **Agent Console** 多 session 工作区插件）、Pulsar、Qt Creator（ACP Client Plugin）、Unity（Unity ACP Client / Agent Client）、**VS Code（ACP Client + Pro Extension，支持 Cursor/Windsurf/Trae）**、**Zed（参考实现）**
- **CLI / TUI**：`acpx`（CLI）、Hash（shell）、Hydra、Nori CLI、pool、Toad
- **桌面 / Web**：ACP UI、Agent Studio、AgentRQ、AionUi、aizen、Braide、**Codeg**（多 agent 协作 workbench，desktop/server/Docker）、DeepChat、Devin Desktop、fabriqa.ai、gemini-cli-desktop、Harnss、**Jockey**（Tauri + Rust + SolidJS 多 agent 编排器，桥接 Claude/Codex/Gemini via ACP）、Lody、Mitto、Ngent、RayClaw、RLM Code、Tidewave、Kangaroo、**ACP Components**（UI 组件库）、**ACP Inspector**（桌面 debugger）
- **Mobile 客户端**：Agmente（iOS）、Ferngeist（Android）、**Happy**（iOS/Android/Web）、**Mobvibe**（iOS/Android/Web）
- **Messaging（聊天客户端，原生 ACP bridge）**：
  - **Telegram**：OpenACP（Telegram/Discord/Slack，自托管 bridge）、Telegram ACP Bot、Telegram-ACP（多 thread + 流式）、**ACP Router**（Telegram，rich diffs + approval）
  - **Slack**：duckdb-claude-slack、Juan、Pomerium AgentOps
  - **Discord**：ACP Discord、Sniptail（Discord/Slack 团队协作）
  - **飞书 / Lark**：**Lark ACP**（直接对标 botmux）
  - **微信**：WeChat ACP
  - **QQ**：qq-ai-bot（OneBot 11 / NapCat / LLOneBot）
  - **Matrix**：Zooid
- **Notebook**：agent-client-kernel（Jupyter）、DuckDB（sidequery/duckdb-acp 扩展）、marimo
- **Connectors**：ACP to AG-UI（CopilotKit/AG-UI）、AgentRQ、Aptove Bridge（移动端 WS）、**ACP Remote**（WS transport）、OpenClaw bridge、stdio Bus

**ACP Framework 集成**（新增）：
- **LangChain / LangGraph** 通过 **Deep Agents ACP** 接入
- **Pydantic AI** 通过 **ACP Kit** 接入
- **LlamaIndex** 通过 `workflows-acp` 接入
- **Mastra** 通过 `@mastra/acp` 接入（用于把外部 ACP agent 包装为 tool/subagent）
- **Koog** 通过 `agents-features-acp` 集成
- **LLMling-Agent** 内置 ACP 支持
- **AgentPool** 内置 ACP 集成

**ACP Agent 端生态**（基于官方 Agents 页面 + ACP Registry）：
- **ACP Registry 已收录**（含稳定版本号）：Agoragentic（174+ AI 能力，市场）、Amp、Auggie CLI、Autohand Code、**Claude Agent v0.59.0**、**Cline v3.0.44**、Codebuddy Code（腾讯云）、**Codex v1.1.4**、Cortex Code（Snowflake）、Corust、crow-cli、**Cursor v2026.07.09**、DeepAgents、**Devin v3000.1.27**（Cognition）、DimCode、Dirac、Factory Droid v0.175.0、fast-agent、**Gemini CLI v0.51.0**、**GitHub Copilot v1.0.71**、**GLM Agent**（智谱 AI）、Goose、Grok Build、Harn、Junie v2144.9.0、Kilo、Kimi CLI v1.49.0、Minion Code、Mistral Vibe、Nova、OpenCode v1.18.3、Poolside v1.0.11、Qoder CLI、Qwen Code v0.19.11、siGit Code、Stakpak v0.3.88、VT Code v0.96.14
- **未进 Registry 但已支持 ACP**：Docker cagent、Hermes Agent、Kiro CLI、OpenClaw、OpenHands（PR #12046）、Pi（via pi-acp adapter）、AgentPool、Augment Code、AutoDev、Blackbox AI、Bub（bub-acp-server）、Code Assistant、Construct、fount、Minion Code、stdio Bus

### 1.2 Agent Communication Protocol (ACP, IBM/BeeAI)

| 维度 | 内容 |
|---|---|
| 发起方 | IBM Research（BeeAI 平台） |
| 现状 | **已并入 Google A2A，在 Linux Foundation 旗下**（官方横幅："🚀 ACP is now part of A2A under the Linux Foundation!"）；BeeAI 平台 v0.7.1（2026-03-30）README 明确"Built on A2A and hosted by the Linux Foundation"，不再以 ACP 作为线协议 |
| 风格 | JSON-RPC over HTTP / WebSocket / SSE，REST-first，"local-first" 集群多 agent 协作；可承载 MCP payload 并导出 Google Agent Card 接入 A2A |
| SDK | `acp-python-sdk` / `acp-typescript-sdk` |

**与 Zed Agent Client Protocol 的本质区别**：

| 维度 | IBM / BeeAI ACP | Zed ACP |
|---|---|---|
| 主体关系 | agent ↔ agent | editor/IDE ↔ coding agent |
| 传输 | JSON-RPC over HTTP/WebSocket/SSE | JSON-RPC 2.0 over stdio（远程 HTTP/WS 在规范中） |
| 主要场景 | 多 agent 协作、跨厂商互操作 | 同一 agent 装到不同 IDE，或 IDE 内切换不同 agent |
| 当前治理 | Linux Foundation（经 A2A 项目） | 独立 `agentclientprotocol` GitHub 组织 + Zed Industries |

**关于 A2A 治理**：
- 2025-04-09 Google 在 Cloud Next '25 首发 A2A。
- 2025-06-23 Open Source Summit North America 上移交 Linux Foundation，仓库迁到 `github.com/a2aproject/A2A`；TSC 成员包括 AWS、Cisco、Google、IBM Research、Microsoft、Salesforce、SAP、ServiceNow。
- 2025-12-08 Linux Foundation 成立 **Agentic AI Foundation**（创始成员 AWS、Anthropic、Block、Bloomberg、Cisco、Google、Microsoft、OpenAI；Datadog General Member），**MCP 为旗舰项目**。

> 来源：
> - IBM Developer explainer：<https://developer.ibm.com/explainers/agent-communication-protocol-explained/>
> - IBM Think *agent communication protocol*：<https://www.ibm.com/think/topics/agent-communication-protocol>
> - IBM Research blog：<https://research.ibm.com/blog/agent-communication-protocol>
> - ACP 迁移横幅：<https://agentcommunicationprotocol.dev/>
> - BeeAI 平台仓库：<https://github.com/i-am-bee/beeai-platform> · <https://beeai.dev/>
> - WorkOS 分析：<https://workos.com/blog/ibm-agent-communication-protocol-acp>
> - Google 启动 A2A：<https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/>
> - LF 移交 A2A：<https://www.linuxfoundation.org/press/linux-foundation-launches-the-agent2agent-protocol-project-to-enable-secure-intelligent-communication-between-ai-agents>
> - LF Agentic AI Foundation：<https://www.linuxfoundation.org/press/linux-foundation-launches-the-agentic-ai-foundation>

### 1.3 三协议对照（与合并后的现状）

| 协议 | 连接 | 传输 | 范围 | 治理归宿（2026-07） |
|---|---|---|---|---|
| **MCP**（Anthropic） | agent ↔ tool / data | JSON-RPC，stdio 或 Streamable HTTP（SSE 已 deprecated） | 单 agent 调工具 | **Linux Foundation Agentic AI Foundation（2025-12 起）** |
| **A2A**（Google → LF） | agent ↔ agent | HTTP + SSE + JSON-RPC；AgentCard runtime discovery | 多 agent 协作 / 跨厂商 | **Linux Foundation（2025-06 起）**；已吸收 IBM/BeeAI ACP |
| **Zed ACP** | editor ↔ coding agent | JSON-RPC over stdio；remote HTTP/WS 在规范中 | 编码场景 | 独立 `agentclientprotocol` GitHub 组织 + Zed |
| **IBM/BeeAI ACP**（历史） | agent ↔ agent | REST / HTTP / WebSocket | 多 agent | **已并入 A2A** |

**关系**：互补而非竞争。
- Google 自述：A2A "complements Anthropic's MCP"。
- A2A docs 明确：MCP 给 agent 工具，A2A 让 agent 与其他 agent 协作 — "not a replacement for MCP"。
- IBM ACP 可承载 MCP payload，同时可导出 Google Agent Card 加入 A2A 网络。
- Marc Nuri 名言：*"MCP gives the agent tools. ACP gives the agent an editor."*

**学界补充**：
- arXiv **2505.02279** "A survey of agent interoperability protocols: MCP, ACP, A2A, ANP"（Ehtesham 等）提出"分阶段采纳路线图 — 先 MCP、再 ACP/A2A、最后 ANP（去中心化市场）"。
- arXiv **2506.19676** "A Survey of LLM-Driven AI Agent Communication: Protocols, Security Risks, and Defense Countermeasures"（Kong 等 19 位作者）：把 agent 通信分为 3 类、3 层架构，用 MCP + A2A 做案例实验；配套仓库 `github.com/theshi-1128/awesome-agent-communication-security`。
- arXiv **2602.15055**（Mats Brorsson）"Beyond Context Sharing: A Unified Agent Communication Protocol (ACP) for Secure, Federated, and Autonomous A2A Orchestration" — 提出**第三种**学术 ACP，把 ACP 设计成 A2A 之上的协调层（与 IBM 的"ACP 即 A2A 一部分"路线不同）。
- 中文综述：腾讯云开发者 "Agent Client Protocol: AI 编程 Agent 与编辑器的标准" <https://cloud.tencent.com/developer/article/2689476>

---

## 2. Claude Code & OpenAI Codex 的官方接入面

### 2.1 Claude Code 的官方集成表面

| 表面 | 文档 | 说明 |
|---|---|---|
| **Claude Agent SDK** (Python / TS) | <https://code.claude.com/docs/en/agent-sdk/overview> | `query(prompt, options)` 异步流；支持 session resume、subagents、hooks、plugins、SDK MCP server |
| **MCP 集成** | <https://code.claude.com/docs/en/mcp> | stdio / Streamable HTTP / SDK MCP server；工具命名 `mcp__<server>__<tool>` |
| **Hooks 系统**（25+ 事件） | <https://code.claude.com/docs/en/hooks> | PreToolUse 可阻断、PermissionRequest 可转发、Notification 可推送 |
| **Skills / Plugins / Slash commands** | <https://code.claude.com/docs/en/skills> | 跟随 [Agent Skills](https://agentskills.io) 开放标准 |
| **Permissions** | <https://code.claude.com/docs/en/permissions> | 模式 `default / acceptEdits / plan / dontAsk / auto / bypassPermissions` |
| **Sandbox** | <https://code.claude.com/docs/en/sandboxing> | macOS Seatbelt / Linux bubblewrap + socat / 可选 seccomp；网络 hostname allowlist；TLS 终结支持凭据注入 |
| **Managed Agents** | <https://platform.claude.com/docs/en/managed-agents/overview> | 托管的 REST 替代 |

仓库：
- <https://github.com/anthropics/claude-agent-sdk-python>
- <https://github.com/anthropics/claude-agent-sdk-typescript>
- <https://github.com/anthropics/claude-agent-sdk-demos>

### 2.2 Codex CLI 的官方集成表面

| 表面 | 文档 | 说明 |
|---|---|---|
| **app-server**（JSON-RPC 2.0） | <https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md> | transport：stdio（默认）/ websocket（实验）/ unix socket；核心实体 Thread / Turn / Item |
| **`codex exec` 非交互模式** | <https://learn.chatgpt.com/docs/cli/noninteractive> | `--json` / `--output-schema` / `-C/--cd` 适合做 CI / orchestrator 后端 |
| **Codex SDK** | <https://github.com/openai/codex/tree/main/sdk> | npm `@openai/codex-sdk`、Python `openai` codex SDK；把 `codex` CLI 当子进程走 JSONL；支持 session resume |
| **MCP** | <https://learn.chatgpt.com/docs/extend/mcp?surface=cli> | `config.toml` `[mcp_servers.*]` + `allow_managed_hooks_only` 治理 |
| **Sandbox & Approval** | <https://github.com/openai/codex/blob/main/docs/sandbox.md> | approval: `suggest / auto-edit / full-auto`；sandbox: `workspace-write / danger-full-access` |
| **Skills / Slash commands / AGENTS.md** | <https://learn.chatgpt.com/docs/build-skills> / <https://learn.chatgpt.com/docs/developer-commands?surface=cli> / <https://github.com/openai/codex/blob/main/docs/agents_md.md> | |

仓库：<https://github.com/openai/codex>（Apache-2.0，96.9k stars，TS + Rust 双实现，Bazel + Nix 构建）。

### 2.3 一个关键观察

Codex 的 **`codex app-server`（JSON-RPC 2.0）和 ACP 几乎同构**——都是 stdio 上的 JSON-RPC，只是 schema 不同。如果你的目标是"用一套协议控制多个 coding agent"，在 2026 年面对的选择是：

- **ACP**：协议层薄、生态集中（编辑器），但 chat/IM 友好度差（stdio + 短连接）
- **Codex app-server**：官方维护，但只覆盖 Codex
- **直接 SDK**（Claude Agent SDK / Codex SDK）：最快、最稳、但每个 agent 一套 API

---

## 3. 聊天软件 / IM 远程指挥 agent 的现成方案

### 3.1 通用 IM-MCP 服务器（把 IM 暴露为 MCP 工具给 Claude Desktop 用）

> 注意：这类项目是 **"把 IM 装进 Claude Desktop"**，不是 **"通过 IM 指挥 Claude Code"**。方向相反。

| 项目 | URL | 桥接 |
|---|---|---|
| lharries/whatsapp-mcp | <https://github.com/lharries/whatsapp-mcp> | WhatsApp Web multidevice → MCP（Go 桥 + Python MCP server；README 自标 "lethal trifecta" prompt injection 风险） |
| mcpcat/server-whatsapp | <https://github.com/mcpcat/server-whatsapp> | WhatsApp → MCP |
| narenmayil/WhatsMCP | <https://github.com/narenmayil/WhatsMCP> | WhatsApp → MCP |
| uv-mcp/whatsapp | <https://github.com/uv-mcp/whatsapp> | WhatsApp → MCP |
| zencoderai/slack-mcp-server | <https://github.com/zencoderai/slack-mcp-server> | Slack → MCP（取代 modelcontextprotocol/slack） |

### 3.2 Anthropic 官方：Claude Code 的三套远程接入

**（A）Claude in Slack（取代旧的 `/install-slack-app`）**
- 文档：<https://code.claude.com/docs/en/slack>
- 机制：从 Slack Marketplace 安装 app `A08SF47R6P4`；OAuth 链接 Slack 账号与 Claude 账号；在频道里 `/invite @Claude` 触发任务；Claude 路由到 **Claude Code on the web**（云端 sandbox），**不是路由到本地 CLI**。
- 频道交互完成后用户点 "View Session" / "Create PR" / "Retry as Code" / "Change Repo"。
- 注意：仅频道工作，DM 不支持。Team/Enterprise 正迁移到 **Claude Tag**（共享 `@Claude` 身份 + admin 治理）：<https://claude.com/docs/claude-tag/overview>。

**（B）Claude Code Channels（Telegram / Discord / iMessage 官方插件）**
- 文档：<https://code.claude.com/docs/en/channels>
- 源码：<https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins>
- 机制：插件本质是 MCP server（Bun 运行）。`claude --channels plugin:telegram@claude-plugins-official` 把 IM 消息推到 **当前已打开的本地 Claude Code session**——不是新建云端 session。
- 流程：BotFather 拿 token → 安装插件 → `/telegram:configure` 配 token → Telegram DM bot → bot 回 pairing code → 终端 `/telegram:access pair <code>` → `/telegram:access policy allowlist` 锁白名单。
- 权限：所有 channel 都维护 sender allowlist；声明 "permission relay" capability 的 channel 可以把 permission 审批推到聊天端 → Telegram 点 Approve 才放行；非交互模式 `-p` 会禁用需要 terminal 输入的工具。
- reference：<https://code.claude.com/docs/en/channels-reference#relay-permission-prompts>

**（C）Claude Code Remote Control（手机/浏览器接管本地 CLI）**
- 文档：<https://code.claude.com/docs/en/remote-control>
- 机制：`claude remote-control` 启动 server mode，把本地 session 注册到 Anthropic API；claude.ai/code 和 Claude iOS/Android 通过 QR / URL 加入。
- 关键特性：
  - 本地进程必须保持运行；网络断 10 分钟超时退出
  - **Mobile push 通知**（v2.1.110+）：Claude 主动 push 长任务完成 / 需要决策的时刻；`/config` 开关
  - **Trusted Devices**（Team/Enterprise beta）：绑定设备 + 18h sign-in；解锁要 Face ID / Touch ID / Windows Hello
  - 不支持 Bedrock / Vertex / Foundry，也不支持自定义 `ANTHROPIC_BASE_URL` gateway

### 3.3 OpenAI Codex 的远程控制

**Remote Control**（Discussion #9200，sluongng 提出，已 ship）
- Discussion：<https://github.com/openai/codex/discussions/9200>
- 文档：<https://learn.chatgpt.com/docs/remote-connections>
- 机制：本地 `codex remote-control` 守护进程绑定 Unix socket `~/.codex/app-server-control/app-server-control.sock`，通过 WebSocket 暴露；ChatGPT iOS/Android 用 pairing code 一次性配对；之后 session 持续流转。
- 注意：跟 ACP **没有关系**——这是 OpenAI 自有协议，不是 ACP。
- 2026 年大量活跃 issue：pairing QR 渲染、WSL 隐藏入口、Android/iOS 配对跨重启丢失、远程 session idle 不超时、多 session 并行等。

**Codex SDK / app-server**（自建前端驱动 Codex 的官方路径）
- npm `@openai/codex-sdk`、Python `openai` codex SDK
- 源码：<https://github.com/openai/codex/tree/main/sdk>
- 方式：把 `codex` CLI 当子进程，stdin/stdout 走 JSONL；支持 session resume（持久化到 `~/.codex/sessions/`），结构化输出（Zod via zod-to-json-schema）。

### 3.4 自建聊天 UI 控制 Agent

| 项目 | URL | Agent 支持 | MCP | 内置 coding agent backend |
|---|---|---|---|---|
| LibreChat | <https://github.com/danny-avila/LibreChat> | 是（`@librechat/agents`） | 是 | 否（需自包装） |
| Open WebUI | <https://github.com/open-webui/open-webui> | 是（Models & Agents、Tools、Skills） | 是（MCPO / OpenAPI tool servers） | 否 |
| LobeChat | <https://github.com/lobehub/lobe-chat> | 是（Agent + Plugins） | 是（MCP plugin marketplace） | 否 |
| TypingMind | <https://github.com/TypingMind/typingmind> | 是 | 是（typingmind-mcp） | 否 |
| NextChat | <https://github.com/ChatGPTNextWeb/ChatGPT-Next-Web> | 弱（仅 Vercel AI SDK tool calling） | 否 | 否 |
| Chatbox | <https://github.com/Bin-Huang/chatbox> | 否 | 否 | 否 |

**通用模式**：以上 UI 都没有内置"挂接 Claude Code / Codex CLI 作为后端"的能力，必须把 coding agent 包装成 MCP server，或用 SDK 起 HTTP gateway。

### 3.5 多 agent 编排桥

**`allvegetable/acp-bridge`**（最现成的多 agent 编排器）
- 仓库：<https://github.com/allvegetable/acp-bridge>
- 协议：上层 HTTP daemon（默认 `127.0.0.1:7800`）+ ACP/JSON-RPC stdio 接 agent
- 支持的 agent：OpenCode（native `opencode acp`）、Codex CLI（`codex-acp`）、Claude CLI（`@zed-industries/claude-agent-acp`）、Gemini CLI（`gemini --experimental-acp`）
- 编排能力：task graph 支持并行子任务 + `{{dep.result}}` 模板 + permission/approval 控件 + cancel
- 状态：v0.3.0，活跃，未正式 release；npm 包已发布

### 3.6 "Managed Agents" 平台：把 ACP 之外的现成实现纳入视野

> 这一节是 **2026-07-18 补充**。ACP 不是把 coding agent "管理起来"的唯一路径；过去半年内出现了一批**"Managed Agents"产品**——把 ACP 之外的范式做到了生产可用。这些项目**与 ACP 关系不大**，但都是"聊天/终端/Web 指挥 AI coding agent"问题的实战方案，必须纳入对比。

#### 3.6.1 Multica（Web 端代表，商业级参考实现）

- 仓库：<https://github.com/multica-ai/multica>（⭐ ~22.7k，修改 Apache 2.0 + 商业条款）
- 定位：*"The open-source managed agents platform. Turn coding agents into real teammates — assign tasks, track progress, compound skills."*
- 技术栈：Go 后端（REST + WebSocket）+ Next.js 16 前端 + PostgreSQL 17（含 pgvector）
- 部署：Docker Compose 强制（pgvector + backend + web 三个容器）
- 接入 CLI：Claude Code / Codex / Cursor / OpenCode
- 关键能力：任务分配 + 实时进度 + Slack/Lark/Telegram 集成 + GitHub autopilot + Skills 学习沉淀 + OAuth + S3 附件 + RBAC
- **与 ACP 关系**：Multica 自托管**不依赖 ACP**——直接通过各家 SDK/CLI 接入
- 来源：4 人团队（创始人 Jiayuan，前 TikTok）

#### 3.6.2 Claude Squad（TUI 端代表，最简方案）

- 仓库：<https://github.com/smtg-ai/claude-squad>（AGPL-3.0）
- 定位：*"Run multiple AI coding agents in parallel from your terminal"*
- 技术栈：Go 单二进制 + Bubble Tea TUI + tmux + git worktree
- 部署：`brew install claude-squad` 或 `curl ... install.sh | bash`（**无需 Docker / 后端 / DB**）
- 接入 CLI：Claude Code / Codex / Gemini / Aider（通过 `-p` 参数切换）
- 关键能力：多 session 并发 + 任务预览 + diff review + commit/push + profiles + auto-accept yolo mode
- **与 ACP 关系**：**完全不用 ACP**——直接 PTY 起 CLI 进程 + tmux session 隔离
- 安装：`cs` 一个命令

#### 3.6.3 botmux（飞书端代表，CLI bridge 哲学典范）

- 仓库：<https://github.com/deepcoldy/botmux>（MIT，npm 包 `botmux`）
- 定位：*"飞书 + AI 编程 CLI——私聊 / 群聊 / 话题，每个会话一个独立 CLI 进程，实时流式回传"*
- 技术栈：Node.js ≥ 22 单二进制 + tmux + xterm-headless + 飞书 SDK
- 部署：`npm install -g botmux` → `botmux setup` → `botmux start`（**5 分钟**，无需 Docker）
- 接入 CLI：Claude Code / Codex / Cursor / Gemini / OpenCode / Antigravity / GitHub Copilot / Kimi / Grok / Kiro 等 **11 种**
- 关键能力：流式 TUI 截图推到飞书卡片 + 多 bot @mention 路由 + 多话题编排 + Web 终端（可写）+ 会话接续（adopt）+ Skill 管理（system prompt + shell CLI）+ Dashboard 管控
- **设计哲学（关键启发）**：
  > "**不做 SDK wrapper，直接桥接 CLI**。botmux 不重新实现 Agent 能力，而是直接桥接已有的 AI 编程 CLI……CLI 的每次升级，botmux 零适配自动受益。"
- **不依赖 MCP**：botmux 通过 `--append-system-prompt` 注入 + Skill 描述，让 agent 调用 `botmux send`、`botmux history` 等 shell CLI；不占工具列表 token，跨所有 CLI 通用
- **与 ACP 关系**：**完全不用 ACP**——纯 PTY/tmux 范式

#### 3.6.4 broodlink（本地优先多 agent 操作系统）

- 仓库：<https://github.com/nevenkordic/broodlink>（专有 license，Copyright © Neven Kordic）
- 定位：*"Broodlink lets multiple AI agents work together… each agent connects to a central tool API (beads-bridge) using JWT authentication"*
- 技术栈：Rust 单二进制（嵌入进程管理器）+ NATS 消息总线 + **Dolt**（MySQL 协议，版本化"brain"）+ PostgreSQL + Qdrant 向量库 + Ollama 本地 LLM
- 部署：单 `install.sh`，**不强制 Docker**（直接起本地服务）
- 接入 agent：Claude / Gemma4 / Ollama 本地模型 / 自定义 bot
- 关键能力：96 个统一工具 API + 任务路由 + 工作流引擎（TOML formula）+ 知识图谱 + 预算管控 + Slack/Teams/Telegram 网关 + 会话级 RBAC dashboard
- **与 ACP 关系**：自研协议（JWT + NATS），**不用 ACP**

#### 3.6.5 Ruflo（Claude Code 增强插件层）

- 仓库：<https://github.com/ruvnet/ruflo>（MIT，原名 claude-flow；mirror: <https://github.com/0x-wzw/ruflo>，⭐ ~45.2k）
- 定位：*"The leading agent orchestration platform for Claude. Deploy intelligent multi-agent swarms"*
- 技术栈：TypeScript + Node.js（npm 包 `ruflo`），Claude Code 插件层
- 部署：`npx ruflo init`（不动工作目录零文件）或完整安装（**无需 Docker**）；Web UI 自托管需要 Docker
- 接入 agent：Claude 为主，也支持 GPT/Gemini/Ollama
- 关键能力：100+ 专门 agent + swarm 编排（hierarchical/mesh/adaptive）+ SONA 神经网络自学习 + ReasoningBank 轨迹学习 + AgentDB HNSW 向量 + Flash Attention + Agent Booster (WASM <1ms) + Federation 跨机器 zero-trust + 35 个官方插件 + GOAP A* 目标规划
- **与 ACP 关系**：自研协议（meta-harness），**不用 ACP**

#### 3.6.6 其他值得注意的项目

| 项目 | 类别 | 关键点 |
|---|---|---|
| **[Bernstein](https://github.com/marketplace/actions/bernstein-multi-agent-orchestration)** | CI 编排 | GitHub Actions 里跑 40+ CLI agent 并行（git worktree + HMAC audit log） |
| **[edict](https://github.com/AH-Toby/edict)** | Dashboard | "三省六部制" 9 agent + 实时 dashboard，Docker 部署 |
| **[autobeat / claudine](https://github.com/dean0x/claudine)** | 自治 agent | "Give it a goal, walk away" + eval loop + 资源监控 |
| **[LobeChat](https://github.com/lobehub/lobe-chat)** / **[LibreChat](https://github.com/danny-avila/LibreChat)** / **[Open WebUI](https://github.com/open-webui/open-webui)** | 通用 chat UI | 支持 MCP / agent / 自定义 backend（需自包装 coding CLI） |

#### 3.6.7 关键启示：ACP 之外有完整生态

- **"Managed Agents"** 是个独立产品类别，与 ACP 平行的范式
- 这些项目**几乎没有一个用了 ACP**——说明在 chat/terminal 场景，开发者社区的选择是**直接桥接 CLI**（PTY + tmux）而非协议抽象
- ACP 在 IDE 场景是事实标准；在 chat/terminal 场景，**botmux / Claude Squad 式的"CLI bridge"是当前主流**
- 但 2026 H1 出现的 **Telegram-ACP / Lark ACP / ACP Router** 等 IM bridge 表明：ACP 正在向 chat 场景渗透，未来 12 个月内值得重新评估

---

## 4. 架构模式对比（聊天 → agent 的四种方案）

### 模式 1：直接 SDK HTTP 包装器

**做法**：起 HTTP 服务，把 Claude Agent SDK / Codex SDK 的 `query()` / `run()` 包成 REST / WebSocket endpoint；聊天前端走 HTTP 长轮询 / SSE / WebSocket。
- 代表：Codex SDK、Claude Agent SDK、acp-bridge daemon
- 优点：延迟最低、会话恢复强、能直接 resume SDK session
- 缺点：每个 agent 一个 wrapper；多 agent 并发要自实现路由；推送依赖 SDK hook

### 模式 2：MCP 服务器

**做法**：把 coding agent 包装成 MCP server，聊天前端通过 MCP 客户端调用。
- 代表：所有 "X-MCP-server"、Claude Code Channels 插件
- 优点：标准化（一个 MCP server 接所有兼容客户端）；客户端复用工具发现 + 权限框架
- 缺点：流式输出受限（stdio 无流式，需 Streamable HTTP）；session resume 弱；推送需要客户端实现 polling 或 SSE

### 模式 3：A2A 协议（把 agent 注册为远端 worker）

**做法**：每个 coding agent 暴露为 A2A server（带 AgentCard），通过 JSON-RPC over HTTP/SSE 通信；上层 orchestrator 用 A2A client 调用。
- 优点：跨厂商互操作、AgentCard 自描述、长任务 + SSE 流式
- 缺点：协议较新，生态薄；**主流 coding agent 没有官方 A2A server**

### 模式 4：ACP 适配器 + WebSocket/HTTP 网关

**做法**：ACP 是 stdio 上的 JSON-RPC；acp-bridge 在 agent 之上包一层 HTTP daemon；上层聊天前端走 HTTP。
- 优点：已经有现成的 agent 适配（OpenCode / Codex / Claude / Gemini），可以快速组合多 agent；task graph 适合 multi-agent pipeline
- 缺点：ACP 是 stdio（短连接），多轮交互需要 daemon 维护 session id；没有官方 permission 协议（acp-bridge 自己实现）

### 综合对比

| 维度 | 模式 1：SDK 包装 | 模式 2：MCP | 模式 3：A2A | 模式 4：ACP gateway |
|---|---|---|---|---|
| 延迟 | 最低（进程内） | 中等（stdio 或 SSE） | 中等（HTTP/SSE） | 中等（HTTP 包装 ACP） |
| 会话恢复 | 强（SDK 原生） | 弱（每次新连接） | 中（task id） | 中（daemon session id） |
| 权限审批 | 强（SDK hook） | 强（permission relay） | 需自实现 | 需自实现 |
| 多 agent 并发 | 需自实现 | 需自实现 | 协议支持 | acp-bridge task graph |
| 推送 | 直接 | 客户端 polling | SSE 原生 | HTTP 流式 |
| 生态成熟度 | 高 | 高 | 中 | 低 |

### 4.5 CLI 桥接的三层范式（2026-07 新增）

> 这一节专门讲"把现有 AI 编程 CLI 接进来"的**抽象层级**——比 §4 的四种架构模式更底层。理解了这一点，就能看清 ACP 在 CLI 桥接场景中的真实位置。

#### 4.5.1 三种抽象层级

| 层级 | 描述 | 输出形态 | 代表 |
|---|---|---|---|
| **L1: PTY 字节流** | 把 CLI 进程包在伪终端里，通过 PTY 读字节流 | **带 ANSI 转义码的字节流**（屏幕渲染字节） | botmux、Claude Squad、broodlink（PTY 部分） |
| **L2: 结构化输出** | CLI 自己提供 JSON 事件流输出 | **NDJSON 事件流**（typed 字段） | Claude Code `--output-format stream-json --verbose`、Codex `app-server`（JSON-RPC）、Gemini CLI `--output-format json` |
| **L3: ACP 协议** | 在 CLI 之上又定义一层标准化协议 | **JSON-RPC 2.0 消息**（capability 协商 + typed events） | Gemini CLI `--acp`（原生）、`@agentclientprotocol/claude-agent-acp`（适配器）、`codex-acp`（适配器） |

#### 4.5.2 三层的本质差异

| 维度 | L1 PTY | L2 结构化 | L3 ACP |
|---|---|---|---|
| **结构化数据** | ❌ 屏幕抓取（脆弱） | ✅ JSON 事件 | ✅ typed events |
| **TUI 体验** | ✅ 完整 | ⚠️ 丢失 TUI（除非混搭） | ❌ 自己渲染 |
| **多 vendor 统一** | ✅ 完全通用 | ❌ 每家格式不同 | ✅ 协议统一 |
| **官方 SDK** | ❌ 自己解析 | ❌ 自己解析 | ✅ 5 套官方 SDK |
| **能力协商** | ❌ | ❌ | ✅ ClientCapabilities/AgentCapabilities |
| **跟随 CLI 升级** | ✅ 零适配 | ✅ 直接 | ⚠️ 等适配器更新 |
| **实现复杂度** | 中（PTY + xterm） | **低**（JSON 解析） | 中（协议 + SDK） |
| **典型代码量** | ~500-1000 行 | **~200-500 行** | ~300-600 行（用 SDK） |

#### 4.5.3 三层能拿到的对话信息对比

| 数据 | L1 PTY | L2 结构化 | L3 ACP |
|---|---|---|---|
| 完整 TUI 画面（截图） | ✅ | ⚠️ 需自己渲染 | ❌ |
| 用户消息 / 助手回复（文本） | ✅ | ✅ | ✅ |
| 流式 chunk 边界 | ⚠️ 渲染时机 | ✅ | ✅ |
| **`<thinking>` 块结构** | ❌ 屏幕文本 | ✅ JSON | ✅ typed event |
| **tool_use 精确参数** | ❌ 文本 | ✅ JSON | ✅ typed event |
| **Token 用量 / 成本** | ❌ 屏幕抓 | ✅ `usage` 字段 | ✅ `usage_update.Cost` |
| **轮次边界** | ❌ | ✅ `num_turns` | ✅ `StopReason` 联合类型 |
| **多模态（图片/音频）** | ❌ | ⚠️ 部分 | ✅ `promptCapabilities.{image,audio}` |
| **错误码** | ❌ | ⚠️ 各家不同 | ✅ JSON-RPC 标准 + ACP 扩展 |
| **会话恢复 ID** | ⚠️ tmux session | ✅ `session_id` 字段 | ✅ `sessionId` |
| **MCP 嵌入** | ⚠️ 间接 | ⚠️ 间接 | ✅ 原生（MCP-over-ACP RFD） |

#### 4.5.4 模型切换 / 上下文压缩：能做到什么程度

| 操作 | L1 PTY | L2 结构化 | L3 ACP |
|---|---|---|---|
| **启动时指定模型** | ✅ | ✅ | ✅ |
| **对话中切换模型** | ⚠️ send `/model` 命令 | ⚠️ 重启进程 + resume | ✅ `session/config_options` + 多种 model 类型 |
| **保留上下文切模型** | ⚠️ `/model`（cache 重建） | ⚠️ 同上 | ✅ config_option update 触发内部切换 |
| **触发 CLI 内置压缩** | ✅ `/compact` | ✅ 同左 | ✅ Agent 内部决策，可推送 `usage_update` |
| **自定义压缩策略** | ❌ | ❌（除非换 CLI） | ❌（除非换 CLI） |
| **跨 session 复用压缩结果** | ❌ | ❌ | ❌ |

**结论**：模型切换和上下文压缩**任何一层都做不到完全的自定义控制**——这 3 个能力本质上是 LLM/CLI 内部的，外部只能**触发**（`/model`、`/compact`）或**协商**（ACP `session/set_mode`），无法注入自定义压缩算法。

#### 4.5.5 怎么选

| 场景 | 推荐层级 | 理由 |
|---|---|---|
| **自用，单 CLI，飞书/微信指挥** | **L1 PTY**（botmux 路线） | 零适配；TUI 截图推卡片体验好；任何 CLI 立即能用 |
| **TUI 多 session 并发** | **L1 PTY**（Claude Squad 路线） | git worktree + tmux 是最简方案 |
| **结构化数据 + 单一 CLI** | **L2 stream-json**（Claude Code）或 **`codex app-server`** | 实现最简单，2-3 周能跑出带卡片渲染的版本 |
| **跨多个 CLI 但都支持原生 ACP** | **L3 ACP** | 用官方 SDK 一套代码接所有 |
| **覆盖所有主流 CLI + 跨厂商** | **L3 ACP + L1 fallback** | 主流用 ACP；不支持 ACP 的 CLI 用 PTY fallback |
| **做产品需要长期维护** | **L3 ACP**（前提：等生态成熟）+ L2 stream-json 加速早期开发 | ACP 是趋势，但当前对 Claude/Codex 仍需适配器 |

#### 4.5.6 实战建议：双轨制

参考 botmux 已经验证的演进路径：**保留 PTY 作为 fallback，逐步加 stream-json / ACP**：
```
v0.x  PTY + xterm-headless + IM 卡片
       ↓ 保留 TUI 截图作为"原始视图"
v1.0  + stream-json 解析层  ← 拿到结构化事件，做精细卡片
       ↓ 双通道：JSON 事件 + TUI 截图
v2.0  + ACP Client SDK      ← 接入 Gemini CLI native ACP
                              对 Claude/Codex 保留 stream-json fallback
       ↓
v3.0  + 多 IM 平台 adapter   ← Slack/Telegram/Discord/Web
```

---

## 5. 权限审批 + 沙箱

### 5.1 Agent 原生权限模型

**Claude Code**
- 三档主要模式：`default` / `acceptEdits` / `bypassPermissions`（`--dangerously-skip-permissions`）
- 还有 `auto`（带 classifier 后台审查）/ `dontAsk` / `plan`（只读）
- 规则格式：`.claude/settings.json` / `~/.claude/settings.json` 用 `allow` / `ask` / `deny` 数组；Bash 支持 glob（`Bash(npm run *)`、`Bash(rm -rf *)`）；可按 tool input 参数匹配（如 `Agent(model:opus)`）
- deny 永远胜过 allow；bare tool name 会从 context 移除该工具
- PreToolUse hooks 强制 deny/ask/allow；Notification hook 把 permission_prompt 转发到外部通道 → 聊天 UI 渲染按钮
- 文档：<https://code.claude.com/docs/en/permissions> / <https://code.claude.com/docs/en/hooks>

**Claude Code Sandbox**
- macOS：Seatbelt；Linux/WSL2：bubblewrap + socat；可选 seccomp（`@anthropic-ai/sandbox-runtime`）
- 默认：写只能写 working dir + `$TMPDIR`；读可读全盘（要单独 denyRead `~/.aws/credentials`、`~/.ssh`）
- 网络：内置 proxy；默认 hostname allowlist；v2.1.199 起 `network.tlsTerminate` 支持 TLS 终结 + `credentials.envVars[*].mode=mask`
- 强化：`failIfUnavailable: true` + `allowUnsandboxedCommands: false` 在 managed settings 里强制启用
- 文档：<https://code.claude.com/docs/en/sandboxing>

**Codex CLI**
- approval policy：`suggest` / `auto-edit` / `full-auto`
- sandbox：`workspace-write` / `danger-full-access`；macOS seatbelt，Linux bubblewrap
- 文档：<https://github.com/openai/codex/blob/main/docs/config.md>

**Claude Code Channels 的权限 relay**
- 声明 `permission relay capability` 的 channel 把 permission prompt 推到聊天客户端
- 客户端用 callback（按钮 / 表情回复 / 命令）回传 decision
- 文档：<https://code.claude.com/docs/en/channels-reference#relay-permission-prompts>

### 5.2 沙箱平台

| 项目 | URL | 隔离级别 | 启动速度 |
|---|---|---|---|
| E2B | <https://github.com/e2b-dev> · <https://e2b.dev> | Firecracker microVM | < 200ms |
| Docker sandboxes | <https://github.com/docker/sandboxes> | 容器 | 秒级 |
| Alibaba OpenSandbox | <https://github.com/alibaba/OpenSandbox> | Docker / K8s / gVisor / Kata / Firecracker 可切 | 视 runtime |
| Firecracker | <https://github.com/firecracker/firecracker> | KVM microVM | < 125ms |
| Fly Machines | <https://fly.io/docs/machines/> | Firecracker | 极快 |
| Modal Sandbox | <https://modal.com/docs> | microVM | 秒级 |

E2B 的 24h session + createSnapshot 最适合"每次用户请求开一个 sandbox、请求结束销毁"的聊天场景。Manus、Perplexity、HuggingFace 都用它。

### 5.3 聊天端审批 UI

| 平台 | 机制 | URL |
|---|---|---|
| Slack | Block Kit Buttons + Modal + Interactivity Webhook | <https://api.slack.com/block-kit> |
| Telegram | InlineKeyboardMarkup + CallbackQuery | <https://core.telegram.org/bots/api#inlinekeyboardmarkup> |
| Discord | v2 Components（Button / StringSelect / Modal） + Interaction webhook | <https://discord.com/developers/docs/interactions/message-components> |
| 微信 | 模板消息 / 客服消息（无原生按钮，需走客服消息回调） | <https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/Message_Management/Technical_Plan.html> |

**通用实现模式**：
1. agent 在 PreToolUse 时挂起，把待执行的工具调用序列化（tool name + args）作为 `pending_action` 存 DB
2. 聊天前端收到卡片（Approve / Reject / Edit）
3. 用户点 Approve → callback 携带 `action_id` 回到 bot 后端 → 查 DB → 把 approve 写回 agent 的 permission channel
4. agent 继续执行

---

## 6. 推荐的分层架构（聊天 → agent）

### 6.1 总体分层

```
┌─────────────────────────────────────────────────────────────┐
│ L1  客户端聊天层  (Telegram/Discord/Slack/微信/自建 Web/App)   │
│      - 消息收/发、卡片渲染、按钮回调、文件上传                  │
│      - 用户身份、配对、白名单                                 │
└─────────────────────────────────────────────────────────────┘
                          ↕ HTTPS / WebSocket
┌─────────────────────────────────────────────────────────────┐
│ L2  Bot 网关层  (你写的服务，Node/Go/Python)                  │
│      - 协议适配：Telegram Bot API / Slack Events API / IM SDK │
│      - 会话管理（DB 映射 chat_id ↔ agent session_id）         │
│      - 权限审批 UI（pending_action ↔ callback 闭环）         │
│      - 推送：把 agent 流式事件实时回写到 IM                   │
└─────────────────────────────────────────────────────────────┘
                          ↕ SDK call / JSON-RPC / ACP
┌─────────────────────────────────────────────────────────────┐
│ L3  Agent 执行层  (Claude Code / Codex / Gemini CLI / 自建)  │
│      - Claude Agent SDK / Codex SDK / Codex app-server      │
│      - 或 allvegetable/acp-bridge daemon (多 agent 编排)     │
│      - ACP adapter（@zed-industries/* 或 cola-io/codex-acp）│
└─────────────────────────────────────────────────────────────┘
                          ↕ MCP / function call
┌─────────────────────────────────────────────────────────────┐
│ L4  工具 / 上下文层  (MCP servers + 文件系统 + 浏览器 + DB)   │
│      - 通过 .mcp.json / config.toml 注册 MCP server         │
│      - 内置工具：Read/Write/Edit/Bash/Glob/Grep              │
│      - 外部工具：GitHub/Postgres/Playwright/Sentry/...       │
└─────────────────────────────────────────────────────────────┘
                          ↕
┌─────────────────────────────────────────────────────────────┐
│ L0  沙箱层  (Claude Code Sandbox / E2B / OpenSandbox)        │
│      - 隔离 agent 的写、网络、命令执行                       │
│      - 每次请求开一个 sandbox，请求结束销毁                  │
└─────────────────────────────────────────────────────────────┘
```

### 6.2 四个场景的取舍

| 场景 | 客户端 L1 | 网关 L2 | Agent L3 | 工具 L4 | 沙箱 L0 |
|---|---|---|---|---|---|
| **个人玩具 / 自用** | Telegram | Claude Code Channels 插件（Telegram/Discord）— 直接接到本地 CLI session | Claude Code 原生 | MCP server 按需装 | Claude Code Sandbox（macOS Seatbelt） |
| **团队 PR 协作** | Slack | Claude in Slack（官方 Marketplace app）— 路由到 Claude Code on the web | Claude Code on the web | Claude Code on the web 自带 | 云 sandbox |
| **多 agent pipeline** | 自建 Web / LibreChat | 自建 Bot 网关 | acp-bridge（多 ACP agent） | acp-bridge 接 MCP | E2B microVM |
| **企业 / 强隔离** | Slack / 自建 App | 自建 Bot 网关 + Claude Tag 身份治理 | Claude Code managed settings + A2A gateway（如需跨厂商） | MCP + 内部凭据通过 `credentials.envVars[*].mode=mask` | OpenSandbox (Kata) / Firecracker + `failIfUnavailable: true` |

### 6.3 ACP 在这个分层里的位置

**ACP 不在主路径上**。它是 L3（agent 执行层）内部的多 agent 标准化选项：

- 如果你只跑 **Claude Code**：用 Claude Agent SDK 直接调，ACP 是多余的。
- 如果你只跑 **Codex CLI**：用 Codex SDK 或 `codex app-server` 直接调，ACP 是多余的。
- 如果你想 **Claude Code + Codex + Gemini 同时跑** 且统一调度：
  - 短期：每家 SDK 各写一个 wrapper（最简单、最稳）
  - 中期：试 `allvegetable/acp-bridge`（用 ACP 统一，task graph 做编排）— 仍是 0.3 版本
  - 长期：等 A2A 编码 agent 适配成熟 + Codex / Claude Code 官方出 A2A server

### 6.4 为什么不直接用 ACP

ACP 的设计假设是 **"一个长连着的 IDE 客户端控制一个 agent"**，它的传输是 stdio，session 是短连接。这跟聊天软件场景的几个关键需求冲突：

1. **跨网络**：聊天用户从手机/家里连进来 → ACP 的 stdio 不行 → **必须套一层 HTTP/WS daemon**（acp-bridge 这么干；**注意：Streamable HTTP 与 WebSocket transport 在 2026-07 仍处于 draft proposal 阶段，不是稳定 transport**）
2. **多客户端共享 session**：ACP 没有多客户端同步的协议 → 你要在 L2 自己实现
3. **审批 UI**：ACP 的 `request_permission` 事件被设计给 IDE 的"弹窗"用 → 移植到 IM 按钮要 L2 自己包
4. **生态**：ACP 适配 Claude/Codex 全是社区版（@zed-industries/ 维护），Anthropic / OpenAI 官方都没有原生支持 → 协议一旦 breaking change，你会被卡住

**但是**（2026-07 更新）：
- 上述限制在 IDE 场景**完全不存在**——ACP 在 IDE 里是事实标准（JetBrains、Zed、VS Code 全支持）
- 聊天场景的新选择**已大幅增加**：ACP 生态原生出现了 **Telegram-ACP / ACP Router（Telegram）/ OpenACP（Telegram/Discord/Slack）/ Lark ACP（飞书）/ Sniptail（Discord/Slack）/ qq-ai-bot（QQ）** 等 8+ 个 IM bridge；这些项目用 ACP 作为底层协议，把 IM 消息桥接到 ACP agent
- 也就是说：**ACP 在 2025 年不是聊天场景的主选协议，但 2026 H1 生态在主动补齐这个缺口**
- 但这些 IM bridge 还很新（多数 0.x 版本），稳定性 vs 直接用 botmux 这种成熟的 PTY 方案**仍有差距**

**如果你的核心需求是 "在 Telegram / 飞书 / Slack 跟我的 Claude Code 说话"**，今天的路径选择（按场景分）：

| 场景 | 最快路径 | 工作量 | 备注 |
|---|---|---|---|
| **个人用 + 任意 IM** | `claude --channels plugin:telegram@claude-plugins-official` | **5 分钟** | Anthropic 官方；仅支持 Telegram/Discord/iMessage |
| **飞书 + 多 CLI + 立即可用** | `npm install -g botmux` | **5 分钟** | botmux 是当前飞书场景最成熟方案；MIT；11 种 CLI |
| **TUI + 多 session** | `brew install claude-squad` | **5 分钟** | Claude Squad 当前最简；多 CLI；AGPL-3.0 |
| **多 agent + 飞书/Slack + 自定义** | `acp-bridge` daemon + 自建 IM bot | 30 分钟 | v0.3.0；task graph；适合多 agent 编排 |
| **完全自控（HTTP 服务 + Telegram bot）** | Claude Agent SDK + 写 HTTP 服务 | 1-2 小时 | 最灵活；推荐 |
| **跨厂商长期方案** | 评估 ACP IM bridge（Telegram-ACP / Lark ACP） | 几小时到几天 | 2026 H2 值得重新评估 |
| **Web 团队协作** | Multica 自托管（Docker） | 30 分钟 | 唯一 web + 多用户 + RBAC 的开源方案 |

---

## 7. 参考链接

### ACP 协议层
- Agent Client Protocol 官方规范站：<https://agentclientprotocol.com>
- ACP llms.txt 全文档索引：<https://agentclientprotocol.com/llms.txt>
- ACP GitHub 组织：<https://github.com/agentclientprotocol>
- ACP 主规范仓库：<https://github.com/agentclientprotocol/agent-client-protocol>
- ACP Registry（2026-03-09 稳定）：<https://agentclientprotocol.com/get-started/registry> · 仓库 <https://github.com/agentclientprotocol/registry>
- ACP Registry JSON：<https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json>
- **官方 Introduction**：<https://agentclientprotocol.com/get-started/introduction>
- **官方 Architecture**：<https://agentclientprotocol.com/get-started/architecture>
- **官方 Agents 列表**：<https://agentclientprotocol.com/get-started/agents>
- **官方 Clients 列表**：<https://agentclientprotocol.com/get-started/clients>
- **协议 v1 总览**：<https://agentclientprotocol.com/protocol/v1/overview>
- **Initialization / 能力协商**：<https://agentclientprotocol.com/protocol/v1/initialization>
- **Authentication（含 logout）**：<https://agentclientprotocol.com/protocol/v1/authentication>
- **Session Setup**：<https://agentclientprotocol.com/protocol/v1/session-setup>
- **Session List**：<https://agentclientprotocol.com/protocol/v1/session-list>
- **Session Delete**：<https://agentclientprotocol.com/protocol/v1/session-delete>
- **Prompt Turn**：<https://agentclientprotocol.com/protocol/v1/prompt-turn>
- **Content**：<https://agentclientprotocol.com/protocol/v1/content>
- **Tool Calls**：<https://agentclientprotocol.com/protocol/v1/tool-calls>
- **File System**：<https://agentclientprotocol.com/protocol/v1/file-system>
- **Cancellation**：<https://agentclientprotocol.com/protocol/v1/cancellation>
- **Terminals**：<https://agentclientprotocol.com/protocol/v1/terminals>
- **Agent Plan**：<https://agentclientprotocol.com/protocol/v1/agent-plan>
- **Session Modes（将被 config_options 替代）**：<https://agentclientprotocol.com/protocol/v1/session-modes>
- **Session Config Options（已稳定）**：<https://agentclientprotocol.com/protocol/v1/session-config-options>
- **Slash Commands**：<https://agentclientprotocol.com/protocol/v1/slash-commands>
- **Extensibility（_method / _meta）**：<https://agentclientprotocol.com/protocol/v1/extensibility>
- **Transports（stdio 唯一稳定，HTTP/WS 在草案）**：<https://agentclientprotocol.com/protocol/v1/transports>
- **Schema**：<https://agentclientprotocol.com/protocol/v1/schema>
- **OpenAPI Spec**：<https://agentclientprotocol.com/api-reference/openapi.json>

**2026 H1 公告**：
- ACP Registry 稳定化（2026-03-09）：<https://agentclientprotocol.com/announcements/acp-agent-registry-stabilized>
- Sergey Ignatov 加入担任 Lead Maintainer（2026-02-18）：<https://agentclientprotocol.com/announcements/sergey-ignatov-lead-maintainer>
- Transports Working Group 成立（2026-04-22）：<https://agentclientprotocol.com/announcements/transports-working-group>
- Session Resume 稳定化：<https://agentclientprotocol.com/announcements/session-resume-stabilized>
- Session Close 稳定化：<https://agentclientprotocol.com/announcements/session-close-stabilized>
- Session List 稳定化：<https://agentclientprotocol.com/announcements/session-list-stabilized>
- Session Info Update 稳定化：<https://agentclientprotocol.com/announcements/session-info-update-stabilized>
- Session Config Options 稳定化：<https://agentclientprotocol.com/announcements/session-config-options-stabilized>
- Logout Method 稳定化：<https://agentclientprotocol.com/announcements/logout-method-stabilized>
- Implementation Information：<https://agentclientprotocol.com/announcements/implementation-information>

**ACP RFDs（进行中）**：
- Streamable HTTP & WebSocket Transport：<https://agentclientprotocol.com/rfds/streamable-http-websocket-transport>
- MCP-over-ACP（MCP transport via ACP channels）：<https://agentclientprotocol.com/rfds/mcp-over-acp>
- Session Resume Replay（v2）：<https://agentclientprotocol.com/rfds/v2/session-resume-replay>
- ACP v2 Proposal 总览：<https://agentclientprotocol.com/rfds/v2/overview>
- v2 Permission Requests：<https://agentclientprotocol.com/rfds/v2/permission-requests>
- v2 Prompt Lifecycle：<https://agentclientprotocol.com/rfds/v2/prompt>
- v2 Tool Call Updates：<https://agentclientprotocol.com/rfds/v2/tool-call-updates>
- v2 Terminal Output：<https://agentclientprotocol.com/rfds/v2/terminal-output>
- v2 Plan Variants：<https://agentclientprotocol.com/rfds/v2/plan-variants>
- v2 Message Updates and Chunks：<https://agentclientprotocol.com/rfds/v2/message-updates>
- Elicitation（结构化用户输入）：<https://agentclientprotocol.com/rfds/elicitation>
- Proxy Chains（ACP 代理链扩展）：<https://agentclientprotocol.com/rfds/proxy-chains>

**ACP Client 实现**（基于官方 Clients 页面）：
- Chrome ACP 扩展：<https://github.com/agentclientprotocol/chrome-acp>
- Emacs agent-shell.el：<https://github.com/xenodium/agent-shell.el>
- JetBrains AI Assistant ACP：<https://www.jetbrains.com/help/ai-assistant/acp.html>
- Neovim CodeCompanion：<https://github.com/olimorris/codecompanion.nvim>
- Neovim agentic.nvim：<https://github.com/carlos-algms/agentic.nvim>
- Neovim avante.nvim：<https://github.com/yetone/avante.nvim>
- Neovim hermes.nvim：<https://github.com/nemtsov/jsonnet-language-server>（更正：Hermes Agent）
- Obsidian Agent Console：<https://github.com/RAprogrammer/obsidian-agent-console>
- Pulsar ACP：<https://github.com/confused-Techie/pulsar-acp-agent>
- Qt Creator ACP Plugin：<https://github.com/qt-creator/qt-creator/tree/master/src/plugins/axivion>
- Unity ACP Client：<https://github.com/microsoft/unity-acp-client>
- VS Code ACP Pro：<https://marketplace.visualstudio.com/items?itemName=acp-pro.acp-pro>
- **ACP Components（前端组件库）**：<https://agentclientprotocol.com/get-started/clients#desktop-and-web>
- **ACP Inspector（桌面 debugger）**：<https://github.com/agentclientprotocol/inspector>

**ACP IM / Messaging bridges**（本次新增，2026 H1 涌现）：
- **OpenACP**（Telegram/Discord/Slack 自托管 bridge）：<https://github.com/acp-protocol/openacp>
- **Telegram-ACP**（多 thread + 流式）：<https://github.com/smtg-ai/telegram-acp>
- **ACP Router**（Telegram rich diffs + approval）：<https://github.com/acp-router/acp-router>
- **Lark ACP**（飞书）：<https://github.com/lark-acp/lark-acp>
- **WeChat ACP**：<https://github.com/wechat-acp/wechat-acp>
- **qq-ai-bot**（QQ / OneBot 11）：<https://github.com/qq-ai-bot/qq-ai-bot>
- **Sniptail**（Discord/Slack 团队协作）：<https://github.com/sniptail/sniptail>
- **Pomerium AgentOps**（Slack）：<https://github.com/pomerium/agentops>
- **Zooid**（Matrix）：<https://github.com/element-hq/zooid>
- **ACP Discord**：<https://github.com/acp-discord/acp-discord>

**ACP Framework 集成**（本次新增）：
- **Deep Agents ACP**（LangChain/LangGraph）：<https://github.com/langchain-ai/deepagents>
- **ACP Kit**（Pydantic AI / LangChain）：<https://github.com/starlite-team/acp-kit>
- **LlamaIndex workflows-acp**：<https://github.com/run-llama/llama_index>
- **Mastra @mastra/acp**：<https://github.com/mastra-ai/mastra>
- **Koog agents-features-acp**：<https://github.com/JetBrains/koog>
- **LLMling-Agent**：<https://github.com/yourorg/llmling-agent>

**历史参考资料**（保留）：
- Zed 启动 ACP 公告：<https://zed.dev/blog/agent-client-protocol>
- Hacker News ACP launch 讨论：<https://news.ycombinator.com/item?id=45455816>
- JetBrains ACP 生态页：<https://www.jetbrains.com/acp/>
- Google Gemini CLI（native ACP）：<https://github.com/google-gemini/gemini-cli>
- **官方** Claude ACP 适配器（由 `agentclientprotocol` 组织维护）：<https://github.com/agentclientprotocol/claude-agent-acp> · <https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp>
- Zed 版 Claude ACP 适配器：<https://www.npmjs.com/package/@zed-industries/claude-code-acp>
- 第三方 Claude ACP 适配器（Coder）：<https://github.com/coder/claude-code-acp>
- Claude ACP 适配器（Python）：<https://github.com/yazelin/claude-code-acp-py>
- ACP Codex 适配器（npm）：<https://www.npmjs.com/package/@agentclientprotocol/codex-acp>
- ACP Codex 适配器（Zed）：<https://www.npmjs.com/package/@zed-industries/codex-acp>
- ACP Codex 适配器（Rust）：<https://github.com/cola-io/codex-acp>
- ACP 多后端（Go）：<https://github.com/beyond5959/acp-adapter>
- **ACP Bridge**（多 agent 编排）：<https://github.com/allvegetable/acp-bridge>
- OpenHands ACP 草案 PR #12046：<https://github.com/OpenDevin/OpenHands/pull/12046>
- OpenHands Feature Request #1141：<https://github.com/OpenDevin/OpenHands/issues/1141>
- Claude Code "not planned" issue：<https://github.com/anthropics/claude-code/issues/6686>
- 中文综述（腾讯云）：<https://cloud.tencent.com/developer/article/2689476>
- Marc Nuri ACP 介绍：<https://blog.marcnuri.com/agent-client-protocol-acp-introduction>

### IBM/BeeAI ACP & A2A & MCP 治理
- ACP 迁移横幅：<https://agentcommunicationprotocol.dev/>
- IBM Developer explainer：<https://developer.ibm.com/explainers/agent-communication-protocol-explained/>
- IBM Think *agent communication protocol*：<https://www.ibm.com/think/topics/agent-communication-protocol>
- IBM Think *Agent2Agent (A2A) Protocol*：<https://www.ibm.com/think/topics/agent2agent-protocol>
- IBM Think *Model Context Protocol (MCP)*：<https://www.ibm.com/think/topics/model-context-protocol>
- IBM Think *What are AI agent protocols?*：<https://www.ibm.com/think/topics/ai-agent-protocols>
- IBM Research blog（ACP）：<https://research.ibm.com/blog/agent-communication-protocol>
- BeeAI/Agent Stack 仓库：<https://github.com/i-am-bee/beeai-platform> · <https://beeai.dev/>
- WorkOS IBM ACP 分析：<https://workos.com/blog/ibm-agent-communication-protocol-acp>
- ML4Devs ACP 解释：<https://www.ml4devs.com/what-is/acp-agent-communication-protocol/>
- Towards Data Science ACP：<https://towardsdatascience.com/acp-the-internet-protocol-for-ai-agents/>
- A2A 项目：<https://github.com/a2aproject/A2A> · <https://a2a-protocol.org/latest/>
- Google 启动 A2A 公告（2025-04-09）：<https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/>
- LF 移交 A2A 公告（2025-06-23）：<https://www.linuxfoundation.org/press/linux-foundation-launches-the-agent2agent-protocol-project-to-enable-secure-intelligent-communication-between-ai-agents>
- LF Agentic AI Foundation 公告（2025-12-08）：<https://www.linuxfoundation.org/press/linux-foundation-launches-the-agentic-ai-foundation>
- MCP 官方：<https://modelcontextprotocol.io>
- MCP GitHub：<https://github.com/modelcontextprotocol>
- MCP 规范最新版：<https://modelcontextprotocol.io/specification/latest>
- Anthropic MCP 公告：<https://www.anthropic.com/news/model-context-protocol>
- 参考 MCP server 列表：<https://github.com/modelcontextprotocol/servers>
- arXiv 综述 1（2505.02279）：<https://arxiv.org/abs/2505.02279>
- arXiv 综述 2（2506.19676，安全视角）：<https://arxiv.org/abs/2506.19676>
- arXiv 综述 3（2602.15055，学术第三种 ACP）：<https://arxiv.org/abs/2602.15055>

### IBM/BeeAI ACP & A2A
- IBM Think AI agent protocols：<https://www.ibm.com/think/topics/ai-agent-protocols>
- ML4Devs ACP 解释：<https://www.ml4devs.com/what-is/acp-agent-communication-protocol/>
- Towards Data Science ACP：<https://towardsdatascience.com/acp-the-internet-protocol-for-ai-agents/>
- arXiv 综述 1：<https://arxiv.org/html/2505.02279v1>
- arXiv 综述 2：<https://arxiv.org/pdf/2506.19676>
- A2A 项目：<https://github.com/a2aproject/A2A> · <https://a2a-protocol.org/>

### Managed Agents 平台（2026-07 新增）
- **Multica**（Web 端代表）：<https://github.com/multica-ai/multica>
- **Claude Squad**（TUI 端代表）：<https://github.com/smtg-ai/claude-squad>
- **botmux**（飞书 + CLI bridge 典范）：<https://github.com/deepcoldy/botmux> · 文档 <https://deepcoldy.github.io/botmux/>
- **broodlink**（Rust 本地优先多 agent OS）：<https://github.com/nevenkordic/broodlink>
- **Ruflo**（Claude Code 增强，原 claude-flow）：<https://github.com/ruvnet/ruflo>（mirror: <https://github.com/0x-wzw/ruflo>） · Web UI demo <https://flo.ruv.io/> · Goal Planner <https://goal.ruv.io/>
- **Bernstein**（CI 编排）：<https://github.com/marketplace/actions/bernstein-multi-agent-orchestration>
- **edict**（三省六部制 dashboard）：<https://github.com/AH-Toby/edict>
- **autobeat / claudine**：<https://github.com/dean0x/claudine>
- **Codeg**（多 agent workbench）：<https://github.com/codeg-workbench/codeg>
- **Jockey**（Tauri+Rust+SolidJS 多 agent 编排器）：<https://github.com/jockey-ai/jockey>

### CLI 桥接技术栈（2026-07 新增）
- **xterm.js**（含 headless 渲染）：<https://github.com/xtermjs/xterm.js>
- **node-pty**：<https://github.com/microsoft/node-pty>
- **pyte**（Python terminal emulator）：<https://github.com/selectel/pyte>
- **tmux**：<https://github.com/tmux/tmux>
- Claude Code `--output-format stream-json`：见 Claude Code 官方 CLI 参考
- Codex `app-server`（JSON-RPC）：<https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>
- Gemini CLI `--output-format json` / `--acp`：<https://github.com/google-gemini/gemini-cli>
- Aider `--no-pretty` JSON 模式：<https://aider.chat/docs/config/options.html>

### MCP
- MCP 官方：<https://modelcontextprotocol.io>
- MCP GitHub：<https://github.com/modelcontextprotocol>
- MCP 规范最新版：<https://modelcontextprotocol.io/specification/latest>
- 参考 MCP server 列表：<https://github.com/modelcontextprotocol/servers>

### Claude Code 官方
- Agent SDK 概览：<https://code.claude.com/docs/en/agent-sdk/overview>
- Agent SDK Python：<https://github.com/anthropics/claude-agent-sdk-python>
- Agent SDK TS：<https://github.com/anthropics/claude-agent-sdk-typescript>
- Agent SDK demos：<https://github.com/anthropics/claude-agent-sdk-demos>
- MCP 集成：<https://code.claude.com/docs/en/mcp>
- Hooks：<https://code.claude.com/docs/en/hooks>
- Permissions：<https://code.claude.com/docs/en/permissions>
- Sandboxing：<https://code.claude.com/docs/en/sandboxing>
- Skills：<https://code.claude.com/docs/en/skills>
- Claude in Slack：<https://code.claude.com/docs/en/slack>
- Claude Code Channels：<https://code.claude.com/docs/en/channels>
- Claude Code Channels reference：<https://code.claude.com/docs/en/channels-reference>
- Remote Control：<https://code.claude.com/docs/en/remote-control>
- Claude Tag：<https://claude.com/docs/claude-tag/overview>
- Slack Marketplace app `A08SF47R6P4`：<https://slack.com/marketplace/A08SF47R6P4>
- Plugins 官方仓库：<https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins>

### OpenAI Codex 官方
- 仓库：<https://github.com/openai/codex>
- app-server：<https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>
- SDK：<https://github.com/openai/codex/tree/main/sdk>
- `codex exec` 非交互：<https://learn.chatgpt.com/docs/cli/noninteractive>
- Codex MCP：<https://learn.chatgpt.com/docs/extend/mcp?surface=cli>
- Codex sandbox：<https://github.com/openai/codex/blob/main/docs/sandbox.md>
- Codex config：<https://github.com/openai/codex/blob/main/docs/config.md>
- Codex skills：<https://learn.chatgpt.com/docs/build-skills>
- Codex slash commands：<https://learn.chatgpt.com/docs/developer-commands?surface=cli>
- Codex AGENTS.md：<https://github.com/openai/codex/blob/main/docs/agents_md.md>
- Codex Remote Control discussion：<https://github.com/openai/codex/discussions/9200>
- Codex Remote connections 文档：<https://learn.chatgpt.com/docs/remote-connections>
- Codex Remote Control issue 列表：<https://github.com/openai/codex/issues?q=is%3Aissue+label%3Aarea%3Aremote-control>

### IM-MCP 桥接项目
- lharries/whatsapp-mcp：<https://github.com/lharries/whatsapp-mcp>
- mcpcat/server-whatsapp：<https://github.com/mcpcat/server-whatsapp>
- narenmayil/WhatsMCP：<https://github.com/narenmayil/WhatsMCP>
- uv-mcp/whatsapp：<https://github.com/uv-mcp/whatsapp>
- zencoderai/slack-mcp-server：<https://github.com/zencoderai/slack-mcp-server>

### 自建聊天 UI
- LibreChat：<https://github.com/danny-avila/LibreChat> · <https://www.librechat.ai/>
- Open WebUI：<https://github.com/open-webui/open-webui> · <https://docs.openwebui.com/>
- LobeChat：<https://github.com/lobehub/lobe-chat> · <https://lobehub.com/mcp>
- TypingMind：<https://github.com/TypingMind/typingmind>
- NextChat：<https://github.com/ChatGPTNextWeb/ChatGPT-Next-Web>
- Chatbox：<https://github.com/Bin-Huang/chatbox>

### 沙箱平台
- E2B：<https://github.com/e2b-dev> · <https://e2b.dev>
- Docker sandboxes：<https://github.com/docker/sandboxes>
- Alibaba OpenSandbox：<https://github.com/alibaba/OpenSandbox>
- Firecracker：<https://github.com/firecracker/firecracker> · <https://firecracker-microvm.github.io/>
- Fly Machines：<https://fly.io/docs/machines/>
- Modal Sandbox：<https://modal.com/docs>
- bubblewrap：<https://github.com/containers/bubblewrap>
- Anthropic sandbox-runtime：<https://github.com/anthropic-experimental/sandbox-runtime>

### 编排框架
- LangChain Claude 集成：<https://python.langchain.com/docs/integrations/chat/anthropic/>
- langchain-langgraph-claude-adapter：<https://github.com/blencorp/langchain_langgraph_claude_code_agent_adapter> · <https://pypi.org/project/langchain-langgraph-claude-adapter/>
- Claude-Code-Crew：<https://github.com/to-na/claude-code-crew>
- LangGraph：<https://langchain-ai.github.io/langgraph/>
- CrewAI：<https://docs.crewai.com/>
- AutoGen：<https://microsoft.github.io/autogen/>
- AG2：<https://github.com/ag2ai/ag2>
- BeeAI Framework：<https://github.com/i-am-bee/beeai-framework>
- smolagents：<https://github.com/huggingface/smolagents>
- Arize Phoenix + Claude Agent SDK：<https://github.com/Arize-ai/phoenix/commit/b3f09068e0a8399e93e2aedf1816949057f1f378>

### 其他编码 agent
- Gemini CLI：<https://github.com/google-gemini/gemini-cli>
- Aider：<https://github.com/Aider-AI/aider>

### 聊天平台审批 UI 规范
- Slack Block Kit：<https://api.slack.com/block-kit>
- Telegram InlineKeyboardMarkup：<https://core.telegram.org/bots/api#inlinekeyboardmarkup>
- Discord Message Components：<https://discord.com/developers/docs/interactions/message-components>