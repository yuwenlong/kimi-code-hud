import * as fs from 'node:fs';
import { createChannel } from './channel.ts';
import type { Ask } from './channel.ts';
import { setLanguage } from './i18n/index.ts';
import { mergeConfig } from './config.ts';
import { getGitStatus } from './git.ts';
import { collectWireResult } from './wire.ts';
import type { WireResult } from './wire.ts';
import { parseKimiQuota } from './quota.ts';
import { buildRenderContext } from './adapter.ts';
import type { RenderContext } from './types.ts';
import { renderLines } from './render/index.ts';
import { buildSingleLine } from './single-line.ts';

function resolveColumns(env: Record<string, string> | undefined): number | null {
  const n = Number.parseInt(env?.COLUMNS || '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(1000, n) : null;
}

function reviveWireResult(w: Record<string, unknown>): WireResult {
  const transcript = (w.transcript || {}) as Record<string, unknown>;
  const reviveTools = Array.isArray(transcript.tools) ? transcript.tools.map((t: Record<string, unknown>) => ({
    ...t,
    startTime: new Date(t.startTime as string | number),
    ...(t.endTime ? { endTime: new Date(t.endTime as string | number) } : {}),
  })) : [];
  const reviveAgents = Array.isArray(transcript.agents) ? transcript.agents.map((a: Record<string, unknown>) => ({
    ...a,
    startTime: new Date(a.startTime as string | number),
    ...(a.endTime ? { endTime: new Date(a.endTime as string | number) } : {}),
  })) : [];
  return {
    transcript: {
      ...transcript,
      tools: reviveTools,
      agents: reviveAgents,
      ...(transcript.sessionStart ? { sessionStart: new Date(transcript.sessionStart as string | number) } : {}),
      ...(transcript.lastAssistantResponseAt ? { lastAssistantResponseAt: new Date(transcript.lastAssistantResponseAt as string | number) } : {}),
    } as unknown as RenderContext['transcript'],
    effort: w.effort as string | undefined,
    tps: (w.tps as number | null) ?? null,
    sessionStartMs: (w.sessionStartMs as number | null) ?? null,
  };
}

async function main(): Promise<void> {
  const channel = createChannel();
  const init = (await channel.init) as Record<string, any>;

  const config = mergeConfig(init.hudConfig || {});
  setLanguage(config.language);
  const now = Date.now();
  const columns = resolveColumns(init.env);

  const wire: WireResult = init.demoWire
    ? reviveWireResult(init.demoWire)
    : collectWireResult(init.paths?.agentsDir ?? null, init.paths?.dataDir || '', init.paths?.sessionDir || init.stdin?.sessionId || 'default', now, init.sessionMeta?.createdAt ?? null);

  const ask: Ask = (names) => channel.ask(names);
  const gitStatus = init.demoGitStatus !== undefined
    ? init.demoGitStatus
    : config.gitStatus.enabled
      ? await getGitStatus(ask, { lineDiffs: config.gitStatus.showFileStats })
      : null;

  let quotaWindows: import('./types.ts').QuotaWindow[] | undefined = init.demoQuotaWindows;
  if (!quotaWindows && config.display.showUsage) {
    const quotaProbe = init.demoQuota !== undefined
      ? init.demoQuota
      : init.quotaProbe !== undefined
        ? init.quotaProbe
        : (await ask(['kimi.quota']))['kimi.quota'];
    quotaWindows = parseKimiQuota(quotaProbe, now)?.windows;
  }

  const ctx = buildRenderContext({
    init,
    hudConfigRaw: { ...(init.hudConfig || {}), ...(init.hudConfigOverride || {}) },
    wire,
    gitStatus,
    quotaWindows,
    columns,
  });

  const line = buildSingleLine(ctx, columns ? Math.max(20, columns - 2) : (config.maxWidth ?? 220), now);

  if (init.mode === 'lines') {
    const multi = renderLines(ctx, columns, now);
    try { fs.writeSync(1, `${JSON.stringify({ lines: multi, line })}\n`); } catch {}
    process.exit(0);
  }

  channel.replyLine(line);
  process.exit(0);
}

main().catch(() => {
  try { process.exit(1); } catch {}
});
