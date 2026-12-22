// Configuration types, constants and DEFAULT_CONFIG from claude-hud 0.22.0 (MIT, jarrodwatts/claude-hud).
// Plus secret-free JSON merging and Kimi defaults matching the owner's full claude-hud preset.
import { sanitizeDisplayText } from './utils/sanitize.ts';

const LANGUAGES = ['en', 'zh', 'zh-Hans', 'zh-Hant', 'zh-TW', 'pt-BR'] as const satisfies readonly Language[];
const LINE_LAYOUTS = ['compact', 'expanded'] as const;
const PATH_LEVELS = [1, 2, 3, 'full'] as const;
const CONTEXT_VALUE_MODES = ['percent', 'tokens', 'remaining', 'both'] as const;
const USAGE_VALUE_MODES = ['percent', 'remaining'] as const;
const GIT_BRANCH_OVERFLOW_MODES = ['truncate', 'wrap'] as const;
// full: display name as-is; compact: drop the context-window suffix; short: also drop "Claude ".
const MODEL_FORMATS = ['full', 'compact', 'short'] as const;
const MODEL_SOURCES = ['auto', 'stdin', 'transcript'] as const;
const EFFORT_FORMATS = ['full', 'symbol', 'text'] as const;
const TIME_FORMATS = ['relative', 'absolute', 'both', 'elapsed', 'elapsedAndAbsolute'] as const;
const PROMPT_CACHE_FORMATS = ['absolute', 'relative'] as const;
const HOUR_CYCLES = ['auto', 'h11', 'h12', 'h23', 'h24'] as const;
const CUSTOM_LINE_POSITIONS = ['first', 'last'] as const;
const ADDED_DIRS_LAYOUTS = ['inline', 'line'] as const;
const WEEKLY_COST_PERIODS = ['quota', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const COLOR_NAMES = ['dim', 'red', 'green', 'yellow', 'magenta', 'cyan', 'brightBlue', 'brightMagenta'] as const;

const ELEMENTS = [
  'project',
  'addedDirs',
  'context',
  'usage',
  'promptCache',
  'cacheHitRate',
  'memory',
  'environment',
  'tools',
  'skills',
  'mcp',
  'agents',
  'todos',
  'sessionTime',
  'sessionTokens',
  'cost',
  'compactions',
] as const;

// Orderable segments of the first line, shared by the expanded and compact layouts.
const FIRST_LINE_SEGMENTS = [
  'model',
  'project',
  'advisor',
  'sessionName',
  'version',
  'extra',
  'duration',
  'cost',
  'speed',
  'auth',
  'compactions',
] as const;

export type LineLayoutType = typeof LINE_LAYOUTS[number];
export type PathLevels = typeof PATH_LEVELS[number];
export type ContextValueMode = typeof CONTEXT_VALUE_MODES[number];
export type UsageValueMode = typeof USAGE_VALUE_MODES[number];
export type GitBranchOverflowMode = typeof GIT_BRANCH_OVERFLOW_MODES[number];
export type ModelFormatMode = typeof MODEL_FORMATS[number];
export type EffortFormatMode = typeof EFFORT_FORMATS[number];
export type TimeFormatMode = typeof TIME_FORMATS[number];
export type HourCycleMode = typeof HOUR_CYCLES[number];
export type CustomLinePosition = typeof CUSTOM_LINE_POSITIONS[number];
export type AddedDirsLayout = typeof ADDED_DIRS_LAYOUTS[number];
export type WeeklyCostPeriod = typeof WEEKLY_COST_PERIODS[number];
export type HudColorName = typeof COLOR_NAMES[number];
export type HudElement = typeof ELEMENTS[number];
export type FirstLineSegment = typeof FIRST_LINE_SEGMENTS[number];

/** A named preset, a 256-color index (0-255), or a #rrggbb hex string. */
export type HudColorValue = HudColorName | number | string;

export interface HudColorOverrides {
  context: HudColorValue;
  usage: HudColorValue;
  warning: HudColorValue;
  usageWarning: HudColorValue;
  critical: HudColorValue;
  model: HudColorValue;
  project: HudColorValue;
  git: HudColorValue;
  gitBranch: HudColorValue;
  label: HudColorValue;
  custom: HudColorValue;
  barFilled: string;
  barEmpty: string;
}

// sessionTokens, cost and compactions are left out so they keep their built-in place (the tokens
// summary's and the compactions count's last lines, cost on the first line) until they're placed.
const PLACED_ON_REQUEST: readonly HudElement[] = ['sessionTokens', 'cost', 'compactions'];
export const DEFAULT_ELEMENT_ORDER: HudElement[] = ELEMENTS.filter(element => !PLACED_ON_REQUEST.includes(element));
export const DEFAULT_MERGE_GROUPS: HudElement[][] = [['context', 'usage']];
// Empty keeps each renderer's native order until the user moves a segment.
export const DEFAULT_PROJECT_LINE_ORDER: FirstLineSegment[] = [];

export interface HudConfig {
  language: Language;
  lineLayout: LineLayoutType;
  showSeparators: boolean;
  pathLevels: PathLevels;
  maxWidth: number | null;
  forceMaxWidth: boolean;
  elementOrder: HudElement[];
  projectLineOrder: FirstLineSegment[];
  gitStatus: {
    enabled: boolean;
    showDirty: boolean;
    showAheadBehind: boolean;
    showFileStats: boolean;
    showWorktree: boolean;
    branchOverflow: GitBranchOverflowMode;
    protectedBranches: string[];
    pushWarningThreshold: number;
    pushCriticalThreshold: number;
  };
  jjStatus: {
    enabled: boolean;
    showDirty: boolean;
    showConflicts: boolean;
  };
  display: {
    showModel: boolean;
    showProject: boolean;
    showLaunchDir: boolean;
    showAddedDirs: boolean;
    addedDirsLayout: AddedDirsLayout;
    showContextBar: boolean;
    contextValue: ContextValueMode;
    showConfigCounts: boolean;
    showCost: boolean;
    // Also show cost for routed providers (Bedrock/Vertex), which showCost hides.
    showRoutedCost: boolean;
    showDailyCost: boolean;
    showWeeklyCost: boolean;
    // What showWeeklyCost counts: the 7-day quota window, or a calendar week from 00:00 local time on a weekday.
    weeklyCostPeriod: WeeklyCostPeriod;
    showDuration: boolean;
    showSpeed: boolean;
    showTokenBreakdown: boolean;
    showUsage: boolean;
    usageValue: UsageValueMode;
    usageBarEnabled: boolean;
    showResetLabel: boolean;
    usageCompact: boolean;
    showModelScopedUsage: boolean;
    usagePace: boolean;
    showTools: boolean;
    showSkills: boolean;
    showMcp: boolean;
    toolNameMaxLength: number;
    toolsMaxVisible: number;
    skillsMaxVisible: number;
    showAgents: boolean;
    showTodos: boolean;
    showSessionName: boolean;
    showAuth: boolean;
    showAuthUser: boolean;
    // Show the whole email address instead of its local part.
    authUserFullEmail: boolean;
    // Max characters of the account name (0 = full).
    authUserLength: number;
    showClaudeCodeVersion: boolean;
    showEffortLevel: boolean;
    effortFormat: EffortFormatMode;
    showAgentEffort: boolean;
    showMemoryUsage: boolean;
    showPromptCache: boolean;
    promptCacheFormat: typeof PROMPT_CACHE_FORMATS[number];
    showCacheHitRate: boolean;
    showSessionTokens: boolean;
    showLastTurnTokens: boolean;
    showOutputStyle: boolean;
    showSessionStartDate: boolean;
    showLastResponseAt: boolean;
    showCompactions: boolean;
    mergeGroups: HudElement[][];
    // Elements pushed to the right edge of a merged line, when it fits and the width is known.
    rightAlign: HudElement[];
    contextWarningThreshold: number;
    contextCriticalThreshold: number;
    usageThreshold: number;
    usageWarningThreshold: number;
    usageCriticalThreshold: number;
    sevenDayThreshold: number;
    environmentThreshold: number;
    externalUsagePath: string;
    externalUsageWritePath: string;
    externalUsageFreshnessMs: number;
    modelFormat: ModelFormatMode;
    modelOverride: string;
    // auto: transcript model for non-Claude (proxied) models; stdin/transcript: always that source.
    modelSource: typeof MODEL_SOURCES[number];
    showProvider: boolean;
    providerName: string;
    customLine: string;
    customLinePosition: CustomLinePosition;
    timeFormat: TimeFormatMode;
    hourCycle: HourCycleMode;
    showClockSeconds: boolean;
    showAdvisor: boolean;
    advisorOverride: string;
    autoCompactWindow: number | null;
  };
  colors: HudColorOverrides;
}

export const DEFAULT_CONFIG: HudConfig = {
  language: 'en',
  lineLayout: 'expanded',
  showSeparators: false,
  pathLevels: 1,
  maxWidth: null,
  forceMaxWidth: false,
  elementOrder: [...DEFAULT_ELEMENT_ORDER],
  projectLineOrder: [...DEFAULT_PROJECT_LINE_ORDER],
  gitStatus: {
    enabled: true,
    showDirty: true,
    showAheadBehind: false,
    showFileStats: false,
    showWorktree: false,
    branchOverflow: 'truncate',
    protectedBranches: [],
    pushWarningThreshold: 0,
    pushCriticalThreshold: 0,
  },
  jjStatus: {
    enabled: false,
    showDirty: true,
    showConflicts: true,
  },
  display: {
    showModel: true,
    showProject: true,
    showLaunchDir: false,
    showAddedDirs: true,
    addedDirsLayout: 'inline',
    showContextBar: true,
    contextValue: 'percent',
    showConfigCounts: false,
    showCost: false,
    showRoutedCost: false,
    showDailyCost: false,
    showWeeklyCost: false,
    weeklyCostPeriod: 'quota',
    showDuration: false,
    showSpeed: false,
    showTokenBreakdown: true,
    showUsage: true,
    usageValue: 'percent',
    usageBarEnabled: true,
    showResetLabel: true,
    usageCompact: false,
    showModelScopedUsage: true,
    usagePace: false,
    showTools: false,
    showSkills: false,
    showMcp: false,
    toolNameMaxLength: 0,
    toolsMaxVisible: 4,
    skillsMaxVisible: 4,
    showAgents: false,
    showTodos: false,
    showSessionName: false,
    showAuth: false,
    showAuthUser: false,
    authUserFullEmail: false,
    authUserLength: 8,
    showClaudeCodeVersion: false,
    showEffortLevel: false,
    effortFormat: 'full',
    showAgentEffort: false,
    showMemoryUsage: false,
    showPromptCache: false,
    promptCacheFormat: 'absolute',
    showCacheHitRate: false,
    showSessionTokens: false,
    showLastTurnTokens: false,
    showOutputStyle: false,
    showSessionStartDate: false,
    showLastResponseAt: false,
    showCompactions: false,
    mergeGroups: DEFAULT_MERGE_GROUPS.map(group => [...group]),
    rightAlign: [],
    contextWarningThreshold: 70,
    contextCriticalThreshold: 85,
    usageThreshold: 0,
    usageWarningThreshold: 75,
    usageCriticalThreshold: 90,
    sevenDayThreshold: 80,
    environmentThreshold: 0,
    externalUsagePath: '',
    externalUsageWritePath: '',
    externalUsageFreshnessMs: 300000,
    modelFormat: 'full',
    modelOverride: '',
    modelSource: 'stdin',
    showProvider: false,
    providerName: '',
    customLine: '',
    customLinePosition: 'last',
    timeFormat: 'relative',
    hourCycle: 'auto',
    showClockSeconds: false,
    showAdvisor: false,
    advisorOverride: '',
    autoCompactWindow: null,
  },
  colors: {
    context: 'green',
    usage: 'brightBlue',
    warning: 'yellow',
    usageWarning: 'brightMagenta',
    critical: 'red',
    model: 'cyan',
    project: 'yellow',
    git: 'magenta',
    gitBranch: 'cyan',
    label: 'dim',
    custom: 208,
    barFilled: '█',
    barEmpty: '░',
  },
};


function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function deepMerge<T>(base: T, patch: unknown, depth = 0): T {
  if (!isPlainObject(patch) || !isPlainObject(base) || depth > 8) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value, depth + 1);
    } else if (value !== undefined) {
      out[key] = clone(value);
    }
  }
  return out as T;
}

// Default display switches mirror the owner's full claude-hud setup so memory, speed,
// tools, agents, todos, usage, session name/duration/tokens, effort and config counts show out of the box.
export const KIMI_FULL_PRESET: Record<string, unknown> = {
  lineLayout: 'expanded',
  language: 'zh-Hans',
  display: {
    showModel: true,
    showContextBar: true,
    showTools: true,
    showSkills: true,
    showMcp: true,
    showAgents: true,
    showTodos: true,
    showProject: true,
    showAddedDirs: true,
    showConfigCounts: true,
    showTokenBreakdown: true,
    showSpeed: true,
    showUsage: true,
    showCost: true,
    showRoutedCost: true,
    showResetLabel: true,
    usageBarEnabled: true,
    usageCompact: true,
    showDuration: true,
    showSessionName: true,
    showSessionTokens: true,
    showEffortLevel: true,
    showMemoryUsage: true,
    showCompactions: true,
    showCacheHitRate: true,
    sevenDayThreshold: 0,
  },
  gitStatus: {
    enabled: true,
    showDirty: true,
    showAheadBehind: true,
    showFileStats: false,
  },
};

const TOP_LEVEL_DISPLAY_KEYS = new Set<string>([
  'showModel', 'showProject', 'showContextBar', 'contextValue', 'showUsage', 'usageValue', 'usageBarEnabled',
  'showResetLabel', 'usageCompact', 'showTools', 'showSkills', 'showMcp', 'toolsMaxVisible', 'toolNameMaxLength',
  'showAgents', 'showTodos', 'showSpeed', 'showMemoryUsage', 'showDuration', 'showSessionName', 'showSessionTokens',
  'showLastTurnTokens', 'showCacheHitRate', 'showCompactions', 'showEffortLevel', 'effortFormat', 'showConfigCounts',
  'showClaudeCodeVersion', 'showCost', 'showDailyCost', 'showWeeklyCost', 'showTokenBreakdown', 'customLine',
  'customLinePosition', 'timeFormat', 'hourCycle', 'showClockSeconds', 'showAgentEffort', 'contextWarningThreshold',
  'contextCriticalThreshold', 'usageWarningThreshold', 'usageCriticalThreshold', 'sevenDayThreshold', 'usageThreshold',
  'environmentThreshold', 'mergeGroups', 'rightAlign', 'showResetLabel', 'modelFormat', 'modelOverride', 'showProvider',
]);

/** Build effective HudConfig from user JSON (supports original nested schema and flat key aliases). */
export function mergeConfig(raw: Record<string, unknown> = {}): HudConfig {
  const user = { ...(isPlainObject(raw) ? raw : {}) };
  const displayPatch: Record<string, unknown> = isPlainObject(user.display) ? { ...user.display } : {};
  const gitPatch: Record<string, unknown> = isPlainObject(user.gitStatus) ? { ...user.gitStatus } : {};
  for (const k of Object.keys(user)) {
    if (TOP_LEVEL_DISPLAY_KEYS.has(k)) {
      displayPatch[k] = user[k];
      delete user[k];
    }
  }
  if (typeof user.preset === 'string' && !('lineLayout' in user)) {
    if (user.preset === 'compact' || user.preset === 'minimal') user.lineLayout = 'compact';
    delete user.preset;
  }
  delete user.display;
  delete user.gitStatus;

  let merged = deepMerge(DEFAULT_CONFIG, KIMI_FULL_PRESET);
  merged = deepMerge(merged, user);
  merged = deepMerge(merged, { display: displayPatch, gitStatus: gitPatch });

  // Validate key enums so a bad edit cannot break rendering.
  if (!['expanded', 'compact'].includes(merged.lineLayout)) merged.lineLayout = DEFAULT_CONFIG.lineLayout;
  if (!['en', 'zh', 'zh-Hans', 'zh-Hant', 'zh-TW', 'pt-BR'].includes(merged.language)) merged.language = 'en';
  if (!Array.isArray(merged.elementOrder)) merged.elementOrder = [...DEFAULT_CONFIG.elementOrder];
  merged.elementOrder = merged.elementOrder.filter((e): e is HudElement => (ELEMENTS as readonly string[]).includes(e));
  if (merged.display.customLine) merged.display.customLine = sanitizeDisplayText(merged.display.customLine);
  merged.display.modelOverride = sanitizeDisplayText(merged.display.modelOverride);
  return merged;
}
