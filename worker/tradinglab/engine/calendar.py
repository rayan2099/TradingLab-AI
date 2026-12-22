"""Exchange calendars: session times in UTC, holidays, early closes and daylight saving."""
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo


@dataclass(frozen=True, eq=False)
class Exchange:
    id: str
    tz: str
    weekdays: tuple[int, ...]
    open_time: time
    close_time: time
    continuous: bool = False
    currency: str = "USD"
    tick: float = 0.01
    lot: float = 1
    days: dict = field(default_factory=dict)  # date -> ("closed" | "early", close time | None)

    def session(self, day: date) -> tuple[datetime, datetime] | None:
        """UTC open and close of that local day, or None when the market is shut."""
        zone = ZoneInfo(self.tz)
        if self.continuous:
            start = datetime.combine(day, time(0), zone)
            return start.astimezone(UTC), (datetime.combine(day + timedelta(days=1), time(0), zone)).astimezone(UTC)
        if day.isoweekday() not in self.weekdays:
            return None
        kind, early = self.days.get(day, (None, None))
        if kind == "closed":
            return None
        close = early if kind == "early" else self.close_time
        return (datetime.combine(day, self.open_time, zone).astimezone(UTC), datetime.combine(day, close, zone).astimezone(UTC))

    def next_session(self, after: date) -> date:
        for i in range(1, 60):
            d = after + timedelta(days=i)
            if self.session(d):
                return d
        raise ValueError("no session within 60 days")

    def sessions(self, start: date, end: date) -> list[date]:
        return [d for i in range((end - start).days + 1) if self.session(d := start + timedelta(days=i))]

    def previous_sessions(self, before: date, n: int) -> list[date]:
        out, d = [], before
        for _ in range(n * 3 + 30):
            d -= timedelta(days=1)
            if self.session(d):
                out.append(d)
                if len(out) == n:
                    break
        return out[::-1]

    def grid(self, day: date, seconds: int) -> list[tuple[int, int]]:
        s = self.session(day)
        if not s:
            return []
        a, b = int(s[0].timestamp()), int(s[1].timestamp())
        return [(t, min(t + seconds, b)) for t in range(a, b, seconds)]

    def local_date(self, moment: datetime) -> date:
        return moment.astimezone(ZoneInfo(self.tz)).date()
