const TZ = 'America/New_York';
const easternDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});
let midnightCache: { day: string; ms: number } | undefined;

/** YYYY-MM-DD in Eastern Time: the daily boards reset at midnight ET. */
export function easternDateKey(now = new Date()): string {
  return easternDay.format(now);
}

export function previousDateKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** Seconds until the next Eastern midnight. */
export function secondsUntilNextBowl(now = new Date()): number {
  const day = easternDateKey(now);
  if (midnightCache?.day !== day) {
    // Search seconds so the clock reflects 23- and 25-hour days. Cache one boundary per day.
    let low = Math.floor(now.getTime() / 1000);
    let high = low + 26 * 3600;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (easternDateKey(new Date(mid * 1000)) === day) low = mid;
      else high = mid;
    }
    midnightCache = { day, ms: high * 1000 };
  }
  return Math.ceil((midnightCache.ms - now.getTime()) / 1000);
}

export function formatCountdown(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}
