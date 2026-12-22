import fs from 'node:fs';
import path from 'node:path';

// Minimal, lossless edits to the [status_line] table of tui.toml.
// Only the `command` key inside that exact table is touched.

export function escapeTomlBasicString(value) {
  return `"${String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')}"`;
}

function decodeTomlString(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end === -1 ? null : trimmed.slice(1, end);
  }
  const match = /^"((?:[^"\\]|\\.)*)"/.exec(trimmed);
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return null;
  }
}

function findSectionLines(lines, sectionName) {
  const header = new RegExp(`^\\s*\\[\\s*${sectionName}\\s*\\]\\s*(?:#.*)?$`);
  const anyHeader = /^\s*\[/;
  const start = lines.findIndex((line) => header.test(line));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (anyHeader.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

/** Returns { kind: 'missing' | 'parsed' | 'unknown', value?: string }. */
export function inspectStatusLineCommand(content) {
  const lines = String(content ?? '').split('\n');
  const section = findSectionLines(lines, 'status_line');
  if (!section) return { kind: 'missing' };
  for (let i = section.start + 1; i < section.end; i++) {
    const m = /^\s*command\s*=\s*(.+)$/.exec(lines[i]);
    if (m) {
      const value = decodeTomlString(m[1]);
      return value === null ? { kind: 'unknown' } : { kind: 'parsed', value };
    }
  }
  return { kind: 'missing' };
}

export function setStatusLineCommand(content, command) {
  const text = String(content ?? '');
  const line = `command = ${escapeTomlBasicString(command)}`;
  const lines = text.split('\n');
  const section = findSectionLines(lines, 'status_line');
  if (!section) {
    const base = text.replace(/\s*$/, '');
    return `${base ? `${base}\n\n` : ''}[status_line]\n${line}\n`;
  }
  for (let i = section.start + 1; i < section.end; i++) {
    if (/^\s*command\s*=/.test(lines[i])) {
      lines[i] = line;
      return lines.join('\n');
    }
  }
  let insertAt = section.end;
  while (insertAt > section.start + 1 && lines[insertAt - 1].trim() === '') insertAt--;
  lines.splice(insertAt, 0, line);
  return lines.join('\n');
}

export function removeStatusLineCommand(content, shouldRemove) {
  const text = String(content ?? '');
  const lines = text.split('\n');
  const section = findSectionLines(lines, 'status_line');
  if (!section) return text;
  for (let i = section.start + 1; i < section.end; i++) {
    const m = /^\s*command\s*=\s*(.+)$/.exec(lines[i]);
    if (!m) continue;
    const value = decodeTomlString(m[1]);
    if (value !== null && shouldRemove(value)) lines.splice(i, 1);
    break;
  }
  return lines.join('\n');
}

export function atomicWriteFile(filePath, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
}
