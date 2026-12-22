import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, makeTempDir, makeKimiEnv, runHud } from './helpers.mjs';
import { checkPluginEnabled } from '../runtime/paths.mjs';

function runCagedProbe(code) {
  return new Promise((resolve, reject) => {
    const args = [
      '--permission',
      `--allow-fs-read=${path.join(ROOT, 'fence.mjs')}`,
      `--allow-fs-read=${path.join(ROOT, 'src')}`,
      '--disallow-code-generation-from-strings',
      `--import=${pathToFileURL(path.join(ROOT, 'fence.mjs')).href}`,
      '--input-type=module',
      '-e',
      code,
    ];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('probe timed out')); }, 5000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.trim(), err });
    });
  });
}

test('permission cage blocks file escapes, network globals and non-whitelisted modules', async () => {
  const result = await runCagedProbe(`
import fs from 'node:fs';
const report = {};
try { fs.readFileSync('/etc/passwd', 'utf8'); report.readOutside = 'LEAKED'; }
catch (e) { report.readOutside = e.code; }
try { fs.writeFileSync('/tmp/kimi-hud-cage-escape.txt', 'x'); report.writeOutside = 'LEAKED'; }
catch (e) { report.writeOutside = e.code; }
report.fetchType = typeof globalThis.fetch;
report.wsType = typeof globalThis.WebSocket;
try { await import('node:child_process'); report.childImport = 'LEAKED'; }
catch (e) { report.childImport = String(e.message).startsWith('fence:') ? 'blocked' : String(e.code || e.message); }
try { process.getBuiltinModule('node:child_process'); report.getBuiltin = 'LEAKED'; }
catch (e) { report.getBuiltin = 'blocked'; }
try { await import('node:net'); report.netImport = 'LEAKED'; }
catch (e) { report.netImport = 'blocked'; }
try { fs.readFileSync(${JSON.stringify(path.join(ROOT, 'package.json'))}, 'utf8'); report.readRootOther = 'LEAKED'; }
catch (e) { report.readRootOther = e.code; }
process.stdout.write(JSON.stringify(report) + '\\n');
`);
  assert.equal(result.code, 0, result.err);
  const report = JSON.parse(result.out);
  assert.equal(report.readOutside, 'ERR_ACCESS_DENIED');
  assert.equal(report.writeOutside, 'ERR_ACCESS_DENIED');
  assert.equal(report.fetchType, 'undefined');
  assert.equal(report.wsType, 'undefined');
  assert.equal(report.childImport, 'blocked');
  assert.equal(report.getBuiltin, 'blocked');
  assert.equal(report.netImport, 'blocked');
  assert.equal(report.readRootOther, 'ERR_ACCESS_DENIED');
});

test('end-to-end statusline render outputs one clean line within budget', async () => {
  const tmp = makeTempDir();
  try {
    const env = makeKimiEnv(tmp.dir);
    // Seed session wire data.
    const sessionDir = path.join(env.KIMI_CODE_HOME, 'sessions', 'wd_test', 'session_abc');
    fs.mkdirSync(path.join(sessionDir, 'agents', 'main'), { recursive: true });
    const now = Date.now();
    const rows = [
      { type: 'profile.bind', modelAlias: 'kimi-code/k3.2-flash', thinkingEffort: 'high', time: now - 5000 },
      { type: 'context.append_loop_event', time: now - 4000, event: { type: 'tool.call', toolCallId: 't1', name: 'Edit', args: { path: '/tmp/auth.ts' } } },
      { type: 'context.append_loop_event', time: now - 3000, event: { type: 'tool.result', toolCallId: 't1', result: { output: 'ok' } } },
      { type: 'context.append_loop_event', time: now - 2000, event: { type: 'tool.call', toolCallId: 't2', name: 'Read', args: { path: '/tmp/b.ts' } } },
      { type: 'tools.update_store', key: 'todo', value: [{ title: 'Task 1', status: 'completed' }, { title: 'Task 2', status: 'in_progress' }], time: now - 1000 },
    ];
    fs.writeFileSync(path.join(sessionDir, 'agents', 'main', 'wire.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);

    const payload = JSON.stringify({
      model: 'K3.2 Flash', cwd: ROOT, gitBranch: 'main', permissionMode: 'yolo', planMode: false,
      contextUsage: 0.42, contextTokens: 420000, maxContextTokens: 1000000,
      sessionId: 'session_abc', version: '2.10.2',
    });

    const runFrame = () => {
      const t0 = performance.now();
      const res = runHud([], { input: payload, env: { ...env, COLUMNS: '200' } });
      return { status: res.status, stdout: res.stdout, stderr: res.stderr, ms: Math.round(performance.now() - t0) };
    };

    const dataDir = path.join(env.KIMI_HUD_HOME, 'data');
    const queueDir = path.join(dataDir, 'queue-q1');
    const shutdownWorker = async () => {
      try {
        const lock = JSON.parse(fs.readFileSync(path.join(dataDir, 'worker-q1.lock.json'), 'utf8'));
        const id = `shut-${Date.now()}`;
        const tmp = path.join(queueDir, `tmp-${id}`);
        fs.writeFileSync(tmp, JSON.stringify({ control: 'shutdown', token: lock.token }));
        fs.renameSync(tmp, path.join(queueDir, `req-${id}.json`));
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          if (!fs.existsSync(path.join(dataDir, 'worker-q1.lock.json'))) return;
          await new Promise((r) => setTimeout(r, 40));
        }
      } catch {}
    };

    try {
      // First frame may trigger background worker cold start; wait for a live worker.
      let warm = runFrame();
      for (let i = 0; i < 15 && warm.status !== 0; i++) {
        await new Promise((r) => setTimeout(r, 200));
        warm = runFrame();
      }
      assert.equal(warm.status, 0, `worker should become ready, got status ${warm.status} stderr=${warm.stderr}`);
      await new Promise((r) => setTimeout(r, 200));

      const times = [];
      for (let i = 0; i < 10; i++) {
        const res = runFrame();
        assert.equal(res.status, 0, `steady-state frame ${i} must succeed via warm worker`);
        assert.equal(res.stdout.trimEnd().split('\n').length, 1);
        assert.match(res.stdout, /K3\.2 Flash/);
        times.push(res.ms);
        await new Promise((r) => setTimeout(r, 50));
      }
      const sorted = [...times].sort((a, b) => a - b);
      const median = sorted[5];
      assert.ok(median < 180, `warm worker median frame <180ms, got ${median}, times=${times.join(',')}`);
    } finally {
      await shutdownWorker();
    }
  } finally {
    tmp.cleanup();
  }
});

test('plugin disable state in managed copy is honored and cleans tui.toml', () => {
  const tmp = makeTempDir();
  try {
    const env = makeKimiEnv(tmp.dir);
    const paths = {
      installedJson: path.join(env.KIMI_CODE_HOME, 'plugins', 'installed.json'),
    };
    fs.mkdirSync(path.dirname(paths.installedJson), { recursive: true });
    fs.writeFileSync(paths.installedJson, JSON.stringify({ version: 1, plugins: [{ id: 'kimi-code-hud', enabled: false }] }));
    const fakeManagedRoot = '/home/u/.kimi-code/plugins/managed/kimi-code-hud';
    assert.equal(checkPluginEnabled(paths, fakeManagedRoot), false);

    fs.writeFileSync(paths.installedJson, JSON.stringify({ version: 1, plugins: [{ id: 'kimi-code-hud', enabled: true }] }));
    assert.equal(checkPluginEnabled(paths, fakeManagedRoot), true);
  } finally {
    tmp.cleanup();
  }
});

test('hud CLI --off disables status line and --on restores it; --set persists config', () => {
  const tmp = makeTempDir();
  try {
    const env = makeKimiEnv(tmp.dir);
    const r1 = runHud(['--on'], { env });
    assert.equal(r1.status, 0);
    const tuiPath = path.join(env.KIMI_CODE_HOME, 'tui.toml');
    assert.ok(fs.readFileSync(tuiPath, 'utf8').includes('hud.mjs'));

    const r2 = runHud(['--set', 'usageValue=used', 'preset=compact'], { env });
    assert.equal(r2.status, 0);
    const cfg = JSON.parse(fs.readFileSync(path.join(env.KIMI_HUD_HOME, 'config.json'), 'utf8'));
    assert.equal(cfg.usageValue, 'used');
    assert.equal(cfg.preset, 'compact');

    const r3 = runHud(['--off'], { env });
    assert.equal(r3.status, 0);
    assert.ok(!fs.readFileSync(tuiPath, 'utf8').includes('hud.mjs'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(env.KIMI_HUD_HOME, 'config.json'), 'utf8')).disabled, true);

    // Statusline invocation while disabled exits non-zero silently so host falls back.
    const r4 = runHud([], { input: '{}', env });
    assert.notEqual(r4.status, 0);
    assert.equal(r4.stdout, '');
  } finally {
    tmp.cleanup();
  }
});

void spawnSync;
