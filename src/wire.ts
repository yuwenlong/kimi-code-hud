import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { TodoItem, TodoStatus, WireSummary, RunningTool, AgentEntry } from './types.ts';
import { displayLabel, sanitizeDisplayText } from './sanitize.ts';
import { median } from './format.ts';

const PARSER_VERSION = 1;
const INITIAL_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const STALE_RUNNING_MS = 15 * 60_000;
const MCP_NAME_RE = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/;

interface RunningEntry {
  name: string;
  target?: string;
  since: number;
}

interface SubagentState {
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

interface PersistedState {
  version: number;
  offsets: Record<string, number>;
  completed: Record<string, number>;
  running: Record<string, RunningEntry>;
  skills: string[];
  mcpServers: Record<string, number>;
  mcpKnown: string[];
  mcpErrors: string[];
  subagents: Record<string, SubagentState>;
  subagentByToolCall: Record<string, string>;
  todos: TodoItem[];
  usage: { input: number; output: number; cacheRead: number; cacheCreation: number };
  errorCount: number;
  speeds: number[];
  modelAlias?: string;
  effort?: string;
  activeTurnSince: number | null;
}

export function createInitialState(): PersistedState {
  return {
    version: PARSER_VERSION,
    offsets: {},
    completed: {},
    running: {},
    skills: [],
    mcpServers: {},
    mcpKnown: [],
    mcpErrors: [],
    subagents: {},
    subagentByToolCall: {},
    todos: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    errorCount: 0,
    speeds: [],
    activeTurnSince: null,
  };
}

function loadState(file: string): PersistedState {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.version === PARSER_VERSION && typeof raw.offsets === 'object') {
      const base = createInitialState();
      return { ...base, ...raw, usage: { ...base.usage, ...(raw.usage || {}) } };
    }
  } catch {}
  return createInitialState();
}

function saveState(file: string, state: PersistedState): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function mapTodoStatus(status: unknown): TodoStatus | null {
  switch (status) {
    case 'pending':
    case 'not_started':
      return 'pending';
    case 'in_progress':
    case 'running':
      return 'in_progress';
    case 'completed':
    case 'complete':
    case 'done':
      return 'completed';
    default:
      return null;
  }
}

function parseTodos(value: unknown): TodoItem[] | null {
  if (!Array.isArray(value)) return null;
  const out: TodoItem[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const content = displayLabel(rec.title ?? rec.content, 120, '…');
    const status = mapTodoStatus(rec.status);
    if (content && status) out.push({ content, status });
  }
  return out;
}

function mcpServerOf(toolName: string): string | null {
  if (!toolName.startsWith('mcp__')) return null;
  const match = MCP_NAME_RE.exec(toolName);
  if (match) return match[1];
  const parts = toolName.split('__');
  return parts.length >= 3 ? parts[1] : null;
}

/** Extract a short human target for a tool call, claude-hud style. */
export function toolTarget(toolName: string, args: unknown, display: unknown): string | undefined {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const d = display && typeof display === 'object' ? (display as Record<string, unknown>) : {};
  switch (toolName) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'ReadMediaFile':
    case 'MultiEdit':
      return sanitizeDisplayText(a.path ?? a.file_path ?? d.path) || undefined;
    case 'Glob':
    case 'Grep':
      return sanitizeDisplayText(a.pattern ?? a.query ?? d.query) || undefined;
    case 'Skill':
      return displayLabel(a.skill ?? d.skill_name, 32) || undefined;
    case 'Bash': {
      const cmd = sanitizeDisplayText(a.command ?? d.command);
      if (!cmd) return undefined;
      return cmd.length > 32 ? `${cmd.slice(0, 32)}...` : cmd;
    }
    case 'FetchURL':
    case 'WebFetch':
      return sanitizeDisplayText(a.url ?? d.url).slice(0, 40) || undefined;
    case 'WebSearch':
      return displayLabel(a.query, 32) || undefined;
    default:
      return undefined;
  }
}

function processLoopEvent(
  state: PersistedState,
  ev: Record<string, unknown>,
  t: number,
  now: number,
  agentName: string,
): void {
  const type = ev.type;
  if (type === 'tool.call') {
    const name = sanitizeDisplayText(ev.name) || 'tool';
    if (agentName !== 'main') {
      if (state.subagents[agentName]) state.subagents[agentName].lastTool = name;
      const server = mcpServerOf(name);
      if (server) state.mcpServers[server] = (state.mcpServers[server] || 0) + 1;
      return;
    }
    const toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : '';
    const target = toolTarget(name, ev.args, ev.display);
    if (toolCallId) state.running[toolCallId] = { name, ...(target ? { target } : {}), since: t || now };

    if (name === 'TodoList' || name === 'TodoWrite') {
      const todos = parseTodos((ev.args as Record<string, unknown> | undefined)?.todos ?? (ev.args as Record<string, unknown> | undefined)?.items);
      if (todos) state.todos = todos;
    } else if (name === 'Skill') {
      const skill = displayLabel((ev.args as Record<string, unknown> | undefined)?.skill, 48);
      if (skill && !state.skills.includes(skill)) state.skills.push(skill);
      if (state.skills.length > 32) state.skills = state.skills.slice(-32);
    }

    const server = mcpServerOf(name);
    if (server) state.mcpServers[server] = (state.mcpServers[server] || 0) + 1;
    return;
  }

  if (type === 'tool.result') {
    const toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : '';
    if (agentName === 'main') {
      const entry = toolCallId ? state.running[toolCallId] : undefined;
      if (entry) {
        delete state.running[toolCallId];
        if (entry.name !== 'Agent') state.completed[entry.name] = (state.completed[entry.name] || 0) + 1;
        const res = ev.result as { isError?: unknown } | undefined;
        if (res?.isError === true) {
          state.errorCount = (state.errorCount || 0) + 1;
          const server = mcpServerOf(entry.name);
          if (server && !state.mcpErrors.includes(server)) state.mcpErrors.push(server);
        }
      }
    }
    if (toolCallId && state.subagentByToolCall[toolCallId]) {
      const subId = state.subagentByToolCall[toolCallId];
      const sub = state.subagents[subId];
      if (sub && sub.status === 'running') {
        const res = ev.result as { isError?: unknown } | undefined;
        sub.status = res?.isError === true ? 'failed' : 'completed';
        sub.endTime = t || now;
      }
      delete state.subagentByToolCall[toolCallId];
    }
    return;
  }

  if (type === 'step.end') {
    const usage = ev.usage as Record<string, unknown> | undefined;
    const output = num(usage?.output);
    const streamMs = num(ev.llmStreamDurationMs);
    if (output > 0 && streamMs >= 250) {
      const tps = output / (streamMs / 1000);
      if (tps > 0 && tps <= 1000) {
        state.speeds.push(tps);
        if (state.speeds.length > 20) state.speeds = state.speeds.slice(-20);
      }
    }
  }
}

/** Exported for direct unit testing of record folding. */
export function foldRecord(state: PersistedState, row: Record<string, unknown>, agentName: string, now: number): void {
  const type = row.type;
  const t = typeof row.time === 'number' && Number.isFinite(row.time) ? row.time : now;

  if (type === 'profile.bind') {
    if (typeof row.modelAlias === 'string' && row.modelAlias) state.modelAlias = row.modelAlias;
    if (typeof row.thinkingEffort === 'string' && row.thinkingEffort) state.effort = row.thinkingEffort;
    return;
  }
  if (type === 'config.update') {
    if (typeof row.thinkingEffort === 'string' && row.thinkingEffort) state.effort = row.thinkingEffort;
    if (typeof row.modelAlias === 'string' && row.modelAlias) state.modelAlias = row.modelAlias;
    return;
  }
  if (type === 'turn.prompt') {
    const origin = row.origin as { kind?: string } | undefined;
    if (!origin || origin.kind === 'user') state.activeTurnSince = t;
    return;
  }
  if (type === 'turn.ended') {
    if (agentName === 'main') state.activeTurnSince = null;
    return;
  }
  if (type === 'context.append_loop_event') {
    const ev = row.event as Record<string, unknown> | undefined;
    if (ev && typeof ev === 'object') processLoopEvent(state, ev, t, now, agentName);
    return;
  }
  if (type === 'usage.record') {
    if (row.usageScope === 'prediction') return;
    const u = row.usage as Record<string, unknown> | undefined;
    if (u) {
      state.usage.input += num(u.inputOther ?? u.inputTokens);
      state.usage.output += num(u.output ?? u.outputTokens);
      state.usage.cacheRead += num(u.inputCacheRead ?? u.cacheReadInputTokens);
      state.usage.cacheCreation += num(u.inputCacheCreation ?? u.cacheCreationInputTokens);
    }
    return;
  }
  if (type === 'tools.update_store') {
    if (row.key === 'todo') {
      const todos = parseTodos(row.value);
      if (todos) state.todos = todos;
    }
    return;
  }
  if (type === 'subagent.spawned') {
    const id = typeof row.subagentId === 'string' ? row.subagentId : '';
    if (!id) return;
    const prev = state.subagents[id];
    state.subagents[id] = {
      id,
      name: displayLabel(row.subagentName, 32) || prev?.name || 'agent',
      description: displayLabel(row.description, 80) || prev?.description,
      model: typeof row.model === 'string' ? row.model : prev?.model,
      effort: typeof row.thinkingEffort === 'string' ? row.thinkingEffort : prev?.effort,
      status: prev?.status === 'running' ? 'running' : 'running',
      startTime: prev?.startTime ?? t,
    };
    if (typeof row.parentToolCallId === 'string' && row.parentToolCallId) {
      state.subagentByToolCall[row.parentToolCallId] = id;
    }
    return;
  }
  if (type === 'subagent.started') {
    const id = typeof row.subagentId === 'string' ? row.subagentId : '';
    const sub = id ? state.subagents[id] : undefined;
    if (sub && sub.status !== 'running') {
      // Resumed or restarted run of the same subagent id.
      sub.status = 'running';
      delete sub.endTime;
    }
    return;
  }
  if (type === 'subagent.completed' || type === 'subagent.failed' || type === 'subagent.cancelled') {
    const id = typeof row.subagentId === 'string' ? row.subagentId : '';
    const sub = id ? state.subagents[id] : undefined;
    if (sub) {
      sub.status = type === 'subagent.completed' ? 'completed' : type === 'subagent.failed' ? 'failed' : 'cancelled';
      sub.endTime = t;
    }
    return;
  }
  if (type === 'mcp.tools_discovered') {
    const server = displayLabel(row.serverName, 48);
    if (server && !state.mcpKnown.includes(server)) state.mcpKnown.push(server);
    return;
  }
  if (type === 'mcp.server_failed') {
    const server = displayLabel(row.serverName, 48);
    if (server && !state.mcpErrors.includes(server)) state.mcpErrors.push(server);
    return;
  }
  if (type === 'mcp.server_failure_resolved') {
    const server = displayLabel(row.serverName, 48);
    if (server) state.mcpErrors = state.mcpErrors.filter((s) => s !== server);
  }
}

function readWireFileIncremental(state: PersistedState, wirePath: string, agentName: string, now: number): void {
  let size: number;
  try {
    size = fs.statSync(wirePath).size;
  } catch {
    return;
  }
  let offset = state.offsets[agentName] ?? 0;
  if (!Number.isFinite(offset) || offset < 0 || offset > size) offset = 0;

  let start = offset;
  if (start === 0 && size > INITIAL_TAIL_BYTES) start = size - INITIAL_TAIL_BYTES;
  else if (size - start > MAX_FRAME_BYTES) start = size - INITIAL_TAIL_BYTES;
  if (size - start <= 0) {
    state.offsets[agentName] = size;
    return;
  }

  let buf: Buffer;
  try {
    const fd = fs.openSync(wirePath, 'r');
    try {
      buf = Buffer.alloc(size - start);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, start);
      buf = buf.subarray(0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return;
  }

  // If we jumped into the middle of the file, drop the partial first line.
  if (start > offset || (offset === 0 && start > 0)) {
    const firstNl = buf.indexOf(0x0a);
    if (firstNl === -1) {
      state.offsets[agentName] = size;
      return;
    }
    buf = buf.subarray(firstNl + 1);
    start += firstNl + 1;
  }

  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl === -1) return;
  const text = buf.subarray(0, lastNl).toString('utf8');
  state.offsets[agentName] = start + lastNl + 1;

  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row && typeof row === 'object') foldRecord(state, row, agentName, now);
    } catch {}
  }
}

function emptySummary(): WireSummary {
  return {
    runningTools: [],
    completedCounts: [],
    errorCount: 0,
    skills: [],
    mcpServers: [],
    mcpErrors: [],
    mcpCalls: 0,
    agents: [],
    todos: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    tps: null,
    activeTurnSince: null,
  };
}

/** Incrementally read all agent wire journals of a session and persist cursors in dataDir. */
export function collectWireSummary(
  agentsDir: string | null,
  dataDir: string,
  sessionKey: string,
  now = Date.now(),
): WireSummary {
  if (!agentsDir || !dataDir) return emptySummary();
  const hash = crypto.createHash('sha256').update(sessionKey || agentsDir).digest('hex').slice(0, 16);
  const stateFile = path.join(dataDir, 'sessions', `s-${hash}.json`);
  const state = loadState(stateFile);

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  } catch {}

  // Main wire first so subagent.spawned is registered before reading subagent journals.
  entries.sort((a, b) => (a.name === 'main' ? -1 : b.name === 'main' ? 1 : 0));
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    readWireFileIncremental(state, path.join(agentsDir, ent.name, 'wire.jsonl'), ent.name, now);
  }

  // Expire stale running tools left behind by crashed turns.
  for (const [id, entry] of Object.entries(state.running)) {
    if (now - entry.since > STALE_RUNNING_MS) delete state.running[id];
  }

  saveState(stateFile, state);

  const runningTools: RunningTool[] = Object.values(state.running).map((r) => ({
    name: r.name,
    ...(r.target ? { target: r.target } : {}),
    since: r.since,
  }));
  const completedCounts = Object.entries(state.completed).sort((a, b) => b[1] - a[1]);
  const mcpServers = Array.from(new Set([...state.mcpKnown, ...Object.keys(state.mcpServers)]));

  return {
    runningTools,
    completedCounts,
    errorCount: state.errorCount || 0,
    skills: state.skills,
    mcpServers,
    mcpErrors: state.mcpErrors,
    mcpCalls: Object.values(state.mcpServers).reduce((a, b) => a + b, 0),
    agents: Object.values(state.subagents).map((s): AgentEntry => ({
      id: s.id,
      name: s.name,
      ...(s.description ? { description: s.description } : {}),
      ...(s.model ? { model: s.model } : {}),
      ...(s.effort ? { effort: s.effort } : {}),
      status: s.status,
      startTime: s.startTime,
      ...(s.endTime !== undefined ? { endTime: s.endTime } : {}),
      ...(s.lastTool ? { lastTool: s.lastTool } : {}),
    })),
    todos: state.todos,
    usage: state.usage,
    tps: median(state.speeds.slice(-5)),
    ...(state.modelAlias ? { modelAlias: state.modelAlias } : {}),
    ...(state.effort ? { effort: state.effort } : {}),
    activeTurnSince: state.activeTurnSince,
  };
}
