import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { installShellIntegration, uninstallShellIntegration, bashBlock, START_MARK } from '../runtime/shell-integration.mjs';
import { isInteractiveLaunch } from '../bin/launch.mjs';
import { makeTempDir } from './helpers.mjs';

test('shell integration writes idempotent marked kimi wrapper without recursion', () => {
  const tmp = makeTempDir();
  try {
    const bashrc = path.join(tmp.dir, '.bashrc');
    fs.writeFileSync(bashrc, 'export FOO=bar\n');
    const env = { HOME: tmp.dir };
    const launcher = path.join(tmp.dir, 'launch path', 'launch.mjs');
    installShellIntegration({ launcher, platform: 'linux', env });
    installShellIntegration({ launcher, platform: 'linux', env });
    const content = fs.readFileSync(bashrc, 'utf8');
    assert.equal(content.split(START_MARK).length - 1, 1, 'only one block after two installs');
    assert.ok(content.includes('export FOO=bar'));
    assert.ok(!content.includes('type -P'));
    assert.ok(content.includes('KIMI_HUD_SHELL_WRAPPER=1 command'));
    assert.ok(content.includes('KIMI_HUD_BYPASS'));

    const removed = uninstallShellIntegration({ platform: 'linux', env });
    assert.ok(removed.includes(bashrc));
    assert.ok(!fs.readFileSync(bashrc, 'utf8').includes(START_MARK));
    assert.ok(fs.readFileSync(bashrc, 'utf8').includes('export FOO=bar'));

    const pw = tmp.dir;
    const psEnv = { USERPROFILE: pw, HOME: pw };
    fs.mkdirSync(path.join(pw, 'Documents', 'WindowsPowerShell'), { recursive: true });
    installShellIntegration({ launcher, platform: 'win32', env: psEnv });
    const psProfile = path.join(pw, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1');
    assert.ok(fs.readFileSync(psProfile, 'utf8').includes('function global:kimi'));
    uninstallShellIntegration({ platform: 'win32', env: psEnv });
    assert.ok(!fs.readFileSync(psProfile, 'utf8').includes(START_MARK));
  } finally {
    tmp.cleanup();
  }
});

test('isInteractiveLaunch bypasses non-interactive and prompt invocations', () => {
  const tty = { isTTY: true };
  assert.equal(isInteractiveLaunch([], tty, tty), true);
  assert.equal(isInteractiveLaunch(['-p', 'hi'], tty, tty), false);
  assert.equal(isInteractiveLaunch(['doctor'], tty, tty), false);
  assert.equal(isInteractiveLaunch(['--version'], tty, tty), false);
  assert.equal(isInteractiveLaunch([], { isTTY: false }, tty), false);
  void bashBlock;
});
