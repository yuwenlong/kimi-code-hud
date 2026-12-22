import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createInitialState, foldRecord, collectWireResult } from '../src/wire.ts';
import { makeTempDir } from './helpers.mjs';

test('foldRecord builds claude-hud TranscriptData facts (tools, todos, agents, tokens, compactions)', () => {
  const s = createInitialState();
  const now = 1_700_000_000_000;
  foldRecord(s, { type: 'metadata', created_at: now - 60_000 }, 'main', now);
  foldRecord(s, { type: 'profile.bind', modelAlias: 'kimi-code/k3.2-flash', thinkingEffort: 'high' }, 'main', now);
  foldRecord(s, { type: 'context.append_loop_event', time: now + 1, event: { type: 'tool.call', toolCallId: 't1', name: 'Edit', args: { path: '/a/auth.ts' } } }, 'main', now + 1);
  foldRecord(s, { type: 'context.append_loop_event', time: now + 2, event: { type: 'tool.result', toolCallId: 't1', result: { output: 'ok' } } }, 'main', now + 2);
  assert.equal(s.tools.length, 1);
  assert.equal(s.tools[0].status, 'completed');
  assert.equal(s.tools[0].target, '/a/auth.ts');

  foldRecord(s, { type: 'context.append_loop_event', time: now + 3, event: { type: 'tool.call', toolCallId: 't2', name: 'TodoList', args: { todos: [{ title: 'A', status: 'done' }, { title: 'B', status: 'in_progress' }] } } }, 'main', now + 3);
  assert.equal(s.todos.length, 2);
  assert.equal(s.todos[0].status, 'completed');

  foldRecord(s, { type: 'subagent.spawned', time: now + 4, subagentId: 'sub1', subagentName: 'explore', parentToolCallId: 'tAgent', description: 'find code', thinkingEffort: 'high' }, 'main', now + 4);
  assert.equal(s.agents.length, 1);
  assert.equal(s.agents[0].type, 'explore');
  foldRecord(s, { type: 'subagent.completed', time: now + 9, subagentId: 'sub1' }, 'main', now + 9);
  assert.equal(s.agents[0].status, 'completed');

  foldRecord(s, { type: 'usage.record', usageScope: 'turn', usage: { inputOther: 100, output: 50, inputCacheRead: 900, inputCacheCreation: 20 } }, 'main', now + 10);
  foldRecord(s, { type: 'usage.record', usageScope: 'prediction', usage: { inputOther: 999, output: 999 } }, 'main', now + 11);
  assert.deepEqual(s.sessionTokens, { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheCreationTokens: 20 });

  foldRecord(s, { type: 'context.apply_compaction' }, 'main', now + 12);
  assert.equal(s.compactionCount, 1);

  foldRecord(s, { type: 'context.append_loop_event', time: now + 13, event: { type: 'step.end', usage: { output: 200, inputOther: 300, inputCacheRead: 1000, inputCacheCreation: 0 }, llmStreamDurationMs: 4000, model: 'k3.2-flash' } }, 'main', now + 13);
  assert.equal(s.speeds.length, 1);
  assert.equal(s.speeds[0].v, 50);
  assert.equal(s.contextTokens, 1300);
});

test('collectWireResult incremental cursors, UTF-8 split safety and subagent isolation', () => {
  const tmp = makeTempDir();
  try {
    const agentsDir = path.join(tmp.dir, 'session', 'agents');
    fs.mkdirSync(path.join(agentsDir, 'main'), { recursive: true });
    const wirePath = path.join(agentsDir, 'main', 'wire.jsonl');
    const dataDir = path.join(tmp.dir, 'data');
    const t = Date.now();

    const l1 = JSON.stringify({ type: 'context.append_loop_event', time: t, event: { type: 'tool.call', toolCallId: 'a', name: 'Read', args: { path: '/tmp/中文测试文件.ts' } } });
    const bytes = Buffer.from(`${l1}\n`);
    fs.writeFileSync(wirePath, bytes.subarray(0, bytes.length - 5));
    assert.equal(collectWireResult(agentsDir, dataDir, 'sess1', t + 10).transcript.tools.length, 0);

    fs.appendFileSync(wirePath, bytes.subarray(bytes.length - 5));
    const r2 = collectWireResult(agentsDir, dataDir, 'sess1', t + 20);
    assert.equal(r2.transcript.tools.length, 1);
    assert.equal(r2.transcript.tools[0].status, 'running');

    const doneLine = JSON.stringify({ type: 'context.append_loop_event', time: t + 30, event: { type: 'tool.result', toolCallId: 'a', result: { output: 'ok' } } });
    fs.appendFileSync(wirePath, `${doneLine}\n`);
    const r3 = collectWireResult(agentsDir, dataDir, 'sess1', t + 40);
    assert.equal(r3.transcript.tools.length, 1);
    assert.equal(r3.transcript.tools[0].status, 'completed');

    // Subagent tool calls and TodoList calls must not pollute main transcript tools/todos.
    fs.mkdirSync(path.join(agentsDir, 'sub-1'), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, 'sub-1', 'wire.jsonl'), [
      JSON.stringify({ type: 'context.append_loop_event', time: t + 50, event: { type: 'tool.call', toolCallId: 'subt1', name: 'Bash', args: { command: 'ls' } } }),
      JSON.stringify({ type: 'context.append_loop_event', time: t + 55, event: { type: 'tool.result', toolCallId: 'subt1', result: { output: 'ok' } } }),
      JSON.stringify({ type: 'context.append_loop_event', time: t + 56, event: { type: 'tool.call', toolCallId: 'subt2', name: 'TodoList', args: { todos: [{ title: 'sub only', status: 'pending' }] } } }),
    ].join('\n') + '\n');
    foldRecord(createInitialState(), { type: 'tools.update_store', key: 'todo', value: [{ title: 'Main' }] }, 'main', 1);
    const s = createInitialState();
    foldRecord(s, { type: 'tools.update_store', key: 'todo', value: [{ title: 'Main', status: 'pending' }] }, 'main', 1);
    foldRecord(s, { type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 'x', name: 'TodoList', args: { todos: [{ title: 'Sub', status: 'pending' }] } } }, 'sub-1', 2);
    assert.equal(s.todos[0].content, 'Main');

    const r4 = collectWireResult(agentsDir, dataDir, 'sess1', t + 60);
    assert.equal(r4.transcript.tools.length, 1, 'subagent Bash not added to main tools');
    assert.equal(r4.transcript.tools[0].name, 'Read');
  } finally {
    tmp.cleanup();
  }
});

test('output speed samples expire after inactivity so idle sessions do not show stale tok/s', () => {
  const tmp = makeTempDir();
  try {
    const agentsDir = path.join(tmp.dir, 's1', 'agents');
    fs.mkdirSync(path.join(agentsDir, 'main'), { recursive: true });
    const dataDir = path.join(tmp.dir, 'data');
    const oldTime = Date.now() - 10 * 60_000; // 10 minutes ago
    const line = JSON.stringify({ type: 'context.append_loop_event', time: oldTime, event: { type: 'step.end', usage: { output: 200 }, llmStreamDurationMs: 800 } });
    fs.writeFileSync(path.join(agentsDir, 'main', 'wire.jsonl'), line + '\n');
    const r = collectWireResult(agentsDir, dataDir, 's1', Date.now());
    assert.equal(r.tps, null, '10-minute-old speed sample must not be shown as current speed');
  } finally {
    tmp.cleanup();
  }
});

test('renderKimiFrame with null sessionDir does not show stale tool or speed data', async () => {
  const { renderKimiFrame } = await import('../src/render-frame.ts');
  const tmp = makeTempDir();
  try {
    const out = await renderKimiFrame({
      stdin: { model: 'K3.2 Flash', cwd: tmp.dir, contextTokens: 0, maxContextTokens: 1048576 },
      modelConfig: { models: {}, providers: {} },
      hudConfig: { language: 'en' },
      env: { COLUMNS: '200' },
      paths: { sessionDir: null, agentsDir: null, dataDir: path.join(tmp.dir, 'data'), configJson: '' },
      memory: null,
      envCounts: { agentsMd: 1, rules: 0, hooks: 0 },
    }, { 'kimi.quota': { data: { usages: { limit_5h: { used_ratio: 0.2 } } } } });
    const plain = out.lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '')).join('\n');
    assert.ok(!plain.includes('tok/s'), 'no tok/s shown for idle brand-new session');
    assert.ok(!plain.includes('Bash'), 'no stale tool counts shown');
  } finally {
    tmp.cleanup();
  }
});
