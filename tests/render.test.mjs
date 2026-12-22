import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLine } from '../src/render.ts';
import { buildConfig } from '../src/config.ts';
import { stripAnsi, visibleWidth } from '../src/width.ts';

function baseInput(configOverrides = {}, inputOverrides = {}) {
  const config = buildConfig(configOverrides, { LANG: 'en_US.UTF-8' });
  const now = Date.now();
  return {
    config,
    stdin: { model: 'K3.2 Flash', cwd: '/home/u/my-project', gitBranch: 'main', contextTokens: 400000, maxContextTokens: 1000000 },
    modelConfig: {
      defaultModel: 'kimi-code/k3.2-flash',
      models: { 'kimi-code/k3.2-flash': { provider: 'managed:kimi-code', displayName: 'K3.2 Flash' } },
      providers: { 'managed:kimi-code': { baseUrl: 'https://api.kimi.com/coding/v1' } },
    },
    wire: {
      runningTools: [{ name: 'Edit', target: '/home/u/my-project/auth.ts', since: now - 5000 }],
      completedCounts: [['Read', 3], ['Bash', 2]],
      skills: [],
      mcpServers: [],
      mcpErrors: [],
      agents: [{ id: 'a1', name: 'explore', description: 'Find auth code', status: 'running', startTime: now - 3000 }],
      todos: [{ content: 'Fix auth', status: 'in_progress' }, { content: 'Write tests', status: 'pending' }],
      usage: { input: 1000, output: 500, cacheRead: 9000, cacheCreation: 0 },
      tps: 42,
      modelAlias: 'kimi-code/k3.2-flash',
      effort: 'high',
    },
    git: { branch: 'main', isDirty: true, ahead: 1, behind: 0, lineDiff: { added: 12, deleted: 3 } },
    quota: {
      windows: [
        { key: '5h', label: '5h', usedRatio: 0.25, resetAtMs: now + 2 * 3600_000 },
        { key: '7d', label: '7d', usedRatio: 0.5, resetAtMs: now + 2 * 86400_000 },
      ],
      ageMs: 1000,
      fetchedAt: now - 1000,
    },
    now,
    columns: 200,
    ...inputOverrides,
  };
}

test('renderLine replicates claude-hud badge, bar, tools, agents, todos and quota style', () => {
  const input = baseInput({ elementOrder: ['model', 'project', 'context', 'tools', 'agents', 'todos', 'quota'] });
  input.columns = 400;
  const line = renderLine(input);
  const plain = stripAnsi(line);
  assert.match(plain, /\[K3\.2 Flash ◑ high\]/);
  assert.match(plain, /my-project git:\(main\* ↑1 \[\+12 -3\]\)/);
  assert.match(plain, /Context /);
  assert.match(plain, /40%/);
  assert.match(plain, /5h /);
  assert.match(plain, /75%/, 'remaining default shows 100 - used');
  assert.match(plain, /5h ██████░░ 75%/, 'remaining bar fills remaining ratio');
  assert.match(plain, /7d /);
  assert.match(plain, /50%/);
  assert.match(plain, /◐ Edit: (?:\.\.\.\/)?auth\.ts/);
  assert.match(plain, /✓ Read ×3/);
  assert.match(plain, /◐ explore.*Find auth code \(3s\)/);
  assert.match(plain, /▸ Fix auth \(0\/2\)/);
});

test('usageValue=used and quotaStyle=compact render used percentage', () => {
  const line = stripAnsi(renderLine(baseInput({ usageValue: 'used', quotaStyle: 'compact', elementOrder: ['quota'] })));
  assert.equal(line, '5h:25% │ 7d:50%');
});

test('non-managed provider hides Kimi quota; NO_COLOR strips SGR', () => {
  const input = baseInput({ elementOrder: ['quota'] });
  input.wire.modelAlias = 'deepseek/deepseek-chat';
  input.modelConfig.models['deepseek/deepseek-chat'] = { provider: 'deepseek' };
  assert.equal(renderLine(input), '');

  const noColorInput = baseInput({ noColor: true });
  assert.ok(!renderLine(noColorInput).includes('\x1b['));
});

test('width adaptation never exceeds maxWidth and strips control injections', () => {
  for (const width of [60, 90, 120, 160, 220]) {
    const line = renderLine(baseInput({ maxWidth: width }));
    assert.ok(visibleWidth(line) <= width, `width ${visibleWidth(line)} <= ${width} (${stripAnsi(line)})`);
    assert.ok(!line.includes('\n'));
  }
  const evil = baseInput();
  evil.git.branch = 'main\x1b]8;;https://evil.example\x07click\x1b]8;;\x07';
  const rendered = renderLine(evil);
  assert.ok(!rendered.includes('https://evil.example'));
});

test('todos completion and minimal preset', () => {
  const doneInput = baseInput({ elementOrder: ['todos'] });
  doneInput.wire.todos = [{ content: 'A', status: 'completed' }, { content: 'B', status: 'completed' }];
  assert.match(stripAnsi(renderLine(doneInput)), /✓ All todos complete \(2\/2\)/);
  const minimal = stripAnsi(renderLine(baseInput({ preset: 'minimal' })));
  assert.ok(!minimal.includes('Fix auth'), 'minimal hides todo details');
});
