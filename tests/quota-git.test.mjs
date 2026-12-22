import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKimiQuota } from '../src/quota.ts';
import { parseStatus, parseNumstat, getGitStatus } from '../src/git.ts';
import { estimateCostUsd, buildQuotaUsageData } from '../src/adapter.ts';

test('parseKimiQuota reads usages.limit_5h / limit_7d and limits fallback', () => {
  const now = Date.now();
  const snap = parseKimiQuota({
    fetchedAt: now - 5000, ageMs: 5000,
    data: { usages: { limit_5h: { used_ratio: 0.25, reset_time: new Date(now + 3600_000).toISOString() }, limit_7d: { used_ratio: 0.6, reset_time: new Date(now + 86400_000).toISOString() } } },
  }, now);
  assert.equal(snap.windows.length, 2);
  assert.equal(snap.windows[0].label, '5h');
  assert.equal(snap.windows[1].label, '7d');

  const usageData = buildQuotaUsageData(snap.windows);
  assert.equal(usageData.fiveHour, 25);
  assert.equal(usageData.sevenDay, 60);
});

test('original claude-hud parseStatus/parseNumstat/getGitStatus parse porcelain v2', async () => {
  const out = '# branch.oid abcdef123456\0# branch.head main\0# branch.ab +2 -1\0!1 .M N... 100644 100644 100644 1111111 2222222 src/a.ts\0? untracked.md\0';
  const p = parseStatus(out);
  assert.equal(p.head, 'main');
  assert.equal(p.ahead, 2);
  assert.equal(p.behind, 1);
  assert.equal(p.dirty, true);
  assert.equal(p.fileStats.untracked, 1);
  assert.equal(parseNumstat('10\t4\tsrc/a.ts\0').get('src/a.ts').added, 10);

  const status = await getGitStatus(async (names) => ({
    'git.status': { stdout: out },
    'git.numstat': { stdout: '10\t4\tsrc/a.ts\0' },
  }), { lineDiffs: true });
  assert.equal(status.branch, 'main');
  assert.equal(status.ahead, 2);
  assert.deepEqual(status.lineDiff, { added: 10, deleted: 4 });
});

test('estimateCostUsd uses official rate table and fails closed on unknown models', () => {
  // 1M input tokens at $0.30/MTok for kimi-k3.2-flash = $0.30.
  const usd = estimateCostUsd({ inputTokens: 1_000_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 }, 'kimi-code/k3.2-flash', 'k3.2-flash');
  assert.ok(Math.abs(usd - 0.3) < 1e-9);
  assert.equal(estimateCostUsd({ inputTokens: 100, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 }, 'unknown/model', undefined), null);
});
