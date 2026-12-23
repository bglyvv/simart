/** Numbers for the «Resurslar» page, with the Azerbaijani decimal comma. */

export const UNKNOWN = 'məlum deyil';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const TB = 1024 ** 4;

/** "1 234,5": at most `digits` decimals, no trailing zeros. */
export function formatNumber(value: number, digits = 0): string {
  const [whole, fraction] = value.toFixed(digits).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, '\u00a0');
  const decimals = fraction?.replace(/0+$/, '');
  return decimals ? `${grouped},${decimals}` : grouped;
}

const digitsFor = (n: number) => (n < 1 ? 2 : n < 100 ? 1 : 0);

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return UNKNOWN;
  if (bytes > 0 && bytes < MB / 100) return '<0,01\u00a0MB';
  const [value, unit] = bytes >= TB ? [bytes / TB, 'TB'] : bytes >= GB ? [bytes / GB, 'GB'] : [bytes / MB, 'MB'];
  return `${formatNumber(value, unit !== 'MB' && value < 100 ? 2 : digitsFor(value))}\u00a0${unit}`;
}

export function formatCores(cores: number | null | undefined): string {
  if (cores == null) return UNKNOWN;
  if (cores > 0 && cores < 0.001) return '<0,001\u00a0nüvə';
  return `${formatNumber(cores, cores < 0.1 ? 3 : 2)}\u00a0nüvə`;
}

export const formatCount = (n: number | null | undefined) => (n == null ? UNKNOWN : formatNumber(n));

/** "3 gün 4 saat", "2 saat 5 dəq", "40 san". */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return UNKNOWN;
  const s = Math.max(0, Math.floor(seconds));
  const [d, h, m] = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60)];
  if (d) return `${d} gün ${h} saat`;
  if (h) return `${h} saat ${m} dəq`;
  return m ? `${m} dəq` : `${s} san`;
}

export type UsageLevel = 'unknown' | 'ok' | 'warning' | 'critical';

export function usageLevel(used: number | null | undefined, limit: number | null | undefined): UsageLevel {
  if (used == null || !limit) return 'unknown';
  const ratio = used / limit;
  return ratio >= 0.9 ? 'critical' : ratio >= 0.8 ? 'warning' : 'ok';
}

/** Rounded down, so "90%" is never shown for something still under it. */
export function usagePercent(used: number, limit: number): string {
  const percent = (used / limit) * 100;
  if (percent > 0 && percent < 1) return '<1%';
  return `${Math.floor(percent + 1e-9)}%`;
}

/** A section in one word; "stale": the last refresh failed. */
export type Health = 'ok' | 'warning' | 'critical' | 'stale';

/** The worst of several levels; an unknown one says nothing either way. */
export function worstHealth(levels: UsageLevel[]): Health {
  if (levels.includes('critical')) return 'critical';
  return levels.includes('warning') ? 'warning' : 'ok';
}
