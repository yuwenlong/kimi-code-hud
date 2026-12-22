# Architecture

Inspired by `agy-hud` and `claude-hud`: **logic owns formatting; capabilities live outside the cage.**

```
               USER (Kimi Code TUI refreshes footer line 1 every 1s, 300ms deadline)
 LOGIC    ┌─ src/*.ts inside `node --permission` + fence.mjs ───────────────────────┐
 (caged)  │ parse init JSON, ask probes via fd 1/fd 0, incrementally read wire.jsonl │
          │ in granted session agents/ dir, fold tool/subagent/todo/usage facts,     │
          │ render one claude-hud-style line and fit it to terminal columns.         │
          │ Writes cursors ONLY under dataDir. Cannot read tokens or run programs.   │
══════════╪══════ JSON lines over fd 0 (owner→logic) and fd 1 (logic→owner) ═════════╪══
 CAPABILITY (owner)                                                                  │
          hud.mjs     stdin 10-field snapshot, grants, cage spawn (wallMs 210ms),     │
                      SGR-only terminalFilter, self-cleanup when plugin disabled.    │
          collector.mjs sessionDir lookup (cached), config.toml secret-free summary, │
                      git status/numstat with 5s disk cache & timeouts, quota cache  │
                      read + detached SWR refresh scheduling.                        │
          runtime/quota-refresh.mjs  OAuth read, GET /usages on official Kimi hosts   │
                      only, backoff & atomic cache write.                            │
          fence.mjs   module import allow list (node:fs, node:path, node:url,         │
                      node:crypto, and files under src/), seals network globals.      │
          hooks/sync-status-line.mjs  SessionStart hook writing tui.toml command.     │
          └──────────────────────────────────────────────────────────────────────────┘
```

## Host protocol constraints (Kimi Code 2.10.2)

- `tui.toml` `[status_line].command` is spawned with `sh -c`, receives a 10-field JSON payload on stdin (`model`, `cwd`, `gitBranch`, `permissionMode`, `planMode`, `contextUsage`, `contextTokens`, `maxContextTokens`, `sessionId`, `version`), and runs under a **300ms** timeout with a 1s rerun interval.
- The host keeps **only the first stdout line** (`stdout.split('\n')[0]`). Non-zero exit or empty output preserves the cached line or falls back to the built-in footer.
- Footer line 2 is drawn by the host. Therefore `renderLine` produces a single line, joined with ` │ ` (or ` | ` in ASCII mode), and degrades density progressively to fit the terminal width.

## Why logic lives in `src/*.ts` without a build step

Node.js `>=22.18.0` strips TypeScript types natively. `src/main.ts` runs directly under `--permission` with `--allow-fs-read=<srcDir>` so no temporary stripped directory is needed on every refresh. `fence.mjs` is passed by absolute file URL to `--import` and granted read access explicitly.

## Filesystem grants per frame

- Read: `fence.mjs`, `src/`, the session's `agents/` directory (only when present), `~/.kimi-code-hud/config.json` (only when present), and `~/.kimi-code-hud/data`.
- Write: `~/.kimi-code-hud/data` only (wire incremental offsets and folded counters in `data/sessions/s-<hash>.json`).
- **Never granted to logic**: `~/.kimi-code/credentials/`, `~/.kimi-code/config.toml`, `tui.toml`, `plugins/installed.json`, `runtime/` internals, or arbitrary project paths. The owner parses `config.toml` outside the cage and sends only model/provider metadata (`provider`, `model`, `displayName`, `maxContextSize`, `defaultEffort`, non-secret `baseUrl`/`oauthKey`/`oauthHost`).

## Wire journal reduction rules (`src/wire.ts`)

- Cursors advance per agent directory (`agents/<agentId>/wire.jsonl`) only up to the last complete newline, so partial UTF-8 lines and multi-byte characters split across reads are never mis-parsed.
- First-time or oversized files are bounded by a tail window (`INITIAL_TAIL_BYTES` 2MB / `MAX_FRAME_BYTES` 4MB) to keep cold frames inside the deadline.
- Tool call/result counting, running tool targets, `TodoList` and `Skill` summaries are folded **only from `main`** so subagent tool calls never inflate the main tool counters or overwrite the user's todo list. Subagent directories only update `subagent.lastTool` for their agent entry.
- Subagent lifecycle folds `subagent.spawned/started/completed/failed/cancelled` (durable mirror records), with the parent `Agent` tool's `tool.result` as a completion fallback.
- Token totals accumulate `usage.record` (excluding `usageScope === "prediction"`); throughput TPS uses `step.end` (`llmStreamDurationMs >= 250`, output > 0, median of last 5 samples).
- Stale running tool entries older than 15 minutes are pruned defensively.
