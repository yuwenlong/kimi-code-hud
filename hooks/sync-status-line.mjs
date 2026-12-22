#!/usr/bin/env node
// SessionStart hook: point tui.toml [status_line].command at this plugin's hud.mjs.
// Never overwrites a user's custom status line command. Always exits 0 (observational).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePaths, statusLineCommandFor, isOurStatusLineCommand } from '../runtime/paths.mjs';
import { installShellIntegration } from '../runtime/shell-integration.mjs';
import { inspectStatusLineCommand, setStatusLineCommand, atomicWriteFile } from '../runtime/toml.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

function housekeeping(paths) {
  try {
    fs.mkdirSync(paths.sessionStateDir, { recursive: true });
    const now = Date.now();
    for (const file of fs.readdirSync(paths.sessionStateDir)) {
      const full = path.join(paths.sessionStateDir, file);
      try {
        if (file.endsWith('.json') || file.includes('.tmp')) {
          if (now - fs.statSync(full).mtimeMs > 30 * DAY_MS) fs.rmSync(full, { force: true });
        }
      } catch {}
    }
  } catch {}
}

export function syncStatusLine(paths = resolvePaths()) {
  try {
    const cfg = JSON.parse(fs.readFileSync(paths.configJson, 'utf8'));
    if (cfg?.disabled === true) return false;
  } catch {}
  let content = '';
  try { content = fs.readFileSync(paths.tuiToml, 'utf8'); } catch {}
  const existing = inspectStatusLineCommand(content);
  if (existing.kind === 'unknown') return false;
  if (existing.kind === 'parsed' && !isOurStatusLineCommand(existing.value, paths)) return false;
  const command = statusLineCommandFor(paths);
  const next = setStatusLineCommand(content, command);
  if (next === content) return true;
  atomicWriteFile(paths.tuiToml, next, 0o600);
  return true;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    const paths = resolvePaths();
    housekeeping(paths);
    syncStatusLine(paths);
    try { installShellIntegration({ env: process.env }); } catch {}
  } catch {}
  process.exit(0);
}
