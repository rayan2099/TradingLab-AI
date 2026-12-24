import 'server-only';
import { z } from 'zod';
import { act, day, id, market, one, requestId, task, type Action } from './action-kit';
import { ApiError, type Q } from './db';
import type { Space } from './http';
import { LIMITS, ranged, stable } from './spec';

const LIVE = "account_id is null and status in ('running', 'paused')";

/** Everything the owner decides before the agent trades, for every market with a data feed, and the log of what was set and done. */
export async function tradeToday(q: Q, space: Space, marketId?: string, planId?: string) {
  const markets = await q(
    `select e.id, e.name_ar, e.name_en, e.currency, e.tz, e.calendar_status, a.id account_id, coalesce(m.cash, 0)::float8 cash, coalesce(m.held, 0)::float8 held, coalesce(m.open, 0)::int open,
       k.limits, k.version limits_version, v.version_id active_id, s.id is not null and not s.paused scheduled, coalesce(s.once, false) once, s.next_run_at, s.grant_ref is not null other_agent,
       (select json_build_object('id', r.id, 'mode', r.mode, 'status', r.status, 'phase', r.phase, 'date', r.session_date) from session_runs r where r.space = $1 and r.exchange_id = e.id and r.account_id is null and r.status in ('running', 'paused') order by r.created_at desc limit 1) live,
       (select r.report->'next_session'->>'date' from session_runs r where r.space = $1 and r.exchange_id = e.id and r.account_id is null and r.status = 'done' order by r.session_date desc, r.created_at desc limit 1) next_date
     from exchanges e left join accounts a on a.exchange_id = e.id and a.space = $1 and a.purpose = 'main'
       left join lateral (select (select sum(amount) from ledger l where l.account_id = a.id) cash, (select sum(p.qty * p.last_price) from positions p where p.account_id = a.id and p.closed_at is null) held,
         (select count(*) from positions p where p.account_id = a.id and p.closed_at is null) open) m on true
       left join lateral (select limits, version from risk_policies x where x.space = $1 and x.exchange_id = e.id order by version desc limit 1) k on true
       left join active_now v on v.space = $1 and v.exchange_id = e.id left join schedules s on s.space = $1 and s.exchange_id = e.id
     where e.synthetic = ($1 = 'sandbox') and exists (select 1 from routes r where r.space = $1 and r.exchange_id = e.id) order by e.id`,
    [space],
  );
  const strategies = await q(
    "select id, name_ar strategy_ar, name_en strategy_en, version strategy_version, stage, scope->'exchanges' markets from strategy_current where space = $1 and stage in ('paper', 'approved') order by name_en, version desc",
    [space],
  );
  // a practice plan owns the session its task opened; a live plan owns the sessions opened until the next plan, or only the first
  const plans = await q(
    `select p.*, p.session_date::text session_date, e.tz, v.name_ar strategy_ar, v.name_en strategy_en, v.version strategy_version, t.status task_status, coalesce(t.error_code, t.block_code) problem,
       coalesce(r.runs, '[]') runs, p.ended_at is null and p.mode = 'monitor' and s.id is not null and not s.paused armed, s.next_run_at
     from trade_plans p join exchanges e on e.id = p.exchange_id join strategy_current v on v.id = p.strategy_version_id left join tasks t on t.id = p.task_id left join schedules s on s.space = p.space and s.exchange_id = p.exchange_id
       left join lateral (select json_agg(json_build_object('id', x.id, 'date', x.session_date, 'status', x.status, 'phase', x.phase, 'net', (x.report->>'net')::float8, 'trades', (x.report->>'closed')::int, 'opened', x.created_at) order by x.created_at) runs
         from (select * from session_runs x where x.space = p.space and x.exchange_id = p.exchange_id and x.account_id is null
           and (p.mode = 'replay' and x.idempotency_key = 'replay:' || p.task_id or p.mode = 'monitor' and x.mode = 'monitor' and x.created_at >= p.created_at and x.created_at < coalesce(p.ended_at, 'infinity'))
           order by x.created_at limit case when p.once then 1 else 100 end) x) r on true
     where p.space = $1 and ($2::text is null or p.exchange_id = $2) order by p.created_at desc limit 30`,
    [space, marketId || null],
  );
  const [kill] = await q('select reason, created_at from kill_now where space = $1 and active and connection_id is null', [space]);
  const plan = (planId && plans.find((p) => p.id === planId)) || plans[0];
  return { markets, strategies, plans, kill: kill ?? null, plan_id: plan?.id ?? null, log: plan ? await log(q, space, plan as unknown as Plan) : [] };
}

type Plan = { id: string; exchange_id: string; created_at: Date; runs: { id: string }[] };
/** The agent's steps and the owner's commands in the order they happened. */
const log = (q: Q, space: Space, p: Plan) =>
  q(
    `select * from (
       select 'agent' who, v.id::text id, v.created_at, v.at, i.symbol, v.state, v.reason, v.params, o.id::text opportunity_id, null action, null detail
         from opportunity_events v join opportunities o on o.id = v.opportunity_id join instruments i on i.id = o.instrument_id where o.run_id = any($2::uuid[])
       union all
       select 'owner', a.id::text, a.created_at, a.created_at, null, null, null, null, null, a.action, a.detail
         from audit_log a where a.space = $1 and a.created_at >= $4 and a.created_at < coalesce((select min(n.created_at) from trade_plans n where n.space = $1 and n.exchange_id = $3 and n.id <> $5 and n.created_at > $4), 'infinity')
           and (a.action in ('trade.stop', 'schedule.set') and a.target = $3 or a.action = 'session.control' and a.target = any($2::text[]) or a.action = 'kill.set')
     ) x order by created_at desc, id limit 300`,
    [space, p.runs.map((r) => r.id), p.exchange_id, p.created_at, p.id],
  );

export const TRADE_ACTIONS: Record<string, Action> = {
  /** One decision: how much, within which limits, by which strategy, when. Everything is saved together or not at all. */
  'trade.start': act(
    z
      .object({
        exchange_id: market,
        capital: z.number().positive().max(1e9),
        limits: ranged(LIMITS),
        strategy_id: id,
        mode: z.enum(['replay', 'monitor']),
        date: day.optional(),
        once: z.boolean().default(true),
        costs: z.object({ fee_bps: z.number().min(0).max(500), min_fee: z.number().min(0).max(1000), slippage_bps: z.number().min(0).max(500) }).optional(),
        requestId,
      })
      .refine((x) => x.mode === 'monitor' || x.date, { path: ['date'] }),
    async (c, i) => {
      await c.q("select pg_advisory_xact_lock(hashtextextended('trade:' || $1 || $2 || $3, 0))", [c.user, c.space, i.exchange_id]);
      const [same] = await c.q<{ id: string }>('select id from trade_plans where space = $1 and request_id = $2', [c.space, i.requestId]);
      if (same) return { id: same.id, repeated: true };
      const e = await one<{ currency: string; synthetic: boolean }>(c.q, 'select currency, synthetic from exchanges where id = $1', [i.exchange_id]);
      if (e.synthetic !== (c.space === 'sandbox')) throw new ApiError(422, 'space.wrong_market');
      const stop = async (code: string, sql: string, args: unknown[], found = true) => {
        if ((await c.q(sql, args)).length > 0 === found) throw new ApiError(409, code);
      };
      const at = [c.space, i.exchange_id];
      await stop('risk.kill_switch', 'select 1 from kill_now where space = $1 and active and connection_id is null', [c.space]);
      await stop('session.no_route', "select 1 from routes where space = $1 and exchange_id = $2 and mode in ('any', $3)", [...at, i.mode], false);
      await stop('trade.busy', `select 1 from session_runs where space = $1 and exchange_id = $2 and ${LIVE}`, at);
      await stop(
        'trade.busy',
        "select 1 from tasks where space = $1 and kind = 'session.start' and input->>'exchange_id' = $2 and status in ('queued', 'running')",
        at,
      );
      if (i.mode === 'monitor') await stop('trade.other_agent', 'select 1 from schedules where space = $1 and exchange_id = $2 and grant_ref is not null', at);

      // capital: open the paper account, or bring its cash to the amount asked for
      let [a] = await c.q<{ id: string }>("select id from accounts where space = $1 and exchange_id = $2 and purpose = 'main'", at);
      let cash = 0;
      let held = 0;
      if (a) {
        const m = await one<{ cash: number; held: number; busy: boolean }>(
          c.q,
          `select coalesce((select sum(amount) from ledger where account_id = $1), 0)::float8 cash, coalesce((select sum(qty * last_price) from positions where account_id = $1 and closed_at is null), 0)::float8 held,
             exists (select 1 from positions where account_id = $1 and closed_at is null) or exists (select 1 from orders where account_id = $1 and status = 'pending') busy`,
          [a.id],
        );
        [cash, held] = [m.cash, m.held];
        if (m.busy && Math.abs(i.capital - cash - held) >= 0.005) throw new ApiError(409, 'trade.position_open');
      } else {
        if (!i.costs) throw new ApiError(422, 'form.invalid', { fields: ['fee_bps', 'min_fee', 'slippage_bps'] });
        a = await one<{ id: string }>(c.q, 'insert into accounts (space, exchange_id, name, currency, costs) values ($1, $2, $3, $4, $5) returning id', [
          ...at,
          `Paper ${i.exchange_id}`,
          e.currency,
          JSON.stringify(i.costs),
        ]);
      }
      const moved = Math.round((i.capital - cash - held) * 100) / 100;
      if (moved)
        await c.q("insert into ledger (space, account_id, kind, amount, at, note, idempotency_key) values ($1, $2, $3, $4, now(), 'trade_today', $5)", [
          c.space,
          a.id,
          moved > 0 ? 'deposit' : 'withdrawal',
          moved,
          i.requestId,
        ]);

      // limits: a new approved version only when something changed
      const [old] = await c.q<{ limits: unknown; version: number }>(
        'select limits, version from risk_policies where space = $1 and exchange_id = $2 order by version desc limit 1',
        at,
      );
      if (!old || stable(old.limits) !== stable(i.limits))
        await c.q(
          "insert into risk_policies (space, exchange_id, version, limits, approved_by) values ($1, $2, $3, $4, coalesce((select display_name from profiles where user_id = $5), 'owner'))",
          [...at, (old?.version ?? 0) + 1, JSON.stringify(i.limits), c.user],
        );

      // strategy: the database refuses a version that has not passed evaluation for this market
      const [active] = await c.q<{ version_id: string | null }>('select version_id from active_now where space = $1 and exchange_id = $2', at);
      if (active?.version_id !== i.strategy_id)
        await c.q("insert into activations (space, exchange_id, version_id, reason, actor) values ($1, $2, $3, 'trade_today', 'owner')", [
          ...at,
          i.strategy_id,
        ]);
      else
        await stop(
          'strategy.not_eligible',
          "select 1 from strategy_current where space = $1 and id = $2 and stage in ('paper', 'approved')",
          [c.space, i.strategy_id],
          false,
        );

      const run =
        i.mode === 'replay'
          ? await task(c, 'session.start', { exchange_id: i.exchange_id, date: i.date, speed: 1800 }, `trade:${i.exchange_id}:${i.requestId}`)
          : null;
      await c.q('update trade_plans set ended_at = now() where space = $1 and exchange_id = $2 and ended_at is null', at);
      if (!run)
        await c.q(
          'insert into schedules (space, exchange_id, paused) values ($1, $2, false) on conflict (owner_id, space, exchange_id) do update set paused = false, next_run_at = null, updated_at = now()',
          at,
        );
      if (!run) await c.q('update schedules set once = $3 where space = $1 and exchange_id = $2', [...at, i.once]);
      const p = await one<{ id: string }>(
        c.q,
        'insert into trade_plans (space, exchange_id, mode, session_date, once, capital, moved, currency, limits, strategy_version_id, task_id, request_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id',
        [
          ...at,
          i.mode,
          run ? i.date : null,
          run ? true : i.once,
          i.capital,
          moved,
          e.currency,
          JSON.stringify(i.limits),
          i.strategy_id,
          run?.task_id ?? null,
          i.requestId,
        ],
      );
      return { id: p.id };
    },
  ),
  /** No new session opens. A running one ends now if nothing is open; otherwise it goes on so that its positions stay protected. */
  'trade.stop': act(z.object({ exchange_id: market }), async (c, i) => {
    const at = [c.space, i.exchange_id];
    await c.q('update schedules set paused = true, once = false, updated_at = now() where space = $1 and exchange_id = $2', at);
    const runs = await c.q<{ id: string; open: boolean }>(
      `select r.id, exists (select 1 from positions p join opportunities o on o.id = p.opportunity_id where o.run_id = r.id and p.closed_at is null) open from session_runs r where r.space = $1 and r.exchange_id = $2 and r.account_id is null and r.status in ('running', 'paused')`,
      at,
    );
    for (const r of runs)
      if (!r.open) await c.q("update session_runs set status = 'cancelled', wall_at = now() where id = $1 and status in ('running', 'paused')", [r.id]);
    return { still_open: runs.some((r) => r.open) };
  }),
};
