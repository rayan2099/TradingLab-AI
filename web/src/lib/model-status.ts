import 'server-only';
import type { Q } from './db';
import type { Space } from './http';

/** Says whether a provider name is set, never its key. The key itself is only given to the worker. */
export async function modelStatus(q: Q, space: Space) {
  const [b] = await q<{ limit_usd: number; created_at: Date }>('select limit_usd, created_at from budgets where space = $1 order by created_at desc limit 1', [
    space,
  ]);
  const [s] = await q<{ usd: number; reserved: number }>(
    "select coalesce(sum(usd) filter (where kind = 'actual'), 0) usd, coalesce(sum(case kind when 'reserve' then usd when 'release' then -usd else 0 end), 0) reserved from cost_entries where space = $1",
    [space],
  );
  const [c] = await q<{ n: number; last: Date }>('select count(*) n, max(created_at) last from model_calls where space = $1 and not simulated', [space]);
  return {
    provider: space === 'sandbox' ? 'simulator' : process.env.MODEL_PROVIDER || null,
    simulated: space === 'sandbox',
    limit_usd: b?.limit_usd ?? null,
    spent_usd: s.usd,
    reserved_usd: s.reserved,
    real_calls: c.n,
    last_call: c.last,
  };
}
