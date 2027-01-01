import 'server-only';
import type { DeskData } from '@/components/desk-state';
import type { Q } from './db';
import { testDesk, type Pilot, type Reading } from './desk-test';
import type { Space } from './http';

const WATCH = 16; // symbols on the desk, by the session's own order
const WARM = 40; // earlier bars, so that averages are formed when the session opens

/** One session of one market with everything recorded in it. The page works out the picture at any moment from these
 *  records and never shows one before its time. Read only: the desk cannot place or change anything. */
export async function desk(q: Q, space: Space, f: { market?: string; run?: string }): Promise<DeskData> {
  const markets = await q<DeskData['markets'][number]>(
    `select distinct e.id, e.name_ar, e.name_en from session_runs r join exchanges e on e.id = r.exchange_id where r.space = $1 and r.account_id is null order by e.id`,
    [space],
  );
  const runs = await q(
    `select r.id, r.exchange_id, r.session_date::text date, r.mode, r.status, r.phase, r.speed, extract(epoch from r.opens_at)::float8 opens, extract(epoch from r.closes_at)::float8 closes,
       extract(epoch from r.clock)::float8 clock, e.currency, e.tz, e.name_ar, e.name_en, e.synthetic, b.display_name runner, extract(epoch from r.created_at)::float8 made
     from session_runs r join exchanges e on e.id = r.exchange_id left join agent_run_attribution b on b.run_id = r.id
     where r.space = $1 and r.account_id is null and ($2::text is null or r.exchange_id = $2) and ($3::text is null or r.id::text = $3)
     order by r.status in ('running', 'paused') desc, r.created_at desc limit 1`,
    [space, f.market || null, f.run || null],
  );
  const run = runs[0];
  if (space === 'work' && !f.run && (!f.market || f.market === 'XSAU')) {
    const test = await testDay(q, run);
    if (test) return { ...test, markets };
  }
  if (!run) return { markets, run: null, days: [], base: 0, symbols: [], bars: {}, positions: [], orders: [], events: [], decisions: [] } as DeskData;
  const symbols = await q<{ id: string }>(
    `select i.id, i.symbol, i.name_ar, i.name_en, w.state, w.reason, w.params, w.priority, extract(epoch from w.updated_at)::float8 at from watch_items w join instruments i on i.id = w.instrument_id
     where w.run_id = $1 order by exists (select 1 from opportunities o where o.run_id = w.run_id and o.instrument_id = w.instrument_id) desc, w.priority limit ${WATCH}`,
    [run.id],
  );
  const found = await q<{ i: string; b: number[] }>(
    `select z.i, json_build_array(z.t, z.a, z.o, z.h, z.l, z.c, z.v) b from (
       select x.*, count(*) filter (where x.t < $3) over (partition by x.i order by x.t desc rows unbounded preceding) back from (
         select distinct on (c.instrument_id, c.open_ts) c.instrument_id i, extract(epoch from c.open_ts)::float8 t, extract(epoch from c.arrived_at)::float8 a, c.o, c.h, c.l, c.c, c.v
         from candles c left join routes r on r.exchange_id = $5 and r.owner_id = c.owner_id and r.space = c.space and r.mode = 'any'
         where c.instrument_id = any($1::uuid[]) and c.tf = '5m' and c.open_ts >= to_timestamp($3) - interval '6 days' and c.close_ts <= to_timestamp($2) and c.arrived_at <= to_timestamp($4) and c.c is not null
         order by c.instrument_id, c.open_ts, (c.connection_id = r.primary_id) desc) x) z
     where z.t >= $3 or z.back <= ${WARM} order by z.i, z.t`,
    [symbols.map((s) => s.id), Math.min(Number(run.closes), Number(run.clock)), run.opens, run.clock, run.exchange_id],
  );
  const bars: Record<string, number[][]> = {};
  for (const x of found) (bars[x.i] ??= []).push(x.b);
  const positions = await q(
    `select p.id, p.instrument_id i, i.symbol, p.opportunity_id opp, p.qty, p.entry, p.stop, p.target, p.last_price last, p.net, p.exit, p.exit_reason, extract(epoch from p.opened_at)::float8 opened, extract(epoch from p.closed_at)::float8 closed,
       coalesce((select sum(o.fee) from orders o where o.opportunity_id = p.opportunity_id and o.side = 'buy' and o.status = 'filled'), 0) fee
     from positions p join accounts a on a.id = p.account_id join instruments i on i.id = p.instrument_id join opportunities o on o.id = p.opportunity_id
     where p.space = $1 and a.purpose = 'main' and i.exchange_id = $3 and (o.run_id = $2 or p.exit_run_id = $2 or p.closed_at is null and p.opened_at < to_timestamp($4)) order by p.opened_at`,
    [space, run.id, run.exchange_id, run.opens],
  );
  const orders = await q(
    `select o.id, o.instrument_id i, i.symbol, o.opportunity_id opp, o.side, o.qty, o.status, o.reason, o.price, o.fee, extract(epoch from o.requested_at)::float8 requested, extract(epoch from o.filled_at)::float8 done
     from orders o join accounts a on a.id = o.account_id join instruments i on i.id = o.instrument_id where a.purpose = 'main' and (o.opportunity_id in (select id from opportunities where run_id = $1) or o.opportunity_id in (select opportunity_id from positions where exit_run_id = $1))
     order by o.requested_at, o.created_at`,
    [run.id],
  );
  const events = await q(
    `select i.symbol, o.id opp, v.state, v.reason, v.params, extract(epoch from v.at)::float8 at from opportunity_events v join opportunities o on o.id = v.opportunity_id join instruments i on i.id = o.instrument_id
     where o.run_id = $1 order by v.at, v.created_at`,
    [run.id],
  );
  const decisions = await q(
    `select d.instrument_id i, i.symbol, d.opportunity_id opp, d.verdict, d.reason, d.params, d.evidence, extract(epoch from coalesce(d.decided_at, d.cutoff))::float8 at from decisions d join instruments i on i.id = d.instrument_id
     where d.run_id = $1 and d.track = 'active' order by d.cutoff, d.created_at`,
    [run.id],
  );
  // what the account was worth when this session opened
  const [b] = await q<{ base: number }>(
    `select coalesce((select sum(l.amount) from ledger l where l.account_id = a.id and l.kind in ('deposit', 'withdrawal')), 0)
       + coalesce((select sum(p.net) from positions p where p.account_id = a.id and p.closed_at < to_timestamp($3) and p.exit_run_id is distinct from $4), 0) base
     from accounts a where a.space = $1 and a.exchange_id = $2 and a.purpose = 'main'`,
    [space, run.exchange_id, run.opens, run.id],
  );
  // one line for each earlier day: a trade belongs to the day it was closed, in the market's own time
  const days = await q<DeskData['days'][number]>(
    `with a as (select id from accounts where space = $1 and exchange_id = $2 and purpose = 'main'),
       done as (select (p.closed_at at time zone $3)::date as day, p.net, i.symbol from positions p join a on a.id = p.account_id join instruments i on i.id = p.instrument_id where p.closed_at is not null),
       dates as (select day from done union select session_date from session_runs where space = $1 and exchange_id = $2 and account_id is null),
       d as (select dates.day, count(done.net)::int trades, coalesce(array_agg(distinct done.symbol) filter (where done.symbol is not null), '{}') symbols, count(*) filter (where done.net > 0)::int wins,
           coalesce(sum(done.net) filter (where done.net > 0), 0) profit, coalesce(sum(done.net) filter (where done.net <= 0), 0) loss, coalesce(sum(done.net), 0) net
         from dates left join done on done.day = dates.day group by dates.day),
       flow as (select coalesce(sum(l.amount), 0) paid from ledger l join a on a.id = l.account_id where l.kind in ('deposit', 'withdrawal'))
     select * from (select d.day, d.trades, d.symbols, d.wins, d.profit, d.loss, d.net, flow.paid + sum(d.net) over (order by d.day) balance from d, flow) x where x.day < $4::date order by x.day desc limit 60`,
    [space, run.exchange_id, run.tz, run.date],
  );
  return { markets, run, days, base: Number(b?.base ?? 0), symbols, bars, positions, orders, events, decisions } as DeskData;
}

/** The latest day of the delayed price test, when it is newer than the last session or running now. */
async function testDay(q: Q, run?: Record<string, unknown>) {
  const found = await q<Pilot & { now: number; market: Record<string, unknown> }>(
    `select p.id, p.session_date::text date, p.status, p.capital::float8 capital, p.state, extract(epoch from now())::float8 now,
       extract(epoch from (p.session_date + e.open_time) at time zone e.tz)::float8 opens,
       extract(epoch from (p.session_date + coalesce(x.close_time, e.close_time)) at time zone e.tz)::float8 closes,
       json_build_object('exchange_id', e.id, 'currency', e.currency, 'tz', e.tz, 'name_ar', e.name_ar, 'name_en', e.name_en) market
     from quote_pilots p join exchanges e on e.id = 'XSAU' left join exchange_days x on x.exchange_id = e.id and x.day = p.session_date
     where p.space = 'work' and p.session_date <= (now() at time zone e.tz)::date order by p.session_date desc limit 30`,
  );
  const [p, ...earlier] = found;
  if (!p) return null;
  const on = p.status === 'armed' || p.status === 'running';
  const active = run && ['running', 'paused'].includes(String(run.status));
  if (!on && run && (active || Number(run.made) > p.closes)) return null;
  const names = (p.state.names ?? {}) as Record<string, [string, string]>;
  // the shares the test acted on first, then the most traded of the last reading that has prices
  const readings = await q<Reading & { chosen: boolean }>(
    `with o as (select * from quote_observations where pilot_id = $1),
       acted as (select distinct e->>'symbol' symbol from quote_pilots p, jsonb_array_elements(p.state->'events') e where p.id = $1 and e->>'kind' <> 'scan'),
       top as (select symbol from o where result = 'ok' and slot = (select max(slot) from o where result = 'ok') order by price * volume desc nulls last limit ${WATCH})
     select slot::text, symbol, received_at::text, market_at::text, price::float8 price, volume::float8 volume, result,
       symbol in (select symbol from acted) or symbol in (select symbol from top) chosen from o order by slot, symbol`,
    [p.id],
  );
  const symbols = [...new Set(readings.filter((r) => r.chosen).map((r) => r.symbol))];
  const known = await q<{ symbol: string; name_ar: string; name_en: string }>(
    "select symbol, name_ar, name_en from instruments where space = 'work' and exchange_id = 'XSAU' and symbol = any($1::text[])",
    [symbols],
  );
  const traded = (s: string) => Math.max(0, ...readings.filter((r) => r.symbol === s && r.price != null).map((r) => r.price! * (r.volume ?? 0)));
  const shares = symbols
    .map((symbol) => {
      const own = known.find((k) => k.symbol === symbol);
      return { id: symbol, symbol, name_ar: own?.name_ar ?? names[symbol]?.[0] ?? '', name_en: own?.name_en ?? names[symbol]?.[1] ?? '' };
    })
    .sort((a, b) => traded(b.symbol) - traded(a.symbol));
  return testDesk(p, readings, shares, earlier, p.now);
}
