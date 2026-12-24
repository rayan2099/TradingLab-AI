"""Market sessions: preparation, monitoring, decisions, paper positions and review.

A session is a durable row. Every 15-minute step runs in one transaction that stores data, decisions and
the checkpoint together, so a crash or a closed browser loses nothing and a restart repeats nothing.

Two clocks run in a session. `e` is market time: the end of the bar being judged, moved forward once per bar.
`t` is receipt time: e plus the delay of the source in use. A decision uses bars up to e, is recorded at t,
and can only be filled at the open of a bar that begins at or after t."""
from datetime import UTC, date, datetime, timedelta

from . import connect
from .db import alert, exchange, insert, one, own, rows
from .engine import dsl
from .engine.bars import TF_SECONDS, Bar, aggregate
from .engine.trading import Book, Costs, exit_on, policy_error, size_order
from .providers import ProviderDown, merge, utc

STEP = 900
GRACE = 60            # seconds a live bar may take to arrive before the step runs
LATE_AFTER = 1200     # a live step older than this is recorded as missed, never decided afterwards
HISTORY_DAYS = 3
CONTEXT_DAYS = 12
PATIENCE = 600        # seconds a live step waits for a bar that no source has delivered, before calling it a gap
MAX_REPLAY_JUMP = 5   # wall seconds a replay may advance after a pause or restart


def start(c, o: dict, ex_id: str, day: date, mode: str, speed: float = 300, now: datetime | None = None, key: str | None = None, actor=True, extra: dict | None = None, attribution: dict | None = None):
    """Open a session. `extra` sets columns of the run (a separate paper account, a comparison); an external agent records its own attribution."""
    ex = exchange(c, ex_id)
    s = ex.session(day)
    if not s:
        raise ValueError("session.market_closed")
    clock = s[0] - timedelta(minutes=30) if mode == "replay" else min(max(now, s[0] - timedelta(minutes=30)), s[1])
    # This runner currently calls dsl.evaluate. The configured text model does not place these trades.
    with c.transaction():
        run = insert(c, "session_runs", "on conflict (owner_id, space, idempotency_key) do nothing",
                     **o, exchange_id=ex_id, session_date=day, mode=mode, speed=speed, clock=clock,
                     opens_at=s[0], closes_at=s[1], idempotency_key=key or f"{mode}:{ex_id}:{day}", **(extra or {}))
        if run and actor:
            insert(c, "agent_run_attribution", owner_id=o["owner_id"], space=o["space"], run_id=run["id"],
                   agent_key="builtin:rules", display_name="TradingLab Rules", version_key=dsl.ENGINE_VERSION, **(attribution or {}))
        return run


def advance_all(c, now: datetime, max_steps: int = 4) -> int:
    done = 0
    release_orders(c, now)
    from . import agents
    agents.sweep(c, now)
    # the built-in rules go first, so a slow answer from a provider cannot make them late
    for r in rows(c, """select s.id, a.grant_ref is not null external from session_runs s left join agent_run_attribution a on a.run_id = s.id
            where s.status = 'running' order by a.grant_ref is not null, s.wall_at"""):
        try:
            done += agents.advance(c, r["id"], now, max_steps) if r["external"] else advance(c, r["id"], now, max_steps)
        except Exception as e:  # one broken session must not stop the others
            with c.transaction():
                run = one(c, "update session_runs set status = 'failed', checkpoint = checkpoint || jsonb_build_object('error', %s::text) where id = %s returning *", type(e).__name__, r["id"])
                alert(c, own(run), "critical", "session_failed", f"session-failed:{run['id']}", run["mode"], {"exchange": run["exchange_id"], "error": type(e).__name__}, f"sessions/{run['id']}")
    return done


def release_orders(c, now):
    """A cancelled or failed session never fills its waiting orders, so they must not hold the instrument either."""
    for o in rows(c, """select o.id, o.opportunity_id, o.owner_id, o.space from orders o join opportunities q on q.id = o.opportunity_id join session_runs r on r.id = q.run_id
            where o.status = 'pending' and r.status in ('cancelled', 'failed')"""):
        with c.transaction():
            if c.execute("update orders set status = 'cancelled', filled_at = %s where id = %s and status = 'pending'", (now, o["id"])).rowcount:
                c.execute("update opportunities set state = 'expired', reason = 'session_over', next_action = 'none', updated_at = %s where id = %s", (now, o["opportunity_id"]))
                insert(c, "opportunity_events", **own(o), opportunity_id=o["opportunity_id"], state="expired", reason="session_over", at=now)


def advance(c, run_id, now: datetime, max_steps: int = 4) -> int:
    """Move one session forward. Returns the number of steps taken."""
    steps = 0
    while steps < max_steps:
        with c.transaction():
            run = one(c, "select * from session_runs where id = %s and status = 'running' for update skip locked", run_id)
            if not run:
                return steps
            # Never execute a separately attributed adapter session through the built-in rules loop.
            if one(c, "select 1 from agent_run_attribution where run_id=%s and grant_ref is not null", run_id):
                return steps
            S = Session(c, run, now)
            nxt = S.due()
            if nxt is None or S.step(nxt) == "hold":
                return steps   # not yet, or the bar is not here: the cursor stays on it
            S.tick(nxt)
        steps += 1
    return steps


# Open positions this session looks after: its own, and those left by an ended session of the same kind. The rules engine
# looks after every account; an agent only after its own; a comparison only after the position it opened itself.
MINE = """from positions p join accounts a on a.id = p.account_id join strategy_versions v on v.id = p.strategy_version_id
    join opportunities q on q.id = p.opportunity_id join session_runs r on r.id = q.run_id where p.owner_id = %s and p.space = %s and p.instrument_id = %s and p.closed_at is null
    and (r.id = %s or (%s and r.mode = %s and r.status not in ('running', 'paused') and (%s::uuid is null or p.account_id = %s)))"""


class Session:
    def __init__(self, c, run, now):
        self.c, self.run, self.now, self.o = c, run, now, own(run)
        self.ex = exchange(c, run["exchange_id"])
        self.cp = run["checkpoint"]
        self.quiet = run["comparison_id"] is not None   # a comparison reports once, as a whole
        self.halted = None                              # why no new position may be opened, when an agent lost its permission
        self.actor_version = dsl.ENGINE_VERSION         # recorded with every decision
        self.fetched = False                            # the bars of this step were already pulled
        # a source chosen for this kind of session comes before the general one
        self.route = one(c, "select * from routes where owner_id = %s and space = %s and exchange_id = %s and mode in ('any', %s) order by mode = 'any' limit 1", run["owner_id"], run["space"], self.ex.id, run["mode"])
        self.conns = {x["id"]: x for x in rows(c, "select * from connections where owner_id = %s and space = %s and kind = 'market_data'", run["owner_id"], run["space"])}
        self.kills = {k["connection_id"] for k in rows(c, "select * from kill_now where owner_id = %s and space = %s and active", run["owner_id"], run["space"])}
        self.instruments = {i["id"]: i for i in rows(c, "select * from instruments where owner_id = %s and space = %s and exchange_id = %s order by symbol", run["owner_id"], run["space"], self.ex.id)}

    # ---------------------------------------------------------- timeline
    def due(self) -> datetime | None:
        """Market time of the next step, once it is time for it."""
        r, now = self.run, self.now
        if r["mode"] == "monitor":
            target = now - timedelta(seconds=GRACE)
        else:
            target = r["clock"] + timedelta(seconds=min(MAX_REPLAY_JUMP, max(0, (now - r["wall_at"]).total_seconds())) * float(r["speed"]))
        nxt = self.next_time()
        return None if nxt > target or r["mode"] == "monitor" and self.cp.get("hold_until", 0) > now.timestamp() else nxt

    def tick(self, nxt: datetime):
        """Move the clock. For a replay, wall_at moves by exactly the time this step was worth."""
        r, wall = self.run, self.now
        if r["mode"] == "replay":
            wall = min(wall, max(r["wall_at"], wall - timedelta(seconds=MAX_REPLAY_JUMP)) + timedelta(seconds=(nxt - r["clock"]).total_seconds() / float(r["speed"])))
        self.c.execute("update session_runs set clock = %s, wall_at = %s where id = %s", (nxt, wall, r["id"]))

    def next_time(self) -> datetime:
        r = self.run
        if r["phase"] in ("prepare", "review"):
            return r["clock"]
        if r["phase"] == "preopen":
            return r["opens_at"]
        return max(utc(self.next_bar() + self.delay()), r["clock"])

    def next_bar(self) -> int:
        """End of the next bar to judge. Kept in the checkpoint, so every bar is judged once, in order."""
        return min(self.cp.get("last_step", int(self.run["opens_at"].timestamp())) + STEP, int(self.run["closes_at"].timestamp()))

    def delay(self) -> int:
        """Delay of the source in use. One cut-off applies to every source, so a faster one never shows a later bar."""
        up = [cid for cid in self.feeds() if self.usable(cid) and str(cid) not in self.cp.get("down", {})]
        return next((connect.delay_of(self.conns[cid]) for cid in [*up, *self.feeds()] if cid in self.conns), 0)

    def step(self, t: datetime):
        phase = self.run["phase"]
        if phase == "prepare":
            self.prepare(t)
            self.phase("preopen")
        elif phase == "preopen":
            self.check_ready(t)
            self.phase("open")
        elif phase == "open":
            e = self.next_bar()
            if self.trade_step(t, e) == "hold":
                self.save()
                return "hold"
            if e >= int(self.run["closes_at"].timestamp()):
                self.phase("review")
            self.save()
        elif phase == "review":
            self.review(t)
            self.c.execute("update session_runs set phase = 'done', status = 'done' where id = %s", (self.run["id"],))

    def phase(self, p):
        self.c.execute("update session_runs set phase = %s where id = %s", (p, self.run["id"]))
        self.run["phase"] = p

    def save(self):
        from .db import J
        self.c.execute("update session_runs set checkpoint = %s where id = %s", (J(self.cp), self.run["id"]))

    # ---------------------------------------------------------- data
    def usable(self, cid) -> bool:
        x = self.conns.get(cid)
        return bool(x) and x["status"] in ("connected", "degraded", "error") and cid not in self.kills

    def feeds(self):
        return [cid for cid in ((self.route or {}).get("primary_id"), (self.route or {}).get("fallback_id")) if cid]

    def incident(self, kind, key, t, instrument=None, connection=None, detail=None):
        row = insert(self.c, "incidents", "on conflict (owner_id, space, dedupe_key) do nothing", **self.o, kind=kind, exchange_id=self.ex.id, instrument_id=instrument, connection_id=connection,
                     run_id=self.run["id"], detail=detail or {}, opened_at=t, dedupe_key=f"{self.run['id']}:{key}")
        if row and kind in ("outage", "conflict", "gap"):
            sym = self.instruments[instrument]["symbol"] if instrument else None
            alert(self.c, self.o, "critical" if kind == "outage" else "warning", f"incident_{kind}", f"{self.run['id']}:{key}", self.run["mode"],
                  {"exchange": self.ex.id, "symbol": sym, "connection": self.conns[connection]["name"] if connection else None}, f"sessions/{self.run['id']}")
        return row

    def ingest(self, t: datetime):
        """Pull whatever each connector has delivered by t. A failing connector leaves the others untouched."""
        ts = int(t.timestamp())
        day = self.run["session_date"]
        for cid in self.feeds():
            if not self.usable(cid):
                self.outage(cid, t, "suspended")
                continue
            conn = self.conns[cid]
            try:
                feed = connect.feed(self.c, conn)
                aliases = {a["instrument_id"]: a["provider_symbol"] for a in rows(self.c, "select * from instrument_aliases where connection_id = %s", cid)}
                primed = self.cp.setdefault("primed", {})
                n = 0
                for iid in self.instruments:
                    if iid not in aliases:
                        continue
                    todo = [(day, "5m")]
                    key = f"{cid}:{iid}"
                    if key not in primed:
                        prev = self.ex.previous_sessions(day, CONTEXT_DAYS)
                        todo = [(d, "1d") for d in prev] + [(d, "5m") for d in prev[-HISTORY_DAYS:]] + todo
                        primed[key] = True
                    if ts >= int(self.run["closes_at"].timestamp()):
                        todo.append((day, "1d"))
                    for d, tf in todo:
                        for b, arrived in feed.bars(self.ex, aliases[iid], d, tf, ts):
                            n += self.store(iid, cid, tf, b, arrived, t)
                self.c.execute("update connections set requests = requests + 1, last_ok_at = %s, last_checked_at = %s, status = 'connected', last_error = null, readiness = case when readiness is null then null else coalesce(capabilities->>'readiness', 'ready') end where id = %s", (self.now, self.now, cid))
                self.recovered(cid, t)
            except ProviderDown as e:
                self.c.execute("update connections set status = 'error', last_error = %s, readiness = %s, last_checked_at = %s where id = %s", (e.code, getattr(e, "readiness", None), self.now, cid))
                self.outage(cid, t, e.code)

    def store(self, iid, cid, tf, b, arrived, t):
        cur = self.c.execute("""insert into candles (owner_id, space, instrument_id, connection_id, tf, open_ts, close_ts, arrived_at, o, h, l, c, v, delayed)
            values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) on conflict do nothing""",
            (self.o["owner_id"], self.o["space"], iid, cid, tf, utc(b.t), utc(b.end), utc(arrived), b.o, b.h, b.l, b.c, b.v, arrived - b.end > 60))
        if cur.rowcount and arrived - b.end > 60 + (connect.delay_of(self.conns[cid]) if cid in self.conns else 0):   # later than this source usually is
            self.incident("late", f"late:{cid}:{iid}:{b.t // 3600}", t, iid, cid, {"minutes": round((arrived - b.end) / 60)})
        return cur.rowcount

    def outage(self, cid, t, why):
        down = self.cp.setdefault("down", {})
        if str(cid) not in down:
            down[str(cid)] = int(t.timestamp())
            self.incident("outage", f"outage:{cid}:{down[str(cid)]}", t, None, cid, {"why": why})

    def recovered(self, cid, t):
        since = self.cp.get("down", {}).pop(str(cid), None)
        if since:
            self.c.execute("update incidents set resolved_at = %s where owner_id = %s and space = %s and dedupe_key = %s", (t, self.o["owner_id"], self.o["space"], f"{self.run['id']}:outage:{cid}:{since}"))

    def series(self, iid, t: datetime, log=True, e: int | None = None) -> list[Bar]:
        """15-minute bars that closed by e and had been received by t, merged from the approved sources, holes included."""
        days = [*self.ex.previous_sessions(self.run["session_date"], HISTORY_DAYS), self.run["session_date"]]
        ts = int(t.timestamp()) if e is None else e
        first = self.ex.grid(days[0], 300)[0][0]
        data = {cid: {} for cid in self.feeds()}
        for r in rows(self.c, "select connection_id, open_ts, close_ts, o, h, l, c, v from candles where instrument_id = %s and tf = '5m' and open_ts >= %s and close_ts <= %s and (arrived_at <= %s)", iid, utc(first), utc(ts), t):
            if r["connection_id"] in data:
                a = int(r["open_ts"].timestamp())
                data[r["connection_id"]][a] = Bar(a, int(r["close_ts"].timestamp()), *(float(r[k]) if r[k] is not None else None for k in "ohlcv"))
        p, f = self.route["primary_id"], self.route["fallback_id"]
        out = []
        for d in days:
            slots = [s for s in self.ex.grid(d, 300) if s[1] <= ts]
            merged, issues = merge(slots, data.get(p), data.get(f))
            if log and d == days[-1]:
                for x in issues:
                    if x["t"] >= ts - STEP:
                        hour = x["t"] // 3600
                        self.incident(x["kind"], f"{x['kind']}:{iid}:{hour}", t, iid, f if x["kind"] == "switch" else None, {k: v for k, v in x.items() if k != "kind"})
            out += aggregate(merged, [s for s in self.ex.grid(d, STEP) if s[1] <= ts])
        return out

    def context(self, iid, t: datetime, e: int | None = None) -> list[Bar]:
        by_day = {}
        for r in rows(self.c, "select * from candles where instrument_id = %s and tf = '1d' and close_ts <= %s and arrived_at <= %s order by open_ts", iid, t if e is None else utc(e), t):
            if r["connection_id"] in self.feeds() and (r["connection_id"] == self.route["primary_id"] or r["open_ts"] not in by_day):
                by_day[r["open_ts"]] = Bar(int(r["open_ts"].timestamp()), int(r["close_ts"].timestamp()), *(float(r[k]) if r[k] is not None else None for k in "ohlcv"))
        return [by_day[k] for k in sorted(by_day)]

    # ---------------------------------------------------------- phases
    def versions(self):
        """The active version, plus candidates that run in a separate shadow record. A run on a separate account keeps the version it started with."""
        if self.cp.get("version_id"):
            return one(self.c, "select * from strategy_current where id = %s and owner_id = %s and space = %s", self.cp["version_id"], self.o["owner_id"], self.o["space"]), []
        act = one(self.c, "select v.* from active_now a join strategy_current v on v.id = a.version_id where a.owner_id = %s and a.space = %s and a.exchange_id = %s", self.o["owner_id"], self.o["space"], self.ex.id)
        shadow = rows(self.c, "select * from strategy_current where owner_id = %s and space = %s and stage in ('independent', 'paper') and scope->'exchanges' ? %s and id is distinct from %s order by created_at limit 5",
                      self.o["owner_id"], self.o["space"], self.ex.id, act["id"] if act else None)
        return act, shadow

    def screen(self, t) -> list[dict]:
        """Large timeframe first: is the background suitable for the active version?"""
        act, _ = self.versions()
        out = []
        for iid, ins in self.instruments.items():
            ctx = self.context(iid, t)
            if not act:
                state, reason, params = "pending", "no_active_strategy", {}
            elif act["stage"] == "suspended":
                state, reason, params = "excluded", "strategy_suspended", {}
            elif not ctx:
                state, reason, params = "pending", "data.context", {}
            else:
                specs = [x["spec"] for x in act["spec"]["components"]] if "combine" in act["spec"] else [act["spec"]]
                checks = [[dsl._measure(k, [], -1, ctx) for k in s["conditions"] if k["role"] == "context"] for s in specs]
                best = min(checks, key=lambda ch: sum(k["state"] != "met" for k in ch))
                bad = next((k for k in best if k["state"] != "met"), None)
                if not bad:
                    state, reason, params = "ready", "context_ok", {"value": best[0]["value"], "threshold": best[0]["threshold"]} if best else {}
                elif bad["state"] == "missing":
                    state, reason, params = "pending", "data.context", {}
                else:
                    state, reason, params = "excluded", "context_failed", {"condition": bad["type"], "value": bad["value"], "threshold": bad["threshold"]}
            pct = round((ctx[-1].c / ctx[-6].c - 1) * 100, 2) if len(ctx) > 5 else None
            out.append({"instrument_id": iid, "symbol": ins["symbol"], "state": state, "reason": reason, "params": params, "momentum": pct})
        ranked = sorted(out, key=lambda x: (x["state"] != "ready", -(x["momentum"] if x["momentum"] is not None else -999), x["symbol"]))
        for i, x in enumerate(ranked):
            x["priority"] = i + 1
        return ranked

    def prepare(self, t):
        if self.route:
            self.ingest(t)
        for x in self.screen(t):
            insert(self.c, "watch_items", "on conflict (run_id, instrument_id) do nothing", **self.o, run_id=self.run["id"], instrument_id=x["instrument_id"], state=x["state"], reason=x["reason"], params=x["params"], priority=x["priority"], updated_at=t)
        self.save()

    def check_ready(self, t):
        if not self.route:
            alert(self.c, self.o, "critical", "no_route", f"noroute:{self.run['id']}", self.run["mode"], {"exchange": self.ex.id}, "markets")
        if one(self.c, "select 1 from exchanges where id = %s and calendar_status = 'needs_verification'", self.ex.id):
            self.incident("calendar", "calendar", t, detail={"why": "needs_verification"})
        if self.route:
            self.ingest(t)
        up = [cid for cid in self.feeds() if self.usable(cid) and str(cid) not in self.cp.get("down", {})]
        if not up:
            self.c.execute("update watch_items set state = 'pending', reason = 'no_connection', updated_at = %s where run_id = %s and state = 'ready'", (t, self.run["id"]))
        self.save()

    def look(self, t, e):
        """The bars that ended at e, now that they are in hand at t: (series, a source is up, too late to decide), or "hold"."""
        if self.route and not self.fetched:
            self.ingest(t)
        late = self.run["mode"] == "monitor" and (self.now - t).total_seconds() > LATE_AFTER
        up = any(self.usable(cid) and str(cid) not in self.cp.get("down", {}) for cid in self.feeds())
        series = {iid: b for iid in self.instruments if (b := self.series(iid, t, e=e)) and b[-1].end == e} if self.route else {}
        if self.run["mode"] == "monitor" and up and series and all(b[-1].missing for b in series.values()) and (self.now - t).total_seconds() < PATIENCE:
            self.cp["hold_until"] = int(self.now.timestamp()) + 60
            return "hold"
        self.cp.pop("hold_until", None)
        return series, up, late

    def trade_step(self, t, e):
        """Fill, exit and then judge the bar that ended at e."""
        seen = self.look(t, e)
        if seen == "hold":
            return "hold"
        series, up, late = seen
        self.cp["last_step"] = e
        self.cp["steps"] = self.cp.get("steps", 0) + 1
        if not self.route:
            return None
        if late:
            self.cp["missed_steps"] = self.cp.get("missed_steps", 0) + 1
        act, shadow = self.versions()
        last = e >= int(self.run["closes_at"].timestamp())
        # a connector coming back makes waiting items ready again
        if up:
            self.c.execute("update watch_items set state = 'ready', reason = 'context_ok', updated_at = %s where run_id = %s and reason = 'no_connection'", (t, self.run["id"]))
        ready = {w["instrument_id"]: w for w in rows(self.c, "select * from watch_items where run_id = %s", self.run["id"])}
        # all opens happen together, before anything inside the bars; decisions come after every bar has closed
        for iid, bars in series.items():
            if not bars[-1].missing:
                self.c.execute(f"update positions set last_price = %s where id in (select p.id {MINE})", (bars[-1].o, *self.mine(iid)))
        for iid, bars in series.items():
            self.fill(iid, bars, t)
        for iid, bars in series.items():
            self.settle(iid, bars, t, last)
        if last or late or self.halted:
            return None
        for iid, bars in series.items():
            if iid not in ready:
                continue
            ctx = self.context(iid, t, e)
            if act and ready[iid]["state"] == "ready":
                self.decide(act, iid, bars, ctx, t, e)
            for v in shadow:
                d = dsl.evaluate(v["spec"], bars, ctx, e, float(self.instruments[iid]["tick"]))
                if d.verdict in ("qualified", "reject"):
                    self.record(v, iid, bars, ctx, d, t, e, "shadow")
        return None

    # ---------------------------------------------------------- decisions
    def record(self, v, iid, bars, ctx, d, t, e, track, opp=None):
        cites = rows(self.c, """select p.id from strategy_rules sr join citations ci on ci.knowledge_version_id = sr.knowledge_version_id
            join passages p on p.source_version_id = ci.source_version_id and p.start_off <= ci.start_off and p.end_off >= ci.end_off where sr.strategy_version_id = %s""", v["id"])
        return insert(self.c, "decisions", **self.o, track=track, opportunity_id=opp, run_id=self.run["id"], instrument_id=iid, strategy_version_id=v["id"], cutoff=utc(e), decided_at=t, verdict=d.verdict, reason=d.reason, params=d.params | d.extra,
                      evidence=d.evidence, passages=[x["id"] for x in cites], inputs_hash=dsl.inputs_hash(v["spec"], bars, ctx, e), engine_version=self.actor_version)

    def move(self, opp, state, reason, t, next_action, params=None):
        self.c.execute("update opportunities set state = %s, reason = %s, params = %s::jsonb, next_action = %s, updated_at = %s where id = %s", (state, reason, _j(params), next_action, t, opp["id"]))
        insert(self.c, "opportunity_events", **self.o, opportunity_id=opp["id"], state=state, reason=reason, params=params or {}, at=t)

    def judge(self, v, iid, bars, ctx, e) -> dsl.Decision | None:
        return dsl.evaluate(v["spec"], bars, ctx, e, float(self.instruments[iid]["tick"]))

    def permitted(self, step) -> str | None:
        """Why this actor may not take the step. The built-in rules need no permission."""
        return None

    def waited(self, v, iid, bars, ctx, d, t, e, opp):
        """A wait is recorded when it ends an opportunity; otherwise it is the normal state of most bars."""

    def decide(self, v, iid, bars, ctx, t, e):
        ins = self.instruments[iid]
        d = self.judge(v, iid, bars, ctx, e)
        if d is None:
            return
        opp = one(self.c, "select * from opportunities where run_id = %s and instrument_id = %s and strategy_version_id = %s and state = 'investigating' order by created_at desc limit 1", self.run["id"], iid, v["id"])
        busy = one(self.c, "select 1 from opportunities where run_id = %s and instrument_id = %s and state in ('qualified', 'in_position')", self.run["id"], iid)
        if busy:
            return
        if d.verdict == "wait":
            near = self.near(d)
            if opp and (t - opp["signal_at"]).total_seconds() > 4 * STEP:
                self.move(opp, "expired", "trigger_not_met", t, "none", d.params)
                self.record(v, iid, bars, ctx, d, t, e, "active", opp["id"])
            elif near and not opp and not self.recent(iid, v, ("investigating", "expired"), t):
                opp = self.open(v, iid, "investigating", "near_trigger", near, t, "wait_for_trigger")
                self.waited(v, iid, bars, ctx, d, t, e, opp)
            else:
                self.waited(v, iid, bars, ctx, d, t, e, opp)
            return
        if not opp:
            if self.recent(iid, v, ("rejected",) if d.verdict == "reject" else ("abstained",), t) and d.verdict != "qualified":
                return self.waited(v, iid, bars, ctx, d, t, e, None)   # the same situation is already on record
            opp = self.open(v, iid, "investigating", "trigger_fired" if d.verdict != "abstain" else d.reason, {}, t, "check_conditions")
            if not opp:
                return
        dec = self.record(v, iid, bars, ctx, d, t, e, "active", opp["id"])
        if d.verdict != "qualified":
            self.move(opp, "rejected" if d.verdict == "reject" else "abstained", d.reason, t, "none", d.params)
            return
        self.move(opp, "qualified", d.reason, t, "risk_check", d.params)
        if not self.quiet:
            alert(self.c, self.o, "info", "opportunity_qualified", f"qualified:{opp['id']}", self.run["mode"], {"symbol": ins["symbol"], "exchange": self.ex.id}, f"opportunities/{opp['id']}")
        self.submit(opp, dec, v, d, bars[-1], t, e)

    def near(self, d):
        e = next((x for x in d.evidence if x["role"] == "trigger" and x["type"] == "close_above_prior_high" and x["state"] == "unmet"), None)
        if e and 0 <= (gap := (e["threshold"] / e["value"] - 1) * 100) <= 0.12:
            return {"gap_pct": round(gap, 3), "level": e["threshold"]}
        return None

    def recent(self, iid, v, states, t):
        return one(self.c, "select 1 from opportunities where run_id = %s and instrument_id = %s and strategy_version_id = %s and state = any(%s) and updated_at > %s", self.run["id"], iid, v["id"], list(states), t - timedelta(seconds=8 * STEP))

    def open(self, v, iid, state, reason, params, t, next_action):
        w = one(self.c, "select priority from watch_items where run_id = %s and instrument_id = %s", self.run["id"], iid)
        opp = insert(self.c, "opportunities", "on conflict (owner_id, space, dedupe_key) do nothing", **self.o, run_id=self.run["id"], instrument_id=iid, strategy_version_id=v["id"], timeframe=v["spec"]["tf"], state=state, reason=reason,
                     params=params, next_action=next_action, priority=w["priority"] if w else 99, signal_at=t, updated_at=t, dedupe_key=f"{self.run['id']}:{iid}:{v['id']}:{int(t.timestamp())}")
        if opp:
            insert(self.c, "opportunity_events", **self.o, opportunity_id=opp["id"], state=state, reason=reason, params=params, at=t)
        return opp

    # ---------------------------------------------------------- paper broker
    def policy(self):
        p = one(self.c, "select limits from risk_policies where owner_id = %s and space = %s and exchange_id = %s order by version desc limit 1", self.o["owner_id"], self.o["space"], self.ex.id)
        return p and p["limits"]

    def account(self):
        if self.run["account_id"]:
            return one(self.c, "select * from accounts where id = %s", self.run["account_id"])
        return one(self.c, "select * from accounts where owner_id = %s and space = %s and exchange_id = %s and purpose = 'main'", self.o["owner_id"], self.o["space"], self.ex.id)

    def book(self, acc, filling=None) -> Book:
        """The account now. Money promised to waiting orders, other than the one being filled, is already taken."""
        led = rows(self.c, "select kind, amount, at from ledger where account_id = %s order by at, created_at", acc["id"])
        cash = sum(float(x["amount"]) for x in led)
        pos = rows(self.c, "select instrument_id, qty, entry, last_price from positions where account_id = %s and closed_at is null", acc["id"])
        exposure = sum(float(p["qty"]) * float(p["last_price"]) for p in pos)
        flows = sum(float(x["amount"]) for x in led if x["kind"] in ("deposit", "withdrawal"))
        closed = rows(self.c, "select net, closed_at from positions where account_id = %s and closed_at is not null order by closed_at", acc["id"])
        if self.run["comparison_id"]:   # every run of a comparison starts afresh from the same capital, whatever this account did before
            flows = float(self.cp["capital"])
            closed = rows(self.c, "select p.net, p.closed_at from positions p join opportunities q on q.id = p.opportunity_id where q.run_id = %s and p.closed_at is not null order by p.closed_at", self.run["id"])
        run_eq = peak = flows   # drawdown is measured on trading results; deposits do not hide a loss
        for x in closed:
            run_eq += float(x["net"])
            peak = max(peak, run_eq)
        day_start = flows + sum(float(x["net"]) for x in closed if x["closed_at"] < self.run["opens_at"])
        # an instrument with a pending buy counts as open, so exposure is never taken twice
        pend = rows(self.c, "select instrument_id, qty * coalesce(ref_price, stop) held from orders where account_id = %s and status = 'pending' and side = 'buy' and id is distinct from %s", acc["id"], filling)
        held = sum(float(p["held"]) for p in pend)
        return Book(cash + exposure, max(peak, cash + exposure), day_start, cash - held, exposure + held, frozenset(p["instrument_id"] for p in [*pos, *pend]))

    def stopped(self) -> str | None:
        """Stops that hold for every order, when it is placed and again when it would be filled."""
        if None in self.kills:
            return "risk.kill_switch"
        wallet = one(self.c, """select x.status from role_defaults r join connections x on x.id = r.connection_id where r.owner_id = %s and r.space = %s and r.role = 'paper'
            and coalesce(r.exchange_id, %s) = %s order by r.exchange_id is null limit 1""", self.o["owner_id"], self.o["space"], self.ex.id, self.ex.id)
        return "risk.wallet_stopped" if wallet and wallet["status"] != "connected" else None

    def submit(self, opp, dec, v, d, bar, t, e):
        def refuse(why, params=None):
            self.move(opp, "qualified", why, t, "blocked_by_risk", params)
            if self.quiet:
                return
            alert(self.c, self.o, "warning", "order_refused", f"refused:{opp['id']}", self.run["mode"], {"symbol": self.instruments[opp["instrument_id"]]["symbol"], "reason": why}, f"opportunities/{opp['id']}")
        if why := self.permitted("submit"):
            return refuse(why)
        if t >= self.run["closes_at"]:
            return refuse("risk.market_closed")   # a delayed bar can arrive when no later open is left to fill at
        acc, pol = self.account(), self.policy()
        if not acc:
            return refuse("risk.no_account")
        if why := self.stopped():
            return refuse(why)
        if err := policy_error(pol):
            return refuse(err)
        age = ((self.now if self.run["mode"] == "monitor" else t).timestamp() - e) / 60   # age of the prices, delay included
        costs = Costs(**acc["costs"])
        qty, why, params = size_order(pol, self.book(acc), opp["instrument_id"], bar.c, d.stop, float(self.instruments[opp["instrument_id"]]["lot"]), costs, age)
        if not qty:
            return refuse(why, params)
        insert(self.c, "orders", "on conflict (owner_id, space, idempotency_key) do nothing", **self.o, account_id=acc["id"], opportunity_id=opp["id"], instrument_id=opp["instrument_id"], side="buy", qty=qty, reason="signal", stop=d.stop,
               target=d.target_r, ref_price=bar.c, requested_at=t, idempotency_key=f"buy:{opp['id']}")
        self.move(opp, "qualified", "order_pending", t, "fill_next_bar", {"qty": qty, "stop": d.stop, **params})

    def manage(self, iid, bars, t, last):
        self.fill(iid, bars, t)
        self.settle(iid, bars, t, last)

    def fill(self, iid, bars, t):
        """Fill the waiting order at this bar's open, if the bar began after the order was placed."""
        b = bars[-1]
        order = one(self.c, "select o.*, p.costs from orders o join accounts p on p.id = o.account_id join opportunities q on q.id = o.opportunity_id where q.run_id = %s and o.instrument_id = %s and o.side = 'buy' and o.status = 'pending'", self.run["id"], iid)
        if not order or b.t < order["requested_at"].timestamp():
            return
        opp = one(self.c, "select * from opportunities where id = %s", order["opportunity_id"])
        costs, stop, asked, qty, info = Costs(**order["costs"]), float(order["stop"]), float(order["qty"]), 0.0, {}
        if b.missing:
            why = "data.bars"
        elif not (why := self.permitted("fill") or self.stopped()):
            if costs.buy(b.o) <= stop:
                why = "risk.gap_through_stop"
            else:
                # the open can be far from the close the order was sized on: every limit applies again, and can only shrink it
                allowed, why, info = size_order(self.policy(), self.book({"id": order["account_id"]}, order["id"]), iid, b.o, stop, float(self.instruments[iid]["lot"]), costs)
                qty = min(asked, allowed)
        at = utc(b.t)
        if not qty:
            self.c.execute("update orders set status = 'cancelled', filled_at = %s, reason = %s where id = %s", (at, why, order["id"]))
            self.move(opp, "expired", why, t, "none", info)
            return
        entry = costs.buy(b.o)
        fee, target = costs.fee(qty * entry), entry + float(order["target"]) * (entry - stop)
        self.c.execute("update orders set status = 'filled', qty = %s, filled_at = %s, price = %s, fee = %s, slippage = %s, target = %s where id = %s", (qty, at, entry, fee, (entry - b.o) * qty, target, order["id"]))
        pos = insert(self.c, "positions", **self.o, account_id=order["account_id"], instrument_id=iid, opportunity_id=opp["id"], strategy_version_id=opp["strategy_version_id"], qty=qty, entry=entry, stop=stop, target=target, last_price=b.o, opened_at=at, fees=fee, updated_at=t)
        self.book_cash(order["account_id"], order["id"], at, [("buy", -qty * entry), ("fee", -fee)], f"buy:{pos['id']}")
        self.move(opp, "in_position", "filled" if qty == asked else "filled_reduced", t, "manage_position", {"price": round(entry, 4), "qty": qty} | ({} if qty == asked else {"asked": asked}))

    def mine(self, iid):
        r = self.run
        return self.o["owner_id"], self.o["space"], iid, r["id"], r["comparison_id"] is None, r["mode"], r["account_id"], r["account_id"]

    def settle(self, iid, bars, t, last):
        """Apply the exit rules to the open position. Stops and targets are resting orders, so they fill at market time."""
        for pos in rows(self.c, f"select p.*, a.costs, v.spec {MINE} order by p.opened_at, p.id", *self.mine(iid)):   # one per account at most
            self.settle_one(pos, iid, bars, t, last)

    def settle_one(self, pos, iid, bars, t, last):
        b = bars[-1]
        at = utc(b.end)
        if b.missing:
            alert(self.c, self.o, "critical", "position_unpriced", f"unpriced:{pos['id']}:{b.t // 3600}", self.run["mode"], {"symbol": self.instruments[iid]["symbol"]}, f"opportunities/{pos['opportunity_id']}")
            seen = [x for x in bars if not x.missing]
            if not last or not seen:
                return
            b = seen[-1]._replace(o=seen[-1].c, h=seen[-1].c, l=seen[-1].c)   # close at the last known price, flagged by the alert
        costs, held = Costs(**pos["costs"]), pos["bars_held"] + 1
        spec = pos["spec"]
        limit = max(x["spec"]["max_bars"] for x in spec["components"]) if "combine" in spec else spec["max_bars"]
        x = exit_on(b, float(pos["stop"]), float(pos["target"]), held, limit, last, costs)
        if not x:
            self.c.execute("update positions set last_price = %s, bars_held = %s, updated_at = %s where id = %s", (b.c, held, t, pos["id"]))
            return
        qty, entry = float(pos["qty"]), float(pos["entry"])
        fee = costs.fee(qty * x[0])
        net = qty * (x[0] - entry) - float(pos["fees"]) - fee
        sell = insert(self.c, "orders", **self.o, account_id=pos["account_id"], opportunity_id=pos["opportunity_id"], instrument_id=iid, side="sell", qty=qty, status="filled", reason=x[1], requested_at=at, filled_at=at, price=x[0], fee=fee, slippage=0, idempotency_key=f"sell:{pos['id']}")
        self.c.execute("update positions set closed_at = %s, exit = %s, exit_reason = %s, fees = fees + %s, net = %s, last_price = %s, bars_held = %s, updated_at = %s, exit_run_id = %s where id = %s", (at, x[0], x[1], fee, net, x[0], held, t, self.run["id"], pos["id"]))
        self.book_cash(pos["account_id"], sell["id"], at, [("sell", qty * x[0]), ("fee", -fee)], f"sell:{pos['id']}")
        self.move({"id": pos["opportunity_id"]}, "closed", "exit." + x[1], t, "review", {"net": round(net, 2), "currency": self.ex.currency})
        if self.quiet:
            return
        alert(self.c, self.o, "info", "position_closed", f"closed:{pos['id']}", self.run["mode"], {"symbol": self.instruments[iid]["symbol"], "net": round(net, 2), "currency": self.ex.currency}, f"opportunities/{pos['opportunity_id']}")

    def book_cash(self, acc, order, at, items, key):
        for kind, amount in items:
            insert(self.c, "ledger", **self.o, account_id=acc, kind=kind, amount=round(amount, 6), order_id=order, at=at, idempotency_key=f"{key}:{kind}")

    # ---------------------------------------------------------- review
    def review(self, t):
        run_id = self.run["id"]
        for o in rows(self.c, "select * from opportunities where run_id = %s and state = 'investigating'", run_id):
            self.move(o, "expired", "session_over", t, "none")
        for o in rows(self.c, "select o.id, o.opportunity_id from orders o join opportunities q on q.id = o.opportunity_id where q.run_id = %s and o.status = 'pending'", run_id):
            self.c.execute("update orders set status = 'cancelled', filled_at = %s where id = %s", (t, o["id"]))
            self.move({"id": o["opportunity_id"]}, "expired", "session_over", t, "none")
        opps = rows(self.c, "select q.*, i.symbol from opportunities q join instruments i on i.id = q.instrument_id where q.run_id = %s order by q.signal_at", run_id)
        pos = rows(self.c, "select p.*, i.symbol from positions p join opportunities q on q.id = p.opportunity_id join instruments i on i.id = p.instrument_id where q.run_id = %s", run_id)
        by = {}
        for q in opps:
            by[q["state"]] = by.get(q["state"], 0) + 1
        passed = [h for q in opps if q["state"] in ("rejected", "abstained") and (h := self.hindsight(q))]
        act, _ = self.versions()
        day = self.ex.next_session(self.run["session_date"])
        report = {
            "states": by, "currency": self.ex.currency, "net": round(sum(float(p["net"] or 0) for p in pos), 2), "fees": round(sum(float(p["fees"]) for p in pos), 2), "closed": len([p for p in pos if p["closed_at"]]),
            "incidents": one(self.c, "select count(*) n from incidents where run_id = %s", run_id)["n"], "steps": self.cp.get("steps", 0), "missed_steps": self.cp.get("missed_steps", 0), "not_taken": passed,
            "watched": len(self.instruments), "strategy_version_id": str(act["id"]) if act else None,
            "next_session": {"date": day.isoformat(), "items": [x | {"instrument_id": str(x["instrument_id"])} for x in (self.screen(t) if self.route else [])]},
        }
        from .db import J
        if self.run["comparison_id"]:
            from . import agents
            report |= agents.end_conditions(self)
        self.c.execute("update session_runs set report = %s where id = %s", (J(report), run_id))
        if self.run["account_id"]:   # what an agent did on its own account changes no strategy and suspends nothing for the others
            if not self.quiet:
                alert(self.c, self.o, "info", "session_report", f"report:{run_id}", self.run["mode"], {"exchange": self.ex.id, "net": report["net"], "currency": self.ex.currency}, f"sessions/{run_id}")
            return
        blocked = [h for h in passed if h["condition"] and h["r"] is not None]
        if blocked and act:
            k = blocked[0]["condition"]
            same = [h for h in blocked if h["condition"] == k]
            insert(self.c, "observations", "on conflict (owner_id, space, dedupe_key) do nothing", **self.o, code="condition_blocked", params={"condition": k, "exchange": self.ex.id, "session": self.run["session_date"].isoformat(), "version_id": str(act["id"])},
                   supports=[h for h in same if h["r"] > 0], opposes=[h for h in same if h["r"] <= 0], author_kind="agent", dedupe_key=f"session:{run_id}")
        self.watch_degradation(act, t)
        alert(self.c, self.o, "info", "session_report", f"report:{run_id}", self.run["mode"], {"exchange": self.ex.id, "net": report["net"], "currency": self.ex.currency}, f"sessions/{run_id}")

    def hindsight(self, q):
        """What the untaken signal did later. Computed after the close and stored apart from the decision."""
        iid = q["instrument_id"]
        end = int(self.run["closes_at"].timestamp())
        bars = self.series(iid, self.run["clock"], log=False, e=end)
        dec = one(self.c, "select cutoff, coalesce(decided_at, cutoff) at from decisions where opportunity_id = %s order by created_at desc limit 1", q["id"])
        i = next((k for k, b in enumerate(bars) if dec and b.end == int(dec["cutoff"].timestamp())), None)
        j = next((k for k, b in enumerate(bars) if dec and b.t >= dec["at"].timestamp()), None)   # the first open after the decision
        row = {"opportunity_id": str(q["id"]), "symbol": q["symbol"], "state": q["state"], "condition": (q["params"] or {}).get("condition") if q["state"] == "rejected" else None, "r": None}
        if i is None or j is None or bars[i].missing or bars[j].missing:
            return row
        acc = self.account()
        costs = Costs(**acc["costs"]) if acc else Costs(0, 0, 0)
        v = one(self.c, "select spec from strategy_versions where id = %s", q["strategy_version_id"])["spec"]
        s = v["components"][0]["spec"] if "combine" in v else v
        entry, stop = costs.buy(bars[j].o), bars[i].l - s["stop"].get("ticks", 1) * float(self.instruments[iid]["tick"])
        if entry <= stop:
            return row
        for held, b in enumerate(bars[j:], 1):
            if not b.missing and (x := exit_on(b, stop, entry + s["target_r"] * (entry - stop), held, s["max_bars"], b.end == bars[-1].end, costs)):
                return row | {"r": round((x[0] - entry - (x[0] + entry) * costs.fee_bps / 1e4) / (entry - stop), 3)}
        return row

    def watch_degradation(self, act, t):
        pol, acc = self.policy(), self.account()
        if not act or not acc or policy_error(pol) or act["stage"] == "suspended":
            return
        b = self.book(acc)
        dd = (1 - b.equity / b.peak) * 100 if b.peak else 0
        if dd >= pol["max_drawdown_pct"]:
            insert(self.c, "strategy_stages", **self.o, version_id=act["id"], stage="suspended", reason="paper_drawdown", params={"value": round(dd, 2), "limit": pol["max_drawdown_pct"]}, actor="risk_engine")
            alert(self.c, self.o, "critical", "strategy_suspended", f"suspended:{act['id']}:{self.run['id']}", self.run["mode"], {"value": round(dd, 2), "limit": pol["max_drawdown_pct"]}, f"strategies/{act['id']}")


def _j(x):
    import json
    return json.dumps(x or {})


def run_schedules(c, now: datetime) -> int:
    """Open the next session of every unpaused market. Runs on the server, independent of any browser."""
    n = 0
    for s in rows(c, "select id from schedules where not paused and (next_run_at is null or next_run_at <= %s)", now):
        with c.transaction():
            s = one(c, "select * from schedules where id = %s and not paused for update skip locked", s["id"])
            if not s:
                continue
            ex = exchange(c, s["exchange_id"])
            today = ex.local_date(now)
            window, run = ex.session(today), None
            lead = timedelta(minutes=30)
            if window and window[0] - lead <= now < window[1]:
                if s["grant_ref"]:
                    from . import agents
                    run = agents.scheduled(c, s, ex.id, today, now)
                else:
                    run = start(c, own(s), ex.id, today, "monitor", now=now)
                if run:
                    n += 1
                    if now > window[0] + timedelta(minutes=16):
                        alert(c, own(s), "warning", "session_started_late", f"late-start:{run['id']}", "monitor", {"exchange": ex.id}, f"sessions/{run['id']}")
                nxt = ex.next_session(today)
            elif window and now < window[0]:
                nxt = today
            else:
                nxt = ex.next_session(today)
                if s["next_run_at"] and window and s["next_run_at"] <= window[1] and now >= window[1]:
                    alert(c, own(s), "critical", "session_missed", f"missed:{ex.id}:{today}", "monitor", {"exchange": ex.id, "date": today.isoformat()}, "agent")
            c.execute("update schedules set next_phase = 'preopen', next_run_at = %s, last_run_at = %s, updated_at = %s, paused = once and %s where id = %s", (ex.session(nxt)[0] - lead, now, now, bool(run), s["id"]))
    return n


__all__ = ["start", "advance", "advance_all", "run_schedules", "Session", "TF_SECONDS", "UTC"]
