import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRenderContext } from '../src/adapter.ts';
import { renderLines } from '../src/render/index.ts';
import { buildSingleLine } from '../src/single-line.ts';
import { stripAnsi, visibleWidth } from '../src/render/ansi.ts';

function makeContext(lang = 'zh-Hans', hudOverride = {}, onlyMonth = false) {
  const now = Date.now();
  const init = {
    stdin: { model: 'K3.2 Flash', cwd: '/data/code/my-project', gitBranch: 'main', contextTokens: 320000, maxContextTokens: 1048576, contextUsage: 0.32, sessionId: 's', version: '2.10.2' },
    modelConfig: {
      models: { 'kimi-code/k3.2-flash': { provider: 'managed:kimi-code', model: 'k3.2-flash', displayName: 'K3.2 Flash' } },
      providers: { 'managed:kimi-code': { baseUrl: 'https://api.kimi.com/coding/v1' } },
    },
    sessionMeta: { title: '测试会话标题', createdAt: now - 600_000 },
    memory: { totalBytes: 40 * 1024 ** 3, usedBytes: 16.8 * 1024 ** 3, freeBytes: 23.2 * 1024 ** 3, usedPercent: 42 },
    envCounts: { agentsMd: 2, rules: 8, hooks: 6 },
  };
  const wire = {
    effort: 'high',
    tps: 45.25,
    sessionStartMs: now - 600_000,
    transcript: {
      tools: [
        { id: '1', name: 'Read', status: 'completed', startTime: new Date(now - 9000), endTime: new Date(now - 8000) },
        { id: '2', name: 'Read', status: 'completed', startTime: new Date(now - 7000), endTime: new Date(now - 6000) },
        { id: '3', name: 'Edit', target: '/data/code/my-project/auth.ts', status: 'running', startTime: new Date(now - 5000) },
      ],
      skills: ['story'],
      mcpServers: ['chrome-devtools'],
      mcpErrors: [],
      agents: [{ id: 'a1', type: 'explore', description: '查登录代码', status: 'running', startTime: new Date(now - 3000) }],
      todos: [{ content: '修复鉴权', status: 'in_progress' }, { content: '补测试', status: 'pending' }],
      sessionTokens: { inputTokens: 10000, outputTokens: 2000, cacheCreationTokens: 1000, cacheReadTokens: 50000 },
      compactionCount: 1,
      lastAssistantModel: 'k3.2-flash',
    },
  };
  const git = { branch: 'main', isDirty: true, ahead: 1, behind: 0 };
  const quotaWindows = [
    ...(onlyMonth ? [] : [{ key: '5h', label: '5h', usedRatio: 0.25, resetAtMs: now + 3600_000 }]),
    { key: 'month', label: 'month', usedRatio: 0.6, resetAtMs: now + 20 * 86400_000 },
  ];
  return buildRenderContext({
    init,
    hudConfigRaw: { language: lang, ...hudOverride },
    wire,
    gitStatus: git,
    quotaWindows,
    columns: 220,
  });
}

test('original claude-hud renderLines produces 1:1 components including RAM, speed and usage', () => {
  const ctx = makeContext('zh-Hans');
  const lines = renderLines(ctx, null, Date.now()).map((l) => stripAnsi(l).trim());
  const all = lines.join('\n');
  assert.match(all, /\[K3\.2 Flash ◑ high\]/);
  assert.match(all, /git:\(main\* ↑1\)/);
  assert.match(all, /测试会话标题/);
  assert.match(all, /输出: 45\.3 tok\/s/, 'original zh-Hans speed label + tok/s');
  assert.match(all, /上下文/);
  assert.match(all, /5h: 25%/);
  assert.match(all, /总量: 60%/);
  assert.doesNotMatch(all, /7d:/);
  assert.match(all, /内存/);
  assert.match(all, /17 GB \/ 40 GB \(42%\)/);
  assert.match(all, /2 AGENTS\.md/);
  assert.match(all, /◐ Edit:/);
  assert.match(all, /✓ Read ×2/);
  assert.match(all, /Skills \(1\)/);
  assert.match(all, /◐ explore/);
  assert.match(all, /▸ 修复鉴权 \(0\/2\)/);
  assert.match(all, /压缩次数: 1/);
});

test('english locale matches claude-hud strings verbatim', () => {
  const ctx = makeContext('en', { display: { usageCompact: false, usageValue: 'percent' } });
  const lines = renderLines(ctx, null, Date.now()).map((l) => stripAnsi(l).trim()).join('\n');
  assert.match(lines, /\[K3\.2 Flash ◑ high\]/);
  assert.match(lines, /Context/);
  assert.match(lines, /Usage 5h|5h|Usage/);
  assert.match(lines, /Approx RAM/);
  assert.match(lines, /out: 45\.3 tok\/s/, 'original en speed label');
  assert.match(lines, /Skills \(1\)/);
});

test('single-line merge keeps original segments and never emits newline', () => {
  for (const width of [80, 120, 160, 200, 240]) {
    const ctx = makeContext('zh-Hans');
    const line = buildSingleLine(ctx, width, Date.now());
    assert.ok(!line.includes('\n'));
    assert.ok(line.length > 0);
  }
  const wide = buildSingleLine(makeContext('zh-Hans'), 2000, Date.now());
  assert.match(stripAnsi(wide), /输出: 45\.3 tok\/s/);
  assert.match(stripAnsi(wide), /内存/);
});

test('month-only window renders without double labels across compact and bar modes', () => {
  for (const [lang, expectedLabel] of [['zh-Hans', '总量'], ['en', 'Total']]) {
    for (const display of [
      { usageCompact: true },
      { usageCompact: false, usageBarEnabled: true },
      { usageCompact: false, usageBarEnabled: false },
    ]) {
      const ctx = makeContext(lang, { display: { sevenDayThreshold: 0, ...display } }, true);
      const all = renderLines(ctx, null, Date.now()).map((l) => stripAnsi(l).trim()).join('\n');
      assert.ok(!all.includes('用量 总量'), `unexpected double label in ${lang}: ${all}`);
      assert.ok(!all.includes('Usage Total'), `unexpected double label in ${lang}: ${all}`);
      assert.ok(!all.includes('7d:'), `unexpected 7d label: ${all}`);
      assert.ok(all.includes(`${expectedLabel}: 60%`) || all.includes(`${expectedLabel} `), `missing label/percent: ${all}`);
      assert.match(all, /60%/);
    }
  }
});

test('non-managed provider hides Kimi subscription usage bars', () => {
  const ctx = makeContext('en');
  ctx.stdin.model = { id: 'deepseek-chat', display_name: 'DeepSeek' };
  // Simulate non-managed by passing modelAlias mapped to custom provider in init:
  const context = buildRenderContext({
    init: {
      stdin: { model: 'DeepSeek', cwd: '/tmp', contextTokens: 100, maxContextTokens: 1000 },
      modelConfig: { models: { 'deepseek/ds': { provider: 'deepseek' } }, providers: {} },
    },
    hudConfigRaw: { language: 'en' },
    wire: { transcript: { tools: [], skills: [], mcpServers: [], mcpErrors: [], agents: [], todos: [], lastAssistantModel: 'deepseek/ds' }, tps: null, sessionStartMs: null },
    gitStatus: null,
    quotaWindows: [{ key: '5h', label: '5h', usedRatio: 0.2, resetAtMs: null }],
    columns: 200,
  });
  assert.equal(context.usageData, null);
  void ctx;
});
