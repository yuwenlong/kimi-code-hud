import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKimiQuota } from '../src/quota.ts';
import { buildGitStatus } from '../src/git.ts';

test('parseKimiQuota reads usages.limit_5h / limit_7d and resets', () => {
  const now = Date.now();
  const snap = parseKimiQuota({
    fetchedAt: now - 5000,
    ageMs: 5000,
    data: {
      usages: {
        limit_5h: { used_ratio: 0.25, reset_time: new Date(now + 3600_000).toISOString() },
        limit_7d: { used_ratio: 0.6, reset_time: new Date(now + 86400_000).toISOString() },
      },
    },
  }, now);
  assert.equal(snap.windows.length, 2);
  assert.equal(snap.windows[0].label, '5h');
  assert.ok(Math.abs(snap.windows[0].usedRatio - 0.25) < 1e-9);
  assert.equal(snap.windows[1].label, '7d');
  assert.equal(snap.windows[1].resetAtMs, now + 86400_000);
});

test('parseKimiQuota falls back to limits detail and top usage', () => {
  const snap = parseKimiQuota({
    data: {
      limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: '100', remaining: '80', resetTime: '2027-01-01T00:00:00Z' } }],
    },
  });
  assert.equal(snap.windows.length, 1);
  assert.equal(snap.windows[0].key, '5h');
  assert.ok(Math.abs(snap.windows[0].usedRatio - 0.2) < 1e-9);
});

test('buildGitStatus parses porcelain v2 with branch, dirty and line diff', () => {
  const status = '# branch.oid abcdef123456\0# branch.head main\0# branch.ab +2 -1\0!1 .M N... 100644 100644 100644 1111111 2222222 src/a.ts\0? untracked.md\0';
  const numstat = '10\t4\tsrc/a.ts\0';
  const git = buildGitStatus({ stdout: status }, { numstat });
  assert.equal(git.branch, 'main');
  assert.equal(git.isDirty, true);
  assert.equal(git.ahead, 2);
  assert.equal(git.behind, 1);
  assert.deepEqual(git.lineDiff, { added: 10, deleted: 4 });

  const detached = buildGitStatus({ stdout: '# branch.oid 1234567890ab\0# branch.head (detached)\0' }, null);
  assert.equal(detached.branch, 'detached:1234567');
});
