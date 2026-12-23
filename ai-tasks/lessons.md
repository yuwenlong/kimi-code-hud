# kimi-code-hud 经验教训

1. **宿主状态栏协议**：Kimi Code（实测 2.10.2）的 `status_line.command` 只取 stdout 第一行，超时 300ms、1 秒重跑节流；stdin 为 10 字段 JSON（`model, cwd, gitBranch, permissionMode, planMode, contextUsage, contextTokens, maxContextTokens, sessionId, version`）。切勿依赖输出多行或用控制字符伪造换行。
2. **懒会话与 tui.toml 加载时机**：kimi 启动时 `No session yet`，首次发消息或 `/new` 才创建会话触发 `SessionStart`；`tui.toml` 由 TUI 在进程启动时读取，hook 写入后需重启 kimi 或 `/reload-tui` 才生效，而正常 `/exit` 不会回写覆盖 hook 写入的 `command`。
3. **PTY 自动化测试 TUI 的两个坑**：
   - 必须用 `@xterm/headless` 解析屏幕快照；简易自写 ANSI 解析器不支持 DECSTBM 滚动区等命令会导致快照严重失真误判。
   - 给 TUI 输入长 slash 命令必须用 bracketed paste（`\x1b[200~...\x1b[201~`）一次性粘贴；逐字符快输遇到路径 `/` 触发补全浮层时会吞掉前缀字符。
   - `/plugins install` 第三方确认框默认选项是 `Exit`，须先 `↓` 选到 `Trust and install` 再回车。
4. **wire 事件归属**：主工具行计数、运行中工具与 `TodoList` 必须只处理 `agentName === 'main'` 的事件；子代理目录的 `tool.call` 会污染主工具计数并覆盖主会话 Todo 列表（子代理活动应在 agents 段展示）。增量游标只推进到最后一个 `\n` 字节位置以正确处理半行 UTF-8。
5. **配额视觉一致性**：`usageValue: 'remaining'` 时进度条也应填充剩余比例（满格=额度满），避免“空条却写 100%”的视觉矛盾；颜色仍按已用比例严重度着色。
6. **工具调用时序纪律**：修改文件的 Edit 与依赖该文件新内容的 Bash 验证绝不能放在同一工具批次并行执行，否则 Bash 会读到旧文件或半更新文件。对测试文件追加新用例时用精确 Edit 保留原有尾部闭合，避免重复 `finally` 残片。
7. **凭据安全**：`config.toml` 和 OAuth 凭据文件永远不要授权给笼内逻辑读取；由 collector 在外层解析并只传脱敏模型/provider 字段，且配额 Bearer token 只发往 `api.kimi.com` / `api.kimi.ai` 官方域名。
8. **Node 版本差异与 CI 冒烟**：`--permission-audit` 在 Node 24 才提供，Node 22 会报 `bad option`（exit 9）；诊断/测试使用 `node --permission` 作为跨版本基线，审计模式按 Node 主版本 >=24 条件启用。CI Smoke 步骤应带 `KIMI_HUD_DEBUG=1` 或直接输出失败原因，避免静默 exit 1 盲猜。
10. **功能对齐度与 1:1 复刻要求（两次批评：“缺内存” → “要 1:1 完整复刻，还有输出速率”）**：移植 claude-hud 时手抄标签/自创默认值必漏项且格式走样（如原版中文 `输出: X tok/s`、`usageCompact` 无 bar、默认 `usageValue` 为 percent、`formatBytes` ≥10 取整）。正确做法是**直接内嵌原版纯渲染源码**（渲染文件零改动，只改个别宿主专属标签），写 `adapter.ts` 把 kimi 数据转成原版 `RenderContext`，多行用原版 `renderLines` 原样输出；宿主 statusline 单行物理限制另用原版零件级函数拼装单行，不为单行篡改组件文案。默认配置应对齐用户本机真实 `~/.claude/plugins/claude-hud/config.json` 的开启项（内存、速度、工具、子代理、todo、cost、compact usage 等）。成本价格必须取自官方价格页 HTML 内嵌表格，未知模型不显示费用。
9. **发布方式**：Kimi `/plugins install <github-url>` 会优先通过 `releases/latest` 解析最新 release tag 并从 codeload 下载该 tag 的源码 zip（无 release 才回退 HEAD）。正式发布用 tag + `gh release create` 即可，无需自定义打包资产；升级后可用 `/plugins install <url>` 覆盖更新。每次升版必须同时修改 `package.json` 与 `kimi.plugin.json` 的 `version`（插件管理器读取后者，漏改会导致发新版后版本号不变）。
10. **配额接口月窗口字段口径**：实测 `/usages` 顶层 `usage`（`limit/used/remaining/resetTime`）是周窗口汇总（`resetTime` 与 `usages.limit_7d.reset_time` 一致），`limits[]` 当前仅含 300 分钟（5h）窗口；月度总用量在 `usages.limit_month_total`（兜底 `limit_month_code`）。适配窗口时严禁拿顶层 `usage` 兜底月总量，也不要在 `adapter.ts` 用 `windows[0]` 跨窗口补位（会把月/周窗口误填成 5h 并复制成两条）。另外本机处于多行 PTY 包装器内时环境变量带 `KIMI_HUD_PTY_CHILD=1`，直接测 `hud.mjs` 会走快照回传分支只输出 `kimi-code-hud multi-line active`，测标准单行路径需先 `env -u KIMI_HUD_PTY_CHILD`。
