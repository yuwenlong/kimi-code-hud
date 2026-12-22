// Map Kimi Code data into claude-hud's RenderContext so original claude-hud renderers run unmodified.

import type { HudConfig, StdinData as OriginalStdin, RenderContext, UsageData, GitStatus } from './types.ts';
import { mergeConfig } from './config.ts';
import { setLanguage } from './i18n/index.ts';
import type { WireResult } from './wire.ts';
import type { QuotaWindow } from './types.ts';

interface RawInitLike {
  stdin: {
    model?: string;
    cwd?: string;
    gitBranch?: string | null;
    permissionMode?: string;
    planMode?: boolean;
    contextUsage?: number;
    contextTokens?: number;
    maxContextTokens?: number;
    sessionId?: string;
    version?: string;
  };
  modelConfig: {
    defaultModel?: string;
    defaultEffort?: string;
    models: Record<string, { provider?: string; model?: string; displayName?: string; maxContextSize?: number; defaultEffort?: string }>;
    providers: Record<string, { baseUrl?: string }>;
  };
  sessionMeta?: { title?: string; createdAt?: number };
  memory?: { totalBytes: number; usedBytes: number; freeBytes: number; usedPercent: number } | null;
  envCounts?: { agentsMd?: number; rules?: number; hooks?: number };
  extraLabel?: string | null;
}

interface PricingRow {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

// USD per MTok from official https://platform.kimi.ai/docs/pricing/chat (cached 5m write = input rate).
const PRICING: Array<[RegExp, PricingRow]> = [
  [/k3\.2-flash/i, { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0.3 }],
  [/k3\.1-pro-highspeed/i, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 4 }],
  [/k3\.1-pro/i, { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2 }],
  [/k3(?!\.)/i, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 }],
  [/k2\.7-code/i, { input: 0.95, output: 4, cacheRead: 0.19, cacheWrite: 0.95 }],
];

export function estimateCostUsd(usage: { inputTokens: number; outputTokens: number; cacheCreationTokens: number; cacheReadTokens: number } | undefined, modelAlias: string | undefined, modelId: string | undefined): number | null {
  const probe = `${modelAlias || ''} ${modelId || ''}`;
  const row = PRICING.find(([re]) => re.test(probe))?.[1];
  if (!row || !usage) return null;
  const usd = (
    usage.inputTokens * row.input
    + usage.outputTokens * row.output
    + usage.cacheReadTokens * row.cacheRead
    + usage.cacheCreationTokens * row.cacheWrite
  ) / 1_000_000;
  return Number.isFinite(usd) && usd >= 0 ? usd : null;
}

export function buildQuotaUsageData(windows: QuotaWindow[] | undefined): UsageData | null {
  if (!windows || !windows.length) return null;
  const five = windows.find((w) => w.key === '5h') ?? windows[0];
  const seven = windows.find((w) => w.key === '7d') ?? windows.find((w) => w !== five) ?? null;
  const fiveHour = five ? Math.round(five.usedRatio * 100) : null;
  const sevenDay = seven ? Math.round(seven.usedRatio * 100) : null;
  if (fiveHour === null && sevenDay === null) return null;
  return {
    fiveHour,
    sevenDay,
    fiveHourResetAt: five?.resetAtMs ? new Date(five.resetAtMs) : null,
    sevenDayResetAt: seven?.resetAtMs ? new Date(seven.resetAtMs) : null,
  };
}

function isManagedModel(input: RawInitLike, alias: string | undefined): boolean {
  const mc = input.modelConfig;
  if (alias) {
    const providerName = mc.models[alias]?.provider;
    if (!providerName) return alias.startsWith('kimi-code/') || !alias.includes('/');
    if (providerName === 'managed:kimi-code') return true;
    const baseUrl = mc.providers[providerName]?.baseUrl;
    if (baseUrl) {
      try {
        const host = new URL(baseUrl).hostname;
        return host === 'api.kimi.com' || host === 'api.kimi.ai';
      } catch { return false; }
    }
    return false;
  }
  return true;
}

export interface BuildContextArgs {
  init: RawInitLike;
  hudConfigRaw: Record<string, unknown>;
  wire: WireResult;
  gitStatus: GitStatus | null;
  quotaWindows?: QuotaWindow[];
  columns: number | null;
}

export function buildRenderContext(args: BuildContextArgs): RenderContext {
  const { init, hudConfigRaw, wire } = args;
  const config = mergeConfig(hudConfigRaw);
  setLanguage(config.language);

  const s = init.stdin || {};
  const alias = init.modelConfig.models[wire.transcript.lastAssistantModel || ''] ? wire.transcript.lastAssistantModel : undefined;
  const modelAlias = wire.transcript.lastAssistantModel?.startsWith('kimi-code/') || (wire.transcript.lastAssistantModel && init.modelConfig.models[wire.transcript.lastAssistantModel])
    ? wire.transcript.lastAssistantModel
    : undefined;
  const effectiveAlias = modelAlias || alias;
  const spec = effectiveAlias ? init.modelConfig.models[effectiveAlias] : undefined;
  const displayName = spec?.displayName || s.model || wire.transcript.lastAssistantModel || 'Kimi';
  const effort = wire.effort || spec?.defaultEffort || init.modelConfig.defaultEffort;
  const maxContext = s.maxContextTokens && s.maxContextTokens > 0 ? s.maxContextTokens : spec?.maxContextSize ?? 0;
  const contextTokens = typeof s.contextTokens === 'number' && s.contextTokens > 0 ? s.contextTokens : wire.transcript.contextTokens ?? 0;
  const contextRatio = typeof s.contextUsage === 'number' && s.contextUsage > 0
    ? (s.contextUsage > 1 ? s.contextUsage / 100 : s.contextUsage)
    : maxContext > 0 ? contextTokens / maxContext : 0;

  const sessionDurationMs = wire.sessionStartMs ? Math.max(0, Date.now() - wire.sessionStartMs) : null;
  const costUsd = estimateCostUsd(wire.transcript.sessionTokens, effectiveAlias, spec?.model);

  const oStdin: OriginalStdin = {
    session_id: s.sessionId,
    session_name: init.sessionMeta?.title,
    version: s.version,
    cwd: s.cwd,
    workspace: { current_dir: s.cwd, project_dir: s.cwd },
    model: {
      id: spec?.model || effectiveAlias || undefined,
      display_name: displayName,
    },
    context_window: {
      context_window_size: maxContext,
      used_percentage: Math.min(100, Math.max(0, contextRatio * 100)),
      current_usage: {
        input_tokens: contextTokens,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
    cost: {
      total_duration_ms: sessionDurationMs,
      total_cost_usd: costUsd,
    },
    ...(effort ? { effort: { level: effort } } : {}),
  };

  const usageData = isManagedModel(init, effectiveAlias) ? buildQuotaUsageData(args.quotaWindows) : null;

  return {
    stdin: oStdin,
    transcript: wire.transcript,
    claudeMdCount: init.envCounts?.agentsMd ?? 0,
    rulesCount: init.envCounts?.rules ?? 0,
    mcpCount: wire.transcript.mcpServers.length,
    hooksCount: init.envCounts?.hooks ?? 0,
    costTotals: null,
    outputSpeed: wire.tps,
    gitStatus: args.gitStatus,
    usageData,
    memoryUsage: init.memory ?? null,
    config,
    extraLabel: init.extraLabel ?? null,
    authInfo: null,
  };
}
