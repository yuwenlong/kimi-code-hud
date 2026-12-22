import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createInitialState, foldRecord, collectWireSummary } from '../src/wire.ts';
import { makeTempDir } from './helpers.mjs';

test('foldRecord tracks tools, todos, subagents, usage and tps', () => {
  const s = createInitialState();
  const now = 1_700_000_000_000;
  foldRecord(s, { type: 'profile.bind', modelAlias: 'kimi-code/k3', thinkingEffort: 'high' }, 'main', now);
  foldRecord(s, { type: 'context.append_loop_event', time: now + 1, event: { type: 'tool.call', toolCallId: 't1', name: 'Edit', args: { path: '/a/auth.ts' } } }, 'main', now + 1);
  assert.equal(Object.keys(s.running).length, 1);
  foldRecord(s, { type: 'context.append_loop_event', time: now + 2, event: { type: 'tool.result', toolCallId: 't1', result: { output: 'ok', isError: false } } }, 'main', now + 2);
  assert.equal(Object.keys(s.running).length, 0);
  assert.equal(s.completed.Edit, 1);

  foldRecord(s, { type: 'context.append_loop_event', time: now + 3, event: { type: 'tool.call', toolCallId: 't2', name: 'TodoList', args: { todos: [{ title: 'A', status: 'done' }, { title: 'B', status: 'in_progress' }] } } }, 'main', now + 3);
  assert.equal(s.todos.length, 2);
  assert.equal(s.todos[0].status, 'completed');
  assert.equal(s.todos[1].status, 'in_progress');

  foldRecord(s, { type: 'subagent.spawned', time: now + 4, subagentId: 'sub1', subagentName: 'coder', parentToolCallId: 'tAgent', description: 'build feature', thinkingEffort: 'max' }, 'main', now + 4);
  assert.equal(s.subagents.sub1.status, 'running');
  foldRecord(s, { type: 'context.append_loop_event', time: now + 5, event: { type: 'tool.result', toolCallId: 'tAgent', result: { output: 'done' } } }, 'main', now + 5);
  assert.equal(s.subagents.sub1.status, 'completed');

  foldRecord(s, { type: 'usage.record', usageScope: 'turn', usage: { inputOther: 100, output: 50, inputCacheRead: 900, inputCacheCreation: 20 } }, 'main', now + 6);
  foldRecord(s, { type: 'usage.record', usageScope: 'prediction', usage: { inputOther: 999, output: 999 } }, 'main', now + 7);
  assert.deepEqual(s.usage, { input: 100, output: 50, cacheRead: 900, cacheCreation: 20 });

  foldRecord(s, { type: 'context.append_loop_event', time: now + 8, event: { type: 'step.end', usage: { output: 200 }, llmStreamDurationMs: 4000 } }, 'main', now + 8);
  foldRecord(s, { type: 'context.append_loop_event', time: now + 9, event: { type: 'step.end', usage: { output: 500 }, llmStreamDurationMs: 100 } }, 'main', now + 9);
  assert.deepEqual(s.speeds, [50]);
});

test('collectWireSummary incrementally reads wire files and handles split UTF-8 lines', () => {
  const tmp = makeTempDir();
  try {
    const agentsDir = path.join(tmp.dir, 'session', 'agents');
    fs.mkdirSync(path.join(agentsDir, 'main'), { recursive: true });
    const wirePath = path.join(agentsDir, 'main', 'wire.jsonl');
    const dataDir = path.join(tmp.dir, 'data');
    const t = Date.now();

    const l1 = JSON.stringify({ type: 'context.append_loop_event', time: t, event: { type: 'tool.call', toolCallId: 'a', name: 'Read', args: { path: '/tmp/中文测试文件.ts' } } });
    // Write only half of the line (bytes) first: must not parse until newline arrives.
    const bytes = Buffer.from(`${l1}\n`);
    fs.writeFileSync(wirePath, bytes.subarray(0, bytes.length - 5));
    const r1 = collectWireSummary(agentsDir, dataDir, 'sess1', t + 10);
    assert.equal(r1.runningTools.length, 0);

    fs.appendFileSync(wirePath, bytes.subarray(bytes.length - 5));
    const r2 = collectWireSummary(agentsDir, dataDir, 'sess1', t + 20);
    assert.equal(r2.runningTools.length, 1);
    assert.equal(r2.runningTools[0].name, 'Read');

    // Append completion line; must count once without re-reading the earlier line.
    const doneLine = JSON.stringify({ type: 'context.append_loop_event', time: t + 30, event: { type: 'tool.result', toolCallId: 'a', result: { output: 'ok' } } });
    fs.appendFileSync(wirePath, `${doneLine}\n`);
    const r3 = collectWireSummary(agentsDir, dataDir, 'sess1', t + 40);
    assert.equal(r3.runningTools.length, 0);
    assert.deepEqual(r3.completedCounts, [['Read', 1]]);

    // Subagent tool calls must not pollute main tool counts or overwrite main todos.
    fs.mkdirSync(path.join(agentsDir, 'sub-1'), { recursive: true });
    const subWire = path.join(agentsDir, 'sub-1', 'wire.jsonl');
    fs.writeFileSync(subWire, [
      JSON.stringify({ type: 'context.append_loop_event', time: t + 50, event: { type: 'tool.call', toolCallId: 'subt1', name: 'Bash', args: { command: 'ls' } } }),
      JSON.stringify({ type: 'context.append_loop_event', time: t + 55, event: { type: 'tool.result', toolCallId: 'subt1', result: { output: 'ok' } } }),
      JSON.stringify({ type: 'context.append_loop_event', time: t + 56, event: { type: 'tool.call', toolCallId: 'subt2', name: 'TodoList', args: { todos: [{ title: 'sub only', status: 'pending' }] } } }),
    ].join('\n') + '\n');
    const r4 = collectWireSummary(agentsDir, dataDir, 'sess1', t + 60);
    assert.deepEqual(r4.completedCounts, [['Read', 1]]);
    assert.equal(r4.runningTools.length, 0);
  } finally {
    tmp.cleanup();
  }
});

test('subagent internal TodoList does not overwrite main todos', () => {
  const s = createInitialState();
  foldRecord(s, { type: 'tools.update_store', key: 'todo', value: [{ title: 'Main', status: 'pending' }] }, 'main', 1);
  foldRecord(s, { type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 'x', name: 'TodoList', args: { todos: [{ title: 'Sub', status: 'pending' }] } } }, 'sub-1', 2);
  assert.equal(s.todos.length, 1);
  assert.equal(s.todos[0].content, 'Main');
});
