import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN_ID = 'kimi-code-hud';

export function resolvePaths(env = process.env) {
  const home = os.homedir();
  const kimiHome = env.KIMI_CODE_HOME?.trim() || path.join(home, '.kimi-code');
  const hudHome = env.KIMI_HUD_HOME?.trim() || path.join(home, '.kimi-code-hud');
  return {
    root: ROOT,
    kimiHome,
    hudHome,
    tuiToml: path.join(kimiHome, 'tui.toml'),
    configToml: path.join(kimiHome, 'config.toml'),
    sessionsRoot: path.join(kimiHome, 'sessions'),
    credentialsDir: path.join(kimiHome, 'credentials'),
    installedJson: path.join(kimiHome, 'plugins', 'installed.json'),
    configJson: path.join(hudHome, 'config.json'),
    dataDir: path.join(hudHome, 'data'),
    sessionStateDir: path.join(hudHome, 'data', 'sessions'),
    cacheDir: path.join(hudHome, 'cache'),
    gitCacheDir: path.join(hudHome, 'cache', 'git'),
    quotaCache: path.join(hudHome, 'cache', 'quota.json'),
    quotaLock: path.join(hudHome, 'cache', 'quota-refresh.lock'),
    quotaState: path.join(hudHome, 'cache', 'quota-refresh-state.json'),
    sessionDirMapCache: path.join(hudHome, 'cache', 'session-dirs.json'),
    srcDir: path.join(ROOT, 'src'),
    entryTs: path.join(ROOT, 'src', 'main.ts'),
    fenceMjs: path.join(ROOT, 'fence.mjs'),
    quotaRefreshMjs: path.join(ROOT, 'runtime', 'quota-refresh.mjs'),
  };
}

export function statusLineCommandFor(paths, execPath = process.execPath) {
  const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  return `${quote(execPath)} ${quote(path.join(paths.root, 'hud.mjs'))}`;
}

export function isOurStatusLineCommand(command, paths) {
  if (typeof command !== 'string') return false;
  return command.includes('kimi-code-hud') && /hud\.mjs/.test(command);
}

/** Managed-copy liveness check: only enforced when running from plugins/managed. */
export function checkPluginEnabled(paths, currentRoot = paths.root) {
  const normalizedRoot = currentRoot.split(path.sep).join('/');
  const managedMarker = `/plugins/managed/${PLUGIN_ID}`;
  if (!normalizedRoot.includes(managedMarker)) {
    return true;
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(paths.installedJson, 'utf8'));
  } catch {
    return true;
  }
  const list = Array.isArray(raw?.plugins) ? raw.plugins : [];
  const entry = list.find((item) => item?.id === PLUGIN_ID);
  if (!entry) return false;
  return entry.enabled !== false;
}
