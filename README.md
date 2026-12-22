# kimi-code-hud

[![Test](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/yuwenlong/kimi-code-hud/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> Real-time statusline HUD plugin for **Kimi Code CLI (`kimi`)**, with claude-hud-style visuals, Kimi subscription quota tracking, and strict Node.js permission caging.

English | [简体中文](./README_zh.md)

Community link · [LINUX DO](https://linux.do/)

`kimi-code-hud` brings the classic [claude-hud](https://github.com/jarrodwatts/claude-hud) look and feel (`[Model ◑ effort]`, context bar, `◐ Edit: auth.ts | ✓ Read ×3` tools, `◐ explore: ... (2s)` agents, `▸ todo (2/5)` progress, and remaining provider quotas) to Kimi Code's native `status_line` plugin mechanism. Its logic runs inside `node --permission` behind an import fence (`fence.mjs`), inspired by `agy-hud` and `claude-hud`.

Kimi Code's `status_line.command` takes **the first line** of stdout and owns footer line 1 (line 2 is drawn by the host). The HUD therefore composes claude-hud's segments into one rich line and adapts density automatically to your terminal width.

## What It Looks Like

Idle (captured from Kimi Code 2.10.2 with 200-column width):

```text
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main) │ Context ░░░░░░░░░░ 0% │ 5h ████████ 100% (2h58m) │ 7d ████████ 100% (5d9h)
```

Active (running Bash with command preview, completed tool counts, subagent with effort badge and timer, todo progress):

```text
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main) │ Context █░░░░ 2% │ 5h ███████ 100% │ ◐ Bash: sleep 6 && echo step… | ✓ TodoList ×1 │ ▸ 执行任务一 (0/3)
[K3.2 Flash ◑ high] │ kimi-code-hud git:(main) │ Context █░░░░ 2% │ 5h ███████ 100% │ ◐ Agent | ✓ Bash ×1 │ ◐ explore [◑ high]: List files (<1s)
```

### Presets (`preset`)

- **`expanded`** *(default)*: claude-hud `expanded` styling — `[Model ◑ effort]`, project + `git:(branch*) ↑↓ [+A -D]`, `Context` bar, remaining 5h/7d bars with reset countdowns, tool activity, running/recent agents, and todo progress.
- **`compact`**: claude-hud `compact` session-line style — the `[Model]` + context bar cluster joined with ` | `-style compact quota labels (`5h: ...`), fewer tool slots.
- **`minimal`**: short form (`Context` without bar, compact `5h:76%` quota labels) for narrow terminals.

When the line exceeds the available columns, the HUD first tightens bars and hides countdowns and long descriptions (keeping **both 5h and 7d windows**), then drops lower-priority activity groups, and finally truncates cleanly without breaking ANSI colors.

## Requirements

- **Node.js `>= 22.18.0`** on `PATH` (native TypeScript type-stripping and `node --permission`; zero npm runtime dependencies, no build step).
- **Kimi Code CLI** (tested on `2.10.2`).
- A Kimi Code login (`/login`) for Kimi subscription quota. Quotas are hidden automatically when the active model belongs to a non-managed provider.

## Install

Inside the Kimi Code TUI, run:

```text
/plugins install https://github.com/yuwenlong/kimi-code-hud
```

1. In the third-party trust prompt, press **`↓`** to select **Trust and install**, then press **Enter**.
2. After installation finishes, **restart `kimi`** (or run `/reload-tui` and then `/new`).
   - A `SessionStart` hook writes `[status_line].command` in `~/.kimi-code/tui.toml` pointing to the plugin's managed copy (`hooks/sync-status-line.mjs`).
   - Kimi Code reads `tui.toml` at TUI startup, so the very first install needs a restart or `/reload-tui` before the custom line appears.
   - On later sessions the hook self-heals the entry (for example after a plugin reinstall moves its directory). If you already configured your own `status_line.command` that does not reference `kimi-code-hud`, the hook leaves it alone.

No `install.sh`, shell profile edits, or manual `npm install` are needed.

### Toggle, disable and uninstall

- **Disable from `/plugins`**: select `kimi-code-hud` in `/plugins` and press `Space` (or run `/plugins disable kimi-code-hud`). On its next frame (about 1s), the managed copy notices it is disabled, removes its `command` from `tui.toml`, and exits non-zero so Kimi falls back to its built-in footer immediately. Re-enable with `/plugins enable kimi-code-hud` and restart `kimi` or run `/reload-tui`.
- **Disable for one session**: start Kimi with `KIMI_HUD_DISABLE=1 kimi` or `kimi-code-hud --off` via the CLI below.
- **Uninstall**: run `/plugins remove kimi-code-hud`. If `command` still points to the removed path, Kimi automatically falls back to the built-in line.

## Kimi Subscription Quota

- Fetches `GET <baseUrl>/usages` for `managed:kimi-code` using your OAuth token from `~/.kimi-code/credentials/`.
- Supports both CN (`https://api.kimi.com/coding/v1`) and Global (`https://api.kimi.ai/coding/v1`) endpoints, resolved from `config.toml`.
- **Security boundary**: the bearer token is only ever sent to `api.kimi.com` or `api.kimi.ai` over HTTPS. Custom or untrusted `base_url` hosts never receive your OAuth token and never trigger a quota request.
- Default `usageValue: "remaining"` shows **remaining** percentage and fills the bar with the remaining ratio (full bar = full quota). Set `usageValue: "used"` for claude-hud's `Usage` semantics (bar fills with used ratio, colors shift brightBlue → brightMagenta → red at 75% / 90%).
- Stale caches (>60s) dim; refresh runs in a detached background process with a cross-process lock and exponential backoff on network errors.

## Configuration

Settings live in **`~/.kimi-code-hud/config.json`** (override root with `KIMI_HUD_HOME`). The file is optional; missing or invalid keys fall back to defaults.

### Layout & display options

| Key | Values (default) | Description |
|---|---|---|
| `preset` (`lineLayout`) | `expanded` / `compact` / `minimal` (`expanded`) | Layout preset |
| `elementOrder` | array of element keys | Elements to render and their order. Keys: `model, project, context, quota, tools, agents, todos, skills, mcp, speed, tokens`. When omitted, all default elements render. |
| `usageValue` | `remaining` / `used` (`remaining`) | Show remaining quota or used percentage |
| `quotaStyle` | `bar` / `percent` / `compact` (`bar`) | Quota rendering style |
| `usageValue` thresholds | `usageWarningThreshold` (75), `usageCriticalThreshold` (90) | Used-percentage color thresholds |
| `contextValue` | `percent` / `tokens` / `both` (`percent`) | Context value text |
| `contextBarWidth` / `quotaBarWidth` | int (10 / 8) | Progress bar widths |
| `contextWarningThreshold` / `contextCriticalThreshold` | int (70 / 85) | Context color thresholds (percent) |
| `showResetCountdown` | bool (`true`) | Show `(2h58m)` next to quota |
| `maxWidth` | int (`0`) | Hard line width cap; `0` uses terminal width |
| `language` | `en` / `zh` / `auto` (`en`) | Labels such as `Context` / `上下文` |
| `showPermissionBadge` | bool (`false`) | Append `[yolo]` / `[manual]` / `[auto]` / `[plan]` |
| `showProject` | bool (`true`) | Show project directory name |
| `pathLevels` | `1`..`10` or `"full"` (`1`) | Trailing path segments |
| `gitShowLineDiff` | bool (`true`) | Show `[+A -D]` in git badge |
| `toolsMaxVisible` / `toolsMaxRunning` | int | Completed tool kinds / running tools shown |
| `agentsMaxVisible` | int (3) | Max agents shown (running first, then recent completions within 60s) |
| `showSkills` / `showMcp` / `showSpeed` / `showTokens` | bool (`expanded` shows `skills`) | Extra activity segments |
| `colors` | object | `model`, `project`, `git`, `gitBranch`, `context`, `usage`, `usageWarning`, `warning`, `critical`, `label`, `barFilled`, `barEmpty`. Values: `cyan`, `green`, `yellow`, `red`, `magenta`, `dim`, `brightBlue`, `brightMagenta`, `#rrggbb` hex, or 0–255 number. |
| `noColor` | bool (`false`) | Disable ANSI colors (also honors `NO_COLOR`) |
| `disabled` | bool (`false`) | Master switch |

### Managing from terminal or slash commands

Without installing any scripts, call `hud.mjs` directly with Node:

```bash
NODE_HUD="$HOME/.kimi-code/plugins/managed/kimi-code-hud/hud.mjs"
node "$NODE_HUD" --preview                 # render sample expanded / compact / minimal lines
node "$NODE_HUD" --doctor                  # environment, tui.toml, quota endpoint, cage audit & timing
node "$NODE_HUD" --preset compact          # write preset to config.json
node "$NODE_HUD" --set usageValue=used quotaStyle=compact
node "$NODE_HUD" --set elementOrder=model,project,context,quota,tools
node "$NODE_HUD" --off                     # disable and strip command from tui.toml
node "$NODE_HUD" --on                      # re-enable and restore tui.toml command
node "$NODE_HUD" --refresh-quota           # force synchronous quota refresh
```

Or use the plugin slash commands inside Kimi Code (after `/new` or `/reload`):

- `/kimi-code-hud:doctor`
- `/kimi-code-hud:config <what you want to change>`

### Environment variables

| Variable | Effect |
|---|---|
| `KIMI_CODE_HOME` | Kimi Code data root (default `~/.kimi-code`) |
| `KIMI_HUD_HOME` | HUD config, cache and session-cursor root (default `~/.kimi-code-hud`) |
| `KIMI_HUD_DISABLE=1` | Skip rendering for this process/session |
| `NO_COLOR` / `KIMI_HUD_NO_COLOR` | Disable colors |
| `KIMI_HUD_FORCE_ASCII=1` / `KIMI_HUD_FORCE_UNICODE=1` | Force ASCII (`#`/`-` bars, `|` separators) or Unicode |
| `KIMI_HUD_TIMEOUT_MS` | Cage wall budget in ms, clamped 60–290 (default `210`) |
| `KIMI_HUD_DEBUG=1` | Print owner-side error stacks to stderr on failure |

## Security Model

Rendering logic never runs in the owner process. Each frame `hud.mjs` spawns:

```text
node --permission \
  --allow-fs-read=<fence.mjs> --allow-fs-read=<src/> \
  --allow-fs-read=<sessionDir>/agents --allow-fs-read=<config.json> --allow-fs-read=<dataDir> \
  --allow-fs-write=<dataDir> \
  --disallow-code-generation-from-strings --import=fence.mjs src/main.ts
```

- **Blocked by Node permissions**: spawning programs (`git`, `sh`, etc.), opening sockets, reading OAuth credentials, reading `config.toml` (which may contain `api_key`), reading other project files, and writing anywhere outside `<dataDir>` (including `tui.toml`).
- **Closed by `fence.mjs`**: only `node:fs`, `node:path`, `node:url`, `node:crypto` and files under `src/` can be imported. `fetch`, `WebSocket`, `EventSource`, `navigator` are deleted; `process.getBuiltinModule` is wrapped with the same allow list; dangerous `process` methods are sealed.
- **Capability side (`collector.mjs` + `runtime/`)**: performs `git` with timeouts and a 5-second disk cache (`GIT_OPTIONAL_LOCKS=0`), reads `config.toml` and returns a **secret-free** model/provider summary (never `api_key`), and reads the local quota cache (fetching over the network only in a separate detached refresher). Only this redacted data and probe answers enter the cage over JSON lines on fd 0/1.
- **Output safety**: all model/tool text is stripped of escapes and bidi controls inside logic; the owner runs `terminalFilter` allowing only SGR color sequences before writing a single line.

## Development

```bash
npm test                  # node --test tests/*.test.mjs (19 tests: parsing, wire cursors, render, cage security, E2E)
node hud.mjs --preview    # preview the three presets
node hud.mjs --doctor     # diagnose install & test permission cage
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the LOGIC / CAPABILITY boundary.

## License

MIT
