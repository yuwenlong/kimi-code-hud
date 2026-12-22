// Capability-side system memory, session metadata and environment configuration counts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFile } from './toml.mjs';

export function parseLinuxMeminfo(text) {
  const total = /^MemTotal:\s+(\d+)\s+kB/m.exec(text || '')?.[1];
  const available = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text || '')?.[1];
  if (!total || !available) return null;
  const totalBytes = Number(total) * 1024;
  const freeBytes = Number(available) * 1024;
  return buildMemoryInfo(totalBytes, freeBytes);
}

export function buildMemoryInfo(totalBytes, freeBytes) {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const free = Math.min(Math.max(freeBytes, 0), totalBytes);
  const usedBytes = totalBytes - free;
  return {
    totalBytes,
    usedBytes,
    freeBytes: free,
    usedPercent: Math.round((usedBytes / totalBytes) * 100),
  };
}

export function getMemoryUsage() {
  try {
    const parsed = parseLinuxMeminfo(fs.readFileSync('/proc/meminfo', 'utf8'));
    if (parsed) return parsed;
  } catch {}
  return buildMemoryInfo(os.totalmem(), os.freemem());
}

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLen) : undefined;
}

export function readSessionMeta(sessionDir) {
  if (!sessionDir) return {};
  try {
    const state = JSON.parse(fs.readFileSync(path.join(sessionDir, 'state.json'), 'utf8'));
    const createdAt = typeof state.createdAt === 'number' ? state.createdAt : Number(state.createdAt);
    return {
      ...(cleanText(state.title, 80) ? { title: cleanText(state.title, 80) } : {}),
      ...(Number.isFinite(createdAt) && createdAt > 0 ? { createdAt } : {}),
    };
  } catch {
    return {};
  }
}

function countMdFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).length;
  } catch {
    return 0;
  }
}

export function computeEnvCounts({ cwd, paths }) {
  const now = Date.now();
  const key = crypto.createHash('sha256').update(String(cwd || '')).digest('hex').slice(0, 16);
  const cacheFile = path.join(paths.cacheDir, `env-${key}.json`);
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached && now - cached.at < 15_000 && cached.counts) return cached.counts;
  } catch {}

  let agentsMd = 0;
  if (cwd) {
    let dir = path.resolve(cwd);
    for (let depth = 0; depth < 8; depth++) {
      if (fs.existsSync(path.join(dir, 'AGENTS.md'))) agentsMd++;
      const parent = path.dirname(dir);
      if (parent === dir || fs.existsSync(path.join(dir, '.git'))) break;
      dir = parent;
    }
  }
  if (fs.existsSync(path.join(paths.kimiHome, 'AGENTS.md'))) agentsMd++;

  const rules = (cwd ? countMdFiles(path.join(cwd, '.kimi', 'rules')) : 0)
    + countMdFiles(path.join(paths.kimiHome, 'rules'));

  let hooks = 0;
  try {
    const toml = fs.readFileSync(paths.configToml, 'utf8');
    hooks += (toml.match(/^\s*\[\[hooks\]\]\s*$/gm) || []).length;
  } catch {}

  try {
    const installed = JSON.parse(fs.readFileSync(paths.installedJson, 'utf8'));
    for (const p of Array.isArray(installed?.plugins) ? installed.plugins : []) {
      if (p?.enabled === false || typeof p.root !== 'string') continue;
      for (const rel of ['kimi.plugin.json', path.join('.kimi-plugin', 'plugin.json')]) {
        try {
          const manifest = JSON.parse(fs.readFileSync(path.join(p.root, rel), 'utf8'));
          if (Array.isArray(manifest?.hooks)) hooks += manifest.hooks.length;
          break;
        } catch {}
      }
    }
  } catch {}

  const counts = { agentsMd, rules, hooks };
  try { atomicWriteFile(cacheFile, `${JSON.stringify({ at: now, counts })}\n`, 0o600); } catch {}
  return counts;
}
