// Date ranges for the dashboard and spreadsheet. Days are counted in church time
// (Eastern), so someone who joins at 9pm on the 31st counts in that month.

const TZ = "America/New_York";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "YYYY-MM-DD" for a timestamp, in Eastern time. Empty for a missing/bad timestamp. */
export function easternDay(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-CA", { timeZone: TZ }) : "";
}

function isRealDay(s: string | undefined): s is string {
  if (!s || !DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function shift(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type DateRange = { from: string; to: string };

/** Reads ?from=&to= (either may be missing). Returns null if neither is a real date. */
export function parseRange(from?: string, to?: string): DateRange | null {
  const f = isRealDay(from) ? from : "";
  const t = isRealDay(to) ? to : "";
  if (!f && !t) return null;
  const range = { from: f || "2000-01-01", to: t || easternDay(new Date().toISOString()) };
  return range.from <= range.to ? range : { from: range.to, to: range.from };
}

/** Inclusive: is this timestamp's Eastern day inside the range? */
export function inRange(iso: string, r: DateRange): boolean {
  const d = easternDay(iso);
  return d !== "" && d >= r.from && d <= r.to;
}

export function presets(now = new Date()): { label: string; from: string; to: string }[] {
  const today = easternDay(now.toISOString());
  const [y, m] = today.split("-").map(Number);
  const monthStart = `${y}-${String(m).padStart(2, "0")}-01`;
  const lastMonthEnd = shift(monthStart, -1);
  return [
    { label: "This month", from: monthStart, to: today },
    { label: "Last month", from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
    { label: "Last 30 days", from: shift(today, -29), to: today },
    { label: "This year", from: `${y}-01-01`, to: today },
  ];
}

/** "Mar 3, 2026" for a YYYY-MM-DD day. */
export function prettyDay(day: string): string {
  if (!isRealDay(day)) return "";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}
