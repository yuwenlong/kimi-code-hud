#!/usr/bin/env node
// Capability owner and statusline entry point.
// Spawns src/main.ts inside `node --permission` + fence.mjs and serves its bounded probes.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { resolvePaths, statusLineCommandFor, isOurStatusLineCommand, checkPluginEnabled } from './runtime/paths.mjs';
import { inspectStatusLineCommand, setStatusLineCommand, removeStatusLineCommand, atomicWriteFile } from './runtime/toml.mjs';
import { refreshQuotaNow, readQuotaCache, resolveQuotaEndpointForPaths } from './runtime/quota-refresh.mjs';
import { findSessionDir, computeCageGrants, createProbes, buildInitPayload } from './collector.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OWNER_START = performance.now();
// Host hard deadline is 300ms from spawn of `sh -c ...`; cap total owner+cage wall time at 275ms.
const TOTAL_BUDGET_MS = 275;
export const DEFAULT_WALL_MS = 235;
const MAX_STDOUT_BYTES = 256 * 1024;
const MAX_STDIN_BYTES = 1024 * 1024;

export function resolveWallMs(env = process.env) {
  const raw = Number.parseInt(env.KIMI_HUD_TIMEOUT_MS ?? '', 10);
  const requested = Number.isInteger(raw) && raw > 0 ? Math.min(265, Math.max(60, raw)) : DEFAULT_WALL_MS;
  const remaining = Math.floor(TOTAL_BUDGET_MS - (performance.now() - OWNER_START));
  return Math.max(60, Math.min(requested, remaining));
}

export function readStdin(stream = process.stdin, timeoutMs = 80) {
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

export function cageArgs({ grants, audit = false, entry = path.join(ROOT, 'src', 'main.ts') }) {
  return [
    audit ? '--permission-audit' : '--permission',
    ...grants.read.map((p) => `--allow-fs-read=${p}`),
    ...grants.write.map((p) => `--allow-fs-write=${p}`),
    '--disallow-code-generation-from-strings',
    `--import=${pathToFileURL(path.join(ROOT, 'fence.mjs')).href}`,
    entry,
  ];
}

export function runCage({ initPayload, grants, probes, wallMs = DEFAULT_WALL_MS, audit = false, entry }) {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    let child;
    try {
      child = spawn(process.execPath, cageArgs({ grants, audit, entry }), {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH || '',
          HOME: process.env.HOME || '',
          USERPROFILE: process.env.USERPROFILE || '',
          SystemRoot: process.env.SystemRoot || '',
          TZ: process.env.TZ || '',
          LANG: process.env.LANG || '',
          LC_ALL: process.env.LC_ALL || '',
          NO_COLOR: process.env.NO_COLOR || '',
          TERM: process.env.TERM || '',
          COLUMNS: process.env.COLUMNS || '',
          KIMI_HUD_FORCE_ASCII: process.env.KIMI_HUD_FORCE_ASCII || '',
          KIMI_HUD_FORCE_UNICODE: process.env.KIMI_HUD_FORCE_UNICODE || '',
          KIMI_HUD_NO_COLOR: process.env.KIMI_HUD_NO_COLOR || '',
          KIMI_HUD_THEME: process.env.KIMI_HUD_THEME || '',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let buffered = '';
    let bytes = 0;
    let stderrTail = '';
    let auditReport = [];

    const cleanup = (kill) => {
      clearTimeout(timer);
      if (kill) {
        try { child.kill('SIGKILL'); } catch {}
      }
      try { child.stdin?.end(); } catch {}
      try { child.stdin?.destroy(); } catch {}
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      try { child.unref(); } catch {}
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup(true);
      reject(new Error(`cage timed out after ${wallMs}ms`));
    }, wallMs);

    const send = (msg) => {
      try {
        if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(`${JSON.stringify(msg)}\n`);
      } catch {}
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {});
    child.stderr.on('error', () => {});
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-8192);
    });
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > MAX_STDOUT_BYTES) {
        settled = true;
        cleanup(true);
        reject(new Error('cage output too large'));
        return;
      }
      buffered += chunk;
      let nl = buffered.indexOf('\n');
      while (nl !== -1) {
        const rawLine = buffered.slice(0, nl);
        buffered = buffered.slice(nl + 1);
        let msg;
        try {
          msg = JSON.parse(rawLine);
        } catch {
          continue;
        }
        if (typeof msg?.line === 'string') {
          settled = true;
          cleanup(false);
          const elapsedMs = performance.now() - startedAt;
          resolve({ line: msg.line, elapsedMs, stderr: stderrTail, audit: auditReport });
          return;
        }
        if (Number.isSafeInteger(msg?.id) && Array.isArray(msg.ask)) {
          Promise.resolve(probes.get(msg.ask)).then((answers) => send({ id: msg.id, answers }));
        }
        nl = buffered.indexOf('\n');
      }
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup(false);
      reject(err);
    });
    child.on('close', (code) => {
      const m = /^kimi-code-hud audit (.*)$/m.exec(stderrTail);
      if (m) {
        try { auditReport = JSON.parse(m[1]); } catch {}
      }
      if (settled) return;
      settled = true;
      cleanup(false);
      reject(new Error(`cage exited ${code}: ${stderrTail.slice(-300)}`));
    });
    send({ type: 'init', ...initPayload });
  });
}

const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]?|[\x00-\x08\x0a-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const SGR = /^\x1b\[[0-9;]*m$/;

/** Keep SGR colour sequences only; strip every other control/escape/bidi character. */
export function terminalFilter(line) {
  return String(line).replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]?|[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (seq) => (SGR.test(seq) ? seq : '')).replace(/[\r\n]/g, ' ');
}

function resolveColumns() {
  const fromEnv = Number.parseInt(process.env.COLUMNS ?? '', 10);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  try {
    if (process.stdout.isTTY && process.stdout.columns) return process.stdout.columns;
  } catch {}
  try {
    const fd = fs.openSync('/dev/tty', 'r+');
    const tty = requireTty();
    const ws = new tty.WriteStream(fd);
    const cols = ws.columns;
    try { ws.destroy(); } catch {}
    try { fs.closeSync(fd); } catch {}
    if (Number.isFinite(cols) && cols > 0) return cols;
  } catch {}
  return null;
}
import tty from 'node:tty';
function requireTty() { return tty; }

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
  if (process.env.KIMI_HUD_DISABLE === '1' || isHudDisabled(paths)) process.exit(1);
  if (!checkPluginEnabled(paths, ROOT)) {
    cleanupStatusLineIfDisabled(paths);
    process.exit(1);
  }
  const stdin = await readStdin();
  const cols = resolveColumns();
  const effectiveStdin = stdin || {};
  const sessionDir = findSessionDir(effectiveStdin.sessionId, paths);
  const grants = computeCageGrants(paths, sessionDir);
  const probes = createProbes({ stdin: effectiveStdin, paths, sessionDir });
  const initPayload = buildInitPayload({ stdin: effectiveStdin, paths, sessionDir });
  if (cols) initPayload.env.COLUMNS = String(cols);

  const result = await runCage({ initPayload, grants, probes, wallMs: resolveWallMs() });
  const clean = terminalFilter(result.line).trimEnd();
  if (!clean) process.exit(1);
  process.stdout.write(`${clean}\n`);
  process.exit(0);
}

async function cmdPreview(args) {
  const paths = resolvePaths();
  const demoStdin = {
    model: 'K3.2 Flash',
    cwd: '/data/code/github/kimi-code-hud',
    gitBranch: 'main',
    permissionMode: 'yolo',
    planMode: false,
    contextUsage: 0.32,
    contextTokens: 335544,
    maxContextTokens: 1048576,
    sessionId: args.sessionId || 'demo-session',
    version: '2.10.2',
  };
  const stdin = (await readStdin(process.stdin, 60)) || demoStdin;
  const sessionDir = findSessionDir(stdin.sessionId, paths);
  const grants = computeCageGrants(paths, sessionDir);
  const probes = createProbes({ stdin, paths, sessionDir });
  const basePayload = buildInitPayload({ stdin, paths, sessionDir });
  const cols = resolveColumns() || 180;
  basePayload.env.COLUMNS = String(cols);
  basePayload.demoQuota = {
    data: {
      usages: {
        limit_5h: { used_ratio: 0.24, reset_time: new Date(Date.now() + 3.6 * 3600_000).toISOString() },
        limit_7d: { used_ratio: 0.58, reset_time: new Date(Date.now() + 4.2 * 86400_000).toISOString() },
      },
    },
    fetchedAt: Date.now(),
    ageMs: 1000,
  };
  basePayload.demoGit = {
    status: '# branch.oid 1234567890abcdef\0# branch.head main\0# branch.ab +1 -0\0!1 .M N... 100644 100644 100644 1111111 2222222 src/main.ts\0? README_zh.md\0',
    numstat: '12\t3\tsrc/main.ts\0',
  };
  const tNow = Date.now();
  basePayload.demoWire = {
    runningTools: [{ name: 'Edit', target: 'src/auth.ts', since: tNow - 4000 }],
    completedCounts: [['Read', 3], ['Grep', 2], ['Bash', 2]],
    errorCount: 0,
    skills: ['check-kimi-code-docs', 'ponytail'],
    mcpServers: ['kimi-cu', 'codegraph'],
    mcpErrors: [],
    mcpCalls: 3,
    agents: [
      { id: 'a1', name: 'explore', description: 'Finding auth code paths', effort: 'high', status: 'running', startTime: tNow - 125000 },
      { id: 'a2', name: 'coder', description: 'Write unit tests', effort: 'high', status: 'running', startTime: tNow - 12000 },
    ],
    todos: [
      { content: '搭建插件骨架', status: 'completed' },
      { content: '实现权限笼与入口', status: 'completed' },
      { content: '实现 wire 解析与渲染', status: 'in_progress' },
      { content: '编写单元测试', status: 'pending' },
      { content: '本机 kimi 实测', status: 'pending' },
    ],
    usage: { input: 18000, output: 12400, cacheRead: 950000, cacheCreation: 42000 },
    tps: 46.2,
    modelAlias: 'kimi-code/k3.2-flash',
    effort: 'high',
    activeTurnSince: tNow - 15000,
  };

  const presets = args.presets || ['expanded', 'compact', 'minimal'];
  for (const preset of presets) {
    const init = { ...basePayload, hudConfig: { ...basePayload.hudConfig, preset } };
    const t0 = performance.now();
    const res = await runCage({ initPayload: init, grants, probes, wallMs: 2000 });
    process.stdout.write(`${preset} (${Math.round(performance.now() - t0)}ms, cols=${cols}):\n`);
    process.stdout.write(`${res.line}\n\n`);
  }
}

function cmdDoctor() {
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
    model: 'K3.2 Flash', cwd: ROOT, gitBranch: null, permissionMode: 'yolo', planMode: false,
    contextUsage: 0.12, contextTokens: 125829, maxContextTokens: 1048576,
    sessionId: 'doctor-probe', version: process.env.KIMI_CODE_VERSION || '2.10.2',
  };
  const grants = computeCageGrants(paths, null);
  const probes = createProbes({ stdin, paths, sessionDir: null });
  const initPayload = buildInitPayload({ stdin, paths, sessionDir: null });

  const canAudit = Number(process.versions.node.split('.')[0]) >= 24;
  return runCage({ initPayload, grants, probes, wallMs: 3000, audit: canAudit }).then((res) => {
    const outside = (res.audit || []).filter((entry) => !entry.startsWith('FileSystemRead'));
    lines.push(`Cage render: OK in ${Math.round(res.elapsedMs)}ms`);
    lines.push(`Cage output: ${res.line}`);
    lines.push(canAudit
      ? `Permission audit outside-cage ops: ${outside.length ? outside.join(', ') : 'none'}`
      : 'Permission audit: skipped on Node <24 (requires --permission-audit); enforcement active via --permission');
    process.stdout.write(`${lines.join('\n')}\n`);
    return lines;
  }, (err) => {
    lines.push(`Cage render: FAILED — ${err?.message || err}`);
    process.stdout.write(`${lines.join('\n')}\n`);
    process.exitCode = 1;
    return lines;
  });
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
  node hud.mjs --preview           Render sample output for expanded / compact / minimal presets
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
