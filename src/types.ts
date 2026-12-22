export interface StdinData {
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
}

export interface ModelSpecSummary {
  provider?: string;
  model?: string;
  displayName?: string;
  maxContextSize?: number;
  defaultEffort?: string;
}

export interface ProviderSummary {
  type?: string;
  baseUrl?: string;
  oauthKey?: string;
  oauthHost?: string;
}

export interface ModelConfigSummary {
  defaultModel?: string;
  defaultEffort?: string;
  models: Record<string, ModelSpecSummary>;
  providers: Record<string, ProviderSummary>;
}

export interface PathsInfo {
  sessionDir: string | null;
  agentsDir: string | null;
  dataDir: string;
  configJson: string;
}

export interface InitMessage {
  type?: string;
  stdin: StdinData;
  modelConfig: ModelConfigSummary;
  hudConfig: Record<string, unknown>;
  paths: PathsInfo;
  env: Record<string, string>;
  demoQuota?: unknown;
  demoGit?: { status?: string | null; numstat?: string | null } | null;
  demoWire?: WireSummary;
  now?: number;
}

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoItem {
  content: string;
  status: TodoStatus;
}

export interface AgentEntry {
  id: string;
  name: string;
  description?: string;
  model?: string;
  effort?: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  startTime: number;
  endTime?: number;
  lastTool?: string;
}

export interface RunningTool {
  name: string;
  target?: string;
  since: number;
}

export interface WireSummary {
  runningTools: RunningTool[];
  completedCounts: Array<[string, number]>;
  errorCount: number;
  skills: string[];
  mcpServers: string[];
  mcpErrors: string[];
  mcpCalls: number;
  agents: AgentEntry[];
  todos: TodoItem[];
  usage: { input: number; output: number; cacheRead: number; cacheCreation: number };
  tps: number | null;
  modelAlias?: string;
  effort?: string;
  activeTurnSince: number | null;
}

export interface LineDiff {
  added: number;
  deleted: number;
}

export interface GitStatus {
  branch: string | null;
  isDirty: boolean;
  ahead: number;
  behind: number;
  modified: number;
  added: number;
  deleted: number;
  untracked: number;
  lineDiff?: LineDiff;
}

export interface QuotaWindow {
  key: string;
  label: string;
  usedRatio: number;
  resetAtMs: number | null;
}

export interface QuotaSnapshot {
  windows: QuotaWindow[];
  ageMs: number | null;
  fetchedAt: number | null;
}

export interface ElementOptions {
  preset: 'expanded' | 'compact' | 'minimal';
  elementOrder: string[];
  usageValue: 'remaining' | 'used';
  quotaStyle: 'bar' | 'percent' | 'compact';
  maxWidth: number;
  language: 'en' | 'zh';
  showResetCountdown: boolean;
  contextBarWidth: number;
  quotaBarWidth: number;
  contextValue: 'percent' | 'tokens' | 'both';
  toolsMaxVisible: number;
  toolsMaxRunning: number;
  agentsMaxVisible: number;
  showPermissionBadge: boolean;
  showConfigCounts: boolean;
  showSkills: boolean;
  showMcp: boolean;
  showSpeed: boolean;
  showTokens: boolean;
  showProject: boolean;
  pathLevels: number | 'full';
  gitShowLineDiff: boolean;
  contextWarningThreshold: number;
  contextCriticalThreshold: number;
  usageWarningThreshold: number;
  usageCriticalThreshold: number;
  colors: Record<string, string | number>;
  disabled: boolean;
  noColor: boolean;
  unicode: boolean;
}
