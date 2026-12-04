export const DEFAULT_TIME_ZONE = 'Asia/Baku';

/**
 * Today's calendar date (YYYY-MM-DD) in the business time zone, not the server's.
 * The server runs on UTC, so `new Date()` alone would date anything done between
 * midnight and 04:00 in Baku as the previous day.
 */
export function todayIso(
  now: Date = new Date(),
  timeZone: string = process.env.APP_TIMEZONE || DEFAULT_TIME_ZONE,
): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
