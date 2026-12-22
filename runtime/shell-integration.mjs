// Idempotent shell function blocks so typing `kimi` launches the multi-line HUD wrapper.
// Never touches content outside our marked block. Bypass: KIMI_HUD_BYPASS=1 kimi or `command kimi`.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './paths.mjs';
import { atomicWriteFile } from './toml.mjs';

export const START_MARK = '# >>> kimi-code-hud >>>';
export const END_MARK = '# <<< kimi-code-hud <<<';

function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function bashBlock(launcherPath, nodePath = process.execPath) {
  const lq = shQuote(launcherPath);
  const nq = shQuote(nodePath);
  return [
    START_MARK,
    'kimi() {',
    '  if [ -n "${KIMI_HUD_BYPASS-}" ] || [ ! -t 0 ] || [ ! -t 1 ]; then',
    '    command kimi "$@"',
    '    return',
    '  fi',
    '  local __kch_bin; __kch_bin="$(type -P kimi 2>/dev/null)"',
    '  KIMI_HUD_KIMI_BIN="$__kch_bin" KIMI_HUD_SHELL_WRAPPER=1 command ' + nq + ' ' + lq + ' launch -- "$@"',
    '}',
    END_MARK,
  ].join('\n');
}

export function powershellBlock(launcherPath, nodePath = process.execPath) {
  const lp = launcherPath.replace(/'/g, "''");
  const np = nodePath.replace(/'/g, "''");
  return [
    START_MARK,
    'function global:kimi {',
    '  $bin = Get-Command kimi.exe -CommandType Application -ErrorAction SilentlyContinue',
    '  if (-not $bin) { $bin = Get-Command kimi.cmd -CommandType Application -ErrorAction SilentlyContinue }',
    '  $real = if ($bin) { $bin.Source } else { "$env:USERPROFILE\\.kimi-code\\bin\\kimi.exe" }',
    '  if ($env:KIMI_HUD_BYPASS -eq "1" -or -not (Test-Path $real)) { & $real @args; return }',
    '  $env:KIMI_HUD_KIMI_BIN = $real',
    '  $env:KIMI_HUD_SHELL_WRAPPER = "1"',
    `  & '${np}' '${lp}' launch -- @args`,
    '  Remove-Item Env:\\KIMI_HUD_KIMI_BIN -ErrorAction SilentlyContinue',
    '  Remove-Item Env:\\KIMI_HUD_SHELL_WRAPPER -ErrorAction SilentlyContinue',
    '}',
    END_MARK,
  ].join('\n');
}

function upsertBlock(content, block) {
  const text = String(content ?? '');
  const startIdx = text.indexOf(START_MARK);
  const endIdx = text.indexOf(END_MARK);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const next = text.slice(0, startIdx) + block + text.slice(endIdx + END_MARK.length);
    return next.endsWith('\n') ? next : `${next}\n`;
  }
  const base = text.replace(/\s*$/, '');
  return `${base ? `${base}\n\n` : ''}${block}\n`;
}

export function removeBlock(content) {
  const text = String(content ?? '');
  const startIdx = text.indexOf(START_MARK);
  const endIdx = text.indexOf(END_MARK);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return text;
  const before = text.slice(0, startIdx).replace(/\n{3,}/g, '\n\n');
  const after = text.slice(endIdx + END_MARK.length).replace(/^\n+/, '');
  return (before + after).replace(/^\n+/, '');
}

function writeIfChanged(file, next) {
  let prev = null;
  try { prev = fs.readFileSync(file, 'utf8'); } catch {}
  if (prev === next) return false;
  atomicWriteFile(file, next, 0o600);
  return true;
}

export function unixRcFiles(env = process.env) {
  const home = env.HOME || os.homedir();
  const files = [];
  for (const name of ['.bashrc', '.zshrc']) {
    const p = path.join(home, name);
    if (fs.existsSync(p)) files.push(p);
  }
  if (!files.length) files.push(path.join(home, '.bashrc'));
  return files;
}

export function powershellProfileFiles(env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const docsCandidates = [
    process.env.KIMI_HUD_DOCS_DIR,
    path.join(home, 'Documents'),
  ].filter(Boolean);
  const docs = docsCandidates.find((d) => fs.existsSync(d)) || docsCandidates[1];
  // Windows PowerShell 5.1 and PowerShell 7 profiles.
  return [
    path.join(docs, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
    path.join(docs, 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
  ];
}

export function installShellIntegration({ launcher = path.join(ROOT, 'bin', 'launch.mjs'), platform = process.platform, env = process.env } = {}) {
  if (process.env.KIMI_HUD_NO_SHELL_INTEGRATION === '1') return [];
  const changed = [];
  if (platform === 'win32') {
    // Only write the PowerShell 5.1 profile if its dir exists, plus PS7 if its dir exists (or create 5.1 default).
    const files = powershellProfileFiles(env);
    const existingDirs = files.filter((f) => fs.existsSync(path.dirname(f)));
    const targets = existingDirs.length ? existingDirs : [files[0]];
    const block = powershellBlock(launcher);
    for (const f of targets) if (writeIfChanged(f, upsertBlock(safeRead(f), block))) changed.push(f);
  } else {
    const block = bashBlock(launcher);
    for (const f of unixRcFiles(env)) if (writeIfChanged(f, upsertBlock(safeRead(f), block))) changed.push(f);
  }
  return changed;
}

function safeRead(f) {
  try { return fs.readFileSync(f, 'utf8'); } catch { return ''; }
}

export function uninstallShellIntegration({ platform = process.platform, env = process.env } = {}) {
  const files = platform === 'win32' ? powershellProfileFiles(env) : unixRcFiles(env);
  const changed = [];
  for (const f of files) {
    const content = safeRead(f);
    if (!content.includes(START_MARK)) continue;
    if (writeIfChanged(f, removeBlock(content))) changed.push(f);
  }
  return changed;
}
