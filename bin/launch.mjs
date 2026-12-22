#!/usr/bin/env node
// Entry point for multi-line HUD mode (`kimi` shell wrapper points here).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installShellIntegration, uninstallShellIntegration } from '../runtime/shell-integration.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function findRealKimi(env = process.env) {
  if (env.KIMI_HUD_KIMI_BIN && fs.existsSync(env.KIMI_HUD_KIMI_BIN)) return env.KIMI_HUD_KIMI_BIN;
  const pathEnv = env.PATH || env.Path || '';
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `kimi${ext}`);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {}
    }
  }
  return path.join(env.HOME || env.USERPROFILE || '', '.kimi-code', 'bin', process.platform === 'win32' ? 'kimi.exe' : 'kimi');
}

const NON_INTERACTIVE_CMDS = new Set([
  'export', 'fork', 'provider', 'session', 'acp', 'web', 'rc', 'remote', 'login', 'doctor', 'vis',
  'install-desktop', 'app', 'migrate', 'import-sessions', 'upgrade', 'update', 'completion', 'help', 'plugins',
]);

export function isInteractiveLaunch(args, stdout = process.stdout, stdin = process.stdin) {
  if (!stdout.isTTY || !stdin.isTTY) return false;
  let positionalSeen = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (a === '-p' || a === '--prompt' || a.startsWith('--prompt=') || a === '--help' || a === '-h' || a === '--version' || a === '-V') return false;
    if (!a.startsWith('-') || a === '-') {
      if (!positionalSeen && NON_INTERACTIVE_CMDS.has(a)) return false;
      positionalSeen = true;
    }
  }
  return true;
}

async function runPassthrough(args) {
  const kimiBin = findRealKimi();
  const child = spawn(kimiBin, args, { stdio: 'inherit', env: { ...process.env, KIMI_HUD_BYPASS: '1' }, windowsHide: false });
  const forwards = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => [sig, () => { try { child.kill(sig); } catch {} }]));
  for (const [sig, fn] of forwards) process.on(sig, fn);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (c) => resolve(c ?? 0));
    });
    process.exit(code);
  } finally {
    for (const [sig, fn] of forwards) process.off(sig, fn);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'shell-install') {
    const changed = installShellIntegration();
    process.stdout.write(`Shell integration installed (${changed.join(', ') || 'already up to date'}). Open a new terminal or source your shell rc, then run kimi.\n`);
    return;
  }
  if (argv[0] === 'shell-uninstall') {
    const changed = uninstallShellIntegration();
    process.stdout.write(`Shell integration removed (${changed.join(', ') || 'none'}).\n`);
    return;
  }

  let args = argv;
  if (argv[0] === 'launch' && argv[1] === '--') args = argv.slice(2);
  else if (argv[0] === 'launch') args = argv.slice(1);

  if (!isInteractiveLaunch(args)) {
    await runPassthrough(args);
    return;
  }

  const { runKimiPtyHost } = await import('../runtime/pty-host.mjs');
  const kimiBin = findRealKimi();
  const code = await runKimiPtyHost({ file: kimiBin, args });
  process.exit(code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`kimi-code-hud launch failed: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
