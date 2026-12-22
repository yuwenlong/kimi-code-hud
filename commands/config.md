---
description: View or change kimi-code-hud settings (1:1 claude-hud HudConfig schema)
---

Help the user inspect or update their kimi-code-hud configuration.

- Config file: `~/.kimi-code-hud/config.json` (also respects `$KIMI_HUD_HOME/config.json`). Missing file means the built-in full preset (expanded layout, `zh-Hans`, RAM, speed, tools, agents, todos, usage, session stats enabled).
- Schema is the original claude-hud `HudConfig`: `lineLayout` (`expanded`/`compact`), `language` (`en`/`zh-Hans`/...), `elementOrder`, `gitStatus.*`, `display.*` (`showMemoryUsage`, `showSpeed`, `showTools`, `showSkills`, `showMcp`, `showAgents`, `showTodos`, `usageValue` (`percent`/`remaining`), `usageCompact`, `showCost`, `showSessionTokens`, `showDuration`, `showSessionName`, `showCompactions`, `customLine`, `timeFormat`, ...), `colors.*`.
- Helper CLI (atomic writes; keys are dot paths):
  - `node "${KIMI_PLUGIN_ROOT:-$HOME/.kimi-code/plugins/managed/kimi-code-hud}/hud.mjs" --set display.usageValue=remaining`
  - `node "${KIMI_PLUGIN_ROOT:-$HOME/.kimi-code/plugins/managed/kimi-code-hud}/hud.mjs" --set language=en lineLayout=compact`
  - `--preview` shows the 1:1 multi-line view and embedded single line; `--watch` shows a live 1:1 multi-line panel; `--off`/`--on` toggle the status line.

After saving, tell the user the embedded line updates within about 1 second, and that multi-line view changes can be seen with `--preview` or `--watch`.

User request: $ARGUMENTS
