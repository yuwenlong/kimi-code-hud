// Multi-line HUD terminal host for Kimi Code CLI.
// Runs real `kimi` inside a PTY sized to (rows - panelRows + 2), mirrors it in @xterm/headless,
// and composites: [inner conversation + composer (topCount rows)] + [multi-line HUD (panelRows rows)].
// The inner 2 host footer rows are replaced by our multi-line panel so model/context never duplicate.

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT, resolvePaths } from './paths.mjs';

const require = createRequire(import.meta.url);
const loadPty = () => require(path.join(ROOT, 'vendor', 'node-pty', 'lib', 'index.js'));
const loadTerminal = () => require(path.join(ROOT, 'vendor', 'xterm-headless', 'lib-headless', 'xterm-headless.js')).Terminal;

const reset = '\x1b[0m';
const move = (row, col = 0) => `\x1b[${row + 1};${col + 1}H`;
const decMode = (mode, enabled) => `\x1b[?${mode}${enabled ? 'h' : 'l'}`;
const sgrRe = /\x1b\[[\d;]{0,40}m/g;

function cellStyle(cell) {
  const style = [];
  if (cell.isBold()) style.push(1);
  if (cell.isDim()) style.push(2);
  if (cell.isItalic()) style.push(3);
  if (cell.isUnderline()) style.push(4);
  if (cell.isBlink()) style.push(5);
  if (cell.isInverse()) style.push(7);
  if (cell.isInvisible()) style.push(8);
  if (cell.isStrikethrough()) style.push(9);
  if (cell.isOverline?.()) style.push(53);
  const foreground = cell.getFgColor();
  const background = cell.getBgColor();
  if (cell.isFgPalette()) style.push(38, 5, foreground);
  if (cell.isBgPalette()) style.push(48, 5, background);
  if (cell.isFgRGB()) style.push(38, 2, foreground >> 16 & 255, foreground >> 8 & 255, foreground & 255);
  if (cell.isBgRGB()) style.push(48, 2, background >> 16 & 255, background >> 8 & 255, background & 255);
  return style.join(';');
}

function renderRow(line, cell, columns = Infinity) {
  let result = '';
  let previous = '';
  let blanks = 0;
  const end = Math.min(line?.length ?? 0, columns);
  for (let column = 0; column < end; column++) {
    const width = line.getCell(column, cell)?.getWidth();
    if (!width || column + width > columns) continue;
    const chars = cell.getChars();
    const style = cellStyle(cell);
    if (!chars && !style) { blanks++; continue; }
    if (blanks) {
      if (previous) result += reset;
      previous = '';
      result += ' '.repeat(blanks);
      blanks = 0;
    }
    if (style !== previous) {
      result += style ? `\x1b[0;${style}m` : reset;
      previous = style;
    }
    result += chars || ' ';
  }
  return previous ? result + reset : result;
}

function stripSgr(line) {
  return String(line).replace(sgrRe, '');
}

function clipAnsi(line, columns) {
  // Reuse simple visible-width clipping that preserves SGR sequences and closes with reset.
  let out = '';
  let width = 0;
  const tokens = String(line).match(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))|./gsu) || [];
  for (const tok of tokens) {
    if (tok.startsWith('\x1b')) { out += tok; continue; }
    const cp = tok.codePointAt(0) || 0;
    const w = cp >= 0x2e80 && cp <= 0x9fff || cp >= 0xac00 && cp <= 0xd7a3 || cp >= 0x1f300 && cp <= 0x1faff || cp >= 0x20000 ? 2 : 1;
    if (width + w > columns) break;
    out += tok;
    width += w;
  }
  return out.includes('\x1b[') ? `${out}${reset}` : out;
}

function selectPanelLines(lines, panelRows, columns) {
  const clean = (lines || []).map((l) => String(l).replace(/^\x1b\[0m/, '').trimEnd()).filter((l) => stripSgr(l).trim());
  if (!clean.length) return [];
  const used = new Set([0]);
  const picked = [0]; // Model + git line first.

  const passes = [
    (s) => s.includes('Context') || s.includes('上下文'),
    (s) => s.includes('RAM') || s.includes('内存'),
    (s) => (s.includes('◐') || s.includes('✓')) && !s.includes('Skills') && !s.includes('MCPs') && !s.includes('全部') && !s.includes('All todos') && !/\(<?\d+[smh]/u.test(s),
    (s) => s.includes('▸') || s.includes('全部完成') || s.includes('All todos'),
    (s) => /^(?:\x1b\[[0-9;]*m)*\s*(?:◐|✓)\s*\S+:/.test(s),
  ];
  for (const pred of passes) {
    if (picked.length >= panelRows) break;
    for (let i = 1; i < clean.length && picked.length < panelRows; i++) {
      if (used.has(i)) continue;
      if (pred(stripSgr(clean[i]))) { used.add(i); picked.push(i); break; }
    }
  }
  for (let i = 0; i < clean.length && picked.length < panelRows; i++) {
    if (!used.has(i)) { used.add(i); picked.push(i); }
  }
  picked.sort((a, b) => a - b);
  return picked.slice(0, panelRows).map((i) => clipAnsi(clean[i], columns));
}

function closePtyHandle(ptyProcess) {
  if (process.platform !== 'win32' || !ptyProcess) return;
  try {
    const agent = ptyProcess._agent;
    if (!agent) return;
    let worker;
    try { worker = agent._conoutSocketWorker; } catch {}
    for (const fn of [
      () => clearTimeout(agent._connectionTimeout),
      () => clearTimeout(agent._closeTimeout),
      () => agent._inSocket?.destroy?.(),
      () => agent._outSocket?.destroy?.(),
      () => worker?.dispose?.(),
      () => worker?._drainTimeout?.unref?.(),
      () => worker?._worker?.unref?.(),
    ]) { try { fn(); } catch {} }
  } catch {}
}

function ptyPanelPref() {
  const n = Number.parseInt(process.env.KIMI_HUD_PTY_ROWS || '', 10);
  return Number.isFinite(n) && n >= 3 && n <= 8 ? n : 7;
}

export async function runKimiPtyHost({ file, args = [], env = process.env }) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Multi-line HUD requires an interactive terminal.');
  const Terminal = loadTerminal();
  const pty = loadPty();

  const { renderKimiFrame } = await import(pathToFileURL(path.join(ROOT, 'src', 'render-frame.ts')));
  const collector = await import(pathToFileURL(path.join(ROOT, 'collector.mjs')));
  const paths = resolvePaths(env);

  const readDim = () => ({ columns: Math.min(500, Math.max(40, stdout.columns || 120)), rows: Math.min(200, Math.max(16, stdout.rows || 32)) });
  let { columns, rows } = readDim();
  let panelRows = Math.max(3, Math.min(8, Math.min(ptyPanelPref(), rows - 12)));
  const innerRows = () => Math.max(8, rows - panelRows + 2);

  const terminal = new Terminal({ cols: columns, rows: innerRows(), scrollback: 1000, allowProposedApi: true });
  const ptyToken = crypto.randomBytes(16).toString('hex');
  const childEnv = { ...env, KIMI_HUD_PTY_CHILD: '1', KIMI_HUD_PTY_PID: String(process.pid), KIMI_HUD_PTY_TOKEN: ptyToken };
  const child = pty.spawn(file, args, {
    cwd: process.cwd(),
    env: childEnv,
    name: 'xterm-256color',
    cols: columns,
    rows: innerRows(),
  });

  const wasRaw = Boolean(stdin.isRaw);
  const subscriptions = [];
  let hudCache = [];
  let hudTimer = null;
  let frameTimer = null;
  let stopped = false;
  let closing = false;
  let painted = [];
  let terminalModes = '';
  let terminalCursor = '';
  let cursorStyle = 0;
  let cursorVisible = true;
  let keyboardStack = 0;
  let syncUntil = 0;
  let dirty = true;
  let renderInFlight = false;
  let cachedSessionDir = null;
  let sessionCacheAt = 0;

  const payloadFile = path.join(paths.cacheDir, `pty-payload-${ptyToken}.json`);

  function topCount() {
    return Math.max(1, rows - panelRows);
  }

  async function refreshHud() {
    if (renderInFlight || stopped || closing) return;
    renderInFlight = true;
    try {
      let stdinPayload = {};
      try { stdinPayload = JSON.parse(fs.readFileSync(payloadFile, 'utf8')); } catch {}
      if (Date.now() - sessionCacheAt > 2000 || !cachedSessionDir) {
        cachedSessionDir = stdinPayload.sessionId
          ? collector.findSessionDir(stdinPayload.sessionId, paths)
          : null;
        if (!cachedSessionDir) cachedSessionDir = findLatestSessionDirForCwd(paths, process.cwd());
        sessionCacheAt = Date.now();
      }
      const effectiveStdin = {
        model: 'K3.2 Flash',
        cwd: process.cwd(),
        contextTokens: 0,
        maxContextTokens: 1048576,
        ...stdinPayload,
        version: stdinPayload.version || '2.10.2',
      };
      const sessionDir = cachedSessionDir;
      const probes = collector.createProbes({ stdin: effectiveStdin, paths, sessionDir });
      const probesData = await probes.get(collector.ALL_PROBES);
      const initPayload = collector.buildInitPayload({ stdin: effectiveStdin, paths, sessionDir });
      initPayload.env.COLUMNS = String(columns);
      const out = await renderKimiFrame(initPayload, probesData);
      hudCache = out.lines || [];
      dirty = true;
      schedulePaint();
    } catch {
      // Keep previous hudCache on transient errors.
    } finally {
      renderInFlight = false;
    }
  }

  function schedulePaint() {
    if (stopped || closing || frameTimer) return;
    frameTimer = setTimeout(() => {
      frameTimer = null;
      paint();
    }, 24);
  }

  function paint() {
    if (stopped || closing) return;
    // Synchronized-output window (2026) coalesces frames: defer while sync is active.
    if (syncUntil > Date.now()) {
      clearTimeout(frameTimer);
      frameTimer = setTimeout(paint, Math.max(16, syncUntil - Date.now()));
      return;
    }
    syncUntil = 0;

    const tc = topCount();
    const inner = terminal.buffer.active;
    const cell = inner.getNullCell();
    const composed = [];
    for (let r = 0; r < tc; r++) {
      composed.push(renderRow(inner.getLine(Math.min(inner.length - 1, inner.viewportY + r)), cell, columns));
    }
    const panelLines = selectPanelLines(hudCache, panelRows, columns);
    for (let i = 0; i < panelRows; i++) composed.push(panelLines[i] || '');

    const modes = terminal.modes;
    const mouseTracking = modes.mouseTrackingMode;
    const nextModes = decMode(1, modes.applicationCursorKeysMode)
      + (modes.applicationKeypadMode ? '\x1b=' : '\x1b>')
      + decMode(1004, modes.sendFocusMode)
      + decMode(2004, modes.bracketedPasteMode)
      + [9, 1000, 1002, 1003].map((m) => decMode(m, false)).join('')
      + decMode(1006, Boolean(mouseTracking && mouseTracking !== 'none'))
      + (mouseTracking && mouseTracking !== 'none' ? decMode({ x10: 9, vt200: 1000, drag: 1002, any: 1003 }[mouseTracking] || 1000, true) : '');

    let frame = nextModes !== terminalModes ? nextModes : '';
    terminalModes = nextModes;

    let changes = '';
    for (let r = 0; r < rows; r++) {
      const line = composed[r] ?? '';
      if (line === painted[r] && !dirty) continue;
      changes += `${move(r)}${reset}\x1b[2K${line}`;
      painted[r] = line;
    }
    dirty = false;

    const rawCursorY = inner.cursorY;
    const cursorRow = rawCursorY < tc ? rawCursorY : tc - 1;
    const cursor = move(Math.max(0, Math.min(rows - 1, cursorRow)), Math.min(columns - 1, inner.cursorX))
      + `\x1b[${cursorStyle} q` + decMode(25, cursorVisible && rawCursorY < tc);

    if (changes) frame += `${decMode(25, false)}${decMode(7, false)}${changes}${reset}${decMode(7, true)}`;
    if (changes || cursor !== terminalCursor) frame += cursor;
    terminalCursor = cursor;
    if (frame) stdout.write(frame);
  }

  function resize() {
    if (stopped || closing) return;
    const next = readDim();
    const nextPanel = Math.max(3, Math.min(8, Math.min(ptyPanelPref(), next.rows - 12)));
    if (next.columns === columns && next.rows === rows && nextPanel === panelRows) return;
    columns = next.columns;
    rows = next.rows;
    panelRows = nextPanel;
    const ir = innerRows();
    try { terminal.resize(columns, ir); } catch {}
    try { child.resize(columns, ir); } catch {}
    try { stdout.write('\x1b[2J'); } catch {}
    painted = [];
    dirty = true;
    schedulePaint();
    void refreshHud();
  }

  function input(chunk) {
    if (!closing) child.write(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  }

  const stopChild = (sig) => {
    if (closing || stopped) return;
    closing = true;
    try { if (process.platform === 'win32') child.kill(); else child.kill(sig); } catch {}
  };
  const onInterrupt = () => stopChild('SIGINT');
  const onHangup = () => stopChild('SIGHUP');
  const onTerminate = () => stopChild('SIGTERM');
  const onResize = () => resize();

  try {
    try {
      fs.unlinkSync(payloadFile);
      for (const f of fs.readdirSync(paths.cacheDir)) {
        if (f.startsWith('pty-payload-')) { const fp = path.join(paths.cacheDir, f); if (Date.now() - fs.statSync(fp).mtimeMs > 300_000) fs.rmSync(fp, { force: true }); }
      }
    } catch {}
    await refreshHud();
    const completed = new Promise((resolve) => {
      child.onExit(({ exitCode, signal }) => {
        closing = true;
        terminal.write('', () => resolve(signal ? 128 + signal : (exitCode ?? 0)));
      });
    });

    stdin.setRawMode(true);
    // Outer alternate screen so original scrollback stays untouched until we replay normal buffer on exit.
    stdout.write(decMode(1049, true) + '\x1b[2J' + move(0));
    stdin.on('data', input);
    stdin.resume();
    stdout.on('resize', onResize);
    process.on('SIGINT', onInterrupt);
    process.on('SIGHUP', onHangup);
    process.on('SIGTERM', onTerminate);

    subscriptions.push(
      terminal.onBell(() => stdout.write('\x07')),
      terminal.onData((data) => { if (!closing) child.write(data); }),
      ...['h', 'l'].map((final) => terminal.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
        if (params.includes(25)) cursorVisible = final === 'h';
        if (params.includes(2026)) {
          if (final === 'h') syncUntil = Date.now() + 1000;
          if (final === 'l') { syncUntil = 0; schedulePaint(); }
        }
        return false;
      })),
      terminal.parser.registerCsiHandler({ intermediates: ' ', final: 'q' }, ([v]) => {
        if (Number.isInteger(v) && v >= 0 && v <= 6) cursorStyle = v;
        return false;
      }),
      terminal.parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => { stdout.write('\x1b[?u'); return true; }),
      terminal.parser.registerCsiHandler({ prefix: '>', final: 'u' }, ([v]) => {
        const flags = v ?? 0;
        if (keyboardStack < 8 && Number.isInteger(flags) && flags >= 0 && flags <= 31) {
          stdout.write(`\x1b[>${flags}u`);
          keyboardStack++;
        }
        return true;
      }),
      terminal.parser.registerCsiHandler({ prefix: '<', final: 'u' }, ([number]) => {
        const count = Math.min(keyboardStack, Number.isInteger(number) && number > 0 ? number : 1);
        if (count) stdout.write(`\x1b[<${count}u`);
        keyboardStack -= count;
        return true;
      }),
      terminal.parser.registerOscHandler(52, (data) => {
        if (/^[cps0-7]*;[\w+/=]{1,1048576}$/u.test(data)) stdout.write(`\x1b]52;${data}\x1b\\`);
        return true;
      }),
      child.onData((data) => {
        terminal.write(data, () => {
          dirty = true;
          schedulePaint();
        });
      }),
    );

    hudTimer = setInterval(refreshHud, 700);
    return await completed;
  } finally {
    stopped = true;
    clearInterval(hudTimer);
    clearTimeout(frameTimer);
    try { if (!closing) child.kill(); } catch {}
    for (const s of subscriptions) { try { s.dispose(); } catch {} }
    stdin.off('data', input);
    try { stdin.setRawMode(wasRaw); } catch {}
    try { stdin.pause(); } catch {}
    stdout.off('resize', onResize);
    process.off('SIGINT', onInterrupt);
    process.off('SIGHUP', onHangup);
    process.off('SIGTERM', onTerminate);
    try {
      const restore = [1, 9, 1000, 1002, 1003, 1004, 1006, 2004].map((m) => decMode(m, false)).join('');
      stdout.write(`${restore}\x1b>${reset}\x1b[0 q${decMode(7, true)}${decMode(25, true)}${decMode(1049, false)}`);
      const normal = terminal.buffer.normal;
      const cell = normal.getNullCell();
      const output = [];
      for (let r = 0; r < normal.length; r++) {
        const text = renderRow(normal.getLine(r), cell);
        if (stripSgr(text).includes('kimi-code-hud multi-line active')) continue;
        output.push(text);
      }
      while (output.length && !stripSgr(output.at(-1)).trim()) output.pop();
      if (output.length) stdout.write(`${output.join('\n')}\n`);
    } catch {}
    try { terminal.dispose(); } catch {}
    try { closePtyHandle(child); } catch {}
    try { fs.rmSync(payloadFile, { force: true }); } catch {}
  }
}

function findLatestSessionDirForCwd(paths, cwd) {
  let best = null;
  let bestUpdated = 0;
  try {
    for (const wd of fs.readdirSync(paths.sessionsRoot, { withFileTypes: true })) {
      if (!wd.isDirectory() || !wd.name.startsWith('wd_')) continue;
      const wdPath = path.join(paths.sessionsRoot, wd.name);
      for (const ses of fs.readdirSync(wdPath, { withFileTypes: true })) {
        if (!ses.isDirectory()) continue;
        const dir = path.join(wdPath, ses.name);
        try {
          const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
          if (state.cwd !== cwd) continue;
          const updated = Number(state.updatedAt) || 0;
          if (updated > bestUpdated) { bestUpdated = updated; best = dir; }
        } catch {}
      }
    }
  } catch {}
  return best;
}
