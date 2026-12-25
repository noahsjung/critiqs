const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Short relative time: "now", "5m", "3h", "2d", then a short date. */
export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)}d`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Full localized date and time string for tooltips. */
export function formatFullTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

/** A time as lists show it: how long ago, with the full time on hover. */
export function When({
  at,
  now,
  relative = formatRelativeTime,
  full = formatFullTime,
}: {
  at: number;
  now?: number;
  relative?: (timestamp: number, now?: number) => string;
  full?: (timestamp: number) => string;
}) {
  return (
    <time dateTime={new Date(at).toISOString()} title={full(at)}>
      {relative(at, now)}
    </time>
  );
}
