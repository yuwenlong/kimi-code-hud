---
description: View or change kimi-code-hud settings (preset, quota style, colors, element order)
---

Help the user inspect or update their kimi-code-hud configuration.

- Config file: `~/.kimi-code-hud/config.json` (also respects `$KIMI_HUD_HOME/config.json`).
- Helper CLI (writes atomically):
  - Preset: `node "${KIMI_PLUGIN_ROOT:-$HOME/.kimi-code/plugins/managed/kimi-code-hud}/hud.mjs" --preset expanded` (choices: `expanded`, `compact`, `minimal`)
  - Options: `--set key=value` supporting `usageValue` (`remaining`/`used`), `quotaStyle` (`bar`/`percent`/`compact`), `contextBarWidth` (3-30), `quotaBarWidth` (3-20), `contextValue` (`percent`/`tokens`/`both`), `language` (`en`/`zh`/`auto`), `maxWidth` (0 = terminal width), `showPermissionBadge` (`true`/`false`), `showSkills`, `showMcp`, `showSpeed`, `showTokens`, `showResetCountdown`, `elementOrder` (comma-separated list of `model,project,context,quota,tools,agents,todos,skills,mcp,speed,tokens`).
- After saving, tell the user the new settings apply within about 1 second.

User request: $ARGUMENTS
