const ESCAPE_AT = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/y;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export const RESET = '\x1b[0m';

interface Token {
  text: string;
  escape: boolean;
}

function tokenize(str: string): Token[] {
  const tokens: Token[] = [];
  let start = 0;
  let index = str.indexOf('\x1b');
  while (index !== -1) {
    ESCAPE_AT.lastIndex = index;
    const match = ESCAPE_AT.exec(str);
    if (!match) {
      index = str.indexOf('\x1b', index + 1);
      continue;
    }
    if (index > start) tokens.push({ text: str.slice(start, index), escape: false });
    tokens.push({ text: match[0], escape: true });
    start = index + match[0].length;
    index = str.indexOf('\x1b', start);
  }
  if (start < str.length) tokens.push({ text: str.slice(start), escape: false });
  return tokens;
}

function isWide(cp: number): boolean {
  return cp >= 0x1100 && (
    cp <= 0x115f
    || cp === 0x2329
    || cp === 0x232a
    || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe19)
    || (cp >= 0xfe30 && cp <= 0xfe6f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x1f300 && cp <= 0x1faff)
    || (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isAmbiguous(cp: number): boolean {
  return (cp >= 0x2010 && cp <= 0x2027 && cp !== 0x2026)
    || (cp >= 0x2030 && cp <= 0x205e)
    || (cp >= 0x2190 && cp <= 0x23ff)
    || (cp >= 0x2460 && cp <= 0x24ff);
}

let ambiguousWideGlobal = false;
export function setAmbiguousWide(value: boolean): void {
  ambiguousWideGlobal = value;
}

function graphemeWidth(grapheme: string, ambiguousWide: boolean): number {
  if (/^\p{Control}$/u.test(grapheme)) return 0;
  if (/\p{Extended_Pictographic}/u.test(grapheme)) return 2;
  let width = 0;
  for (const char of grapheme) {
    const cp = char.codePointAt(0) ?? 0;
    const isModifier = /^\p{Mark}$/u.test(char) || char === '‍' || (cp >= 0xfe00 && cp <= 0xfe0f);
    if (isModifier) continue;
    width = Math.max(width, isWide(cp) || (ambiguousWide && isAmbiguous(cp)) ? 2 : 1);
  }
  return width;
}

export function textWidth(text: string, ambiguousWide = ambiguousWideGlobal): number {
  let width = 0;
  for (const { segment } of GRAPHEMES.segment(text)) width += graphemeWidth(segment, ambiguousWide);
  return width;
}

export function visibleWidth(str: string, ambiguousWide = ambiguousWideGlobal): number {
  let width = 0;
  for (const token of tokenize(str)) {
    if (!token.escape) width += textWidth(token.text, ambiguousWide);
  }
  return width;
}

export function stripAnsi(str: string): string {
  return tokenize(str).filter((t) => !t.escape).map((t) => t.text).join('');
}

export function sliceToWidth(str: string, width: number, ambiguousWide = ambiguousWideGlobal): string {
  if (width <= 0) return '';
  let result = '';
  let used = 0;
  for (const token of tokenize(str)) {
    if (token.escape) {
      result += token.text;
      continue;
    }
    for (const { segment } of GRAPHEMES.segment(token.text)) {
      used += graphemeWidth(segment, ambiguousWide);
      if (used > width) {
        if (result.includes('\x1b[')) return `${result}${RESET}`;
        return result;
      }
      result += segment;
    }
  }
  return result;
}

export function truncateToWidth(str: string, width: number, ellipsis = '…'): string {
  if (width <= 0) return '';
  if (visibleWidth(str) <= width) return str;
  const ellW = textWidth(ellipsis);
  if (ellW > width) return sliceToWidth(ellipsis, width);
  const kept = sliceToWidth(str, width - ellW);
  const closed = kept.includes('\x1b[') && !kept.endsWith(RESET) ? `${kept}${RESET}` : kept;
  return `${closed}${ellipsis}`;
}
