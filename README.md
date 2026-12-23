# kimi-code-hud

[![Test](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> Real-time statusline HUD and live multi-line panel for **Kimi Code CLI** — subscription quotas, memory usage, output speed, tools, subagents, todos, session metrics and environment counts, rendered inside a strict **Node.js permission cage**.

English | [简体中文](./README_zh.md)

## Multi-line panel and embedded status line

Rendering is organized into modular multi-line and single-line components (`src/render/`, `src/i18n/`, `src/git.ts`, `src/stdin.ts`, etc.):

- **Multi-line layout**: `lineLayout: 'expanded' | 'compact'`, `elementOrder`, `mergeGroups`, `wrapToWidth`, original ANSI colors/thresholds, and localized strings (`out: 45.3 tok/s`, `Approx RAM`, `✓ All todos complete (5/5)`, or the original `zh-Hans` equivalents).
- **Kimi Code's native status slot is physically single-line**: in Kimi Code 2.10.2, `status_line.command` stdout is cut at the first `\n` (`stdout.split('\n')[0]`) and rendered as footer line 1 only (line 2 is drawn by the host as `context: ...`). So for the embedded status line, the plugin calls **the exact same original component functions** (`modelBadge`, `projectParts`, `contextLine`, `usageParts`, `memoryLine`, `speedPart`, `activityLine`, `costPart`, etc.) and packs their untouched original strings into one line by priority and width.
- **Full multi-line view**: run `node hud.mjs --preview` (prints both the original multi-line view and the embedded single line) or `node hud.mjs --watch` (live multi-line panel refreshing every second).

## Default enabled elements

The default preset enables a rich set of components (`lineLayout: "expanded"`, `language: "zh-Hans"`):

- Header cluster: `[Model ◑ effort]`, project dir, `git:(branch* ↑n ↓n)`, session title, `⏱ duration`, `Cost $...`, output speed `out: X.X tok/s`.
- Bars: original context bar and usage windows (5h / monthly total from Kimi's `/usages`), supporting original `usageCompact`, `usageValue: percent|remaining`, and all original `timeFormat` modes.
- **System RAM**: original `Approx RAM` / `内存` bar + `used / total (percent)` (Linux `MemAvailable` from `/proc/meminfo`, `os` fallback elsewhere).
- Environment counts: `N AGENTS.md`, `N rules`, `N MCPs`, `N hooks`, and failing MCP warnings.
- Activity: original tools line, `Skills`, `MCPs`, per-agent original lines, and todo line.
- Stats: original session token summary (with cache breakdown) and compaction count.

Example embedded in Kimi's bottom status line (220 columns):

```text
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main*) │ 输出: 246.5 tok/s │ 上下文 █░░░░░░░░░ 2% │ 5h: 9% (2h 39m) │ Total: 2% (28d 5h) │ 内存 █░░░░░░░░░ 3.0 GB / 22 GB (13%) │ ✓ TodoList ×3 | ✓ Bash ×1 │ ✓ 全部完成 (2/2)
```

## Multi-line HUD mode (default)

Kimi Code's native `status_line` only supports a single custom line. To show a real multi-line HUD below the input box (model & git, context & quotas, RAM, tools, subagents, todos, environment counts), this plugin ships a **multi-line PTY wrapper**:

- **No install scripts or native builds**: `node-pty` prebuilt binaries and `@xterm/headless` are bundled with the plugin.
- **Typing `kimi` enters multi-line mode**: the `SessionStart` hook idempotently installs a marked `kimi` shell wrapper function into `~/.bashrc` / `~/.zshrc` (or PowerShell profile). Open a new terminal or source your rc, then run `kimi`.
- **Windows PowerShell note**: if execution policy is `Restricted`, `.ps1` profiles are blocked by Windows; run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once for your user account so the wrapper function can load.
- **Non-interactive passthrough**: piped commands, `kimi -p`, `kimi doctor`, etc. are passed straight through to real `kimi`.
- **Bypass**: `KIMI_HUD_BYPASS=1 kimi` or `command kimi`.
- Manage wrapper: `node <pluginRoot>/bin/launch.mjs shell-install` / `shell-uninstall`.
- The native single-line `status_line` HUD still works when running real `kimi` directly without the wrapper.

## Requirements & Install

- **Node.js `>= 22.18.0`** on `PATH` (native type-stripping and `node --permission`; zero npm runtime dependencies, no build step).
- **Kimi Code CLI** (tested on `2.10.2`); run `/login` for subscription quotas.

Inside Kimi Code TUI:

```text
/plugins install https://github.com/yuwenlong/kimi-code-hud
```

1. In the trust prompt press **`↓`** to select **Trust and install**, then **Enter**.
2. **Restart `kimi`** (or run `/reload-tui`) after install.
   - The `SessionStart` hook writes and self-heals `[status_line].command` in `~/.kimi-code/tui.toml`. Kimi reads `tui.toml` at startup, so first-time install needs one restart or `/reload-tui`.
   - An unrelated custom `status_line.command` you already own is never overwritten.

No `install.sh`, shell rc edits, or `npm install` are required.

### Toggle / uninstall

- Disable in `/plugins` with `Space` (or `/plugins disable kimi-code-hud`): within ~1s the managed copy removes its `command` from `tui.toml` and falls back to the built-in footer. Re-enable then restart `kimi` or run `/reload-tui`.
- Temporary off: `KIMI_HUD_DISABLE=1 kimi`, or `node <pluginRoot>/hud.mjs --off` (`--on` to restore).
- Uninstall: `/plugins remove kimi-code-hud`.

## Preview, live multi-line panel and CLI

```bash
NODE_HUD="$HOME/.kimi-code/plugins/managed/kimi-code-hud/hud.mjs"

node "$NODE_HUD" --preview                 # multi-line panel preview + embedded status line
node "$NODE_HUD" --preview --compact       # original compact layout
node "$NODE_HUD" --watch                   # live multi-line panel, 1s refresh (Ctrl+C to exit)
node "$NODE_HUD" --doctor                  # diagnostics + permission cage timing/audit
node "$NODE_HUD" --set lineLayout=compact
node "$NODE_HUD" --set language=en
node "$NODE_HUD" --set display.usageValue=remaining display.usageCompact=false
node "$NODE_HUD" --set display.showCost=false display.showMemoryUsage=false
```

Plugin slash commands (after `/new` or `/reload`): `/kimi-code-hud:doctor`, `/kimi-code-hud:config <request>`.

## Configuration

File: `~/.kimi-code-hud/config.json` (override root via `KIMI_HUD_HOME`). The schema uses a **layered object structure** (`display.*`, `gitStatus.*`, `colors.*`, `language`, `lineLayout`, `elementOrder`, `mergeGroups`).

Selected options (defaults from the full preset):

| Key | Default | Notes |
|---|---|---|
| `lineLayout` | `expanded` | Original layouts: `expanded` / `compact` |
| `language` | `zh-Hans` | `en`, `zh-Hans`, `zh-Hant`, `zh`, `zh-TW`, `pt-BR` |
| `elementOrder` | original order | Original `ELEMENTS` keys (`project`, `context`, `usage`, `memory`, `environment`, `tools`, `skills`, `mcp`, `agents`, `todos`, `sessionTime`, `sessionTokens`, `cost`, `compactions`, etc.) |
| `gitStatus.showDirty` / `showAheadBehind` / `showFileStats` | `true` / `true` / `false` | Original git badge flags |
| `display.showMemoryUsage` | `true` | RAM bar + bytes |
| `display.showSpeed` | `true` | Output speed (`out: X.X tok/s`) |
| `display.showTools` / `showSkills` / `showMcp` / `showAgents` / `showTodos` | `true` | Original activity segments |
| `display.usageValue` | `percent` | `percent` (used, default) or `remaining` |
| `display.usageCompact` | `true` | Original compact usage format; `false` gives the original bar + `Usage` label |
| `display.showCost` | `true` | Local cost estimate using official API list prices |
| `display.showSessionTokens` / `showCompactions` / `showCacheHitRate` / `showConfigCounts` | `true` | Stats and environment counts |
| `display.customLine` / `customLinePosition` | `""` / `last` | Custom static text segment |
| `colors` | original palette | Original color keys (`model`, `project`, `git`, `context`, `usage`, `barFilled`, `barEmpty`, ...) with named colors, `#rrggbb` or 0–255 |

Environment variables: `KIMI_CODE_HOME`, `KIMI_HUD_HOME`, `KIMI_HUD_DISABLE=1`, `KIMI_HUD_TIMEOUT_MS`, `KIMI_HUD_DEBUG=1`.

### Quota & cost notes

- Quotas come from official `GET /usages` (`used_ratio` and reset times): 5h from `usages.limit_5h` and monthly total from `usages.limit_month_total` (fallback `usages.limit_month_code`); the 7d weekly window is no longer displayed. Bearer tokens are only ever sent to `api.kimi.com` or `api.kimi.ai` over HTTPS. Non-managed providers hide Kimi quotas.
- Cost is a **local list-price estimate** from [Moonshot's public API pricing](https://platform.kimi.ai/docs/pricing/chat) (not a subscription charge). Unknown models omit the cost segment rather than guessing.

## Security model

- Rendering runs inside a **persistent `node --permission` worker** (started on demand, self-terminating after 90s idle). Each statusline frame is handled via atomic file-queue IPC (no TCP sockets, no extra permissions), avoiding per-frame Node cold starts — especially critical on Windows where two Node startups exceed 400ms. Typical warm frame end-to-end time is tens of milliseconds, well within Kimi's 300ms deadline.
- Caged logic **cannot** spawn processes, open sockets, read OAuth credentials or `config.toml` (no `api_key` exposure), or write outside `dataDir`.
- `fence.mjs` restricts imports to `node:fs`, `node:path`, `node:url`, `node:crypto`, and files inside `src/`, and removes `fetch`, `WebSocket` and other globals.
- Only SGR color escapes pass the owner's `terminalFilter`, and only a single line reaches the host.

## Development

```bash
npm test
```

See [ARCHITECTURE.md](./ARCHITECTURE.md). ## Acknowledgments

License: [MIT](./LICENSE). Third-party license notices are listed in [NOTICE](./NOTICE).
