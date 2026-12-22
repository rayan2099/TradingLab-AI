"""Price bars. A bar whose prices are None marks an expected bar that did not arrive."""
from typing import NamedTuple

TF_SECONDS = {"5m": 300, "15m": 900, "1h": 3600, "1d": 86400, "1w": 604800}


class Bar(NamedTuple):
    t: int  # open time, UTC epoch seconds
    end: int  # close time, UTC epoch seconds
    o: float | None
    h: float | None
    l: float | None  # noqa: E741
    c: float | None
    v: float | None

    @property
    def missing(self) -> bool:
        return self.c is None


def hole(t: int, end: int) -> Bar:
    return Bar(t, end, None, None, None, None, None)


def aggregate(bars: list[Bar], grid: list[tuple[int, int]], step: int = 300) -> list[Bar]:
    """Build one bar per (open, close) slot. A slot with any missing part becomes a hole:
    a partly observed higher-timeframe bar is never passed off as a completed one."""
    by_open = {b.t: b for b in bars if not b.missing}
    out = []
    for t, end in grid:
        parts = [by_open.get(x) for x in range(t, end, step)]
        if any(p is None for p in parts):
            out.append(hole(t, end))
            continue
        vols = [p.v for p in parts]
        out.append(Bar(t, end, parts[0].o, max(p.h for p in parts), min(p.l for p in parts), parts[-1].c,
                       None if any(v is None for v in vols) else sum(vols)))
    return out
