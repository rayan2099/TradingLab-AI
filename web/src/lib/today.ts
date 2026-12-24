import 'server-only';
import type { Q } from './db';
import type { Space } from './http';
import { dayPath, proof, type DayFacts, type Target } from './day-path';
import { performance, readiness } from './overview';

const zone = (tz?: string) => {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: tz || 'Asia/Riyadh' }).resolvedOptions().timeZone;
  } catch {
    return 'Asia/Riyadh';
  }
};
/** A finished session of the main account without a conclusion. */
const OPEN_REVIEW = "r.space = $1 and r.account_id is null and r.status = 'done' and not exists (select 1 from session_reviews v where v.run_id = r.id)";

/** A failed task cannot be cancelled, so it stops asking for attention after a day. */
const STUCK = "(status = 'blocked' or status = 'failed' and updated_at > now() - interval '1 day')";
/** Data gaps inside a session are looked at in its review, so they do not send the owner back to the first step. */
const LOUD = "read_at is null and severity <> 'info' and code not like 'incident%'";

/** The counts behind the five steps. Small enough to be read with every refresh of the frame. */
export async function path(q: Q, space: Space, tz?: string) {
  const [r] = await q<DayFacts & { review: string | null; today: string }>(
    `with d as (select (now() at time zone $2)::date today)
     select d.today::text today,
       (case when coalesce((select at > now() - interval '30 seconds' from worker_heartbeats order by at desc limit 1), false) then 0 else 1 end
         + (select count(*) from connections where space = $1 and kind = 'market_data' and status not in ('connected', 'not_tested', 'disconnected', 'suspended'))
         + (select count(*) from kill_now where space = $1 and active)
         + (select count(*) from tasks where space = $1 and ${STUCK})
         + (select count(*) from alerts where space = $1 and ${LOUD}))::int problems,
       ((case when exists (select 1 from routes where space = $1) then 0 else 1 end) + (case when exists (select 1 from active_now where space = $1) then 0 else 1 end)
         + (case when exists (select 1 from risk_policies where space = $1) then 0 else 1 end))::int setup,
       (select count(*) from session_runs where space = $1 and account_id is null and status in ('running', 'paused'))::int live,
       (select count(*) from schedules where space = $1 and not paused)::int scheduled,
       (select count(*) from session_runs r where ${OPEN_REVIEW})::int unreviewed,
       (select count(*) from session_reviews where space = $1 and followed <> 'skipped' and (created_at at time zone $2)::date = d.today)::int reviewed_today,
       (select count(*) from follow_ups where space = $1 and done_at is null and due <= d.today)::int due,
       (select r.id from session_runs r where ${OPEN_REVIEW} order by r.session_date, r.created_at limit 1) review
     from d`,
    [space, zone(tz)],
  );
  const { review, today, ...facts } = r;
  return { ...dayPath(facts), facts, review, today };
}

export async function today(q: Q, space: Space, tz?: string) {
  const p = await path(q, space, tz);
  const [setup] = await q(
    `select exists (select 1 from routes where space = $1) feed, exists (select 1 from active_now where space = $1) strategy, exists (select 1 from risk_policies where space = $1) limits`,
    [space],
  );
  const connections = await q(
    "select id, name, status, last_error from connections where space = $1 and kind = 'market_data' and status not in ('connected', 'not_tested', 'disconnected', 'suspended') order by name",
    [space],
  );
  const tasks = await q(`select id, kind, title, status, block_code, updated_at from tasks where space = $1 and ${STUCK} order by updated_at desc limit 5`, [
    space,
  ]);
  const alerts = await q(
    `select a.*, count(*) over ()::int total from alerts a where space = $1 and ${LOUD} order by severity = 'critical' desc, created_at desc limit 5`,
    [space],
  );
  // a market can run once it has a feed, a strategy in use and approved limits
  const markets = await q(
    `select e.id, e.name_ar, e.name_en, e.tz, e.synthetic, s.id is not null and not s.paused scheduled, s.next_run_at, l.id last_id, l.session_date::text last_date, l.report->'next_session'->>'date' next_date
     from routes r join exchanges e on e.id = r.exchange_id join active_now a on a.exchange_id = e.id and a.space = r.space left join schedules s on s.exchange_id = e.id and s.space = r.space
       left join lateral (select * from session_runs x where x.space = r.space and x.exchange_id = e.id and x.account_id is null and x.status = 'done' order by x.session_date desc, x.created_at desc limit 1) l on true
     where r.space = $1 and r.mode = 'any' and exists (select 1 from risk_policies k where k.space = r.space and k.exchange_id = e.id) order by e.id`,
    [space],
  );
  const live = await q(
    `select r.id, r.exchange_id, r.session_date::text session_date, r.mode, r.status, r.phase, r.clock, e.tz, e.name_ar, e.name_en,
       (select count(*) from positions p join opportunities o on o.id = p.opportunity_id where o.run_id = r.id and p.closed_at is null)::int open
     from session_runs r join exchanges e on e.id = r.exchange_id where r.space = $1 and r.account_id is null and r.status in ('running', 'paused') order by r.created_at`,
    [space],
  );
  const days = await q(
    `select r.id, r.exchange_id, r.session_date::text session_date, r.mode, e.currency, e.name_ar, e.name_en, (r.report->>'net')::float8 net, (r.report->>'closed')::int trades, v.followed, v.note
     from session_runs r join exchanges e on e.id = r.exchange_id left join session_reviews v on v.run_id = r.id
     where r.space = $1 and r.account_id is null and r.status = 'done' order by (v.id is null) desc, r.session_date desc, r.created_at desc limit 12`,
    [space],
  );
  const follow = await q(
    `select f.id, f.body, f.due::text due, f.run_id, f.done_at, f.outcome, greatest(0, $2::date - f.due) late, x.session_date::text session_date, x.exchange_id
     from follow_ups f left join session_runs x on x.id = f.run_id where f.space = $1 and (f.done_at is null or f.done_at > now() - interval '7 days') order by f.done_at desc nulls first, f.due, f.created_at limit 40`,
    [space, p.today],
  );
  const gates = await readiness(q, space);
  return {
    ...p,
    setup,
    connections,
    tasks,
    alerts,
    markets,
    live,
    days,
    follow,
    next_gate: gates.find((g) => !g.met && g.key !== 'separate_mandate') ?? null,
    goal: await goal(q, space, gates),
  };
}

/** How far the paper record is from the owner's own success criteria, market by market. Replays are practice and never count. */
export async function goal(q: Q, space: Space, gates?: Awaited<ReturnType<typeof readiness>>) {
  const { paper } = await performance(q, space);
  const criteria = await q<{ exchange_id: string; spec: Target }>(
    'select distinct on (exchange_id) exchange_id, spec from criteria where space = $1 order by exchange_id, version desc',
    [space],
  );
  const passed = await q<{ exchange_id: string }>(
    "select distinct s.exchange_id from experiment_results r join experiments e on e.id = r.experiment_id join snapshots s on s.id = e.snapshot_id where r.space = $1 and e.split = 'final' and r.outcome = 'passed'",
    [space],
  );
  const accounts = await q<{ exchange_id: string; currency: string }>(
    "select exchange_id, currency from accounts where space = $1 and purpose = 'main' order by exchange_id",
    [space],
  );
  const g = gates ?? (await readiness(q, space));
  type Paper = { exchange_id: string; mode: string; trades: number; net: number; capital: number; max_drawdown_pct: number | null };
  const rows = paper as unknown as Paper[];
  return {
    done: g.filter((x) => x.met).length,
    all: g.length,
    markets: accounts.map((a) => {
      const forward = rows.find((x) => x.exchange_id === a.exchange_id && x.mode === 'monitor') ?? null;
      const practice = rows.find((x) => x.exchange_id === a.exchange_id && x.mode === 'replay');
      return {
        ...a,
        practice: practice ? { trades: practice.trades, net: practice.net } : null,
        ...proof(
          criteria.find((c) => c.exchange_id === a.exchange_id)?.spec ?? null,
          passed.some((x) => x.exchange_id === a.exchange_id),
          forward,
        ),
      };
    }),
  };
}
