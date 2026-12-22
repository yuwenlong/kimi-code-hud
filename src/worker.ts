// Long-lived caged worker. Runs under node --permission + fence.mjs with ONLY fs and path access.
// Communicates with short-lived statusline invocations via atomic files in a private queue directory,
// avoiding per-frame Node cold starts on Windows and avoiding TCP/named-pipe firewall prompts.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { renderKimiFrame } from './render-frame.ts';

const PROTOCOL = 'q1';
const IDLE_MS = (() => {
  const n = Number.parseInt(process.env.KIMI_HUD_WORKER_IDLE_MS || '', 10);
  return Number.isFinite(n) && n >= 10_000 ? n : 90_000;
})();
const STALE_FILE_MS = 30_000;
const LOCK_STALE_MS = 8_000;

const dataDir = process.env.KIMI_HUD_WORKER_DATA_DIR || '';
if (!dataDir) process.exit(1);

const queueDir = path.join(dataDir, `queue-${PROTOCOL}`);
const lockFile = path.join(dataDir, `worker-${PROTOCOL}.lock.json`);
const token = crypto.randomBytes(16).toString('hex');
const myPid = process.pid;
const startedAt = Date.now();
let lastActivity = Date.now();
let stopped = false;

function readLockPid() {
  try {
    const l = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    return l && typeof l.pid === 'number' ? l.pid : null;
  } catch {
    return null;
  }
}

function writeLock() {
  const tmp = path.join(dataDir, `.worker-${PROTOCOL}-${myPid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ pid: myPid, protocol: PROTOCOL, token, startedAt }), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, lockFile);
}

function cleanupOwnLock() {
  try {
    if (readLockPid() === myPid) fs.rmSync(lockFile, { force: true });
  } catch {}
}

try {
  fs.mkdirSync(queueDir, { recursive: true });
  // Singleton guard: if another live worker already owns the lock, exit immediately.
  const existingMtime = fs.statSync(lockFile).mtimeMs;
  if (Date.now() - existingMtime < LOCK_STALE_MS) {
    const ownerPid = readLockPid();
    if (ownerPid !== null && ownerPid !== myPid) process.exit(0);
  }
} catch {
  // Missing lock is fine; proceed to create it.
}

try { writeLock(); } catch { process.exit(1); }
try { fs.chmodSync(dataDir, 0o700); } catch {}

process.on('exit', cleanupOwnLock);
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

const queueNext = (respName: string, payload: unknown) => {
  const tmp = path.join(queueDir, `.resp-${respName}-${myPid}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, path.join(queueDir, respName));
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
};

let draining = false;

async function drain() {
  if (draining || stopped) return;
  draining = true;
  try {
    let files: string[] = [];
    try { files = fs.readdirSync(queueDir); } catch {}
    const now = Date.now();
    const reqs: Array<{ file: string; mtime: number }> = [];
    for (const name of files) {
      if (name.endsWith('.json') && (name.startsWith('req-') || name.startsWith('resp-')) || name.startsWith('tmp-')) {
        try {
          const st = fs.statSync(path.join(queueDir, name));
          if (name.startsWith('req-') && name.endsWith('.json')) reqs.push({ file: name, mtime: st.mtimeMs });
          else if (now - st.mtimeMs > STALE_FILE_MS) fs.rmSync(path.join(queueDir, name), { force: true });
        } catch {}
      }
    }
    reqs.sort((a, b) => a.mtime - b.mtime);
    for (const item of reqs) {
      if (stopped) break;
      const full = path.join(queueDir, item.file);
      let raw: string;
      try {
        raw = fs.readFileSync(full, 'utf8');
      } catch { continue; }
      try { fs.rmSync(full, { force: true }); } catch {}
      const respName = item.file.replace(/^req-/, 'resp-');
      let msg: Record<string, any>;
      try { msg = JSON.parse(raw); } catch { queueNext(respName, { error: true }); continue; }

      if (msg?.control === 'shutdown' && msg.token === token) {
        queueNext(respName, { ok: true });
        stopped = true;
        process.exit(0);
      }
      try {
        const result = await renderKimiFrame(msg.init || {}, msg.probes || {});
        lastActivity = Date.now();
        queueNext(respName, result);
      } catch {
        queueNext(respName, { error: true });
      }
    }
  } finally {
    draining = false;
  }
}

try { fs.watch(queueDir, () => { void drain(); }); } catch {}
const pollTimer = setInterval(() => { void drain(); }, 20);
const beatTimer = setInterval(() => {
  if (Date.now() - lastActivity > IDLE_MS) {
    stopped = true;
    clearInterval(pollTimer);
    clearInterval(beatTimer);
    process.exit(0);
  }
  try { fs.utimesSync(lockFile, new Date(), new Date()); } catch {}
}, 2_000);
void beatTimer;
