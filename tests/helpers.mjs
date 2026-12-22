import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function makeTempDir(prefix = 'kimi-hud-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup() {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

export function makeKimiEnv(tmp) {
  const kimiHome = path.join(tmp, 'kimi-home');
  const hudHome = path.join(tmp, 'hud-home');
  fs.mkdirSync(kimiHome, { recursive: true });
  fs.mkdirSync(hudHome, { recursive: true });
  return {
    KIMI_CODE_HOME: kimiHome,
    KIMI_HUD_HOME: hudHome,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    NO_COLOR: '',
    KIMI_HUD_NO_COLOR: '',
    KIMI_HUD_PTY_CHILD: '',
    KIMI_HUD_PTY_TOKEN: '',
  };
}

export function runHud(args, { input = '', env = {}, cwd = ROOT, timeoutMs = 10000 } = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'hud.mjs'), ...args], {
    input,
    encoding: 'utf8',
    cwd,
    timeout: timeoutMs,
    env: { KIMI_HUD_DEBUG: '1', ...process.env, ...env, KIMI_HUD_PTY_CHILD: env.KIMI_HUD_PTY_CHILD ?? '' },
  });
  return res;
}
