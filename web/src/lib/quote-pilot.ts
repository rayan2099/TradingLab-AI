import 'server-only';
import { z } from 'zod';
import { act, addInstrument, approveLimits, day, id, one, type Action } from './action-kit';
import { ApiError, type Q } from './db';
import { LIMITS, ranged } from './spec';

const MARKET = 'XSAU';
/** The three shares the test follows, with the names used when the owner has not added them yet. */
const SHARES: [string, string, string][] = [
  ['1120', 'مصرف الراجحي', 'Al Rajhi Bank'],
  ['2010', 'سابك', 'SABIC'],
  ['2222', 'أرامكو السعودية', 'Saudi Aramco'],
];
const SYMBOLS = SHARES.map(([s]) => s);
/** Free prices are 15 minutes old and are read within two minutes of each slot, so a stricter limit would refuse every one of them. */
const MIN_AGE = 18;

/** Trading days of the coming week on which a test can still start, in Riyadh time. */
const openDays = async (q: Q) =>
  (
    await q<{ day: string }>(
      `select d::date::text as day from (select now() at time zone 'Asia/Riyadh' t) n, generate_series(n.t::date, n.t::date + 7, interval '1 day') d
        where extract(isodow from d) in (7,1,2,3,4) and (d::date > n.t::date or n.t::time < time '15:00')
          and not exists (select 1 from exchange_days x where x.exchange_id = '${MARKET}' and x.day = d::date and x.kind = 'closed') order by 1`,
    )
  ).map((x) => x.day);

const source = async (q: Q) => {
  const [r] = await q<{ id: string; ok: boolean }>(
    `select c.id, c.provider_key = 'sahmk' and c.channel = 'api' and c.status = 'connected' ok from routes r join connections c on c.id = r.primary_id
      where r.space = 'work' and r.exchange_id = '${MARKET}' and r.mode in ('monitor', 'any') order by r.mode = 'monitor' desc limit 1`,
  );
  return r?.ok ? r.id : null;
};
const wallet = async (q: Q) => {
  const [r] = await q<{ ok: boolean }>(
    `select c.provider_key = 'internal_paper' and c.status = 'connected' ok from role_defaults r join connections c on c.id = r.connection_id
      where r.space = 'work' and r.role = 'paper' and (r.exchange_id = '${MARKET}' or r.exchange_id is null) order by r.exchange_id is null limit 1`,
  );
  return !!r?.ok;
};

export const QUOTE_ACTIONS: Record<string, Action> = {
  /** Without amounts it uses the paper balance and the approved limits as they are. The main ledger is never moved: the test has its own virtual cash. */
  'quote-pilot.arm': act(
    z.object({
      date: day,
      capital: z.number().positive().max(1e9).optional(),
      limits: ranged(LIMITS).optional(),
      costs: z.object({ fee_bps: z.number().min(0).max(500), min_fee: z.number().min(0).max(1000), slippage_bps: z.number().min(0).max(500) }).optional(),
    }),
    async (c, i) => {
      if (c.space !== 'work') throw new ApiError(403, 'form.invalid');
      await c.q("select pg_advisory_xact_lock(hashtextextended('quotes:' || $1, 0))", [c.user]);
      if (!(await openDays(c.q)).includes(i.date)) throw new ApiError(422, 'quote.date');
      if ((await c.q('select 1 from quote_pilots where space = $1 and session_date = $2', [c.space, i.date])).length) throw new ApiError(409, 'quote.day_used');
      const feed = await source(c.q);
      if (!feed) throw new ApiError(409, 'quote.feed');
      if (!(await wallet(c.q))) throw new ApiError(409, 'quote.wallet');
      const [kill] = await c.q("select 1 from kill_now where space = 'work' and active and (connection_id is null or connection_id = $1)", [feed]);
      if (kill) throw new ApiError(409, 'risk.kill_switch');

      if (i.limits) await approveLimits(c, MARKET, i.limits);
      const [risk] = await c.q<{ age: number }>(
        "select (limits->>'max_data_age_min')::float8 age from risk_policies where space = 'work' and exchange_id = $1 order by version desc limit 1",
        [MARKET],
      );
      if (!risk) throw new ApiError(409, 'quote.setup');
      if (risk.age < MIN_AGE) throw new ApiError(409, 'quote.age');

      let [account] = await c.q<{ id: string; cash: number; costs: object }>(
        `select a.id, a.costs, coalesce(sum(l.amount), 0)::float8 cash from accounts a left join ledger l on l.account_id = a.id
          where a.space = 'work' and a.exchange_id = $1 and a.purpose = 'main' group by a.id, a.costs`,
        [MARKET],
      );
      if (!account && i.costs)
        account = await one(
          c.q,
          "insert into accounts (space, exchange_id, name, currency, costs) values ('work', $1, $2, 'SAR', $3) returning id, costs, 0::float8 cash",
          [MARKET, `Paper ${MARKET}`, JSON.stringify(i.costs)],
        );
      const capital = i.capital ?? account?.cash;
      if (!account || !capital || capital <= 0) throw new ApiError(409, 'quote.setup');

      const have = await c.q<{ symbol: string }>("select symbol from instruments where space = 'work' and exchange_id = $1 and symbol = any($2::text[])", [
        MARKET,
        SYMBOLS,
      ]);
      for (const [symbol, name_ar, name_en] of SHARES)
        if (!have.some((x) => x.symbol === symbol)) await addInstrument(c, { exchange_id: MARKET, symbol, name_ar, name_en });

      return one(
        c.q,
        "insert into quote_pilots (space, session_date, connection_id, account_id, symbols, capital, costs) values ('work', $1, $2, $3, $4, $5, $6) returning id",
        [i.date, feed, account.id, SYMBOLS, capital, JSON.stringify(account.costs)],
      );
    },
  ),
  'quote-pilot.stop': act(z.object({ id }), async (c, i) => {
    if (c.space !== 'work') throw new ApiError(403, 'form.invalid');
    return one(c.q, "update quote_pilots set status='stopped' where id=$1 and space='work' and status in ('armed','running') returning id", [i.id]);
  }),
};

/** The tests of the last sessions, what they observed, the days that can still be chosen, and what is missing before one can start. */
export async function quotePilots(q: Q, space: string) {
  if (space !== 'work') return { pilots: [], observations: [], days: [], ready: null };
  const pilots = await q<{ id: string; session_date: string }>(
    `select id, created_at, session_date::text session_date, status, capital::float8 capital, state, reason,
       session_date = (now() at time zone 'Asia/Riyadh')::date today from quote_pilots where space = $1 order by session_date desc limit 14`,
    [space],
  );
  const observations = await q(
    'select pilot_id,slot,symbol,market_at,received_at,price::float8 price,volume::float8 volume,result from quote_observations where space=$1 and pilot_id=any($2::uuid[]) order by slot desc,symbol',
    [space, pilots.map((p) => p.id)],
  );
  const used = pilots.map((p) => p.session_date);
  return {
    pilots,
    observations,
    days: (await openDays(q)).filter((d) => !used.includes(d)),
    ready: { feed: !!(await source(q)), wallet: await wallet(q) },
  };
}
