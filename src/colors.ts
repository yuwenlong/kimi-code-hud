// Visual style replicated from claude-hud (jarrodwatts/claude-hud).

export const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const MAGENTA = '\x1b[35m';
const CYAN = '\x1b[36m';
const BRIGHT_BLUE = '\x1b[94m';
const BRIGHT_MAGENTA = '\x1b[95m';
const ORANGE = '\x1b[38;5;208m';

const ANSI_BY_NAME: Record<string, string> = {
  dim: DIM, red: RED, green: GREEN, yellow: YELLOW, magenta: MAGENTA,
  cyan: CYAN, brightBlue: BRIGHT_BLUE, brightMagenta: BRIGHT_MAGENTA,
};

export type ColorMap = Record<string, string | number>;

function resolveAnsi(value: string | number | undefined, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'number' && Number.isFinite(value)) return `\x1b[38;5;${Math.min(255, Math.max(0, Math.round(value)))}m`;
  if (typeof value === 'string') {
    if (/^#[0-9a-fA-F]{6}$/.test(value)) {
      const r = parseInt(value.slice(1, 3), 16);
      const g = parseInt(value.slice(3, 5), 16);
      const b = parseInt(value.slice(5, 7), 16);
      return `\x1b[38;2;${r};${g};${b}m`;
    }
    if (/^\d{1,3}$/.test(value) && Number(value) <= 255) return `\x1b[38;5;${Number(value)}m`;
    return ANSI_BY_NAME[value] ?? fallback;
  }
  return fallback;
}

export interface Palette {
  enabled: boolean;
  c: (code: string, text: string) => string;
  green: (t: string) => string;
  yellow: (t: string) => string;
  red: (t: string) => string;
  cyan: (t: string) => string;
  magenta: (t: string) => string;
  dim: (t: string) => string;
  model: (t: string) => string;
  project: (t: string) => string;
  git: (t: string) => string;
  gitBranch: (t: string) => string;
  label: (t: string) => string;
  custom: (t: string) => string;
  warning: (t: string) => string;
  critical: (t: string) => string;
  contextColor: (percent: number) => string;
  quotaColor: (percentUsed: number) => string;
  contextBar: (percentUsed: number, width: number, unicode: boolean) => string;
  quotaBar: (percentUsed: number, width: number, unicode: boolean) => string;
}

export function createPalette(
  colors: ColorMap = {},
  opts: { noColor?: boolean; contextWarning?: number; contextCritical?: number; usageWarning?: number; usageCritical?: number } = {},
): Palette {
  const enabled = !opts.noColor;
  const c = (code: string, text: string) => (enabled && text ? `${code}${text}${RESET}` : text);
  const wc = opts.contextWarning ?? 70;
  const cc = opts.contextCritical ?? 85;
  const uw = opts.usageWarning ?? 75;
  const uc = opts.usageCritical ?? 90;

  const contextColor = (percent: number) => {
    if (percent >= cc) return resolveAnsi(colors.critical, RED);
    if (percent >= wc) return resolveAnsi(colors.warning, YELLOW);
    return resolveAnsi(colors.context, GREEN);
  };
  const quotaColor = (percentUsed: number) => {
    if (percentUsed >= uc) return resolveAnsi(colors.critical, RED);
    if (percentUsed >= uw) return resolveAnsi(colors.usageWarning, BRIGHT_MAGENTA);
    return resolveAnsi(colors.usage, BRIGHT_BLUE);
  };
  const makeBar = (colorFn: (pct: number) => string, percent: number, width: number, unicode: boolean) => {
    const safeWidth = Math.max(0, Math.round(width));
    const safePct = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
    const filled = Math.round((safePct / 100) * safeWidth);
    const empty = safeWidth - filled;
    const fullChar = (colors.barFilled as string) || (unicode ? '█' : '#');
    const emptyChar = (colors.barEmpty as string) || (unicode ? '░' : '-');
    if (!enabled) return `${fullChar.repeat(filled)}${emptyChar.repeat(empty)}`;
    return `${colorFn(safePct)}${fullChar.repeat(filled)}${DIM}${emptyChar.repeat(empty)}${RESET}`;
  };

  return {
    enabled,
    c,
    green: (t) => c(GREEN, t),
    yellow: (t) => c(YELLOW, t),
    red: (t) => c(RED, t),
    cyan: (t) => c(CYAN, t),
    magenta: (t) => c(MAGENTA, t),
    dim: (t) => c(DIM, t),
    model: (t) => c(resolveAnsi(colors.model, CYAN), t),
    project: (t) => c(resolveAnsi(colors.project, YELLOW), t),
    git: (t) => c(resolveAnsi(colors.git, MAGENTA), t),
    gitBranch: (t) => c(resolveAnsi(colors.gitBranch, CYAN), t),
    label: (t) => c(resolveAnsi(colors.label, DIM), t),
    custom: (t) => c(resolveAnsi(colors.custom, ORANGE), t),
    warning: (t) => c(resolveAnsi(colors.warning, YELLOW), t),
    critical: (t) => c(resolveAnsi(colors.critical, RED), t),
    contextColor,
    quotaColor,
    contextBar: (percent, width, unicode) => makeBar(contextColor, percent, width, unicode),
    quotaBar: (percent, width, unicode) => makeBar(quotaColor, percent, width, unicode),
  };
}

const EFFORT_SYMBOLS: Record<string, string> = {
  low: '○', medium: '◔', high: '◑', xhigh: '◕', max: '●',
};

export function formatEffort(value: string | undefined, unicode: boolean): string {
  if (!value) return '';
  const level = value.trim().toLowerCase();
  const symbol = EFFORT_SYMBOLS[level] ?? '';
  if (unicode && symbol) return `${symbol} ${level}`;
  return level;
}
