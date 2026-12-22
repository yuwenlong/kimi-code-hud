import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { TodoItem, TodoStatus, ToolEntry, AgentEntry, TranscriptData, SessionTokenUsage } from './types.ts';
import { displayLabel, sanitizeDisplayText } from './utils/sanitize.ts';


const PARSER_VERSION = 3;
const INITIAL_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const STALE_RUNNING_MS = 15 * 60_000;
const SPEED_MAX_AGE_MS = 3 * 60_000;
const MAX_KEPT_TOOLS = 1200;
const MCP_NAME_RE = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/;

interface StoredTool {
  id: string;
  name: string;
  target?: string;
  status: 'running' | 'completed' | 'error';
  startTime: number;
  endTime?: number;
}

interface StoredAgent {
  id: string;
  type: string;
  model?: string;
  description?: string;
  effort?: string;
  status: 'running' | 'completed';
  startTime: number;
  endTime?: number;
  background?: boolean;
}

interface PersistedState {
  version: number;
  offsets: Record<string, number>;
  tools: StoredTool[];
  runningIndex: Record<string, number>;
  skills: string[];
  mcpServers: string[];
  mcpErrors: string[];
  agents: StoredAgent[];
  subagentByToolCall: Record<string, string>;
  todos: TodoItem[];
  sessionTokens: SessionTokenUsage;
  turnTokens: SessionTokenUsage;
  lastTurnTokens: SessionTokenUsage | null;
  turnActive: boolean;
  compactionCount: number;
  sessionStart?: number;
  lastAssistantResponseAt?: number;
  contextTokens?: number;
  lastAssistantModel?: string;
  effort?: string;
  speeds: Array<{ v: number; at: number }>;
}

const zeroUsage = (): SessionTokenUsage => ({ inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 });

function median(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

export function createInitialState(): PersistedState {
  return {
    version: PARSER_VERSION,
    offsets: {},
    tools: [],
    runningIndex: {},
    skills: [],
    mcpServers: [],
    mcpErrors: [],
    agents: [],
    subagentByToolCall: {},
    todos: [],
    sessionTokens: zeroUsage(),
    turnTokens: zeroUsage(),
    lastTurnTokens: null,
    turnActive: false,
    compactionCount: 0,
    speeds: [],
  };
}

function loadState(file: string): PersistedState {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.version === PARSER_VERSION && Array.isArray(raw.tools)) {
      const base = createInitialState();
      const merged: PersistedState = {
        ...base,
        ...raw,
        sessionTokens: { ...base.sessionTokens, ...(raw.sessionTokens || {}) },
        turnTokens: { ...base.turnTokens, ...(raw.turnTokens || {}) },
      };
      // Rebuild runningIndex from tools array so stale indices never point at wrong entries.
      merged.runningIndex = {};
      merged.tools.forEach((t, idx) => {
        if (t.status === 'running') merged.runningIndex[t.id] = idx;
      });
      return merged;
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
      return displayLabel(a.skill ?? d.skill_name, 64) || undefined;
    case 'Bash':
      return sanitizeDisplayText(a.command ?? d.command) || undefined;
    case 'FetchURL':
    case 'WebFetch':
      return sanitizeDisplayText(a.url ?? d.url).slice(0, 80) || undefined;
    case 'WebSearch':
      return displayLabel(a.query, 64) || undefined;
    default:
      return undefined;
  }
}

function rebuildRunningIndex(state: PersistedState): void {
  state.runningIndex = {};
  state.tools.forEach((t, idx) => {
    if (t.status === 'running') state.runningIndex[t.id] = idx;
  });
}

function processLoopEvent(state: PersistedState, ev: Record<string, unknown>, t: number, now: number, agentName: string): void {
  const type = ev.type;
  if (type === 'tool.call') {
    const name = sanitizeDisplayText(ev.name) || 'tool';
    if (agentName !== 'main') return;
    const toolCallId = typeof ev.toolCallId === 'string' && ev.toolCallId ? ev.toolCallId : `idx-${state.tools.length}-${t}`;
    const target = toolTarget(name, ev.args, ev.display);
    if (state.runningIndex[toolCallId] === undefined) {
      state.runningIndex[toolCallId] = state.tools.length;
      state.tools.push({
        id: toolCallId,
        name,
        ...(target ? { target } : {}),
        status: 'running',
        startTime: t || now,
      });
    }
    if (name === 'TodoList' || name === 'TodoWrite') {
      const args = ev.args as Record<string, unknown> | undefined;
      const todos = parseTodos(args?.todos ?? args?.items);
      if (todos) state.todos = todos;
    } else if (name === 'Skill') {
      const skill = displayLabel((ev.args as Record<string, unknown> | undefined)?.skill, 64);
      if (skill && !state.skills.includes(skill)) state.skills.push(skill);
    }
    const server = mcpServerOf(name);
    if (server && !state.mcpServers.includes(server)) state.mcpServers.push(server);
    return;
  }

  if (type === 'tool.result') {
    const toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : '';
    if (agentName === 'main' && toolCallId && state.runningIndex[toolCallId] !== undefined) {
      const idx = state.runningIndex[toolCallId];
      const entry = state.tools[idx];
      const res = ev.result as { isError?: unknown } | undefined;
      if (entry) {
        entry.status = res?.isError === true ? 'error' : 'completed';
        entry.endTime = t || now;
      }
      delete state.runningIndex[toolCallId];
      if (res?.isError === true && entry) {
        const server = mcpServerOf(entry.name);
        if (server && !state.mcpErrors.includes(server)) state.mcpErrors.push(server);
      } else if (entry) {
        const server = mcpServerOf(entry.name);
        if (server) state.mcpErrors = state.mcpErrors.filter((s) => s !== server);
      }
      // Compact completed prefix occasionally so arrays stay bounded without losing running indices.
      if (state.tools.length > MAX_KEPT_TOOLS) {
        const nonRunning = state.tools.filter((item) => item.status !== 'running');
        const dropCount = nonRunning.length - Math.floor(MAX_KEPT_TOOLS * 0.8);
        if (dropCount > 0) {
          const dropSet = new Set(nonRunning.slice(0, dropCount));
          state.tools = state.tools.filter((item) => item.status === 'running' || !dropSet.has(item));
          rebuildRunningIndex(state);
        }
      }
    }
    // Parent Agent tool completion also resolves the subagent if mirror events were missed.
    if (toolCallId && state.subagentByToolCall[toolCallId]) {
      const subId = state.subagentByToolCall[toolCallId];
      const sub = state.agents.find((a) => a.id === subId);
      const res = ev.result as { isError?: unknown } | undefined;
      if (sub && sub.status === 'running') {
        sub.status = 'completed';
        sub.endTime = t || now;
        void res;
      }
      delete state.subagentByToolCall[toolCallId];
    }
    return;
  }

  if (type === 'step.end') {
    const usage = ev.usage as Record<string, unknown> | undefined;
    const output = num(usage?.output);
    const streamMs = num(ev.llmStreamDurationMs);
    const ctxTokens = num(usage?.inputOther) + num(usage?.inputCacheRead) + num(usage?.inputCacheCreation);
    if (agentName === 'main' && ctxTokens > 0) state.contextTokens = ctxTokens;
    if (agentName === 'main') {
      state.lastAssistantResponseAt = t;
      if (typeof ev.model === 'string' && ev.model) state.lastAssistantModel = ev.model;
    }
    if (output > 0 && streamMs >= 250) {
      const tps = output / (streamMs / 1000);
      if (tps > 0 && tps <= 1000) {
        state.speeds.push({ v: tps, at: t || now });
        if (state.speeds.length > 30) state.speeds = state.speeds.slice(-30);
      }
    }
  }
}

/** Exported for unit testing of record folding. */
export function foldRecord(state: PersistedState, row: Record<string, unknown>, agentName: string, now: number): void {
  const type = row.type;
  const t = typeof row.time === 'number' && Number.isFinite(row.time) ? row.time : now;

  if (type === 'metadata') {
    if (typeof row.created_at === 'number') state.sessionStart ??= row.created_at;
    return;
  }
  if (type === 'profile.bind') {
    if (typeof row.modelAlias === 'string' && row.modelAlias) state.lastAssistantModel = row.modelAlias;
    if (typeof row.thinkingEffort === 'string' && row.thinkingEffort) state.effort = row.thinkingEffort;
    if (state.sessionStart === undefined) state.sessionStart = t;
    return;
  }
  if (type === 'config.update') {
    if (typeof row.thinkingEffort === 'string' && row.thinkingEffort) state.effort = row.thinkingEffort;
    return;
  }
  if (type === 'turn.prompt') {
    const origin = row.origin as { kind?: string } | undefined;
    if (agentName === 'main' && (!origin || origin.kind === 'user')) {
      if (state.turnActive) state.lastTurnTokens = state.turnTokens;
      state.turnTokens = zeroUsage();
      state.turnActive = true;
    }
    return;
  }
  if (type === 'turn.ended') {
    if (agentName === 'main') {
      state.lastTurnTokens = state.turnTokens;
      state.lastAssistantResponseAt = t;
    }
    return;
  }
  if (type === 'context.apply_compaction') {
    if (agentName === 'main') state.compactionCount += 1;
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
      const input = num(u.inputOther ?? u.inputTokens);
      const output = num(u.output ?? u.outputTokens);
      const cacheCreation = num(u.inputCacheCreation ?? u.cacheCreationInputTokens);
      const cacheRead = num(u.inputCacheRead ?? u.cacheReadInputTokens);
      state.sessionTokens.inputTokens += input;
      state.sessionTokens.outputTokens += output;
      state.sessionTokens.cacheCreationTokens += cacheCreation;
      state.sessionTokens.cacheReadTokens += cacheRead;
      if (agentName === 'main') {
        state.turnTokens.inputTokens += input;
        state.turnTokens.outputTokens += output;
        state.turnTokens.cacheCreationTokens += cacheCreation;
        state.turnTokens.cacheReadTokens += cacheRead;
      }
    }
    return;
  }
  if (type === 'tools.update_store') {
    if (row.key === 'todo' && agentName === 'main') {
      const todos = parseTodos(row.value);
      if (todos) state.todos = todos;
    }
    return;
  }
  if (type === 'subagent.spawned') {
    const id = typeof row.subagentId === 'string' ? row.subagentId : '';
    if (!id) return;
    const prev = state.agents.find((a) => a.id === id);
    const next: StoredAgent = {
      id,
      type: displayLabel(row.subagentName, 64) || prev?.type || 'agent',
      description: displayLabel(row.description, 120) || prev?.description,
      model: typeof row.model === 'string' ? row.model : prev?.model,
      effort: typeof row.thinkingEffort === 'string' ? row.thinkingEffort : prev?.effort,
      status: 'running',
      startTime: prev?.startTime ?? t,
      ...(typeof row.runInBackground === 'boolean' ? { background: row.runInBackground } : {}),
    };
    if (prev) state.agents[state.agents.indexOf(prev)] = next;
    else state.agents.push(next);
    if (typeof row.parentToolCallId === 'string' && row.parentToolCallId) {
      state.subagentByToolCall[row.parentToolCallId] = id;
    }
    return;
  }
  if (type === 'subagent.started') {
    const id = typeof row.subagentId === 'string' ? row.subagentId : '';
    const sub = state.agents.find((a) => a.id === id);
    if (sub && sub.status !== 'running') {
      sub.status = 'running';
      delete sub.endTime;
    }
    return;
  }
  if (type === 'subagent.completed' || type === 'subagent.failed' || type === 'subagent.cancelled') {
    const id = typeof row.subagentId === 'string' ? row.subagentId : '';
    const sub = id ? state.agents.find((a) => a.id === id) : undefined;
    if (sub) {
      sub.status = 'completed';
      sub.endTime = t;
    }
    return;
  }
  if (type === 'mcp.tools_discovered') {
    const server = displayLabel(row.serverName, 64);
    if (server && !state.mcpServers.includes(server)) state.mcpServers.push(server);
    return;
  }
  if (type === 'mcp.server_failed') {
    const server = displayLabel(row.serverName, 64);
    if (server && !state.mcpErrors.includes(server)) state.mcpErrors.push(server);
    return;
  }
  if (type === 'mcp.server_failure_resolved') {
    const server = displayLabel(row.serverName, 64);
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

  if (start > offset) {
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

export interface WireResult {
  transcript: TranscriptData;
  effort?: string;
  tps: number | null;
  sessionStartMs: number | null;
}

export function collectWireResult(
  agentsDir: string | null,
  dataDir: string,
  sessionKey: string,
  now = Date.now(),
  fallbackCreatedAtMs?: number | null,
): WireResult {
  const hash = crypto.createHash('sha256').update(sessionKey || agentsDir || 'none').digest('hex').slice(0, 16);
  const stateFile = path.join(dataDir, 'sessions', `s-${hash}.json`);
  const state = loadState(stateFile);

  if (agentsDir) {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(agentsDir, { withFileTypes: true }); } catch {}
    entries.sort((a, b) => (a.name === 'main' ? -1 : b.name === 'main' ? 1 : 0));
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      readWireFileIncremental(state, path.join(agentsDir, ent.name, 'wire.jsonl'), ent.name, now);
    }

    for (const idx of Object.values(state.runningIndex)) {
      const item = state.tools[idx];
      if (item && now - item.startTime > STALE_RUNNING_MS) {
        item.status = 'completed';
        item.endTime = now;
      }
    }
    rebuildRunningIndex(state);
  }
  state.speeds = state.speeds.filter((x) => x && typeof x.v === 'number' && now - x.at < SPEED_MAX_AGE_MS);
  saveState(stateFile, state);

  const tools: ToolEntry[] = state.tools.map((t) => ({
    id: t.id,
    name: t.name,
    ...(t.target ? { target: t.target } : {}),
    status: t.status,
    startTime: new Date(t.startTime),
    ...(t.endTime !== undefined ? { endTime: new Date(t.endTime) } : {}),
  }));
  const agents: AgentEntry[] = state.agents.map((a) => ({
    id: a.id,
    type: a.type,
    ...(a.model ? { model: a.model } : {}),
    ...(a.description ? { description: a.description } : {}),
    ...(a.effort ? { effort: a.effort } : {}),
    status: a.status,
    startTime: new Date(a.startTime),
    ...(a.endTime !== undefined ? { endTime: new Date(a.endTime) } : {}),
  }));

  const startMs = fallbackCreatedAtMs ?? state.sessionStart ?? null;
  const transcript: TranscriptData = {
    tools,
    skills: state.skills,
    mcpServers: state.mcpServers,
    mcpErrors: state.mcpErrors,
    agents,
    todos: state.todos,
    sessionTokens: state.sessionTokens,
    compactionCount: state.compactionCount,
    ...(startMs ? { sessionStart: new Date(startMs) } : {}),
    ...(state.lastAssistantResponseAt !== undefined ? { lastAssistantResponseAt: new Date(state.lastAssistantResponseAt) } : {}),
    ...(state.lastTurnTokens && (state.lastTurnTokens.inputTokens + state.lastTurnTokens.outputTokens) > 0 ? { lastTurnTokens: state.lastTurnTokens } : {}),
    ...(state.contextTokens !== undefined ? { contextTokens: state.contextTokens } : {}),
    ...(state.lastAssistantModel ? { lastAssistantModel: state.lastAssistantModel } : {}),
  };

  return {
    transcript,
    ...(state.effort ? { effort: state.effort } : {}),
    tps: median(state.speeds.map((x) => x.v).slice(-5)),
    sessionStartMs: startMs,
  };
}
