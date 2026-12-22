// Visual style replicated from claude-hud, arranged for Kimi Code's single-line status slot.

import type {
  ElementOptions, StdinData, ModelConfigSummary, WireSummary, GitStatus, QuotaSnapshot, AgentEntry,
} from './types.ts';
import { createPalette, formatEffort, type Palette } from './colors.ts';
import { formatDurationCompact, formatTokens } from './format.ts';
import { displayLabel, sanitizeDisplayText } from './sanitize.ts';
import { visibleWidth, truncateToWidth } from './width.ts';

export interface RenderInput {
  config: ElementOptions;
  stdin: StdinData;
  modelConfig: ModelConfigSummary;
  wire: WireSummary;
  git: GitStatus | null;
  quota: QuotaSnapshot | null;
  now: number;
  columns: number | null;
}

const EFFORT_BADGE = (effort: string | undefined, unicode: boolean) => formatEffort(effort, unicode);

function shortenToolName(rawName: string, maxLength = 0): string {
  const name = sanitizeDisplayText(rawName);
  const shown = /^mcp__.+__.+$/.test(name) ? name.split('__').pop() || name : name;
  return maxLength > 0 && shown.length > maxLength ? `${shown.slice(0, maxLength - 1)}…` : shown;
}

function shortenPath(target: string, maxLength = 20): string {
  const normalized = sanitizeDisplayText(target).replace(/\\/g, '/');
  if (normalized.length <= maxLength) return normalized;
  const filename = normalized.split('/').pop() || normalized;
  return filename.length >= maxLength ? `${filename.slice(0, maxLength - 1)}…` : `.../${filename}`;
}

function formatProjectPath(cwd: string, pathLevels: number | 'full'): string {
  const safe = sanitizeDisplayText(cwd);
  const segments = safe.split(/[/\\]/).filter(Boolean);
  if (pathLevels !== 'full') {
    return segments.slice(-pathLevels).join('/') || (/^[/\\]/.test(safe) ? '/' : safe);
  }
  return safe;
}

function resolveModel(input: RenderInput): { name: string; effort?: string } {
  const { stdin, wire, modelConfig } = input;
  const alias = wire.modelAlias;
  const spec = alias ? modelConfig.models[alias] : undefined;
  let name = spec?.displayName || spec?.model || stdin.model || (alias ? alias.split('/').pop()! : '');
  if (!name) name = 'Kimi';
  name = sanitizeDisplayText(name);
  const effort = wire.effort || spec?.defaultEffort || modelConfig.defaultEffort;
  return { name, ...(effort ? { effort } : {}) };
}

function modelPart(input: RenderInput, p: Palette): string {
  const { name, effort } = resolveModel(input);
  const suffix = effort ? EFFORT_BADGE(effort, input.config.unicode) : '';
  const text = p.model(`[${name}${suffix ? ` ${suffix}` : ''}]`);
  const extras: string[] = [];
  if (input.config.showPermissionBadge) {
    const mode = input.stdin.permissionMode;
    if (input.stdin.planMode) extras.push(p.cyan('[plan]'));
    if (mode === 'manual') extras.push(p.dim('[manual]'));
    else if (mode === 'yolo') extras.push(p.yellow('[yolo]'));
    else if (mode === 'auto') extras.push(p.magenta('[auto]'));
  }
  return extras.length ? `${text} ${extras.join(' ')}` : text;
}

function projectPart(input: RenderInput, p: Palette, tight = false, gitOnly = false): string | null {
  const { config, stdin, git } = input;
  let projectText: string | null = null;
  if (!gitOnly && config.showProject && stdin.cwd) {
    projectText = p.project(formatProjectPath(stdin.cwd, config.pathLevels));
  }
  let vcs: string | null = null;
  if (git && git.branch) {
    const label = `${sanitizeDisplayText(git.branch)}${git.isDirty ? '*' : ''}`;
    const inner = [p.gitBranch(label)];
    if (!tight && git.ahead > 0) inner.push(p.gitBranch(`↑${git.ahead}`));
    if (!tight && git.behind > 0) inner.push(p.gitBranch(`↓${git.behind}`));
    if (!tight && git.lineDiff) {
      const diff = [
        git.lineDiff.added > 0 ? p.green(`+${git.lineDiff.added}`) : '',
        git.lineDiff.deleted > 0 ? p.red(`-${git.lineDiff.deleted}`) : '',
      ].filter(Boolean);
      if (diff.length) inner.push(`[${diff.join(' ')}]`);
    }
    vcs = `${p.git('git:(')}${inner.join(' ')}${p.git(')')}`;
  } else if (stdin.gitBranch) {
    vcs = `${p.git('git:(')}${p.gitBranch(sanitizeDisplayText(stdin.gitBranch))}${p.git(')')}`;
  }
  if (projectText && vcs) return `${projectText} ${vcs}`;
  return projectText || vcs;
}

function contextUsageRatio(input: RenderInput): number | null {
  const { contextTokens, maxContextTokens, contextUsage } = input.stdin;
  if (typeof contextTokens === 'number' && contextTokens >= 0 && typeof maxContextTokens === 'number' && maxContextTokens > 0) {
    return Math.min(1, Math.max(0, contextTokens / maxContextTokens));
  }
  if (typeof contextUsage === 'number' && Number.isFinite(contextUsage)) {
    const ratio = contextUsage > 1 ? contextUsage / 100 : contextUsage;
    return Math.min(1, Math.max(0, ratio));
  }
  return null;
}

function modelClusterCompact(input: RenderInput, p: Palette): string {
  const badge = modelPart(input, p);
  const barAndVal = contextBarOnly(input, p);
  return [badge, barAndVal].filter(Boolean).join(' ');
}

function contextBarOnly(input: RenderInput, p: Palette): string | null {
  const ratio = contextUsageRatio(input);
  if (ratio === null) return null;
  const pct = Math.round(ratio * 100);
  const bar = p.contextBar(pct, input.config.contextBarWidth, input.config.unicode);
  const val = p.c(p.contextColor(pct), `${pct}%`);
  return `${bar} ${val}`;
}

function contextPart(input: RenderInput, p: Palette, compact = false, barWidth?: number): string | null {
  const ratio = contextUsageRatio(input);
  if (ratio === null) return null;
  const pct = Math.round(ratio * 100);
  const colorFn = (t: string) => p.c(p.contextColor(pct), t);
  const showBar = !compact && input.config.contextBarWidth > 0;
  const bar = showBar ? p.contextBar(pct, barWidth ?? input.config.contextBarWidth, input.config.unicode) : '';
  const label = compact ? 'Ctx' : (input.config.language === 'zh' ? '上下文' : 'Context');

  let valueText = `${pct}%`;
  if (input.config.contextValue === 'tokens' || input.config.contextValue === 'both') {
    const tokens = input.stdin.contextTokens ?? 0;
    const maxTokens = input.stdin.maxContextTokens ?? 0;
    const t = maxTokens > 0 ? `${formatTokens(tokens)}/${formatTokens(maxTokens)}` : formatTokens(tokens);
    valueText = input.config.contextValue === 'tokens' ? t : `${pct}% (${t})`;
  }
  return `${label} ${bar ? `${bar} ` : ''}${colorFn(valueText)}`;
}

function isManagedKimiModel(input: RenderInput): boolean {
  const { wire, modelConfig } = input;
  const alias = wire.modelAlias;
  if (alias) {
    const providerName = modelConfig.models[alias]?.provider;
    if (!providerName) return alias.startsWith('kimi-code/') || !alias.includes('/');
    if (providerName === 'managed:kimi-code') return true;
    const baseUrl = providerName ? modelConfig.providers[providerName]?.baseUrl : undefined;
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

function quotaWindowParts(input: RenderInput, p: Palette, opts: { compact?: boolean; hideReset?: boolean; barWidth?: number } = {}): string[] {
  const { config, quota, now } = input;
  if (!quota || quota.windows.length === 0 || !isManagedKimiModel(input)) return [];
  const stale = quota.ageMs !== null && quota.ageMs > 60_000;
  const windows = opts.compact ? quota.windows.slice(0, 1) : quota.windows;
  const out = windows.map((w, idx) => {
    const percentUsed = Math.round(w.usedRatio * 100);
    const displayPct = config.usageValue === 'remaining' ? Math.max(0, 100 - percentUsed) : percentUsed;
    const pctText = p.c(p.quotaColor(percentUsed), `${Math.round(displayPct)}%`);
    const label = config.quotaStyle === 'compact' ? `${w.label}:` : config.preset === 'compact' ? `${w.label}: ` : `${w.label} `;
    const barPct = config.usageValue === 'remaining' ? 100 - percentUsed : percentUsed;
    const bar = config.quotaStyle === 'bar'
      ? `${p.quotaBar(barPct, opts.barWidth ?? config.quotaBarWidth, config.unicode)} `
      : '';
    let resetText = '';
    if (!opts.hideReset && config.showResetCountdown && config.quotaStyle !== 'compact' && w.resetAtMs && w.resetAtMs > now) {
      const compactReset = config.preset === 'compact';
      resetText = compactReset ? ` ${p.label(`~${formatDurationCompact(w.resetAtMs - now)}`)}` : ` ${p.label(`(${formatDurationCompact(w.resetAtMs - now)})`)}`;
    }
    const text = `${label}${bar}${pctText}${resetText}`;
    return stale ? p.dim(text) : text;
  });
  return out;
}

function toolsPart(
  input: RenderInput,
  p: Palette,
  opts: { maxRunning?: number; maxVisible?: number } = {},
): string | null {
  const { wire, config } = input;
  const running = wire.runningTools.filter((t) => !(config.showSkills && t.name === 'Skill'));
  const maxRunning = opts.maxRunning ?? config.toolsMaxRunning;
  const maxVisible = opts.maxVisible ?? config.toolsMaxVisible;

  const parts: string[] = [];
  const shownRunning = maxRunning > 0 ? running.slice(-maxRunning) : [];
  for (const tool of shownRunning) {
    let target = '';
    if (tool.target) {
      const raw = sanitizeDisplayText(tool.target);
      const shown = tool.name === 'Bash' ? (raw.length > 20 ? `${raw.slice(0, 20)}…` : raw) : shortenPath(raw);
      if (shown) target = p.label(`: ${shown}`);
    }
    parts.push(`${p.yellow('◐')} ${p.cyan(shortenToolName(tool.name))}${target}`);
  }

  const counts = config.showSkills ? wire.completedCounts.filter(([n]) => n !== 'Skill') : wire.completedCounts;
  const visible = maxVisible === 0 ? [] : counts.slice(0, maxVisible);
  for (const [name, count] of visible) {
    parts.push(`${p.green('✓')} ${shortenToolName(name)} ${p.label(`×${count}`)}`);
  }
  if (counts.length > visible.length && maxVisible > 0) parts.push(p.label(`+${counts.length - visible.length} more`));
  return parts.length ? parts.join(' | ') : null;
}

const COMPLETED_RETENTION_MS = 60_000;

function shownAgents(agents: AgentEntry[], now: number, maxVisible: number): AgentEntry[] {
  if (maxVisible <= 0) return [];
  const seen = new Set<string>();
  const fresh = (a: AgentEntry) => !seen.has(a.id) && !!seen.add(a.id);
  const running = agents.filter((a) => a.status === 'running').filter(fresh).slice(-maxVisible);
  const slots = Math.min(1, Math.max(0, maxVisible - running.length));
  const recent = agents
    .filter((a) => a.status === 'completed' && a.endTime !== undefined && Number.isFinite(a.endTime) && now - a.endTime <= COMPLETED_RETENTION_MS)
    .filter(fresh)
    .slice(-slots);
  return [...running, ...recent];
}

function agentsPart(input: RenderInput, p: Palette, maxVisible?: number, descMax = 36): string | null {
  const { wire, now } = input;
  const shown = shownAgents(wire.agents, now, maxVisible ?? input.config.agentsMaxVisible);
  if (!shown.length) return null;
  const parts = shown.map((agent) => {
    const icon = agent.status === 'running' ? p.yellow('◐') : p.green('✓');
    const effort = agent.effort ? EFFORT_BADGE(agent.effort, input.config.unicode) : '';
    const badge = effort ? ` ${p.label(`[${effort}]`)}` : '';
    const desc = displayLabel(agent.description, descMax, '…');
    const ms = Math.max(0, (agent.endTime ?? now) - agent.startTime);
    const elapsed = ms < 1000 ? '<1s' : ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s` : `${Math.floor(ms / 3_600_000)}h`;
    return `${icon} ${p.magenta(displayLabel(agent.name, 20) || 'agent')}${badge}${desc ? p.label(`: ${desc}`) : ''} ${p.label(`(${elapsed})`)}`;
  });
  return parts.join(' | ');
}

function todosPart(input: RenderInput, p: Palette, contentMax = 36): string | null {
  const { todos } = input.wire;
  if (!todos || todos.length === 0) return null;
  const completed = todos.filter((t) => t.status === 'completed').length;
  const progress = p.label(`(${completed}/${todos.length})`);
  const current = todos.find((t) => t.status === 'in_progress');
  if (current) return `${p.yellow('▸')} ${displayLabel(current.content, contentMax, '…')} ${progress}`;
  if (completed === todos.length) {
    const text = input.config.language === 'zh' ? '全部完成' : 'All todos complete';
    return `${p.green('✓')} ${text} ${progress}`;
  }
  return null;
}

function namesPart(names: string[], title: string, p: Palette, maxVisible = 3): string | null {
  if (!names.length) return null;
  const shown = names.slice(0, maxVisible).map((n) => p.cyan(displayLabel(n, 32)));
  if (names.length > shown.length) shown.push(p.label(`+${names.length - shown.length} more`));
  return `${p.green('✓')} ${title} ${p.label(`(${names.length})`)}: ${shown.join(', ')}`;
}

function speedPart(input: RenderInput, p: Palette): string | null {
  if (input.wire.tps === null) return null;
  return p.label(`${Math.round(input.wire.tps)} t/s`);
}

function tokensPart(input: RenderInput, p: Palette): string | null {
  const u = input.wire.usage;
  const totalInput = u.input + u.cacheRead + u.cacheCreation;
  if (totalInput <= 0 && u.output <= 0) return null;
  const parts = [`${p.green('↑')}${formatTokens(u.output)}`, `${p.cyan(`↓${formatTokens(totalInput)}`)}`];
  if (totalInput > 0) parts.push(p.label(`cache ${Math.round((u.cacheRead / totalInput) * 100)}%`));
  return parts.join(' ');
}

export function renderLine(input: RenderInput): string {
  const { config, columns } = input;
  if (config.disabled) return '';

  const envNoColor = config.noColor;
  const p = createPalette(config.colors, {
    noColor: envNoColor,
    contextWarning: config.contextWarningThreshold,
    contextCritical: config.contextCriticalThreshold,
    usageWarning: config.usageWarningThreshold,
    usageCritical: config.usageCriticalThreshold,
  });

  const sep = config.unicode ? ' │ ' : ' | ';
  const sepActive = sep;
  const maxWidth = config.maxWidth > 0 ? config.maxWidth : columns && columns > 20 ? columns - 2 : 220;

  type Item = { key: string; group: string; text: string };

  const buildItems = (mode: 'full' | 'tight'): Item[] => {
    const items: Item[] = [];
    const order = config.elementOrder;
    const tight = mode === 'tight';

    for (const key of order) {
      if (config.preset === 'compact' && key === 'context') continue;
      if (config.preset === 'minimal' && key === 'agents') continue;
      let text: string | null = null;
      if (key === 'model') text = config.preset === 'compact' ? modelClusterCompact(input, p) : modelPart(input, p);
      else if (key === 'project') text = projectPart(input, p, tight);
      else if (key === 'context') text = config.preset === 'minimal' ? contextPart(input, p, true) : contextPart(input, p, false, tight ? 5 : config.contextBarWidth);
      else if (key === 'quota') {
        const parts = quotaWindowParts(input, p, {
          compact: config.preset === 'minimal',
          hideReset: tight,
          barWidth: tight ? 5 : config.quotaBarWidth,
        });
        for (const part of parts) items.push({ key: `quota-${items.length}`, group: 'quota', text: part });
        continue;
      } else if (key === 'tools' && config.preset !== 'minimal') {
        text = toolsPart(input, p, tight ? { maxRunning: Math.min(1, config.toolsMaxRunning), maxVisible: Math.min(2, config.toolsMaxVisible) } : {});
      } else if (key === 'agents' && config.preset !== 'minimal') {
        text = agentsPart(input, p, tight ? Math.min(1, config.agentsMaxVisible) : config.agentsMaxVisible, tight ? 20 : 32);
      } else if (key === 'todos' && config.preset !== 'minimal') {
        text = todosPart(input, p, tight ? 18 : 32);
      } else if (key === 'skills' && config.showSkills) {
        text = namesPart(input.wire.skills, 'Skills', p, tight ? 2 : 3);
      } else if (key === 'mcp' && config.showMcp) {
        text = input.wire.mcpErrors.length
          ? p.red(`MCP errors: ${input.wire.mcpErrors.join(', ')}`)
          : namesPart(input.wire.mcpServers, 'MCPs', p, 3);
      } else if (key === 'speed' && config.showSpeed) {
        text = speedPart(input, p);
      } else if (key === 'tokens' && config.showTokens) {
        text = tokensPart(input, p);
      }
      if (text) items.push({ key: `${key}-${items.length}`, group: key, text });
    }
    return items;
  };

  const joinItems = (items: Item[]) => items.map((i) => i.text).join(sepActive);

  const full = joinItems(buildItems('full'));
  if (visibleWidth(full) <= maxWidth) return full;

  const tightItems = buildItems('tight');
  let tight = joinItems(tightItems);
  if (visibleWidth(tight) <= maxWidth) return tight;

  // Progressive drop of lower-priority groups while preserving model, project, context and quota.
  const dropOrder = ['mcp', 'skills', 'tokens', 'speed', 'todos', 'agents', 'tools'];
  let current = [...tightItems];
  for (const group of dropOrder) {
    if (visibleWidth(joinItems(current)) <= maxWidth) break;
    current = current.filter((i) => i.group !== group);
  }
  tight = joinItems(current);
  if (visibleWidth(tight) <= maxWidth) return tight;

  // Shrink project to bare git:(branch) before dropping quota windows.
  const bareGit = projectPart(input, p, true, true);
  current = current.map((item) => (item.group === 'project' && bareGit ? { ...item, text: bareGit } : item));
  tight = joinItems(current);
  if (visibleWidth(tight) <= maxWidth) return tight;

  // Last resorts: context without bar, then single quota window, then truncate safely.
  const minimalCtx = contextPart(input, p, true);
  current = current.map((item) => (item.group === 'context' && minimalCtx ? { ...item, text: minimalCtx } : item));
  if (visibleWidth(joinItems(current)) > maxWidth) {
    const seenQuota = { done: false };
    current = current.filter((item) => {
      if (item.group !== 'quota') return true;
      if (!seenQuota.done) { seenQuota.done = true; return true; }
      return false;
    });
  }
  const finalText = joinItems(current);
  if (!finalText) return truncateToWidth(modelPart(input, p), maxWidth);
  return truncateToWidth(finalText, maxWidth);
}
