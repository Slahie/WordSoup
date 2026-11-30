import { hashString } from './rng';
import { RULES_VERSION } from './rules';

/** Bowl #001 is served on this Eastern Time date. */
export const LAUNCH_DATE = '2026-11-29';
const TZ = 'America/New_York';

/** YYYY-MM-DD in Eastern Time: the daily bowl resets at midnight ET. */
export function easternDateKey(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function dayIndex(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

export function bowlNumber(key: string): number {
  return dayIndex(key) - dayIndex(LAUNCH_DATE) + 1;
}

export function formatBowlNumber(n: number): string {
  return `#${String(Math.max(n, 0)).padStart(3, '0')}`;
}

export function previousDateKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

export function dailySeed(key: string): number {
  return hashString(`wordsoup:daily:v${RULES_VERSION}:${key}`);
}

/** Seconds until the next Eastern midnight. */
export function secondsUntilNextBowl(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return 86400 - (get('hour') * 3600 + get('minute') * 60 + get('second'));
}

export function formatCountdown(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}
