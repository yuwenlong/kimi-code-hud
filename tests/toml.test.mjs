import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectStatusLineCommand, setStatusLineCommand, removeStatusLineCommand } from '../runtime/toml.mjs';
import { resolvePaths, statusLineCommandFor } from '../runtime/paths.mjs';
import { syncStatusLine } from '../hooks/sync-status-line.mjs';
import { makeTempDir, makeKimiEnv } from './helpers.mjs';

test('status_line TOML edits preserve unrelated tables and comments', () => {
  const input = `# header comment
[editor]
command = "vim"

[status_line]
items = ["model", "git"]
command = "old-line" # keep mine
`;
  assert.deepEqual(inspectStatusLineCommand(input), { kind: 'parsed', value: 'old-line' });
  const next = setStatusLineCommand(input, '"/usr/bin/node" "/tmp/my dir/hud.mjs"');
  const parsed = inspectStatusLineCommand(next);
  assert.equal(parsed.kind, 'parsed');
  assert.equal(parsed.value, '"/usr/bin/node" "/tmp/my dir/hud.mjs"');
  assert.ok(next.includes('command = "vim"'));
  assert.ok(next.includes('items = ["model", "git"]'));

  const removed = removeStatusLineCommand(next, (v) => v.includes('hud.mjs'));
  assert.equal(inspectStatusLineCommand(removed).kind, 'missing');
  assert.ok(removed.includes('[editor]'));
});

test('SessionStart hook installs and self-heals our command, respects foreign command', () => {
  const tmp = makeTempDir();
  try {
    const env = makeKimiEnv(tmp.dir);
    const paths = resolvePaths(env);
    assert.equal(syncStatusLine(paths), true);
    let content = fs.readFileSync(paths.tuiToml, 'utf8');
    assert.equal(inspectStatusLineCommand(content).value, statusLineCommandFor(paths));

    // A different custom status line must never be overwritten.
    content = setStatusLineCommand(content, 'node /other/hud.js');
    fs.writeFileSync(paths.tuiToml, content);
    assert.equal(syncStatusLine(paths), false);
    assert.equal(inspectStatusLineCommand(fs.readFileSync(paths.tuiToml, 'utf8')).value, 'node /other/hud.js');

    // Stale kimi-code-hud path gets repaired.
    content = setStatusLineCommand(content, '"/usr/bin/node" "/old/path/kimi-code-hud/hud.mjs"');
    fs.writeFileSync(paths.tuiToml, content);
    assert.equal(syncStatusLine(paths), true);
    assert.equal(inspectStatusLineCommand(fs.readFileSync(paths.tuiToml, 'utf8')).value, statusLineCommandFor(paths));
  } finally {
    tmp.cleanup();
  }
});
