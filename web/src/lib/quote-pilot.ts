import 'server-only';
import { z } from 'zod';
import { act, day, id, one, type Action } from './action-kit';
import { ApiError, type Q } from './db';

const SYMBOLS = ['1120', '2010', '2222'];

export const QUOTE_ACTIONS: Record<string, Action> = {
  'quote-pilot.arm': act(z.object({ date: day }), async (c, i) => {
    if (c.space !== 'work') throw new ApiError(403, 'form.invalid');
    const [valid] = await c.q<{ ok: boolean }>(
      `select ($1::date between (now() at time zone 'Asia/Riyadh')::date and (now() at time zone 'Asia/Riyadh')::date + 7
        and extract(isodow from $1::date) in (7,1,2,3,4)
        and ($1::date > (now() at time zone 'Asia/Riyadh')::date or (now() at time zone 'Asia/Riyadh')::time < time '15:00')
        and not exists (select 1 from exchange_days where exchange_id='XSAU' and day=$1::date and kind='closed')) ok`,
      [i.date],
    );
    if (!valid?.ok) throw new ApiError(422, 'quote.date');
    const [source] = await c.q<{ id: string; provider_key: string; channel: string; status: string }>(
      `select c.id,c.provider_key,c.channel,c.status from routes r join connections c on c.id=r.primary_id
        where r.space='work' and r.exchange_id='XSAU' and r.mode in ('monitor','any') order by r.mode='monitor' desc limit 1`,
    );
    if (source?.provider_key !== 'sahmk' || source.channel !== 'api' || source.status !== 'connected') throw new ApiError(409, 'quote.feed');
    const [account] = await c.q<{ id: string; cash: number; costs: object }>(
      `select a.id,a.costs,coalesce(sum(l.amount),0) cash from accounts a left join ledger l on l.account_id=a.id
        where a.space='work' and a.exchange_id='XSAU' and a.purpose='main' group by a.id,a.costs`,
    );
    const [risk] = await c.q("select id from risk_policies where space='work' and exchange_id='XSAU' order by version desc limit 1");
    const [wallet] = await c.q<{ provider_key: string; status: string }>(
      `select c.provider_key,c.status from role_defaults r join connections c on c.id=r.connection_id
       where r.space='work' and r.role='paper' and (r.exchange_id='XSAU' or r.exchange_id is null) order by r.exchange_id is null limit 1`,
    );
    const symbols = await c.q<{ symbol: string }>("select symbol from instruments where space='work' and exchange_id='XSAU' and symbol=any($1::text[])", [
      SYMBOLS,
    ]);
    if (!account || account.cash <= 0 || !risk || wallet?.provider_key !== 'internal_paper' || wallet.status !== 'connected' || symbols.length !== 3)
      throw new ApiError(409, 'quote.setup');
    const [kill] = await c.q("select 1 from kill_now where space='work' and active and (connection_id is null or connection_id=$1)", [source.id]);
    if (kill) throw new ApiError(409, 'risk.kill_switch');
    return one(
      c.q,
      `insert into quote_pilots (space,session_date,connection_id,account_id,symbols,capital,costs)
       values ('work',$1,$2,$3,$4,$5,$6) returning id`,
      [i.date, source.id, account.id, SYMBOLS, account.cash, JSON.stringify(account.costs)],
    );
  }),
  'quote-pilot.stop': act(z.object({ id }), async (c, i) => {
    if (c.space !== 'work') throw new ApiError(403, 'form.invalid');
    return one(c.q, "update quote_pilots set status='stopped' where id=$1 and space='work' and status in ('armed','running') returning id", [i.id]);
  }),
};

export async function quotePilots(q: Q, space: string) {
  if (space !== 'work') return { pilots: [], observations: [] };
  const pilots = await q<{ id: string }>(
    'select id,session_date,status,capital,state,reason from quote_pilots where space=$1 order by session_date desc limit 14',
    [space],
  );
  const observations = await q(
    'select pilot_id,slot,symbol,market_at,received_at,price,volume,result from quote_observations where space=$1 and pilot_id=any($2::uuid[]) order by slot desc,symbol',
    [space, pilots.map((p) => p.id)],
  );
  return { pilots, observations };
}
