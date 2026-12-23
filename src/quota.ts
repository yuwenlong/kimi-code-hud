import type { QuotaSnapshot, QuotaWindow } from './types.ts';

function toEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function clampRatio(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function windowFromUsageEntry(key: string, label: string, entry: unknown): QuotaWindow | null {
  if (!entry || typeof entry !== 'object') return null;
  const rec = entry as Record<string, unknown>;
  const ratio = rec.used_ratio ?? rec.usedRatio;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return null;
  return {
    key,
    label,
    usedRatio: clampRatio(ratio),
    resetAtMs: toEpochMs(rec.reset_time ?? rec.resetTime),
  };
}

function windowFromDetail(key: string, label: string, detail: unknown): QuotaWindow | null {
  if (!detail || typeof detail !== 'object') return null;
  const rec = detail as Record<string, unknown>;
  const limit = Number(rec.limit);
  const remaining = Number(rec.remaining);
  if (!Number.isFinite(limit) || !Number.isFinite(remaining) || limit <= 0) return null;
  return {
    key,
    label,
    usedRatio: clampRatio(1 - remaining / limit),
    resetAtMs: toEpochMs(rec.resetTime ?? rec.reset_time),
  };
}

/** Parse Kimi Code /usages response into ordered 5h / month quota windows. */
export function parseKimiQuota(probe: unknown, now = Date.now()): QuotaSnapshot | null {
  if (!probe || typeof probe !== 'object') return null;
  const p = probe as { data?: unknown; fetchedAt?: unknown; ageMs?: unknown };
  const data = (p.data && typeof p.data === 'object' ? p.data : null) as Record<string, unknown> | null;
  if (!data) return null;

  const usages = data.usages && typeof data.usages === 'object' ? (data.usages as Record<string, unknown>) : {};

  let fiveH = windowFromUsageEntry('5h', '5h', usages.limit_5h);
  const month = windowFromUsageEntry('month', 'month', usages.limit_month_total ?? usages.limit_month_code);

  if (!fiveH && Array.isArray(data.limits)) {
    for (const item of data.limits) {
      const window = (item as { window?: { duration?: number; timeUnit?: string } })?.window;
      const detail = (item as { detail?: unknown })?.detail;
      const mins = window?.duration;
      const isMin = window?.timeUnit === 'TIME_UNIT_MINUTE' || window?.timeUnit === undefined;
      if (mins === 300 && isMin) {
        const w = windowFromDetail('5h', '5h', detail);
        if (w) {
          fiveH = w;
          break;
        }
      }
    }
  }

  const result: QuotaWindow[] = [];
  if (fiveH) result.push(fiveH);
  if (month) result.push(month);

  if (!result.length) return null;
  return {
    windows: result,
    fetchedAt: typeof p.fetchedAt === 'number' ? p.fetchedAt : null,
    ageMs: typeof p.ageMs === 'number' ? p.ageMs : typeof p.fetchedAt === 'number' ? Math.max(0, now - p.fetchedAt) : null,
  };
}
