import type { GitStatus, LineDiff } from './types.ts';

interface ParsedStatus {
  branch: string | null;
  oid: string | null;
  ahead: number;
  behind: number;
  dirty: boolean;
  modified: number;
  added: number;
  deleted: number;
  untracked: number;
}

const PATH_FIELD: Record<string, number> = { '1': 8, '2': 9, u: 10 };

function pathAfterFields(record: string, fields: number): string {
  let index = 0;
  for (let field = 0; field < fields; field++) index = record.indexOf(' ', index) + 1;
  return record.slice(index);
}

export function parseStatus(output: string | null | undefined): ParsedStatus | null {
  if (typeof output !== 'string' || !output) return null;
  const parsed: ParsedStatus = {
    branch: null,
    oid: null,
    ahead: 0,
    behind: 0,
    dirty: false,
    modified: 0,
    added: 0,
    deleted: 0,
    untracked: 0,
  };
  const records = output.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (record.startsWith('# branch.oid ')) {
      parsed.oid = record.slice('# branch.oid '.length);
    } else if (record.startsWith('# branch.head ')) {
      const head = record.slice('# branch.head '.length);
      parsed.branch = head === '(detached)' ? null : head;
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^\+(\d+) -(\d+)$/.exec(record.slice('# branch.ab '.length));
      if (match) {
        parsed.ahead = Number(match[1]);
        parsed.behind = Number(match[2]);
      }
    } else if (record.startsWith('? ')) {
      parsed.dirty = true;
      parsed.untracked++;
    } else if (record.startsWith('u ')) {
      parsed.dirty = true;
      parsed.modified++;
      if (record[0] in PATH_FIELD) pathAfterFields(record, PATH_FIELD[record[0]]);
    } else if (record[1] === ' ' && record[0] in PATH_FIELD) {
      parsed.dirty = true;
      pathAfterFields(record, PATH_FIELD[record[0]]);
      if (record[0] === '2') i++;
      const x = record[2];
      const y = record[3];
      if (x === 'A' || y === 'A') parsed.added++;
      else if (x === 'D' || y === 'D') parsed.deleted++;
      else if (x === 'M' || y === 'M' || x === 'R' || x === 'C') parsed.modified++;
    }
  }
  return parsed;
}

export function sumNumstat(output: string | null | undefined): LineDiff | null {
  if (typeof output !== 'string' || !output) return null;
  let added = 0;
  let deleted = 0;
  const records = output.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    const first = record.indexOf('\t');
    const second = record.indexOf('\t', first + 1);
    if (first === -1 || second === -1) continue;
    if (record.slice(second + 1) === '') i += 2;
    const a = Number.parseInt(record.slice(0, first), 10);
    const d = Number.parseInt(record.slice(first + 1, second), 10);
    if (!Number.isNaN(a)) added += a;
    if (!Number.isNaN(d)) deleted += d;
  }
  return added || deleted ? { added, deleted } : null;
}

export function buildGitStatus(
  statusOut: unknown,
  numstatOut: unknown,
  fallbackBranch?: string | null,
): GitStatus | null {
  const statusText = statusOut && typeof statusOut === 'object' && 'stdout' in statusOut ? String((statusOut as { stdout: unknown }).stdout ?? '') : null;
  const numText = numstatOut && typeof numstatOut === 'object' && 'numstat' in numstatOut ? String((numstatOut as { numstat: unknown }).numstat ?? '') : null;
  const parsed = statusText !== null ? parseStatus(statusText) : null;
  if (!parsed) {
    return fallbackBranch ? { branch: fallbackBranch, isDirty: false, ahead: 0, behind: 0, modified: 0, added: 0, deleted: 0, untracked: 0 } : null;
  }
  const branch = parsed.branch ?? (parsed.oid ? `detached:${parsed.oid.slice(0, 7)}` : fallbackBranch ?? null);
  if (!branch) return null;
  const lineDiff = parsed.dirty ? sumNumstat(numText) : null;
  return {
    branch,
    isDirty: parsed.dirty,
    ahead: parsed.ahead,
    behind: parsed.behind,
    modified: parsed.modified,
    added: parsed.added,
    deleted: parsed.deleted,
    untracked: parsed.untracked,
    ...(lineDiff ? { lineDiff } : {}),
  };
}
