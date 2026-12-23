import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKimiQuota } from '../src/quota.ts';
import { parseStatus, parseNumstat, getGitStatus } from '../src/git.ts';
import { estimateCostUsd, buildQuotaUsageData } from '../src/adapter.ts';

test('parseKimiQuota reads usages.limit_5h / limit_month_total and maps to usage slots', () => {
  const now = Date.now();
  const snap = parseKimiQuota({
    fetchedAt: now - 5000, ageMs: 5000,
    data: { usages: { limit_5h: { used_ratio: 0.25, reset_time: new Date(now + 3600_000).toISOString() }, limit_month_total: { used_ratio: 0.6, reset_time: new Date(now + 20 * 86400_000).toISOString() } } },
  }, now);
  assert.equal(snap.windows.length, 2);
  assert.equal(snap.windows[0].key, '5h');
  assert.equal(snap.windows[0].label, '5h');
  assert.equal(snap.windows[1].key, 'month');
  assert.equal(snap.windows[1].label, 'month');

  const usageData = buildQuotaUsageData(snap.windows);
  assert.equal(usageData.fiveHour, 25);
  assert.equal(usageData.sevenDay, 60);
});

test('parseKimiQuota ignores limit_7d, limit_7d_weekly and top-level usage', () => {
  const now = Date.now();
  const snap = parseKimiQuota({
    fetchedAt: now,
    data: {
      usages: {
        limit_5h: { used_ratio: 0.1 },
        limit_7d: { used_ratio: 0.8 },
        limit_7d_weekly: { used_ratio: 0.9 },
        limit_month_total: { used_ratio: 0.3 },
      },
      limits: [{ window: { duration: 10080, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: '100', remaining: '10', resetTime: new Date(now + 86400_000).toISOString() } }],
      usage: { limit: '100', remaining: '20', resetTime: new Date(now + 4 * 86400_000).toISOString() },
    },
  }, now);
  assert.deepEqual(snap.windows.map((w) => w.key), ['5h', 'month']);
  assert.equal(snap.windows[1].usedRatio, 0.3);

  const onlyWeekly = parseKimiQuota({
    data: {
      usages: { limit_7d: { used_ratio: 0.8 } },
      limits: [{ window: { duration: 10080, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: '100', remaining: '10' } }],
      usage: { limit: '100', remaining: '20' },
    },
  }, now);
  assert.equal(onlyWeekly, null);
});

test('parseKimiQuota falls back to limit_month_code and returns null when empty', () => {
  const snap = parseKimiQuota({
    data: { usages: { limit_month_code: { used_ratio: 0.42 } } },
  });
  assert.equal(snap.windows.length, 1);
  assert.equal(snap.windows[0].key, 'month');
  assert.equal(snap.windows[0].usedRatio, 0.42);

  assert.equal(parseKimiQuota({ data: { usages: {} } }), null);
  assert.equal(parseKimiQuota({ data: { usages: { limit_7d: { used_ratio: 0.5 } } } }), null);
});

test('buildQuotaUsageData does not copy month window into fiveHour', () => {
  const now = Date.now();
  const snap = parseKimiQuota({
    data: { usages: { limit_month_total: { used_ratio: 0.64, reset_time: new Date(now + 10 * 86400_000).toISOString() } } },
  }, now);
  const usageData = buildQuotaUsageData(snap.windows);
  assert.equal(usageData.fiveHour, null);
  assert.equal(usageData.fiveHourResetAt, null);
  assert.equal(usageData.sevenDay, 64);
  assert.equal(usageData.sevenDayResetAt.getTime(), now + 10 * 86400_000);
});

test('parseKimiQuota falls back to limits 300-minute detail for 5h', () => {
  const now = Date.now();
  const resetIso = new Date(now + 1800_000).toISOString();
  const snap = parseKimiQuota({
    data: {
      limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: '100', remaining: '96', resetTime: resetIso } }],
      usages: { limit_month_total: { used_ratio: 0.06 } },
    },
  }, now);
  assert.equal(snap.windows.length, 2);
  assert.equal(snap.windows[0].key, '5h');
  assert.equal(snap.windows[0].resetAtMs, Date.parse(resetIso));
  const usageData = buildQuotaUsageData(snap.windows);
  assert.equal(usageData.fiveHour, 4);
  assert.equal(usageData.sevenDay, 6);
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
