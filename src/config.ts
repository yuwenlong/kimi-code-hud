import type { ElementOptions } from './types.ts';

export const DEFAULT_ELEMENT_ORDER = [
  'model',
  'project',
  'context',
  'quota',
  'tools',
  'agents',
  'todos',
  'skills',
  'mcp',
  'speed',
  'tokens',
];

const ALL_ELEMENTS = new Set(DEFAULT_ELEMENT_ORDER);

const PRESET_DEFAULTS: Record<ElementOptions['preset'], Partial<ElementOptions>> = {
  expanded: {
    toolsMaxVisible: 4,
    toolsMaxRunning: 2,
    agentsMaxVisible: 3,
    showSkills: true,
    showMcp: false,
    showSpeed: false,
    showTokens: false,
  },
  compact: {
    toolsMaxVisible: 2,
    toolsMaxRunning: 1,
    agentsMaxVisible: 2,
    showSkills: false,
    showMcp: false,
    showSpeed: false,
    showTokens: false,
  },
  minimal: {
    toolsMaxVisible: 0,
    toolsMaxRunning: 0,
    agentsMaxVisible: 1,
    showSkills: false,
    showMcp: false,
    showSpeed: false,
    showTokens: false,
  },
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function buildConfig(raw: Record<string, unknown> = {}, env: Record<string, string> = {}): ElementOptions {
  const display = (raw.display && typeof raw.display === 'object' ? raw.display : {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...display, ...raw };

  const preset = pickEnum(merged.preset ?? merged.lineLayout, ['expanded', 'compact', 'minimal'] as const, 'expanded');
  const p = PRESET_DEFAULTS[preset];

  const noColor =
    env.NO_COLOR !== undefined && env.NO_COLOR !== ''
    || env.KIMI_HUD_NO_COLOR !== undefined && env.KIMI_HUD_NO_COLOR !== ''
    || merged.noColor === true;

  const forceAscii = env.KIMI_HUD_FORCE_ASCII === '1' || merged.ascii === true;
  const langEnv = `${env.LC_ALL || ''} ${env.LANG || ''}`;
  const unicode = !forceAscii && (env.KIMI_HUD_FORCE_UNICODE === '1' || /utf-?8/i.test(langEnv) || merged.unicode === true || langEnv.trim() === '');

  const langOpt = pickEnum(merged.language, ['en', 'zh', 'auto'] as const, 'en');
  const language: 'en' | 'zh' = langOpt === 'auto' ? (/zh/i.test(langEnv) ? 'zh' : 'en') : langOpt;

  let elementOrder = DEFAULT_ELEMENT_ORDER;
  if (Array.isArray(merged.elementOrder)) {
    const custom = merged.elementOrder.filter((x): x is string => typeof x === 'string' && ALL_ELEMENTS.has(x));
    if (custom.length > 0) {
      const set = new Set(custom);
      // Keep unlisted elements disabled rather than appending them after the custom order.
      elementOrder = [...custom];
      void set;
    }
  } else if (preset === 'minimal') {
    elementOrder = ['model', 'project', 'context', 'quota', 'agents'];
  }

  const colorsRaw = merged.colors && typeof merged.colors === 'object' ? merged.colors : {};
  const colors: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(colorsRaw)) {
    if (typeof v === 'string' || typeof v === 'number') colors[k] = v;
  }

  const rawPathLevels = merged.pathLevels;
  const pathLevels: number | 'full' = rawPathLevels === 'full'
    ? 'full'
    : clampInt(rawPathLevels, 1, 1, 10);

  return {
    showProject: merged.showProject !== false,
    pathLevels,
    gitShowLineDiff: merged.gitShowLineDiff !== false,
    contextWarningThreshold: clampInt(merged.contextWarningThreshold, 70, 1, 100),
    contextCriticalThreshold: clampInt(merged.contextCriticalThreshold, 85, 1, 100),
    usageWarningThreshold: clampInt(merged.usageWarningThreshold, 75, 1, 100),
    usageCriticalThreshold: clampInt(merged.usageCriticalThreshold, 90, 1, 100),
    preset,
    elementOrder,
    usageValue: pickEnum(merged.usageValue, ['remaining', 'used'] as const, 'remaining'),
    quotaStyle: pickEnum(merged.quotaStyle, ['bar', 'percent', 'compact'] as const, preset === 'minimal' ? 'compact' : 'bar'),
    maxWidth: clampInt(merged.maxWidth, 0, 0, 1000),
    language,
    showResetCountdown: merged.showResetCountdown !== false,
    contextBarWidth: clampInt(merged.contextBarWidth, 10, 3, 30),
    quotaBarWidth: clampInt(merged.quotaBarWidth, 8, 3, 20),
    contextValue: pickEnum(merged.contextValue, ['percent', 'tokens', 'both'] as const, 'percent'),
    toolsMaxVisible: clampInt(merged.toolsMaxVisible, p.toolsMaxVisible!, 0, 20),
    toolsMaxRunning: clampInt(merged.toolsMaxRunning, p.toolsMaxRunning!, 0, 10),
    agentsMaxVisible: clampInt(merged.agentsMaxVisible, p.agentsMaxVisible!, 0, 10),
    showPermissionBadge: merged.showPermissionBadge === true,
    showConfigCounts: merged.showConfigCounts === true,
    showSkills: typeof merged.showSkills === 'boolean' ? merged.showSkills : p.showSkills!,
    showMcp: typeof merged.showMcp === 'boolean' ? merged.showMcp : p.showMcp!,
    showSpeed: typeof merged.showSpeed === 'boolean' ? merged.showSpeed : p.showSpeed!,
    showTokens: typeof merged.showTokens === 'boolean' ? merged.showTokens : p.showTokens!,
    colors,
    disabled: merged.disabled === true,
    noColor,
    unicode,
  };
}
