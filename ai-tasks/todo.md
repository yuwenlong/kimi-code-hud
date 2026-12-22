# kimi-code-hud 任务计划

## 目标

参考当前目录四个项目（以 agy-hud 的权限笼架构与渲染能力为主），实现面向 Kimi Code CLI 的实时状态栏 HUD 插件，通过 `/plugins install` 安装（无需安装脚本），跟踪 `git@github.com:yuwenlong/kimi-code-hud.git` 的 `main` 分支，并在本机真实 `kimi` 中测试通过。

## 关键宿主约束（已从本机 kimi 2.10.2 二进制确认）

- `tui.toml` 的 `[status_line].command`：宿主以 `sh -c` 启动，stdin 传入 10 字段 JSON（`model, cwd, gitBranch, permissionMode, planMode, contextUsage, contextTokens, maxContextTokens, sessionId, version`）。
- 宿主只取 stdout **第一行**接管 footer line 1；line 2 由宿主绘制。
- 宿主截止时间为 **300ms**，每 1s 刷新一次；非零退出或空输出时宿主保留上一帧或回退内置行。
- 配额接口：`GET <baseUrl>/usages`（Bearer access_token，来自 `~/.kimi-code/credentials/kimi-code.json`），返回 `usages.limit_5h` / `limit_7d`（`used_ratio`, `reset_time`）与 `limits[].detail`。
- 会话日志：`$KIMI_CODE_HOME/sessions/<wd>/<sessionDir>/agents/<agentId>/wire.jsonl`（main 为 `agents/main/wire.jsonl`）。

## 架构

- 能力拥有者：`hud.mjs`（状态栏入口 + `--doctor` / `--preview` / `--set` / `--preset` CLI）、`collector.mjs`（路径授权、git 探针带缓存、`config.toml` 脱敏摘要、配额缓存读取与 SWR 后台刷新调度）。
- 权限笼：`node --permission --allow-fs-read=<精确授权> --allow-fs-write=<dataDir> --import=fence.mjs src/main.ts`，`fence.mjs` 限制模块导入白名单并移除网络与危险进程 API。
- 笼内纯逻辑：`src/*.ts`（config、wire 增量解析、git porcelain v2 解析、quota 模型、单行宽度自适应渲染），零第三方依赖，无需构建。
- 插件集成：`kimi.plugin.json` 声明 `SessionStart` hook（自动配置并自愈 `tui.toml`）与 `commands/`。

## 检查项

- [x] 骨架与 TOML/路径工具
- [x] collector、配额 SWR 刷新、SessionStart hook
- [x] fence、hud.mjs、IPC 协议
- [x] src 渲染与 wire/git/quota 解析
- [x] 单元测试、权限笼测试、端到端时延测试全部通过（19/19）
- [x] 本机真实 kimi TUI 测试（本地路径安装已验证真实状态栏与动态工具/子代理/Todo 更新；GitHub URL 安装见下方收尾）
- [x] 文档（README / README_zh / ARCHITECTURE）与中文提交推送 main

## 评审记录

- 权限笼测试验证：越权读 `/etc/passwd` 与项目外 `package.json` 报 `ERR_ACCESS_DENIED`、越权写 `/tmp` 被拒、`fetch`/`WebSocket` 不存在、`node:child_process` 与 `node:net` 导入被 fence 拦截、`process.getBuiltinModule` 非白名单拦截；`--permission-audit` 渲染审计无越界文件操作。
- 性能：模拟宿主调用 managed 副本 `hud.mjs` 端到端（含外层与内层两层 Node 启动）约 157ms，低于宿主 300ms 截止线；稳态测试 5 帧全部 <280ms。
- 真机 TUI 实测（本地路径 `/plugins install`）：
  - `tui.toml` 写入 managed 副本 `hud.mjs` 路径，正常 `/exit` 后保留；
  - 重启 kimi 后底部行 1 显示 `[K3.2 Flash ◑ high] │ kimi-code-hud git:(main) │ Context ... │ 5h ████████ 100% (...) │ 7d ████████ 100% (...)`；
  - 动态活动中正确显示 `◐ Bash: ...` 命令摘要、`✓` 完成计数、`◐ explore [◑ high]: ... (<1s)` 子代理计时、`▸ ... (0/3)` Todo 进度及完成后的 `✓ explore ... (3s)` 与 `(1/3)` 更新；
  - 配额剩余条满格表示 100% 剩余，视觉直观。
- GitHub URL 正式安装实测：在本机 kimi TUI 执行 `/plugins install https://github.com/yuwenlong/kimi-code-hud` 成功，自动从 `local-path` 迁移为 `source: "github"`、`originalSource: https://github.com/yuwenlong/kimi-code-hud`，重启后底部状态栏正常渲染。
- CI 排错与修复：`--permission-audit` 为 Node 24 新增参数，Node 22 报 `bad option`；已改为 Node >=24 才跑权限审计，Node 22 使用 `--permission` 验证渲染与耗时；同时修复无 `config.toml` 环境下 `kimi-code/*` 模型预览配额被隐藏的问题。

---

## v0.2.0：claude-hud 1:1 完整复刻（内存、输出速率等全量元素）

- 直接内嵌原版 claude-hud 0.22.0 纯渲染源码（`src/render/`、`src/i18n/`、`src/utils/`、`git.ts`、`stdin.ts`、`usage-pace.ts` 等），渲染逻辑原样运行。
- `adapter.ts` 把 kimi 的 10 字段 stdin、wire.jsonl 聚合、`/usages` 配额、`/proc/meminfo` 内存、`state.json` 标题与 AGENTS.md/rules/hooks 计数映射成原版 `RenderContext`。
- `--preview` / `--watch` 提供 100% 原版多行输出；嵌入 kimi status_line 用原版零件级函数按宽度装配单行（保留每个零件原版原文与颜色）。
- 默认开启圣上本机 claude-hud 的全量开关（内存、输出速率 `输出: X tok/s`、紧凑配额、工具/Skills/MCP/子代理/待办、会话标题/时长、词元汇总、费用估算、压缩计数、环境计数、ahead/behind）。
- 成本估算使用官方价格页刊例价（K3.2 Flash $0.30/$1.20 等），未收录型号失败关闭不显示费用。
- 本机真机验证：RAM 条、`输出: 246.5 tok/s`、5h/7d 配额、工具计数、`✓ 全部完成 (2/2)` 在 kimi 2.10.2 底部实时更新。
