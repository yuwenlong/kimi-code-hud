# kimi-code-hud

[![Test](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> 专为 **Kimi Code CLI (`kimi`)** 打造的实时状态栏 HUD 插件：**复刻 claude-hud 经典视觉**，追踪 Kimi 订阅剩余额度，运行逻辑全程置于 **Node.js 权限笼**内。

[English](./README.md) | 简体中文

社区链接 · [LINUX DO](https://linux.do/)

`kimi-code-hud` 将 [claude-hud](https://github.com/jarrodwatts/claude-hud) 的标志性外观（`[模型 ◑ 思考强度]`、上下文条、`◐ Edit: auth.ts | ✓ Read ×3` 工具活动、`◐ explore: ... (2s)` 子代理计时、`▸ 待办 (2/5)` 进度与剩余配额）带到 Kimi Code 原生的 `status_line` 机制中。架构参考 `agy-hud` 与 `claude-hud` 的权限笼设计：所有渲染逻辑都在 `node --permission` 与导入围栏 `fence.mjs` 内运行。

Kimi Code 宿主只取 `status_line.command` 标准输出的**第一行**作为底部行 1（行 2 由宿主固定绘制上下文与快捷键提示）。因此本插件把 claude-hud 的经典分段浓缩进**一行高密度状态栏**，并随终端宽度自动调整信息密度。

## 实际效果

空闲时（Kimi Code 2.10.2 真机截图文本，200 列宽）：

```text
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main) │ Context ░░░░░░░░░░ 0% │ 5h ████████ 100% (2h58m) │ 7d ████████ 100% (5d9h)
```

活动中（运行中 Bash 命令摘要、已完成工具计数、带强度徽标与计时的子代理、Todo 进度）：

```text
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main) │ Context █░░░░ 2% │ 5h ███████ 100% │ ◐ Bash: sleep 6 && echo step… | ✓ TodoList ×1 │ ▸ 执行任务一 (0/3)
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main) │ Context █░░░░ 2% │ 5h ███████ 100% │ ◐ Agent | ✓ Bash ×1 │ ◐ explore [◑ high]: 列出目录文件 (<1s)
```

### 预设档位（`preset`）

- **`expanded`**（默认）：完整复刻 claude-hud `expanded` 样式，包含 `[模型 ◑ 强度]`、项目目录与 `git:(分支*) ↑↓ [+A -D]`、`Context` 进度条、5 小时/7 天剩余额度条与重置倒计时、工具活动、运行中/刚完成的子代理、待办进度，宽屏下还可带 Skills。
- **`compact`**：复刻 claude-hud `compact` 单行会话布局——`[模型]` 与上下文条组成紧凑簇，配额标签形如 `5h: ...`，工具槽位更少。
- **`minimal`**：极简版（无进度条上下文的 `Ctx N%`、紧凑 `5h:76%`），适合窄终端。

当一行宽度超过终端可用列数时，先收紧进度条、隐藏倒计时与过长描述（**优先保住 5h 和 7d 两个配额窗口**），再按优先级省略低优先级活动段，最后安全截断（不会截坏 ANSI 颜色序列）。

## 环境要求

- **Node.js `>= 22.18.0`** 且在 `PATH` 中（使用原生 TypeScript 类型剥离与 `node --permission`；**零 npm 运行时依赖、无需编译构建**）。
- **Kimi Code CLI**（已在 `2.10.2` 实测）。
- 已执行 `/login` 登录 Kimi Code 账号以显示订阅额度；当当前模型属于非托管 provider 时自动隐藏 Kimi 配额。

## 安装

在 Kimi Code 的 TUI 界面中直接运行：

```text
/plugins install https://github.com/yuwenlong/kimi-code-hud
```

1. 在第三方信任确认框中，按 **`↓`** 选中 **Trust and install**，再按 **Enter**。
2. 安装完成后，**重启 `kimi`**（或依次执行 `/reload-tui` 和 `/new`）。
   - 插件的 `SessionStart` 钩子会把 `~/.kimi-code/tui.toml` 中的 `[status_line].command` 指向插件托管副本（`hooks/sync-status-line.mjs`）。
   - Kimi Code 只在 TUI 启动时读取 `tui.toml`，所以首次安装后需重启 `kimi` 或执行 `/reload-tui` 才能看到状态栏切换；之后每次新会话都会自动检查并自愈路径（例如重装后目录变化）。
   - 如果你原本配置了不含 `kimi-code-hud` 的其他自定义 `status_line.command`，钩子会尊重你的设置，不会覆盖。

不需要执行任何 `install.sh`、修改 shell 配置文件或手动 `npm install`。

### 开关、临时关闭与卸载

- **在 `/plugins` 面板关闭**：选中 `kimi-code-hud` 按 `Space`（或执行 `/plugins disable kimi-code-hud`）。约 1 秒内下一帧渲染时，托管副本检测到自身已禁用，会自动从 `tui.toml` 移除它的 `command` 并以非零码退出，让宿主**立即回退到内置底部行**。重新开启用 `/plugins enable kimi-code-hud`，再重启 `kimi` 或运行 `/reload-tui`。
- **单次会话临时关闭**：启动时设置 `KIMI_HUD_DISABLE=1 kimi`，或使用下方 CLI 的 `--off`。
- **卸载**：执行 `/plugins remove kimi-code-hud`。若 `command` 仍指向已删除路径，Kimi 会自动回退到内置行。

## Kimi 订阅配额说明

- 使用本机 OAuth token（`~/.kimi-code/credentials/`）请求 `managed:kimi-code` 对应的 `GET <baseUrl>/usages`。
- 同时支持国内站（`api.kimi.com`）与国际站（`api.kimi.ai`），根据 `config.toml` 中 provider 配置解析。
- **凭据安全红线**：Bearer token **只会发往** `api.kimi.com` 或 `api.kimi.ai` 的官方 HTTPS 地址。若 `config.toml` 里配置了自定义第三方代理 `base_url`，绝不向其发送 OAuth token，也不发起配额请求。
- 默认 `usageValue: "remaining"` 显示**剩余额度百分比**，进度条也按剩余比例填充（满格代表额度充足）；切换为 `usageValue: "used"` 则复刻 claude-hud 的 `Usage` 语义（按已用比例填充，颜色按已用比例 75% / 90% 从亮蓝→品红→红变化）。
- 缓存超过 60 秒变暗提示；后台刷新使用独立 detached 进程，带跨进程文件锁与失败指数退避，状态栏主路径**绝不同步阻塞网络请求**。

## 配置

配置文件位于 **`~/.kimi-code-hud/config.json`**（可用环境变量 `KIMI_HUD_HOME` 覆盖根目录）。文件不存在时使用默认配置；未知或非法字段自动回落默认值。

### 布局与显示选项

| 键 | 取值（默认值） | 说明 |
|---|---|---|
| `preset`（兼容 `lineLayout`） | `expanded` / `compact` / `minimal`（`expanded`） | 布局预设 |
| `elementOrder` | 元素键数组 | 显示哪些分段及顺序。可选键：`model, project, context, quota, tools, agents, todos, skills, mcp, speed, tokens`；不写则按默认顺序显示全部默认元素。 |
| `usageValue` | `remaining` / `used`（`remaining`） | 显示剩余额度还是已用百分比 |
| `quotaStyle` | `bar` / `percent` / `compact`（`bar`） | 配额条样式 |
| `contextValue` | `percent` / `tokens` / `both`（`percent`） | 上下文数值文本 |
| `contextBarWidth` / `quotaBarWidth` | 整数（10 / 8） | 进度条宽度 |
| `contextWarningThreshold` / `contextCriticalThreshold` | 整数（70 / 85） | 上下文黄/红阈值（百分比） |
| `usageWarningThreshold` / `usageCriticalThreshold` | 整数（75 / 90） | 配额已用比例品红/红阈值 |
| `showResetCountdown` | 布尔（`true`） | 是否显示配额重置倒计时 |
| `maxWidth` | 整数（`0`） | 状态栏宽度硬上限；`0` 表示跟随终端宽度 |
| `language` | `en` / `zh` / `auto`（`en`） | 标签语言（如 `Context` / `上下文`、`All todos complete` / `全部完成`） |
| `showPermissionBadge` | 布尔（`false`） | 模型旁追加 `[yolo]` / `[manual]` / `[auto]` / `[plan]` 徽标 |
| `showProject` | 布尔（`true`） | 是否显示项目目录名 |
| `pathLevels` | `1`..`10` 或 `"full"`（`1`） | 项目路径保留末尾几级目录 |
| `gitShowLineDiff` | 布尔（`true`） | git 徽标内是否显示 `[+A -D]` 行变更 |
| `toolsMaxVisible` / `toolsMaxRunning` | 整数 | 已完成工具种类上限 / 同时显示的运行中工具数 |
| `agentsMaxVisible` | 整数（3） | 子代理显示数量（运行中优先，外加 60 秒内刚完成的） |
| `showSkills` / `showMcp` / `showSpeed` / `showTokens` | 布尔（`expanded` 下 `showSkills` 为真） | 额外显示技能、MCP、生成速度 `t/s`、Token 与缓存命中率分段 |
| `colors` | 对象 | 可覆盖 `model`、`project`、`git`、`gitBranch`、`context`、`usage`、`usageWarning`、`warning`、`critical`、`label`、`barFilled`、`barEmpty`。颜色值支持命名色（`cyan`/`green`/`yellow`/`red`/`magenta`/`dim`/`brightBlue`/`brightMagenta`）、`#rrggbb` 或 0–255 色号。 |
| `noColor` | 布尔（`false`） | 关闭颜色（同时遵循 `NO_COLOR`） |
| `disabled` | 布尔（`false`） | 总开关 |

### 终端 CLI 与斜杠命令管理

无需安装脚本，直接用 Node 调用 `hud.mjs` 即可：

```bash
NODE_HUD="$HOME/.kimi-code/plugins/managed/kimi-code-hud/hud.mjs"
node "$NODE_HUD" --preview                 # 预览 expanded / compact / minimal 三档效果
node "$NODE_HUD" --doctor                  # 环境自检、tui.toml 检查、权限笼审计与耗时测试
node "$NODE_HUD" --preset compact          # 写入布局预设到 config.json
node "$NODE_HUD" --set usageValue=used quotaStyle=compact
node "$NODE_HUD" --set elementOrder=model,project,context,quota,tools
node "$NODE_HUD" --off                     # 关闭并移除 tui.toml 中的状态栏命令
node "$NODE_HUD" --on                      # 重新开启并写回 tui.toml
node "$NODE_HUD" --refresh-quota           # 立即同步刷新一次配额缓存
```

安装插件后也可以在 Kimi Code 里用斜杠命令（执行 `/new` 或 `/reload` 后生效）：

- `/kimi-code-hud:doctor`
- `/kimi-code-hud:config 我想改成紧凑模式并显示已用百分比`

### 环境变量

| 变量 | 作用 |
|---|---|
| `KIMI_CODE_HOME` | Kimi Code 数据根目录（默认 `~/.kimi-code`） |
| `KIMI_HUD_HOME` | HUD 配置、缓存与游标状态目录（默认 `~/.kimi-code-hud`） |
| `KIMI_HUD_DISABLE=1` | 本次进程/会话不渲染 HUD |
| `NO_COLOR` / `KIMI_HUD_NO_COLOR` | 关闭颜色 |
| `KIMI_HUD_FORCE_ASCII=1` / `KIMI_HUD_FORCE_UNICODE=1` | 强制 ASCII（`#`/`-` 进度条、`|` 分隔）或 Unicode 字符 |
| `KIMI_HUD_TIMEOUT_MS` | 笼内时间预算（毫秒，限制在 60–290，默认 `210`） |
| `KIMI_HUD_DEBUG=1` | 外层异常时向 stderr 打印错误堆栈 |

## 安全模型

渲染逻辑从不直接在外层进程执行。每一帧 `hud.mjs` 都启动一个受权限约束的子进程：

```text
node --permission \
  --allow-fs-read=<fence.mjs> --allow-fs-read=<src/> \
  --allow-fs-read=<sessionDir>/agents --allow-fs-read=<config.json> --allow-fs-read=<dataDir> \
  --allow-fs-write=<dataDir> \
  --disallow-code-generation-from-strings --import=fence.mjs src/main.ts
```

- **Node 权限模型拦截**：无法启动任何外部程序（包括 `git`、`sh`），无法联网，无法读取 OAuth 凭据文件、含 `api_key` 的 `config.toml` 或其他项目文件，也无法写入 `<dataDir>` 之外的任何位置（包括 `tui.toml`）。
- **`fence.mjs` 导入围栏**：只允许导入 `node:fs`、`node:path`、`node:url`、`node:crypto` 以及 `src/` 目录内的模块；删除了 `fetch`、`WebSocket`、`EventSource`、`navigator`；`process.getBuiltinModule` 仅放行上述白名单；封印 `process` 上的危险方法。
- **能力侧隔离（`collector.mjs` + `runtime/`）**：在外层以超时与 5 秒磁盘缓存执行 `git`（`GIT_OPTIONAL_LOCKS=0`）；读取 `config.toml` 并返回**不含密钥**的模型/provider 摘要（绝不返回 `api_key`）；只读取本地配额缓存，联网刷新放到独立的后台分离进程。只有这些脱敏数据和探针结果通过 fd 0/1 的 JSON 行协议传给笼内。
- **终端输出安全**：所有来自模型或工具参数的文本在笼内先剥离转义序列与控制/bidi 字符；外层输出前再经 `terminalFilter` 过滤，只放行 SGR 颜色序列并确保只输出一行。

## 开发与测试

```bash
npm test                  # node --test tests/*.test.mjs（19 个测试：解析、wire 增量游标、渲染、权限笼越权拦截、端到端耗时）
node hud.mjs --preview    # 预览三档预设
node hud.mjs --doctor     # 自检安装并测试权限笼
```

架构边界详见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

## 许可证

MIT
