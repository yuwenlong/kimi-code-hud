const CONTROL_AND_BIDI = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const ESC_SEQ = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[ -/]*[0-~]?)/g;

/** Strip terminal escapes, control and bidi characters from untrusted model/tool text. */
export function sanitizeDisplayText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(ESC_SEQ, '').replace(CONTROL_AND_BIDI, '').replace(/\s+/g, ' ').trim();
}

export function displayLabel(value: unknown, maxLen = 64, ellipsis = '…'): string {
  const clean = sanitizeDisplayText(value);
  if (!clean) return '';
  if (maxLen > 0 && clean.length > maxLen) return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}${ellipsis}`;
  return clean;
}
