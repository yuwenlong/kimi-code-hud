#!/usr/bin/env node
// Capability owner and statusline entry point.
// Rendering runs inside ONE long-lived `node --permission` + fence.mjs worker per environment.
// Short-lived statusline invocations talk to it through atomic files in a private queue directory,
// eliminating per-frame Node cold starts (the cause of >400ms Windows statusline timeouts).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { resolvePaths, statusLineCommandFor, isOurStatusLineCommand, checkPluginEnabled } from './runtime/paths.mjs';
import { inspectStatusLineCommand, setStatusLineCommand, removeStatusLineCommand, atomicWriteFile } from './runtime/toml.mjs';
import { refreshQuotaNow, readQuotaCache, resolveQuotaEndpointForPaths } from './runtime/quota-refresh.mjs';
import { findSessionDir, computeCageGrants, createProbes, buildInitPayload, ALL_PROBES } from './collector.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OWNER_START = performance.now();
export const WORKER_PROTOCOL = 'q1';
export const DEFAULT_WALL_MS = 185;
const LOCK_MAX_AGE_MS = 8_000;
const SPAWN_LOCK_TTL_MS = 3_000;
const MAX_STDIN_BYTES = 1024 * 1024;

export function resolveWallMs(env = process.env) {
  const raw = Number.parseInt(env.KIMI_HUD_TIMEOUT_MS ?? '', 10);
  return Number.isInteger(raw) && raw > 0 ? Math.min(220, Math.max(30, raw)) : DEFAULT_WALL_MS;
}

export function readStdin(stream = process.stdin, timeoutMs = 60) {
  if (stream.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    let raw = '';
    let bytes = 0;
    let done = false;
    let timer;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.pause?.();
      stream.unref?.();
      resolve(value);
    };
    const parse = () => {
      try {
        const v = JSON.parse(raw);
        return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
    };
    const onData = (chunk) => {
      raw += chunk;
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > MAX_STDIN_BYTES) return finish(null);
      const parsed = parse();
      if (parsed) return finish(parsed);
    };
    const onEnd = () => finish(parse());
    const onError = () => finish(null);
    timer = setTimeout(() => finish(parse()), timeoutMs);
    timer.unref?.();
    stream.setEncoding?.('utf8');
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
  });
}

function workerFiles(paths) {
  return {
    queueDir: path.join(paths.dataDir, `queue-${WORKER_PROTOCOL}`),
    lockFile: path.join(paths.dataDir, `worker-${WORKER_PROTOCOL}.lock.json`),
    spawnLock: path.join(paths.dataDir, `worker-${WORKER_PROTOCOL}.spawn.lock`),
  };
}

export function workerSpawnArgs(paths, grants = computeCageGrants(paths)) {
  return [
    '--permission',
    ...grants.read.map((p) => `--allow-fs-read=${p}`),
    ...grants.write.map((p) => `--allow-fs-write=${p}`),
    '--disallow-code-generation-from-strings',
    `--import=${pathToFileURL(path.join(ROOT, 'fence.mjs')).href}`,
    path.join(ROOT, 'src', 'worker.ts'),
  ];
}

// Kept for compatibility checks in tests/tools.
export function cageArgs({ grants, entry = path.join(ROOT, 'src', 'worker.ts') }) {
  return [
    '--permission',
    ...grants.read.map((p) => `--allow-fs-read=${p}`),
    ...grants.write.map((p) => `--allow-fs-write=${p}`),
    '--disallow-code-generation-from-strings',
    `--import=${pathToFileURL(path.join(ROOT, 'fence.mjs')).href}`,
    entry,
  ];
}

function workerEnv(env, dataDir) {
  const out = { KIMI_HUD_WORKER_DATA_DIR: dataDir };
  for (const k of [
    'PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP',
    'TZ', 'LANG', 'LC_ALL', 'NO_COLOR', 'TERM', 'KIMI_HUD_NO_COLOR',
    'KIMI_HUD_FORCE_ASCII', 'KIMI_HUD_FORCE_UNICODE', 'KIMI_HUD_WORKER_IDLE_MS',
  ]) {
    if (typeof env[k] === 'string') out[k] = env[k];
  }
  return out;
}

export function isWorkerAlive(paths, now = Date.now()) {
  const { lockFile } = workerFiles(paths);
  try {
    const st = fs.statSync(lockFile);
    if (now - st.mtimeMs > LOCK_MAX_AGE_MS) return false;
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    return lock?.protocol === WORKER_PROTOCOL && typeof lock.pid === 'number';
  } catch {
    return false;
  }
}

export function ensureWorker(paths, env = process.env) {
  if (isWorkerAlive(paths)) return true;
  const { spawnLock } = workerFiles(paths);
  const now = Date.now();
  try {
    const st = fs.statSync(spawnLock);
    if (now - st.mtimeMs < SPAWN_LOCK_TTL_MS) return false;
    fs.rmSync(spawnLock, { force: true });
  } catch {}

  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(spawnLock, String(now), { flag: 'wx', mode: 0o600 });
  } catch {
    return false;
  }

  try {
    const child = spawn(process.execPath, workerSpawnArgs(paths), {
      // Keep CWD outside the plugin directory so Windows never locks the managed folder on upgrades.
      cwd: paths.dataDir,
      env: workerEnv(env, paths.dataDir),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function callWorkerOnce(paths, message, budgetMs) {
  const { queueDir } = workerFiles(paths);
  try { fs.mkdirSync(queueDir, { recursive: true }); } catch { return null; }
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}`;
  const reqPath = path.join(queueDir, `req-${id}.json`);
  const tmpPath = path.join(queueDir, `tmp-${id}`);
  const respPath = path.join(queueDir, `resp-${id}.json`);

  try {
    fs.writeFileSync(tmpPath, JSON.stringify(message), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, reqPath);
  } catch {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    return null;
  }

  const deadline = performance.now() + budgetMs;
  while (performance.now() < deadline) {
    try {
      if (fs.existsSync(respPath)) {
        const raw = fs.readFileSync(respPath, 'utf8');
        try { fs.rmSync(respPath, { force: true }); } catch {}
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !parsed.error) return parsed;
        return null;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 4));
  }
  return null;
}

export async function runViaWorkerReliable(paths, initPayload, probesData, timeoutMs = 8000) {
  const deadline = performance.now() + timeoutMs;
  const started = performance.now();
  let attempts = 0;
  while (performance.now() < deadline) {
    attempts++;
    ensureWorker(paths);
    const res = await callWorkerOnce(paths, { init: initPayload, probes: probesData }, 700);
    if (res) return { ...res, attempts, totalMs: performance.now() - started };
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('worker did not respond in time');
}

export async function shutdownWorker(paths) {
  const { lockFile } = workerFiles(paths);
  let token;
  try { token = JSON.parse(fs.readFileSync(lockFile, 'utf8')).token; } catch { return false; }
  const res = await callWorkerOnce(paths, { control: 'shutdown', token }, 1000);
  return Boolean(res?.ok);
}

const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]?|[\x00-\x08\x0a-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const SGR = /^\x1b\[[0-9;]*m$/;

export function terminalFilter(line) {
  return String(line).replace(ESCAPES, (seq) => (SGR.test(seq) ? seq : '')).replace(/[\r\n]/g, ' ');
}

function resolveColumns() {
  const fromEnv = Number.parseInt(process.env.COLUMNS ?? '', 10);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  try {
    if (process.stdout.isTTY && process.stdout.columns) return process.stdout.columns;
  } catch {}
  try {
    const fd = fs.openSync('/dev/tty', 'r+');
    const tty = ttyModule();
    const ws = new tty.WriteStream(fd);
    const cols = ws.columns;
    try { ws.destroy(); } catch {}
    try { fs.closeSync(fd); } catch {}
    if (Number.isFinite(cols) && cols > 0) return cols;
  } catch {}
  return null;
}
import tty from 'node:tty';
function ttyModule() { return tty; }

export function isHudDisabled(paths) {
  try {
    const cfg = JSON.parse(fs.readFileSync(paths.configJson, 'utf8'));
    return cfg?.disabled === true;
  } catch {
    return false;
  }
}

function cleanupStatusLineIfDisabled(paths) {
  try {
    const content = fs.readFileSync(paths.tuiToml, 'utf8');
    const next = removeStatusLineCommand(content, (v) => isOurStatusLineCommand(v, paths));
    if (next !== content) atomicWriteFile(paths.tuiToml, next, 0o600);
  } catch {}
}

export async function renderStatusline() {
  const paths = resolvePaths();
  if (process.env.KIMI_HUD_PTY_CHILD === '1') {
    // Inside the multi-line PTY wrapper: hand our snapshot to the outer host via cache and exit fast.
    const payload = await readStdin(process.stdin, 40);
    if (payload && typeof payload === 'object') {
      try {
        fs.mkdirSync(paths.cacheDir, { recursive: true });
        const target = path.join(paths.cacheDir, `pty-payload-${process.env.KIMI_HUD_PTY_TOKEN || process.ppid}.json`);
        const tmp = `${target}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
        fs.renameSync(tmp, target);
      } catch {}
    }
    process.stdout.write('kimi-code-hud multi-line active\n');
    process.exit(0);
  }
  if (process.env.KIMI_HUD_DISABLE === '1' || isHudDisabled(paths)) process.exit(1);
  if (!checkPluginEnabled(paths, ROOT)) {
    cleanupStatusLineIfDisabled(paths);
    process.exit(1);
  }
  const stdin = await readStdin(process.stdin, 50);
  const cols = resolveColumns();
  const effectiveStdin = stdin || {};
  const sessionDir = findSessionDir(effectiveStdin.sessionId, paths);
  const probes = createProbes({ stdin: effectiveStdin, paths, sessionDir });
  const probesData = await probes.get(ALL_PROBES);
  const initPayload = buildInitPayload({ stdin: effectiveStdin, paths, sessionDir });
  if (cols) initPayload.env.COLUMNS = String(cols);

  const budget = resolveWallMs();
  ensureWorker(paths);
  const result = await callWorkerOnce(paths, { init: initPayload, probes: probesData }, budget);
  if (!result || typeof result.line !== 'string') process.exit(1);
  const clean = terminalFilter(result.line).trimEnd();
  if (!clean) process.exit(1);
  process.stdout.write(`${clean}\n`);
  process.exit(0);
}

function makeDemoPayload(basePayload) {
  const tNow = Date.now();
  basePayload.sessionMeta = { title: '实现 kimi-code-hud 项目', createdAt: tNow - 12 * 60_000 };
  basePayload.envCounts = { agentsMd: 2, rules: 8, hooks: 12 };
  basePayload.demoGitStatus = {
    branch: 'main',
    isDirty: true,
    ahead: 2,
    behind: 1,
    lineDiff: { added: 128, deleted: 24 },
    fileStats: { modified: 4, added: 1, deleted: 0, untracked: 2, trackedFiles: [] },
  };
  basePayload.demoQuotaWindows = [
    { key: '5h', label: '5h', usedRatio: 0.25, resetAtMs: tNow + 3.6 * 3600_000 },
    { key: 'month', label: 'month', usedRatio: 0.58, resetAtMs: tNow + 4.2 * 86400_000 },
  ];
  basePayload.demoWire = {
    effort: 'high',
    tps: 42.5,
    sessionStartMs: tNow - 12 * 60_000,
    transcript: {
      tools: [
        { id: 't1', name: 'Read', target: '/src/a.ts', status: 'completed', startTime: tNow - 90000, endTime: tNow - 89000 },
        { id: 't2', name: 'Read', target: '/src/b.ts', status: 'completed', startTime: tNow - 88000, endTime: tNow - 87000 },
        { id: 't3', name: 'Read', target: '/src/c.ts', status: 'completed', startTime: tNow - 86000, endTime: tNow - 85000 },
        { id: 't4', name: 'Grep', target: 'auth', status: 'completed', startTime: tNow - 80000, endTime: tNow - 79000 },
        { id: 't5', name: 'Edit', target: '/data/code/github/kimi-code-hud/src/auth.ts', status: 'running', startTime: tNow - 4000 },
      ],
      skills: ['check-kimi-code-docs', 'ponytail'],
      mcpServers: ['kimi-cu', 'codegraph', 'amap-maps'],
      mcpErrors: [],
      agents: [
        { id: 'a1', type: 'explore', effort: 'high', description: 'Finding auth code paths', status: 'running', startTime: tNow - 125000 },
        { id: 'a2', type: 'coder', description: 'Write unit tests', status: 'running', startTime: tNow - 12000 },
      ],
      todos: [
        { content: '搭建插件骨架', status: 'completed' },
        { content: '实现权限笼与入口', status: 'completed' },
        { content: '完善全量状态渲染组件', status: 'in_progress' },
        { content: '编写单元测试', status: 'pending' },
        { content: '本机 kimi 实测', status: 'pending' },
      ],
      sessionStart: new Date(tNow - 12 * 60_000).toISOString(),
      lastAssistantResponseAt: new Date(tNow - 3000).toISOString(),
      sessionTokens: { inputTokens: 68000, outputTokens: 12400, cacheCreationTokens: 42000, cacheReadTokens: 950000 },
      compactionCount: 1,
      contextTokens: 335544,
      lastAssistantModel: 'k3.2-flash',
    },
  };
  return basePayload;
}

function findLatestSessionDir(paths) {
  try {
    let best = null;
    let bestMtime = 0;
    for (const wd of fs.readdirSync(paths.sessionsRoot, { withFileTypes: true })) {
      if (!wd.isDirectory() || !wd.name.startsWith('wd_')) continue;
      const wdPath = path.join(paths.sessionsRoot, wd.name);
      for (const ses of fs.readdirSync(wdPath, { withFileTypes: true })) {
        if (!ses.isDirectory()) continue;
        const wire = path.join(wdPath, ses.name, 'agents', 'main', 'wire.jsonl');
        try {
          const st = fs.statSync(wire);
          if (st.mtimeMs > bestMtime) { bestMtime = st.mtimeMs; best = path.join(wdPath, ses.name); }
        } catch {}
      }
    }
    return best;
  } catch {
    return null;
  }
}

async function renderOnceForView({ paths, stdin, sessionDir, hudConfigPatch = {}, demo = false, columns }) {
  const probes = createProbes({ stdin, paths, sessionDir });
  const probesData = await probes.get(ALL_PROBES);
  const initPayload = buildInitPayload({ stdin, paths, sessionDir });
  initPayload.hudConfig = { ...initPayload.hudConfig, ...hudConfigPatch };
  initPayload.env.COLUMNS = String(columns);
  if (demo) makeDemoPayload(initPayload);
  return runViaWorkerReliable(paths, initPayload, probesData, 10000);
}

async function cmdPreview(args) {
  const paths = resolvePaths();
  const cwd = process.cwd();
  const columns = resolveColumns() || 200;
  const layout = args.includes('--compact') ? 'compact' : 'expanded';
  const stdin = { model: 'K3.2 Flash', cwd, gitBranch: 'main', permissionMode: 'yolo', planMode: false, contextTokens: 335544, maxContextTokens: 1048576, contextUsage: 0.32, sessionId: 'demo-session', version: '2.10.2' };

  const res = await renderOnceForView({ paths, stdin, sessionDir: null, hudConfigPatch: { lineLayout: layout }, demo: true, columns });
  process.stdout.write(`=== ${layout} — 多行面板预览 (${Math.round(res.totalMs)}ms, cols=${columns}) ===\n`);
  if (process.env.KIMI_HUD_DEBUG && res.stderr) process.stderr.write(res.stderr);
  process.stdout.write(`${(res.lines || []).join('\n')}\n\n`);
  process.stdout.write(`--- 嵌入 kimi 原生 status_line 效果 ---\n${res.line}\n`);
}

async function cmdWatch(args) {
  const paths = resolvePaths();
  const sessionDir = findLatestSessionDir(paths);
  const columns = resolveColumns() || process.stdout.columns || 160;
  const stdin = { model: 'K3.2 Flash', cwd: process.cwd(), gitBranch: null, permissionMode: 'yolo', planMode: false, contextTokens: 0, maxContextTokens: 1048576, sessionId: sessionDir ? path.basename(sessionDir) : 'watch', version: '2.10.2' };

  for (let i = 0; i < 3 || !args.includes('--once'); i++) {
    try {
      const res = await renderOnceForView({ paths, stdin, sessionDir, columns });
      process.stdout.write(`\x1b[H\x1b[2J${(res.lines || []).join('\n')}\n\n  \x1b[2mkimi-code-hud watch · 多行实时面板 · Ctrl+C 退出\x1b[0m\n`);
    } catch (err) {
      if (process.env.KIMI_HUD_DEBUG) process.stderr.write(String(err?.message || err) + '\n');
    }
    if (args.includes('--once')) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function cmdDoctor() {
  const paths = resolvePaths();
  const lines = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeMinor = Number(process.versions.node.split('.')[1]);
  const nodeOk = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 18);
  lines.push(`Node.js: v${process.versions.node} (${nodeOk ? 'OK' : 'TOO OLD, need >= 22.18.0'})`);
  lines.push(`Plugin root: ${paths.root}`);
  lines.push(`KIMI_CODE_HOME: ${paths.kimiHome}`);
  lines.push(`HUD config: ${paths.configJson} ${fs.existsSync(paths.configJson) ? '(exists)' : '(default)'}`);

  let tuiContent = '';
  try { tuiContent = fs.readFileSync(paths.tuiToml, 'utf8'); } catch {}
  const cmd = inspectStatusLineCommand(tuiContent);
  const expected = statusLineCommandFor(paths);
  lines.push(`tui.toml status_line.command: ${cmd.kind === 'parsed' ? cmd.value : cmd.kind}`);
  lines.push(`Expected command: ${expected}`);

  const endpoint = resolveQuotaEndpointForPaths(paths);
  lines.push(`Quota endpoint: ${endpoint ? endpoint.usagesUrl : 'disabled/non-official'}`);
  const snap = readQuotaCache(paths, endpoint);
  lines.push(`Quota cache: ${snap ? `age ${Math.round(snap.ageMs / 1000)}s` : 'empty (refreshes on next frame)'}`);

  const stdin = {
    model: 'K3.2 Flash', cwd: ROOT, gitBranch: 'main', permissionMode: 'yolo', planMode: false,
    contextUsage: 0.12, contextTokens: 125829, maxContextTokens: 1048576,
    sessionId: 'doctor-probe', version: process.env.KIMI_CODE_VERSION || '2.10.2',
  };
  const probes = createProbes({ stdin, paths, sessionDir: null });
  const probesData = await probes.get(ALL_PROBES);
  const initPayload = buildInitPayload({ stdin, paths, sessionDir: null });

  try {
    const first = await runViaWorkerReliable(paths, initPayload, probesData, 10000);
    const warm = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const res = await runViaWorkerReliable(paths, initPayload, probesData, 5000);
      warm.push(Math.round(performance.now() - t0));
      if (i === 4) lines.push(`Worker render sample: ${res.line.replace(/\x1b\[[0-9;]*m/g, '')}`);
    }
    const sorted = [...warm].sort((a, b) => a - b);
    lines.push(`Worker cold start + first render: ${Math.round(first.totalMs)}ms`);
    lines.push(`Worker round-trip IPC + render (5x): ${warm.join(', ')} ms (median ${sorted[2]}ms)`);
    lines.push(`Worker permission mode: --permission (isolated; worker idle timeout 90s)`);
  } catch (err) {
    lines.push(`Worker render: FAILED — ${err?.message || err}`);
    process.exitCode = 1;
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exit(process.exitCode || 0);
}

function setConfigValue(args) {
  const paths = resolvePaths();
  let config = {};
  try { config = JSON.parse(fs.readFileSync(paths.configJson, 'utf8')); } catch {}
  if (args.preset) config.preset = args.preset;
  if (args.off !== undefined) {
    config.disabled = args.off;
  }
  for (const assignment of args.sets) {
    const idx = assignment.indexOf('=');
    if (idx <= 0) continue;
    const keyPath = assignment.slice(0, idx).split('.').filter(Boolean);
    let raw = assignment.slice(idx + 1);
    let value;
    try { value = JSON.parse(raw); } catch {
      value = raw.includes(',') ? raw.split(',').map((s) => s.trim()).filter(Boolean) : raw;
    }
    let target = config;
    for (const k of keyPath.slice(0, -1)) {
      if (!target[k] || typeof target[k] !== 'object') target[k] = {};
      target = target[k];
    }
    target[keyPath[keyPath.length - 1]] = value;
  }
  atomicWriteFile(paths.configJson, `${JSON.stringify(config, null, 2)}\n`, 0o600);
  process.stdout.write(`Saved ${paths.configJson}\n`);

  if (args.on || args.off === false) {
    const tui = fs.existsSync(paths.tuiToml) ? fs.readFileSync(paths.tuiToml, 'utf8') : '';
    atomicWriteFile(paths.tuiToml, setStatusLineCommand(tui, statusLineCommandFor(paths)), 0o600);
  } else if (args.off) {
    const tui = fs.existsSync(paths.tuiToml) ? fs.readFileSync(paths.tuiToml, 'utf8') : '';
    atomicWriteFile(paths.tuiToml, removeStatusLineCommand(tui, (v) => isOurStatusLineCommand(v, paths)), 0o600);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    await renderStatusline();
    return;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`kimi-code-hud — statusline HUD for Kimi Code CLI

Usage:
  node hud.mjs                     Render the status line (reads JSON snapshot from stdin)
  node hud.mjs --preview [--compact]  Show multi-line preview and embedded status line
  node hud.mjs --watch [--once]     Live multi-line status panel (Ctrl+C to exit)
  node hud.mjs --doctor            Run diagnostics and test the permission cage
  node hud.mjs --preset <name>     Set layout preset: expanded | compact | minimal
  node hud.mjs --set k=v [...]     Update ~/.kimi-code-hud/config.json (e.g. usageValue=used language=zh)
  node hud.mjs --on | --off        Enable or disable the HUD in tui.toml
  node hud.mjs --refresh-quota     Refresh the Kimi subscription quota cache now
`);
    return;
  }
  if (argv.includes('--preview')) {
    await cmdPreview(argv);
    return;
  }
  if (argv.includes('--watch')) {
    await cmdWatch(argv);
    return;
  }
  if (argv.includes('--doctor')) {
    await cmdDoctor();
    return;
  }
  if (argv.includes('--refresh-quota')) {
    const res = await refreshQuotaNow(resolvePaths());
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return;
  }
  const presetIdx = argv.indexOf('--preset');
  const sets = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--set') continue;
    for (let j = i + 1; j < argv.length && !argv[j].startsWith('--'); j++) {
      if (argv[j].includes('=') && !sets.includes(argv[j])) sets.push(argv[j]);
    }
  }
  if (presetIdx !== -1 || sets.length > 0 || argv.includes('--on') || argv.includes('--off')) {
    setConfigValue({
      preset: presetIdx !== -1 ? argv[presetIdx + 1] : undefined,
      sets,
      on: argv.includes('--on'),
      off: argv.includes('--off') ? true : undefined,
    });
    return;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    if (process.env.KIMI_HUD_DEBUG) process.stderr.write(`${err?.stack || err}\n`);
    process.exit(1);
  });
}
