export type Hours = {
  tz: string;
  weekdays: number[];
  open_time: string;
  close_time: string;
  continuous: boolean;
  days?: { day: string; kind: string; close_time: string | null }[] | null;
};

/** The moment (ms) at which a wall clock in `tz` shows this date and time. */
const instant = (day: string, time: string, tz: string) => {
  const want = Date.parse(`${day}T${time.slice(0, 8)}Z`);
  const wall = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const shift = (at: number) => {
    const p = Object.fromEntries(wall.formatToParts(at).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - at;
  };
  return want - shift(want - shift(want)); // the second look settles the days on which the clocks change
};

/** Whether a market is open at `now` (ms) and when that changes next. Null: it never closes, or no session within two weeks. */
export function marketClock(x: Hours, now: number): { open: boolean; next: number | null } {
  if (x.continuous) return { open: true, next: null };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: x.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  for (let i = 0; i < 14; i++) {
    const date = new Date(Date.parse(`${today}T00:00:00Z`) + i * 86_400_000);
    const day = date.toISOString().slice(0, 10);
    const special = x.days?.find((v) => v.day.slice(0, 10) === day);
    if (!x.weekdays.includes(date.getUTCDay() || 7) || special?.kind === 'closed') continue;
    const [from, to] = [instant(day, x.open_time, x.tz), instant(day, special?.close_time ?? x.close_time, x.tz)];
    if (now < from) return { open: false, next: from };
    if (now < to) return { open: true, next: to };
  }
  return { open: false, next: null };
}
