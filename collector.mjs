// Capability side: every filesystem probe outside the cage, git subprocess, and quota fetch.
// Only redacted data and explicitly granted paths cross into logic.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { atomicWriteFile } from './runtime/toml.mjs';
import { summarizeModelConfig } from './runtime/config-toml.mjs';
import { getMemoryUsage, readSessionMeta, computeEnvCounts } from './runtime/env-facts.mjs';
import {
  readQuotaCache,
  shouldRefreshQuota,

  resolveQuotaEndpointForPaths,
} from './runtime/quota-refresh.mjs';

export const GIT_CACHE_TTL_MS = 5_000;
const SESSION_DIR_CACHE_TTL_MS = 30_000;

const sha16 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function sessionNameVariants(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return [];
  let bare = sessionId.trim();
  for (const prefix of ['session_', 'ses_']) {
    if (bare.startsWith(prefix)) {
      bare = bare.slice(prefix.length);
      break;
    }
  }
  return [`session_${bare}`, `ses_${bare}`, sessionId.trim(), bare];
}

/** Locate <sessionsRoot>/<wd_*>/<sessionId> with a cross-process directory cache. */
export function findSessionDir(sessionId, paths) {
  const variants = sessionNameVariants(sessionId);
  if (!variants.length) return null;

  const cachedMap = readJson(paths.sessionDirMapCache, {}) || {};
  const entry = cachedMap[sessionId];
  if (entry && typeof entry.at === 'number' && Date.now() - entry.at < 30_000) {
    if (entry.dir === null) return null;
    if (typeof entry.dir === 'string' && variants.includes(path.basename(entry.dir)) && isDir(entry.dir)) return entry.dir;
  }
  let wdDirs;
  try {
    wdDirs = fs.readdirSync(paths.sessionsRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const wd of wdDirs) {
    if (!wd.isDirectory() || !wd.name.startsWith('wd_')) continue;
    for (const name of variants) {
      const candidate = path.join(paths.sessionsRoot, wd.name, name);
      if (isDir(candidate)) {
        cachedMap[sessionId] = { dir: candidate, at: Date.now() };
        // Bound cache size and prune expired entries opportunistically.
        try {
          const keys = Object.keys(cachedMap);
          if (keys.length > 64) {
            for (const k of keys) {
              if (!cachedMap[k] || Date.now() - cachedMap[k].at > SESSION_DIR_CACHE_TTL_MS) delete cachedMap[k];
            }
          }
          atomicWriteFile(paths.sessionDirMapCache, `${JSON.stringify(cachedMap)}\n`, 0o600);
        } catch {}
        return candidate;
      }
    }
  }
  try {
    cachedMap[sessionId] = { dir: null, at: Date.now() };
    const keys = Object.keys(cachedMap);
    if (keys.length > 80) {
      for (const k of keys) if (!cachedMap[k] || Date.now() - cachedMap[k].at > 60_000) delete cachedMap[k];
    }
    atomicWriteFile(paths.sessionDirMapCache, `${JSON.stringify(cachedMap)}\n`, 0o600);
  } catch {}
  return null;
}

export function computeCageGrants(paths) {
  fs.mkdirSync(paths.dataDir, { recursive: true });
  const read = [paths.fenceMjs, paths.srcDir, paths.sessionsRoot, paths.dataDir];
  return { read, write: [paths.dataDir] };
}

export const ALL_PROBES = ['git.status', 'git.numstat', 'git.branch', 'kimi.quota'];

function runGit(cwd, args, timeoutMs) {
  return new Promise((resolve) => {
    if (!cwd || !isDir(cwd)) return resolve(null);
    execFile(
      process.platform === 'win32' ? 'git.exe' : 'git',
      ['-c', 'core.quotepath=false', '-C', cwd, ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout) => {
        if (err) return resolve(null);
        resolve(typeof stdout === 'string' ? stdout : null);
      },
    );
  });
}

function gitCachePath(paths, cwd) {
  return path.join(paths.gitCacheDir, `${sha16(cwd)}.json`);
}

async function gitStatusProbe(cwd, paths) {
  if (!cwd || !isDir(cwd)) return { error: 'failed' };
  const cacheFile = gitCachePath(paths, cwd);
  const now = Date.now();
  const cached = readJson(cacheFile, null);
  if (cached && typeof cached.statusAt === 'number' && now - cached.statusAt < GIT_CACHE_TTL_MS && 'status' in cached) {
    return typeof cached.status === 'string' ? { stdout: cached.status } : { error: 'failed' };
  }
  const stdout = await runGit(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--ignore-submodules=dirty', '-uno'], 450);
  try {
    atomicWriteFile(cacheFile, `${JSON.stringify({ ...cached, status: stdout, statusAt: now })}\n`, 0o600);
  } catch {}
  if (stdout === null) return typeof cached?.status === 'string' ? { stdout: cached.status } : { error: 'failed' };
  return { stdout };
}

async function gitNumstatProbe(cwd, paths) {
  if (!cwd || !isDir(cwd)) return { error: 'failed' };
  const cacheFile = gitCachePath(paths, cwd);
  const now = Date.now();
  const cached = readJson(cacheFile, null);
  if (cached && typeof cached.numstatAt === 'number' && now - cached.numstatAt < GIT_CACHE_TTL_MS && 'numstat' in cached) {
    return typeof cached.numstat === 'string' ? { stdout: cached.numstat } : { error: 'failed' };
  }
  const stdout = await runGit(cwd, ['diff-index', '-M', '--numstat', '-z', '--ignore-submodules=dirty', 'HEAD'], 600);
  try { atomicWriteFile(cacheFile, `${JSON.stringify({ ...cached, numstat: stdout, numstatAt: now })}\n`, 0o600); } catch {}
  if (stdout === null) return { error: 'failed' };
  return { stdout };
}

export function scheduleQuotaRefresh(paths) {
  if (!fs.existsSync(paths.quotaRefreshMjs)) return;
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    const child = spawn(process.execPath, [paths.quotaRefreshMjs], {
      cwd: paths.dataDir,
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      env: { ...process.env, NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY || '1' },
    });
    child.on('error', () => {});
    child.unref();
  } catch {}
}

async function cachedGitSimple(cwd, paths, cacheField, args, ttlMs = 15_000) {
  if (!cwd || !isDir(cwd)) return null;
  const cacheFile = path.join(paths.gitCacheDir, `${sha16(cwd || 'none')}.json`);
  const now = Date.now();
  const cached = readJson(cacheFile, null);
  if (cached && typeof cached[`${cacheField}At`] === 'number' && now - cached[`${cacheField}At`] < ttlMs) {
    return cached[cacheField] ? { stdout: cached[cacheField] } : null;
  }
  const stdout = await runGit(cwd, args, 400);
  try { atomicWriteFile(cacheFile, `${JSON.stringify({ ...cached, [cacheField]: stdout ?? null, [`${cacheField}At`]: now })}\n`, 0o600); } catch {}
  return stdout === null ? null : { stdout };
}

function parseGitHubRepo(remoteUrl) {
  const s = String(remoteUrl || '').trim();
  const m = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https?:\/\/github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(s);
  if (!m) return null;
  return { host: 'github.com', owner: m[1], name: m[2] };
}

export function createProbes({ stdin, paths, sessionDir }) {
  const cwd = typeof stdin?.cwd === 'string' ? stdin.cwd : null;
  const endpoint = resolveQuotaEndpointForPaths(paths);

  return {
    endpoint,
    async get(names) {
      const out = {};
      await Promise.all(
        (Array.isArray(names) ? names : []).map(async (name) => {
          try {
            if (name === 'git.status') out[name] = await gitStatusProbe(cwd, paths);
            else if (name === 'git.numstat') out[name] = await gitNumstatProbe(cwd, paths);
            else if (name === 'git.branch') out[name] = await cachedGitSimple(cwd, paths, 'branch', ['rev-parse', '--abbrev-ref', 'HEAD']);
            else if (name === 'git.describe') out[name] = await cachedGitSimple(cwd, paths, 'describe', ['describe', '--tags', '--exact-match', 'HEAD']);
            else if (name === 'git.repo') {
              const res = await cachedGitSimple(cwd, paths, 'remoteUrl', ['config', '--get', 'remote.origin.url'], 60_000);
              out[name] = parseGitHubRepo(res?.stdout);
            } else if (name === 'kimi.quota') {
              const snap = readQuotaCache(paths, endpoint);
              if (shouldRefreshQuota(snap, paths)) scheduleQuotaRefresh(paths);
              out[name] = snap
                ? { data: snap.data, fetchedAt: snap.fetchedAt, ageMs: snap.ageMs }
                : { data: null, fetchedAt: null, ageMs: null };
            }
          } catch {
            out[name] = null;
          }
        }),
      );
      return out;
    },
  };
}

export function buildInitPayload({ stdin, paths, sessionDir }) {
  const modelConfig = summarizeModelConfig(paths.configToml);
  let hudConfigRaw = null;
  try {
    hudConfigRaw = JSON.parse(fs.readFileSync(paths.configJson, 'utf8'));
  } catch {}
  const safeStdin = stdin && typeof stdin === 'object' ? stdin : {};
  const cwd = typeof safeStdin.cwd === 'string' ? safeStdin.cwd : null;
  return {
    stdin: safeStdin,
    modelConfig,
    hudConfig: hudConfigRaw && typeof hudConfigRaw === 'object' ? hudConfigRaw : {},
    memory: getMemoryUsage(),
    sessionMeta: readSessionMeta(sessionDir),
    envCounts: computeEnvCounts({ cwd, paths }),
    paths: {
      sessionDir: sessionDir || null,
      agentsDir: sessionDir ? path.join(sessionDir, 'agents') : null,
      dataDir: paths.dataDir,
      configJson: paths.configJson,
    },
    env: {
      NO_COLOR: process.env.NO_COLOR ?? '',
      LANG: process.env.LANG ?? '',
      LC_ALL: process.env.LC_ALL ?? '',
      TERM: process.env.TERM ?? '',
      COLUMNS: process.env.COLUMNS ?? '',
      KIMI_HUD_NO_COLOR: process.env.KIMI_HUD_NO_COLOR ?? '',
      KIMI_HUD_FORCE_ASCII: process.env.KIMI_HUD_FORCE_ASCII ?? '',
      KIMI_HUD_FORCE_UNICODE: process.env.KIMI_HUD_FORCE_UNICODE ?? '',
      KIMI_HUD_THEME: process.env.KIMI_HUD_THEME ?? '',
      KIMI_HUD_DISABLE: process.env.KIMI_HUD_DISABLE ?? '',
    },
  };
}
