# Architecture

Two design anchors:

1. **Rendering is 1:1 claude-hud**: original claude-hud 0.22.0 pure render modules are vendored under `src/render/`, `src/i18n/`, `src/utils/` plus `src/git.ts`, `src/stdin.ts`, `src/usage-pace.ts`, `src/cost.ts`, `src/effort.ts`, `src/model-source.ts`, `src/types.ts`. They run **unmodified** (only two label strings adapted in `render/parts.ts`: `AGENTS.md` instead of `CLAUDE.md` and `Kimi v` instead of `CC v`).
2. **Capabilities stay outside the permission cage**: Node's `--permission` model plus an import fence (`fence.mjs`) isolate every frame's rendering process.

```
                 USER (Kimi TUI runs status_line.command every 1s, 300ms deadline)
 LOGIC     ┌─ src/main.ts inside `node --permission` + fence.mjs ──────────────────────────┐
 (caged)   │ collectWireResult (incremental wire.jsonl cursors in dataDir) -> original    │
           │ TranscriptData; channel.ask probes -> original getGitStatus + quota windows.  │
           │ adapter.ts maps Kimi payload/wire/memory/sessionMeta -> original RenderContext│
           │ setLanguage(config.language)                                                  │
           │ renderLines(ctx, columns, now)  -> original multi-line claude-hud strings     │
           │ buildSingleLine(ctx, maxWidth, now) -> packs untouched original component     │
           │ strings (modelBadge, projectParts, contextLine, usageParts, memoryLine,       │
           │ speedPart, activityLine, ...) by priority for Kimi's single-line slot.        │
           │ Writes only under dataDir. Cannot read credentials or run programs.           │
═══════════╪══════ JSON lines on fd 0 / fd 1 ══════════════════════════════════════════════╪═
 CAPABILITY (owner)                                                                         │
           hud.mjs      stdin 10-field snapshot, cage spawn & total budget (<=275ms),       │
                        SGR-only terminalFilter; CLI: --preview / --watch / --doctor / --set.│
           collector.mjs  sessionDir lookup cache, secret-free config.toml model summary,  │
                          git probes (5s/15s disk caches, timeouts), Kimi /usages quota    │
                          cache read + detached SWR refresh trigger, RAM + session meta  │
                          + AGENTS.md/rules/hooks counts.                                  │
           runtime/     config-toml.mjs (no api_key in summary), env-facts.mjs,             │
                        quota-refresh.mjs (OAuth only to api.kimi.com / api.kimi.ai,       │
                        lock + backoff + atomic cache write), toml.mjs, paths.mjs.       │
           fence.mjs      import allow list (node:fs, node:path, node:url, node:crypto     │
                          and files inside src/); seals network globals.                   │
           hooks/       sync-status-line.mjs SessionStart hook for tui.toml.               │
           └──────────────────────────────────────────────────────────────────────────────┘
```

## Host constraints and how 1:1 rendering bridges them

Kimi Code 2.10.2's `FooterComponent` renders `[line1, line2]`:

- `line1` is `customLine` (first line of command stdout) or the built-in slot line, wrapped with `truncateToWidth(line1, width)`.
- `line2` is host-drawn (`context: ...` plus transient/shortcut hints). There is no supported way for `status_line.command` to replace line 2 or emit multiple lines.

Therefore:

- `--preview` and `--watch` render the full multi-line `renderLines` output directly (`main.ts` with `mode: 'lines'` returns `{ lines, line }` over IPC).
- Embedded statusline mode (`node hud.mjs`) prints only `line` from `buildSingleLine`, which calls the original component renderers directly so every segment keeps its exact original ANSI styling and text.

## Cursors and reduction rules (`src/wire.ts`)

- One cursor per `agents/<agentId>/wire.jsonl` file; offsets advance only past the last `\n` byte so split UTF-8 sequences are re-read whole on the next frame.
- `PARSER_VERSION = 2` stores `ToolEntry` arrays (`status` running/completed/error), `AgentEntry` (`type` = subagent name), `sessionTokens` / `turnTokens` / `lastTurnTokens` (original `SessionTokenUsage` field names), `compactionCount` (`context.apply_compaction` on main), `contextTokens`, `sessionStart` and `lastAssistantResponseAt`.
- Tool calls/results and TodoList updates fold **only from `main`**; subagent tool calls do not pollute the main tools line. Subagent state folds from `subagent.*` mirror events plus parent Agent `tool.result` completion fallback.
- `usage.record` (excluding `usageScope === 'prediction'`) feeds token totals; `step.end` yields median-of-5 TPS output speed.


## Persistent caged worker (v0.3.0 — Windows cold-start fix)

On Windows, spawning a fresh `node --permission` child for every statusline frame costs ~200ms for the inner process alone, and two Node cold starts per frame take 430–500ms — past Kimi's 300ms deadline.

`kimi-code-hud` therefore runs **one long-lived worker process inside the exact same permission cage** (`src/worker.ts` under `node --permission` and `fence.mjs`):

- **No network ports and no wider permissions**: the worker uses only `node:fs`, `node:path`, and `node:crypto`. It never opens TCP sockets or named pipes (so it never triggers Windows Defender firewall prompts) and cannot import network or child-process modules. `fence.mjs` is unchanged.
- **Atomic file queue**: short-lived outer `hud.mjs` invocations pre-fetch probes (`git`, cached `/usages` quota) outside the cage, then atomically drop `req-<id>.json` into `data/queue-q1/`. The worker drains requests **serially** (protecting per-session wire cursors from concurrent writes), renders via `renderKimiFrame` with a local dictionary-backed `ask`, and atomically writes `resp-<id>.json`. The outer process polls for its matching response and deletes it.
- **Strict outer deadline**: the statusline invocation waits at most `DEFAULT_WALL_MS` (default 185ms, capped by outer budget) and exits non-zero with empty stdout if the worker isn't ready, letting the host keep its previous line. The outer process never blocks long enough for the host to `taskkill` its process tree.
- **Lifecycle**: a cross-process spawn lock plus a worker singleton lock prevent duplicate workers. The worker touches its lock file mtime every 2s as a heartbeat (the outer checks mtime age <8s rather than signalling pids). It exits automatically after **90s idle**, on `shutdown` control messages, or on termination, removing its own lock file.
- **Filesystem grants for the long-lived worker**: `fence.mjs`, `src/`, `sessions/` (all session wire logs; excludes `config.toml` and `credentials/`), and `data/` (read/write for cursors and queue). Credentials and `config.toml` remain unreadable to logic.
