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
import type { Ask } from './channel.ts';

function resolveColumns(env: Record<string, string> | undefined): number | null {
  const n = Number.parseInt(env?.COLUMNS || '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(1000, n) : null;
}

function reviveWireResult(w: Record<string, any>): WireResult {
  const transcript = (w.transcript || {}) as Record<string, any>;
  const reviveTools = Array.isArray(transcript.tools) ? transcript.tools.map((t: Record<string, any>) => ({
    ...t,
    startTime: new Date(t.startTime as string | number),
    ...(t.endTime ? { endTime: new Date(t.endTime as string | number) } : {}),
  })) : [];
  const reviveAgents = Array.isArray(transcript.agents) ? transcript.agents.map((a: Record<string, any>) => ({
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

export async function renderKimiFrame(
  init: Record<string, any>,
  probesData: Record<string, unknown>,
): Promise<{ line: string; lines: string[] }> {
  const config = mergeConfig(init.hudConfig || {});
  setLanguage(config.language);
  const now = Date.now();
  const columns = resolveColumns(init.env);

  // All probes are pre-fetched by the capability owner outside the cage and handed in with the frame.
  const ask: Ask = async (names) => {
    const out: Record<string, unknown> = {};
    for (const name of names || []) out[name] = probesData?.[name] ?? null;
    return out;
  };

  const wire: WireResult = init.demoWire
    ? reviveWireResult(init.demoWire)
    : collectWireResult(
        init.paths?.agentsDir ?? null,
        init.paths?.dataDir || '',
        init.paths?.sessionDir || init.stdin?.sessionId || 'default',
        now,
        init.sessionMeta?.createdAt ?? null,
      );

  const gitStatus = init.demoGitStatus !== undefined
    ? init.demoGitStatus
    : config.gitStatus.enabled
      ? await getGitStatus(ask, { lineDiffs: config.gitStatus.showFileStats })
      : null;

  let quotaWindows = init.demoQuotaWindows;
  if (!quotaWindows && config.display.showUsage) {
    const quotaProbe = init.demoQuota !== undefined ? init.demoQuota : (await ask(['kimi.quota']))['kimi.quota'];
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

  const line = buildSingleLine(ctx, columns ? Math.max(20, columns - 1) : (config.maxWidth ?? 220), now);
  const lines = renderLines(ctx, columns, now);
  return { line, lines };
}
