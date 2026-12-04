# webcode Built-in Tools

这份文档只统计 webcode 自身提供的工具，不包含用户在 `webcodeGateway.servers` 中额外配置的第三方 MCP server。

运行时来源：

- `internal`：`gateway-vscode/src/tools/` 中直接实现的 VS Code 本地工具。
- `client`：`bridge-browser/src/content/main.ts` 在浏览器侧识别的虚拟工具。

## 1. Gateway local tools

这些工具由 `gateway-vscode/src/tools/` 直接实现，并注入到初始化提示词的 Available Tools 列表中。文件能力不再通过 `@modelcontextprotocol/server-filesystem` 启动。
裸工具名只属于这些本地工具；第三方 MCP server 暴露的工具会以 `serverId:toolName` 的形式出现在工具列表中。

本地工具的 `path` 入参统一使用 workspace 相对路径和 `/` 分隔符，不接受绝对路径、`~` home 路径或反斜杠。

| 工具名 | 作用 |
| --- | --- |
| `read_file` | 读取 workspace 内的 UTF-8 文本文件，或读取 `.webcode/builtin-skills/...` 下的内置 Skill 只读虚拟文件；可用 `head`、`tail`、`start_line`、`end_line`、`show_line_numbers` 读取指定范围并显示行号。 |
| `attach_file` | 把 workspace 内不超过 20 MB 的 UTF-8 TXT、PNG、JPEG、WebP、GIF 或 PDF 文件作为真实附件粘贴到当前 AI 对话，供具备相应能力的站点和模型查看；网页未确认接收粘贴时，会为 `attach_file` 返回附件投递错误。 |
| `write_file` | 创建或完全覆盖 workspace 内的 UTF-8 文本文件。 |
| `edit_file` | 对 workspace 内文本文件做精确文本替换或应用 unified diff patch，可用 `dryRun` 返回 diff 预览。 |
| `search_files` | 按文件名或相对路径搜索文件，优先使用 ripgrep 文件枚举，支持子串、glob、默认不区分大小写，并默认尊重 ignore 文件。 |
| `search_code` | 基于 ripgrep 在 workspace 文本文件中搜索代码内容，返回相对路径、行号和命中行；使用正则语法时需传 `match: "regex"`。 |
| `execute_command` | 在后台执行短生命周期命令并返回 stdout/stderr/exitCode，适用于构建、测试、git、包管理器和项目脚本；可用 `path` 指定执行目录，用 `profile` 选择 Git Bash、PowerShell 或 POSIX shell。省略 `profile` 时保留 POSIX/Git Bash 行为。读取或搜索文件应优先使用专用文件工具。 |
| `run_in_terminal` | 在真实 VS Code 集成终端中运行命令，立即返回 `session_id`，适合常驻任务或需要用户可见输出的流程；可用 `path` 指定执行目录，并支持动态发现的 `default`、`git-bash`、`pwsh`、`powershell` 等 profile。命令按允许、逐次确认、拒绝三级策略预检。 |
| `terminal_session` | 管理由 `run_in_terminal` 创建的终端会话：`action=list` 查看状态，`action=read` 读取输出并可用 `delay_seconds` 等待 0 到 10 秒后再读，`action=stop` 发送 `Ctrl+C` 请求中断当前命令并保留终端窗口，`action=close` 关闭终端标签页；会话摘要中的 `path` 为 workspace 相对目录。 |

`run_in_terminal` 和 `terminal_session` 的 profile 发现、shell integration 输出采集、`stop`/`close` 语义和安全策略见 [run_in_terminal 与 terminal_session 设计说明](RUN_IN_TERMINAL_GUIDE.md)。

`read_file` 的参数语义、读取模型、输出保护和 metadata 行为见 [read_file 设计说明](READ_FILE_GUIDE.md)。

`search_files` 和 `search_code` 的 query、match、大小写、排除规则和 ripgrep/fallback 行为见 [search_files 与 search_code 设计说明](SEARCH_TOOLS_GUIDE.md)。

## 2. Codex subagent tools

这两项工具由 `gateway-vscode/src/tools/codex-subagent/` 实现，运行时来源为 `internal`，注入到 Available Tools 列表。它们把任务同步委派给宿主机 Codex CLI 子 Agent：网关内部以 `codex app-server --listen stdio://` 启动子进程，等待子 Agent 到达终态后折叠中间推理与 `stderr`（输出到 VS Code 的 `webcode Codex Subagent` OutputChannel），只把终态结果一次性返回，由浏览器侧自动回填并提交，让网页端继续推进。工具为**同步阻塞**语义，调用返回时任务即已结束，不提供 `jobId` 或轮询接口。路径参数沿用本文件规范，使用 workspace 相对路径与 `/` 分隔符。

| 工具名 | 作用 |
| --- | --- |
| `codex_subagent` | 同步委派单个自包含任务给宿主机 Codex CLI 子 Agent，等待其到达终态后只返回折叠后的终态结果。 |
| `codex_subagent_batch` | 以有界并发同时运行最多 4 个子 Agent，全部 `settle` 后聚合为**单份**结构化结果返回，只触发一次网页端回填与提交。 |

### 2.1 参数

`codex_subagent` 入参：

- `prompt`（必填，string）：交给子 Agent 的完整任务说明与验收标准。
- `model`（可选，string）：覆盖默认模型 ID，直接透传给 `thread/start`（如已验证的 `workbuddy/deepseek-v4.1-flash`）；省略时使用 `webcodeGateway.codexSubagent.defaultModel` 或 Codex CLI 默认模型。
- `sandbox`（可选，`"read-only"` | `"workspace-write"`）：默认取 `webcodeGateway.codexSubagent.defaultSandbox`（出厂 `"read-only"`）。
- `subdir`（可选，string）：workspace 相对子目录，用于缩小上下文与可写范围，必须落在租约根目录内。
- `timeoutMs`（可选，number）：单次任务超时上限，取值 1000–3600000 ms；省略时取秒制配置 `defaultTimeoutSeconds` 并转换为毫秒。
- `isolateWorktree`（可选，boolean）：写模式下是否强制使用独立 `git worktree`；单任务默认 `false`，批量任务默认 `true`。

`codex_subagent_batch` 入参：

- `tasks`（必填，数组，1–4 项）：每项包含 `id`（必填且唯一）、`prompt`（必填）以及上述 `model`、`sandbox`、`subdir`、`timeoutMs`、`isolateWorktree` 可选字段。
- `maxConcurrency`（可选，1–4）：本批并发上限，省略时取配置 `maxConcurrency`。
- `timeoutMs`（可选）：批量任务的默认超时上限；单项任务自己的 `timeoutMs` 优先。

### 2.2 出参

单个结果包含 `id`、`status`（`"completed"` | `"failed"` | `"timeout"` | `"cancelled"`）、实际使用的 `model`、折叠后的 `finalAnswer`，以及 `workspace` 变更摘要（`mode` 为 `shared` 或 `worktree`，worktree 模式附带 `branch`、`worktreePath`、`changedFiles`、`diffStat`）。失败时附带固定枚举的 `diagnostics`：`{ stage, category, message }`，不倾倒原始 `stderr`。批量结果为 `{ status, results }`，`status` 汇总整批终态。`finalAnswer` 超过 24000 字符时写入 `.webcode/codex-subagent/reports/<runId>.md`，仅回填截断文本，并在 `workspace.reportPath` 返回工作区相对路径。

### 2.3 批量一次回填

`codex_subagent_batch` 内部按并发上限同时拉起多个独立 `codex app-server --stdio` 进程，用 `Promise.allSettled` 等待全部子任务 settle，把所有折叠结果打包成**单份**结构化结果，只触发**一次**网页端自动回填与提交，避免多任务并发回填冲突与高频发消息风控。

### 2.4 Worktree 保留规则

写隔离遵循以下规则：

- 多任务全部 `read-only`：共享 workspace `cwd`，零磁盘冲突。
- Git 仓库并发 `workspace-write`：为每个写任务自动创建分支 `codex-subagent/<runId>` 与目录 `<worktreeBaseDir>/wt-<runId>`，并在任务结束后收集 `git status --porcelain` 与 `git diff --stat` 回传。
- 非 Git 目录并发 `workspace-write`：以写互斥锁按队列串行执行，避免同时覆盖同一文件。
- 清理策略：若子任务**无文件改动**且开启 `autoCleanupCleanWorktree`，结束即自动 `git worktree remove` 并删除分支；**有改动则默认保留**分支与 worktree 路径供主模型或人工审查合并，可用下文运维命令一键清理。

### 2.5 配置项（`webcodeGateway.codexSubagent.*`）

这些配置在 `gateway-vscode/package.json` 的 `contributes.configuration` 中声明：

- `enabled`（boolean，默认 `true`）：启用上述两个内置工具；关闭时调用会返回 `disabled` 诊断。
- `allowAllPermissions`（boolean，默认 `false`）：允许子 Agent 访问全部文件和命令且不再申请权限；开启后会将 `workspace-write` 任务提升为 `danger-full-access`，显式 `read-only` 任务仍保持只读；仅在可信工作区和可信任务中使用。
- `executable`（string，默认 `"codex"`）：宿主机 Codex CLI 可执行文件名或绝对路径。
- `defaultModel`（string，默认空）：传给 `thread/start` 的默认模型；留空使用 CLI 默认。
- `defaultSandbox`（`"read-only"` | `"workspace-write"`，默认 `"read-only"`）：工具调用未指定时的默认沙箱。
- `maxConcurrency`（integer，1–4，默认 `3`）：并发子 Agent 上限。
- `defaultTimeoutSeconds`（integer，1–3600，默认 `300`）：单回合默认超时，单位为秒。
- `disposeGraceSeconds`（integer，0–60，默认 `3`）：超时或取消后强制回收进程树前的宽限期，单位为秒。
- `worktreeBaseDir`（string，默认空）：隔离 worktree 的父目录；留空使用系统临时目录下的 `webcode-codex-worktrees`。
- `autoCleanupCleanWorktree`（boolean，默认 `true`）：无改动时自动移除 worktree 与分支。
- `extraEnv`（object，默认 `{}`）：显式追加传给 Codex 的环境变量；其余非允许清单变量会被剥离。

权限行为：

- 普通模式下 Codex 使用 `approvalPolicy: "on-request"`；反向审批请求经 `/v1/codex/approvals` 转发到网页端现有人工弹窗，由用户同意或拒绝，网页模型不能自行批准。
- 浏览器弹窗的“完全权限（工具与 Codex 子 Agent）”控制当前会话，“新会话默认完全权限”控制之后的新会话；VS Code 的 `codexSubagent.allowAllPermissions` 可作为 Codex 的默认完全权限开关。
- 任一完全权限来源开启后，`workspace-write` Codex 任务使用 `danger-full-access + approvalPolicy: "never"`，显式 `read-only` 任务不会自动升权；webcode 原生工具不再要求确认，安全策略判定为 `blocked` 的命令仍然拒绝。

### 2.6 运维命令

VS Code 命令面板提供两个运维命令（命令 ID 与标题如下）：

- `webcode-gateway.cleanupCodexWorktrees`（`webcode: 清理残留 Codex Worktrees`）：在第一个 workspace 文件夹中移除**无改动**的 `codex-subagent/<runId>` worktree；有改动的 worktree 与任何非 Codex worktree 均保留。
- `webcode-gateway.terminateAllCodexSubagents`（`webcode: 终止所有运行中的子 Agent`）：终止所有运行中的 Codex 子 Agent 进程树。

### 2.7 宿主机前置要求

- **Codex CLI**：宿主机 `PATH` 中需可执行 `codex`（或通过 `executable` 指定绝对路径），支持 `codex app-server --listen stdio://`。
- **Magpie 网关**：宿主机用户级 `~/.codex/config.toml` 需指向本机 Magpie 网关的 Responses API（`wire_api = "responses"`），由 Magpie 统一路由多模型。
- **工作区**：需在 VS Code 中打开 workspace；写任务若要 worktree 隔离，workspace 需为 Git 仓库。

> 说明：以上描述对应 `gateway-vscode/src/tools/codex-subagent` 的现有实现与配置定义。网页端端到端自动等待/回填/提交的实际表现仍取决于各站点的长等待保活与自动提交适配，需在目标平台上自行验证。

## 3. Bootstrap-only tools

这些工具只供 VS Code 网关和浏览器插件初始化会话时使用，不会出现在 Available Tools 中，模型直接调用时会被浏览器插件拒绝。

| 工具名 | 作用 |
| --- | --- |
| `get_project_rules` | 读取 workspace 根目录中的 `USER_RULES.md`、`AGENTS.md` 或 `CLAUDE.md`，用于组装初始化提示词。 |
| `get_project_context` | 汇总当前 workspace 文件夹名、是否为 Git 仓库、当前 Git 分支、两层项目结构和最近 5 条提交，用于组装初始化提示词；项目结构最多展示 100 项，生成目录和 VCS 目录会展示但不展开。 |
| `list_tools` | 返回模型可用工具列表，按 server 分组，每个工具都包含完整 schema，用于组装初始化提示词。 |
| `list_skills` | 列出当前 workspace 中发现的本地 skills 和 webcode 内置 skills，用于组装初始化提示词中的 Available Skills；每项包含 `source` 和可直接交给 `read_file` 的 `skillFilePath`。本地 skill 使用 `source: "workspace"` 和 workspace-relative、`/` 分隔路径；内置 skill 使用 `source: "builtin"` 和 `.webcode/builtin-skills/...` 只读虚拟路径。 |

## 4. Browser client virtual tools

这些能力不来自 MCP server，而是 `bridge-browser/src/content/main.ts` 在网页侧识别。

| 工具名 | 作用 |
| --- | --- |
| `webcode_init` | 初始化虚拟工具，保留给手动初始化提示词和旧流程兼容。浏览器捕获后会调用 bootstrap-only tools，把系统 prompt、工具列表和 skill 列表回填到对话框。`/webcode` 和 `@webcode` 触发词会直接生成同样的初始化结果。实际名称来自 `shared/src/index.ts` 的 `PROTOCOL.initToolName`。 |

## 5. 不在本文档统计范围内的工具

- 用户通过 `webcodeGateway.servers` 配置挂载的第三方 MCP servers。
- 第三方 MCP server 提供的 Git、数据库、浏览器自动化、远程 API 等工具。调用时使用 `serverId:toolName`，例如 `github:search_repositories`。
- VS Code 命令面板命令、状态栏操作、浏览器插件 UI 操作。

模型可用的当前运行时工具清单以初始化提示词中的 Available Tools 为准。
