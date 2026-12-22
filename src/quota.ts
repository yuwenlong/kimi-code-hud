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

/** Parse Kimi Code /usages response into ordered 5h / 7d quota windows. */
export function parseKimiQuota(probe: unknown, now = Date.now()): QuotaSnapshot | null {
  if (!probe || typeof probe !== 'object') return null;
  const p = probe as { data?: unknown; fetchedAt?: unknown; ageMs?: unknown };
  const data = (p.data && typeof p.data === 'object' ? p.data : null) as Record<string, unknown> | null;
  if (!data) return null;

  const windows: QuotaWindow[] = [];
  const usages = data.usages && typeof data.usages === 'object' ? (data.usages as Record<string, unknown>) : {};

  const fiveH = windowFromUsageEntry('5h', '5h', usages.limit_5h);
  const sevenD = windowFromUsageEntry('7d', '7d', usages.limit_7d ?? usages.limit_7d_weekly);

  if (Array.isArray(data.limits)) {
    for (const item of data.limits) {
      const window = (item as { window?: { duration?: number; timeUnit?: string } })?.window;
      const detail = (item as { detail?: unknown })?.detail;
      const mins = window?.duration;
      const isMin = window?.timeUnit === 'TIME_UNIT_MINUTE' || window?.timeUnit === undefined;
      if (mins === 300 && isMin && !fiveH) {
        const w = windowFromDetail('5h', '5h', detail);
        if (w) windows.push(w);
      } else if ((mins === 10080 || mins === 10080 * 5) && isMin && !sevenD) {
        if (mins === 10080) {
          const w = windowFromDetail('7d', '7d', detail);
          if (w) windows.push(w);
        }
      }
    }
  }

  const result: QuotaWindow[] = [];
  if (fiveH) result.push(fiveH);
  else {
    const found = windows.find((w) => w.key === '5h');
    if (found) result.push(found);
  }
  if (sevenD) result.push(sevenD);
  else {
    const found = windows.find((w) => w.key === '7d');
    if (found) result.push(found);
  }

  if (!result.length && data.usage && typeof data.usage === 'object') {
    const top = windowFromDetail('7d', '7d', data.usage);
    if (top) result.push(top);
  }

  if (!result.length) return null;
  return {
    windows: result,
    fetchedAt: typeof p.fetchedAt === 'number' ? p.fetchedAt : null,
    ageMs: typeof p.ageMs === 'number' ? p.ageMs : typeof p.fetchedAt === 'number' ? Math.max(0, now - p.fetchedAt) : null,
  };
}
