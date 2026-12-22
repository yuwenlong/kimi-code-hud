// Kimi Code managed subscription quota cache + background SWR refresh.
// The statusline hot path only reads the local cache; network I/O runs in a detached child.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolvePaths } from './paths.mjs';
import { summarizeModelConfig, resolveQuotaEndpoint } from './config-toml.mjs';
import { atomicWriteFile } from './toml.mjs';

export const QUOTA_TTL_MS = 60_000;
export const QUOTA_REFRESH_MARGIN_MS = 10_000;
export const LOCK_STALE_MS = 30_000;
const BACKOFF_BASE_MS = 15_000;
const BACKOFF_MAX_MS = 5 * 60_000;

export function quotaContextKey(endpoint) {
  if (!endpoint) return '';
  return crypto.createHash('sha256').update(`${endpoint.usagesUrl}\0${endpoint.credentialPath}`).digest('hex').slice(0, 16);
}

export function resolveQuotaEndpointForPaths(paths) {
  const summary = summarizeModelConfig(paths.configToml);
  return resolveQuotaEndpoint(summary, paths.credentialsDir);
}

export function readQuotaCache(paths, endpoint) {
  try {
    const cache = JSON.parse(fs.readFileSync(paths.quotaCache, 'utf8'));
    if (!cache || cache.version !== 1 || typeof cache.fetchedAt !== 'number') return null;
    const contextKey = quotaContextKey(endpoint);
    if (!contextKey || cache.contextKey !== contextKey) return null;
    if (!cache.data || typeof cache.data !== 'object') return null;
    return { data: cache.data, fetchedAt: cache.fetchedAt, ageMs: Math.max(0, Date.now() - cache.fetchedAt), contextKey };
  } catch {
    return null;
  }
}

function isLockFresh(lockPath, now) {
  try {
    const stat = fs.statSync(lockPath);
    return now - stat.mtimeMs < LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function readRefreshState(paths) {
  try {
    return JSON.parse(fs.readFileSync(paths.quotaState, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeRefreshState(paths, state) {
  try {
    atomicWriteFile(paths.quotaState, `${JSON.stringify(state)}\n`, 0o600);
  } catch {}
}

export function shouldRefreshQuota(cache, paths, now = Date.now()) {
  const state = readRefreshState(paths);
  if (typeof state.backoffUntil === 'number' && now < state.backoffUntil) return false;
  if (isLockFresh(paths.quotaLock, now)) return false;
  if (!cache) return true;
  return now - cache.fetchedAt >= QUOTA_TTL_MS - QUOTA_REFRESH_MARGIN_MS;
}

/** Refresh quota synchronously (used by the detached child and manual --refresh-quota). */
export async function refreshQuotaNow(paths, opts = {}) {
  const now = Date.now();
  const endpoint = resolveQuotaEndpointForPaths(paths);
  if (!endpoint) return { ok: false, skipped: true, reason: 'no-official-endpoint' };

  if (!opts.skipLock) {
    fs.mkdirSync(path.dirname(paths.quotaLock), { recursive: true });
    try {
      fs.writeFileSync(paths.quotaLock, String(now), { flag: 'wx', mode: 0o600 });
    } catch {
      if (isLockFresh(paths.quotaLock, now)) return { ok: false, skipped: true, reason: 'locked' };
      try {
        fs.rmSync(paths.quotaLock, { force: true });
        fs.writeFileSync(paths.quotaLock, String(now), { flag: 'wx', mode: 0o600 });
      } catch {
        return { ok: false, skipped: true, reason: 'locked' };
      }
    }
  }

  try {
    let credRaw;
    let token;
    try {
      credRaw = fs.readFileSync(endpoint.credentialPath, 'utf8');
      token = JSON.parse(credRaw)?.access_token;
    } catch {}
    if (typeof token !== 'string' || !token) {
      const prior = readRefreshState(paths);
      writeRefreshState(paths, {
        failures: (prior.failures || 0) + 1,
        backoffUntil: now + 60_000,
        lastError: 'no-credential',
        lastAttemptAt: now,
      });
      return { ok: false, reason: 'no-credential' };
    }

    const res = await fetch(endpoint.usagesUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'User-Agent': `kimi-code-hud/0.1.0`,
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
    });
    if (!res.ok) {
      const prior = readRefreshState(paths);
      const failures = (prior.failures || 0) + 1;
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 5));
      writeRefreshState(paths, { failures, backoffUntil: now + delay, lastError: `http-${res.status}`, lastAttemptAt: now });
      return { ok: false, reason: `http-${res.status}` };
    }
    const raw = await res.json();
    const minimal = {
      usage: raw?.usage && typeof raw.usage === 'object' ? raw.usage : undefined,
      limits: Array.isArray(raw?.limits) ? raw.limits : undefined,
      usages: raw?.usages && typeof raw.usages === 'object' ? raw.usages : undefined,
    };
    atomicWriteFile(
      paths.quotaCache,
      `${JSON.stringify({
        version: 1,
        contextKey: quotaContextKey(endpoint),
        fetchedAt: Date.now(),
        data: minimal,
      })}\n`,
      0o600,
    );
    writeRefreshState(paths, { failures: 0, backoffUntil: 0, lastError: null, lastSuccessAt: Date.now() });
    return { ok: true };
  } catch (err) {
    const prior = readRefreshState(paths);
    const failures = (prior.failures || 0) + 1;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 5));
    writeRefreshState(paths, { failures, backoffUntil: now + delay, lastError: String(err?.name || 'error'), lastAttemptAt: now });
    return { ok: false, reason: String(err?.message || err) };
  } finally {
    if (!opts.skipLock) {
      try { fs.rmSync(paths.quotaLock, { force: true }); } catch {}
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('quota-refresh.mjs')) {
  refreshQuotaNow(resolvePaths()).then(
    () => process.exit(0),
    () => process.exit(0),
  );
}
