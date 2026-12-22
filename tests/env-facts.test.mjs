import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseLinuxMeminfo, buildMemoryInfo, computeEnvCounts, readSessionMeta } from '../runtime/env-facts.mjs';
import { makeTempDir } from './helpers.mjs';

test('parseLinuxMeminfo computes used RAM excluding available cache', () => {
  const mem = parseLinuxMeminfo('MemTotal:       32768 kB\nMemFree:         1024 kB\nMemAvailable:   16384 kB\n');
  assert.equal(mem.totalBytes, 32768 * 1024);
  assert.equal(mem.usedBytes, 16384 * 1024);
  assert.equal(mem.usedPercent, 50);
  assert.equal(buildMemoryInfo(0, 0), null);
});

test('computeEnvCounts and readSessionMeta read project files without secrets', () => {
  const tmp = makeTempDir();
  try {
    const kimiHome = path.join(tmp.dir, 'kimi');
    fs.mkdirSync(kimiHome, { recursive: true });
    fs.mkdirSync(path.join(tmp.dir, 'proj', '.git'), { recursive: true });
    fs.writeFileSync(path.join(tmp.dir, 'proj', 'AGENTS.md'), 'rules');
    fs.writeFileSync(path.join(kimiHome, 'AGENTS.md'), 'user rules');
    fs.writeFileSync(path.join(kimiHome, 'config.toml'), '[[hooks]]\nevent = "Stop"\ncommand = "true"\n[[hooks]]\nevent = "PreToolUse"\ncommand = "true"\n');
    fs.writeFileSync(path.join(tmp.dir, 'proj', 'state.json'), JSON.stringify({ title: '我的会话', createdAt: 1797918566674 }));
    const paths = {
      kimiHome,
      cacheDir: path.join(tmp.dir, 'cache'),
      configToml: path.join(kimiHome, 'config.toml'),
      installedJson: path.join(kimiHome, 'installed.json'),
    };
    fs.mkdirSync(paths.cacheDir, { recursive: true });
    fs.writeFileSync(paths.installedJson, JSON.stringify({ version: 1, plugins: [] }));

    const counts = computeEnvCounts({ cwd: path.join(tmp.dir, 'proj'), paths });
    assert.equal(counts.agentsMd, 2);
    assert.equal(counts.hooks, 2);

    const meta = readSessionMeta(path.join(tmp.dir, 'proj'));
    assert.equal(meta.title, '我的会话');
    assert.equal(meta.createdAt, 1797918566674);
  } finally {
    tmp.cleanup();
  }
});
