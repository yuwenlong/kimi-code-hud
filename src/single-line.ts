// Build Kimi's single-line status slot directly from original claude-hud component renderers.
// Every segment is the untouched original claude-hud string (styling and text intact);
// only selection of segments adapts to the available width.

import type { RenderContext } from './types.ts';
import { createFrame } from './render/frame.ts';
import { RESET } from './render/colors.ts';

// Actual terminal columns for mostly-1-cell geometric glyphs (Linux/UTF-8 terminals render
// block/box/geometric ambiguous codepoints as 1 column). CJK ideographs and pictographs stay 2 cells.
function realWidth(str: string): number {
  const clean = str.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?)/g, '');
  let w = 0;
  for (const ch of clean) {
    const cp = ch.codePointAt(0) || 0;
    if (cp < 32 || (cp >= 0x7f && cp <= 0x9f)) continue;
    if (cp >= 0x2e80 && cp <= 0x9fff || cp >= 0xac00 && cp <= 0xd7a3 || cp >= 0xf900 && cp <= 0xfaff || cp >= 0x20000 && cp <= 0x3fffd || cp >= 0x1f300 && cp <= 0x1faff || cp === 0x26a0 || cp === 0x23f1) w += 2;
    else w += 1;
  }
  return w;
}
import { contextLine } from './render/context.ts';
import { usageParts } from './render/usage.ts';
import { activityLine, type ActivityElement } from './render/activity.ts';
import { memoryLine, environmentLine, cacheHitRateLine, promptCacheLine, sessionTimeLine, addedDirsLine } from './render/lines.ts';
import {
  modelBadge, projectParts, sessionNamePart, versionPart, durationPart, extraPart, costPart, speedPart,
  authPart, customLinePart, advisorPart, sessionTokensSummary, compactionsPart,
} from './render/parts.ts';
import { t } from './i18n/index.ts';

const PRIORITY: Record<string, number> = {
  model: 0,
  project: 1,
  context: 2,
  usage: 3,
  memory: 4,
  speed: 5,
  tools: 6,
  agents: 7,
  todos: 8,
  duration: 9,
  cost: 13,
  sessionTokens: 14,
  compactions: 15,
  environment: 16,
  skills: 17,
  mcp: 18,
  cacheHitRate: 19,
  promptCache: 20,
  sessionTime: 21,
  sessionName: 22,
  version: 23,
  extra: 24,
  custom: 25,
  advisor: 26,
  addedDirs: 27,
};

function sliceRealWidth(str: string, budget: number): string {
  if (realWidth(str) <= budget) return str;
  let out = '';
  let used = 0;
  const tokens = str.match(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?)|./gsu) || [];
  for (const tok of tokens) {
    if (tok.startsWith('\x1b')) { out += tok; continue; }
    const w = realWidth(tok);
    if (used + w > Math.max(0, budget - 1)) break;
    out += tok;
    used += w;
  }
  const closed = out.includes('\x1b[') ? `${out}${RESET}` : out;
  return `${closed}…`;
}

export function buildSingleLine(ctx: RenderContext, maxWidth: number, now: number): string {
  const f = createFrame(ctx, null, now);
  const display = ctx.config.display;
  const order = ctx.config.elementOrder;
  const raw: Array<{ group: string; text: string; seq: number }> = [];

  const push = (group: string, text: string | null | undefined) => {
    if (text && text.trim()) raw.push({ group, text, seq: raw.length });
  };

  // Mirror original projectLine parts order, used when 'project' is encountered in elementOrder.
  const pushProjectLineParts = () => {
    push('custom', customLinePart(f, 'first'));
    if (display.showModel !== false) push('model', modelBadge(f));
    for (const part of projectParts(f, 'expanded')) push('project', part);
    push('advisor', advisorPart(f));
    push('sessionName', sessionNamePart(f));
    push('version', versionPart(f));
    push('extra', extraPart(f));
    push('duration', durationPart(f));
    if (!order.includes('cost')) push('cost', costPart(f));
    push('speed', speedPart(f));
    push('auth', authPart(f));
    push('custom', customLinePart(f, 'last'));
  };

  const elementParts = (element: string) => {
    switch (element) {
      case 'project':
        pushProjectLineParts();
        break;
      case 'addedDirs':
        push('addedDirs', addedDirsLine(f));
        break;
      case 'context':
        push('context', contextLine(f));
        break;
      case 'usage':
        for (const part of usageParts(f, 'expanded') ?? []) push('usage', part);
        break;
      case 'promptCache':
        push('promptCache', promptCacheLine(f));
        break;
      case 'cacheHitRate':
        push('cacheHitRate', cacheHitRateLine(f));
        break;
      case 'memory':
        push('memory', memoryLine(f));
        break;
      case 'environment':
        push('environment', environmentLine(f));
        break;
      case 'sessionTime':
        push('sessionTime', sessionTimeLine(f));
        break;
      case 'sessionTokens':
        push('sessionTokens', sessionTokensSummary(f, t('label.tokens')));
        break;
      case 'cost':
        push('cost', costPart(f));
        break;
      case 'compactions':
        push('compactions', compactionsPart(f));
        break;
      case 'tools':
      case 'skills':
      case 'mcp':
      case 'todos':
        push(element, activityLine(f, element as ActivityElement));
        break;
      case 'agents': {
        const line = activityLine(f, 'agents');
        if (line) for (const sub of line.split('\n')) push('agents', sub);
        break;
      }
      default:
        break;
    }
  };

  for (const el of order) elementParts(el);
  if (!order.includes('sessionTokens')) push('sessionTokens', sessionTokensSummary(f, t('label.tokens')));
  if (!order.includes('compactions')) push('compactions', compactionsPart(f));

  if (!raw.length) return '';
  if (maxWidth <= 0) return raw.map((p) => p.text).join(' │ ');

  const sep = ' │ ';
  const sepWidth = realWidth(sep);
  const withPrio = raw.map((item) => ({ ...item, prio: PRIORITY[item.group] ?? 28, width: realWidth(item.text) }));
  const full = raw.map((p) => p.text).join(sep);
  if (realWidth(full) <= maxWidth) return full;

  if (process.env.KIMI_HUD_DEBUG) fs.writeSync(2, JSON.stringify(withPrio.map(i => ({g: i.group, w: i.width, p: i.prio, t: i.text.replace(/\x1b\[[0-9;]*m/g, '')}))) + '\n');
  const byPriority = [...withPrio].sort((a, b) => a.prio - b.prio || a.seq - b.seq);
  const picked = new Set<number>();
  let used = 0;

  for (const item of byPriority) {
    const addWidth = item.width + (picked.size > 0 ? sepWidth : 0);
    if (used + addWidth <= maxWidth) {
      picked.add(item.seq);
      used += addWidth;
    }
  }

  const selected = withPrio.filter((item) => picked.has(item.seq)).sort((a, b) => a.seq - b.seq).map((p) => p.text);
  return sliceRealWidth(selected.join(sep), maxWidth);
}
