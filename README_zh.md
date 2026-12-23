# kimi-code-hud

[![Test](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> 面向 **Kimi Code CLI** 的实时状态栏 HUD 与多行监控面板：覆盖订阅配额、内存占用、输出速率、工具与子代理活动、待办进度、会话统计与环境计数，并在 **Node.js 权限笼**中安全运行渲染逻辑。

[English](./README.md) | 简体中文

## 渲染与显示说明

渲染层由模块化的多行与单行状态组件构成（`src/render/`、`src/i18n/`、`src/git.ts`、`src/stdin.ts` 等）：

- **多行排版**（`expanded` / `compact` 布局、`elementOrder` 排序、`mergeGroups` 合并、行内折行 `wrapToWidth`、统一配色与阈值、中英文案如 `输出: 45.3 tok/s`、`内存 ...`、`✓ 全部完成 (2/2)` 等）保持一致的渲染格式与配色。
- **Kimi 原生底部状态栏的物理限制**：Kimi Code 2.10.2 宿主对 `tui.toml` 的 `status_line.command` **只取 stdout 的第一行**绘制底部行 1（行 2 固定由宿主绘制 `context: ...`，见宿主 `FooterComponent.render`）。因此嵌入 kimi 底部时，插件调用**同一批原版组件渲染函数**（`modelBadge`、`projectParts`、`contextLine`、`usageParts`、`memoryLine`、`speedPart`、`activityLine`、`costPart` 等），把每个原版零件按优先级与宽度择优装入一行——**每个保留零件的文字与颜色仍是原版原文**，仅为适配单行宽度而省略部分零件。
- **查看完整多行实时面板**：在终端运行 `node hud.mjs --preview`（同时展示原版多行和嵌入单行）或 `node hud.mjs --watch`（每秒实时刷新原版多行，跟随当前最新活跃会话）。

## 默认开启的元素

默认配置开箱展示丰富的完整状态信息（`lineLayout: "expanded"`、`language: "zh-Hans"`、开启各主要组件）：

- 行首簇：`[模型 ◑ 强度]`（如 `[K3.2 Flash ◑ high]`）、项目目录、`git:(分支* ↑ahead ↓behind)`、会话标题、`⏱ 时长`、`费用 $...`、`输出: X.X tok/s`（输出速率）。
- 用量条：原版 `Context` 进度条与 token 明细阈值逻辑，以及 Kimi 订阅配额（5h / 月总量窗口，支持原版 `usageCompact`、`usageValue: percent|remaining`、`(resets in ...)` 或原版时间格式）。
- **内存**：原版 `内存` / `Approx RAM` 标签 + 进度条 + `已用 GB / 总量 GB (百分比)`（Linux 读 `/proc/meminfo` 的 `MemAvailable` 口径，其他平台用 Node `os` 数据）。
- 环境计数：`N AGENTS.md`、`N rules/规则`、`N MCPs`、`N hooks/钩子` 以及 MCP 失败告警 `⚠ ...`。
- 活动：原版工具行（`◐ Edit: auth.ts | ✓ Read ×3`）、`Skills` 行、`MCPs` 行、每个子代理一行的原版 `agentsLine`（`◐ explore: ... (2m 5s)`）、`▸ todo (n/m)` / `✓ 全部完成`。
- 统计：原版 `sessionTokensSummary` 词元汇总（含缓存明细）、压缩次数 `compactions` 等。

真机嵌入 kimi 底部（220 列宽）示例：

```text
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main*) │ 输出: 246.5 tok/s │ 上下文 █░░░░░░░░░ 2% │ 5h: 9% (2h 39m) │ 总量: 2% (28d 5h) │ 内存 █░░░░░░░░░ 3.0 GB / 22 GB (13%) │ ✓ TodoList ×3 | ✓ Bash ×1 │ ✓ 全部完成 (2/2)
```

## 多行 HUD 模式（默认）

Kimi Code 原生 `status_line` 物理上只支持单行。为在输入框下方展示真正的多行 HUD（模型与分支、上下文与 5h/月总量配额、内存 RAM、工具活动、子代理计时、待办进度、环境计数等），`kimi-code-hud` 提供 **多行终端包装器**：

- **无需安装脚本**：`node-pty` 官方预编译二进制与 `@xterm/headless` 已随插件打包，跨 Linux/macOS/Windows 解压即用。
- **敲 `kimi` 自动进入**：插件 `SessionStart` 钩子会自动在 shell 配置（`~/.bashrc` / `~/.zshrc` 或 Windows PowerShell profile）中写入带标记的 `kimi` 包装函数。新开终端（或 `source ~/.bashrc`）后直接敲 `kimi` 即进入多行模式。
- **Windows PowerShell 脚本策略提示**：若 Windows PowerShell 默认执行策略为 `Restricted`，profile 脚本会被系统拦截导致敲 `kimi` 无法进入包装函数；需在当前用户下执行一次 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`（仅当前用户生效，本地脚本可直接运行、下载脚本仍需签名）。
- **无感透传非交互场景**：管道、`kimi -p` / `--prompt`、`kimi doctor`、`kimi login` 等非交互调用自动透传给原生 `kimi`。
- **临时用回原生界面**：`KIMI_HUD_BYPASS=1 kimi` 或 `command kimi`。
- **管理 shell 包装函数**：
  - 手动安装/修复：`node <插件路径>/bin/launch.mjs shell-install`
    - 卸载并恢复原样：`node <插件路径>/bin/launch.mjs shell-uninstall`
- 原生单行 `status_line` 仍然保留：当不使用 shell 包装直接运行原生 `kimi` 时，底部第一行仍会显示单行 HUD（也可通过配置关闭）。

## 要求与安装

- **Node.js `>= 22.18.0`** 在 `PATH` 上（原生类型剥离与 `node --permission`，零 npm 运行时依赖、无构建步骤）。
- **Kimi Code CLI**（实测 `2.10.2`）；`/login` 登录后显示 Kimi 订阅配额。

在 Kimi Code TUI 中运行：

```text
/plugins install https://github.com/yuwenlong/kimi-code-hud
```

1. 信任确认框按 **`↓`** 选中 **Trust and install**，再按 **Enter**。
2. 安装完成后**重启 `kimi`**（或运行 `/reload-tui`）。
   - `SessionStart` 钩子自动写入/自愈 `~/.kimi-code/tui.toml` 的 `[status_line].command`；Kimi 在 TUI 启动时读取 `tui.toml`，所以首次安装后需重启或 `/reload-tui` 一次。
   - 若你已配置其他自定义 `status_line.command`（不含 `kimi-code-hud`），钩子不会覆盖它。

无需运行任何安装脚本、改 shell rc 或手动 `npm install`。

### 开关与卸载

- **在 `/plugins` 面板按 `Space` 关闭**（或 `/plugins disable kimi-code-hud`）：约 1 秒内托管副本检测到禁用，自清 `tui.toml` 中的 `command` 并回退内置行；重新开启后重启 `kimi` 或 `/reload-tui`。
- **单次关闭**：`KIMI_HUD_DISABLE=1 kimi`，或命令行 `node <插件路径>/hud.mjs --off`（`--on` 恢复）。
- **卸载**：`/plugins remove kimi-code-hud`。

## 预览与实时多行面板

```bash
NODE_HUD="$HOME/.kimi-code/plugins/managed/kimi-code-hud/hud.mjs"

# 同时打印多行面板效果与嵌入 kimi 的单行状态栏效果
node "$NODE_HUD" --preview
node "$NODE_HUD" --preview --compact

# 独立终端实时渲染原版多行面板（每秒刷新当前最新活跃会话，Ctrl+C 退出）
node "$NODE_HUD" --watch

# 诊断自检（Node 版本、tui.toml、配额端点、权限笼渲染耗时与审计）
node "$NODE_HUD" --doctor
```

## 配置

配置文件：`~/.kimi-code-hud/config.json`（可用环境变量 `KIMI_HUD_HOME` 覆盖根目录）。**配置采用分层对象结构**（`display.*`、`gitStatus.*`、`colors.*` 等），缺失或非法键回退默认。

常用配置项：

| 键（点号路径） | 默认 | 说明 |
|---|---|---|
| `lineLayout` | `expanded` | 原版布局档位：`expanded` / `compact`（多行视图与单行零件排布均遵循） |
| `language` | `zh-Hans` | 原版 i18n 语言：`en` / `zh-Hans` / `zh-Hant` / `zh` / `zh-TW` / `pt-BR` |
| `elementOrder` | 原版顺序 | 原版元素顺序数组，如 `["project","context","usage","memory","tools","agents","todos"]` |
| `gitStatus.showDirty` | `true` | git 脏标记 `*` |
| `gitStatus.showAheadBehind` | `true` | 显示 `↑` / `↓` |
| `gitStatus.showFileStats` | `false` | 开启后显示行变更或 compact 文件计数（与原版一致） |
| `display.showMemoryUsage` | `true` | 显示内存 RAM 行/零件 |
| `display.showSpeed` | `true` | 显示输出速率 `输出: X.X tok/s` / `out: X.X tok/s` |
| `display.showTools` / `showAgents` / `showTodos` / `showSkills` / `showMcp` | `true` | 活动各行开关（插件内对应 `display.showTools` 等完整路径） |
| `display.showUsage` / `display.usageBarEnabled` | `true` | 配额显示与进度条 |
| `display.usageValue` | `percent` | 原版配额口径：`percent`（已用百分比，默认）或 `remaining`（剩余百分比） |
| `display.usageCompact` | `true` | 原版紧凑配额格式（`5h: ...`）；设为 `false` 显示带 bar 的原版 `Usage` 风格 |
| `display.usageValue` + `timeFormat` | `relative` | 重置时间格式：`relative` / `absolute` / `both` / `elapsed` / `elapsedAndAbsolute` |
| `display.showCost` / `showDailyCost` | `true` / `false` | 会话费用估算（本地按官方 API 刊例价估算，见下方说明） |
| `display.showSessionTokens` / `showLastTurnTokens` | `true` / `false` | 词元汇总 / 最近一轮词元 |
| `display.showDuration` / `showSessionName` / `showClaudeCodeVersion` | `true` | 会话时长 / 会话标题 / 宿主版本 |
| `display.showCompactions` / `showCacheHitRate` / `showConfigCounts` | `true` | 压缩次数 / 缓存命中率 / AGENTS.md、规则、MCP、hooks 计数 |
| `display.showEffortLevel` / `effortFormat` | `true` / `full` | 模型强度徽标（原版格式 `◑ high`） |
| `display.customLine` / `customLinePosition` | `""` / `last` | 自定义固定文本段（放在行首或行尾） |
| `colors` | 原版色板 | 原版颜色覆盖：`model`、`project`、`git`、`gitBranch`、`context`、`usage`、`usageWarning`、`warning`、`critical`、`label`、`custom`、`barFilled`、`barEmpty`（支持命名色、`#rrggbb`、0–255 色号） |

命令行修改（点号路径直接写嵌套配置，自动原子写入）：

```bash
node "$NODE_HUD" --set lineLayout=compact
node "$NODE_HUD" --set language=en
node "$NODE_HUD" --set display.usageValue=remaining display.usageCompact=false
node "$NODE_HUD" --set display.showMemoryUsage=false display.showCost=false
node "$NODE_HUD" --preset compact   # 等价于 lineLayout=compact
```

也可以在 Kimi Code 中使用插件斜杠命令：`/kimi-code-hud:doctor` 和 `/kimi-code-hud:config <说明>`。

### 环境变量

| 变量 | 作用 |
|---|---|
| `KIMI_CODE_HOME` / `KIMI_HUD_HOME` | 覆盖 Kimi 数据根目录 / HUD 自有配置与缓存目录 |
| `KIMI_HUD_DISABLE=1` | 临时禁用本次渲染 |
| `KIMI_HUD_TIMEOUT_MS` | 内层权限笼预算（默认 `235`ms，外层总预算封顶 `275`ms，对齐宿主 `300`ms 截止线） |
| `KIMI_HUD_DEBUG=1` | 失败时打印外层调试堆栈 |

## 致谢与许可

许可证详情见 [LICENSE](./LICENSE)，第三方组件许可声明见 [NOTICE](./NOTICE)。

## 成本估算与配额口径说明

- **会话费用 `Cost`**：Kimi 订阅本身不按 token 扣费，此数值为**本地按 Moonshot 开放平台 API 刊例价**（[官方价格页](https://platform.kimi.ai/docs/pricing/chat)：如 `kimi-k3.2-flash` 输入 $0.30 / 输出 $1.20 / 缓存命中 $0.006 每 MTok）乘以会话累计 token 得出的等价估算，仅供参照，非账单扣费；未收录价格的模型不显示费用。
- **订阅配额**：读取官方 `GET /usages` 的 `used_ratio`（已用比例）与重置时间，来源为 `usages.limit_5h` 与 `usages.limit_month_total`（兜底 `usages.limit_month_code`），已随官方取消周限额移除 7d 展示。默认 `usageValue: 'percent'` 显示已用百分比（满 100% 时触发原版 `Limit reached` 提醒）；设 `usageValue: 'remaining'` 则显示剩余百分比（进度条仍按原版组件规则绘制）。配额 token 只发往 `api.kimi.com` 或 `api.kimi.ai` 官方 HTTPS 域名。

## 安全模型

权限隔离设计：

- 渲染逻辑运行在一个**常驻的 `node --permission` 权限笼 Worker 进程**中（按需自动拉起、空闲 90 秒自动退出）。每次状态栏刷新不再冷启动内层 Node，而是通过私有目录下的原子文件队列收发请求（**不开 TCP 端口、不触发 Windows 防火墙弹窗、权限围栏完全不变**）。这解决了 Windows 上双层 Node 冷启动导致 400ms+ 超时的问题；热身后单帧端到端通常为几十毫秒，稳定低于宿主 300ms 截止线。首次安装/重启后首帧若正在拉起 Worker 会自动回退内置行，1 秒后下一帧即正常显示。
- **Node 权限模型禁止**：启动任何外部命令（含 `git`）、访问网络、读取 OAuth 凭据和含 `api_key` 的 `config.toml`、写 `dataDir` 之外的文件（如 `tui.toml`）。
- **`fence.mjs` 导入围栏**：只允许导入 `node:fs`、`node:path`、`node:url`、`node:crypto` 与 `src/` 内模块；移除 `fetch`/`WebSocket`/`navigator` 并限制 `process.getBuiltinModule`。
- **能力侧（`collector.mjs` + `runtime/`）**：在外层执行带超时与缓存的 `git`、读 `/proc/meminfo`、解析 `state.json` 标题与 `config.toml` 脱敏模型信息、后台分离进程刷新配额缓存；只把脱敏 JSON 传给笼内。
- 所有外部文本在笼内清洗控制字符，外层输出只放行 SGR 颜色序列并强制单行。

## 开发与测试

```bash
npm test    # 19 项测试：原版渲染断言、wire 增量游标、内存/环境计数、权限笼越权测试与端到端测试
```

架构详见 [ARCHITECTURE.md](./ARCHITECTURE.md)。许可证：MIT。
