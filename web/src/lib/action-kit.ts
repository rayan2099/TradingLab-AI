import 'server-only';
import { z } from 'zod';
import { ApiError, type Q } from './db';
import type { Space } from './http';
import { stable } from './spec';

export type Ctx = { q: Q; space: Space; user: string };
export const id = z.uuid();
export const text = (max: number) => z.string().trim().min(1).max(max);
export const opt = (max: number) => z.string().trim().max(max).optional().default('');
export const market = z.string().regex(/^[A-Z]{4}$/);
export const day = z.iso.date();
/** Sent once per user gesture; repeating the same request never creates a second task. */
export const requestId = z.uuid();

export const one = async <T = Record<string, never>>(q: Q, sql: string, args: unknown[]): Promise<T> => {
  const [r] = await q<T>(sql, args);
  if (!r) throw new ApiError(404, 'task.record_not_found');
  return r;
};
export const owned = (c: Ctx, table: string, rid: string) => one<{ id: string }>(c.q, `select id from ${table} where id = $1 and space = $2`, [rid, c.space]);

export async function task(c: Ctx, kind: string, input: unknown, key: string, extra: { title?: string; exploration?: boolean } = {}) {
  const r = await c.q<{ id: string }>(
    'insert into tasks (space, kind, input, idempotency_key, title, exploration) values ($1, $2, $3, $4, $5, $6) on conflict (owner_id, space, idempotency_key) do nothing returning id',
    [c.space, kind, JSON.stringify(input), key, extra.title ?? null, extra.exploration ?? false],
  );
  if (r[0]) return { task_id: r[0].id };
  return { task_id: (await one<{ id: string }>(c.q, 'select id from tasks where space = $1 and idempotency_key = $2', [c.space, key])).id, repeated: true };
}
export const sandboxOnly = (c: Ctx) => {
  if (c.space !== 'sandbox') throw new ApiError(403, 'space.sandbox_only');
};

export type Action = { input: z.ZodType; audit?: boolean; run: (c: Ctx, i: never) => Promise<unknown> };
export const act = <S extends z.ZodType>(input: S, run: (c: Ctx, i: z.output<S>) => Promise<unknown>, audit = true): Action => ({
  input,
  run: run as Action['run'],
  audit,
});

/** Saves the owner's risk limits as a new approved version, only when something changed. */
export async function approveLimits(c: Ctx, exchange: string, limits: unknown) {
  const at = [c.space, exchange];
  const [old] = await c.q<{ limits: unknown; version: number }>(
    'select limits, version from risk_policies where space = $1 and exchange_id = $2 order by version desc limit 1',
    at,
  );
  if (old && stable(old.limits) === stable(limits)) return;
  await c.q(
    "insert into risk_policies (space, exchange_id, version, limits, approved_by) values ($1, $2, $3, $4, coalesce((select display_name from profiles where user_id = $5), 'owner'))",
    [...at, (old?.version ?? 0) + 1, JSON.stringify(limits), c.user],
  );
}

/** Adds a share to the owner's list; connected providers that cover its market start reading it too. */
export async function addInstrument(
  c: Ctx,
  i: { exchange_id: string; symbol: string; name_ar: string; name_en: string; tick?: number; lot?: number },
): Promise<{ id: string }> {
  const e = await one<{ currency: string; tick: number; lot: number; synthetic: boolean }>(
    c.q,
    'select currency, tick, lot, synthetic from exchanges where id = $1',
    [i.exchange_id],
  );
  if (e.synthetic !== (c.space === 'sandbox')) throw new ApiError(422, 'space.wrong_market');
  const r = await one<{ id: string }>(
    c.q,
    'insert into instruments (space, exchange_id, symbol, name_ar, name_en, currency, tick, lot) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
    [c.space, i.exchange_id, i.symbol.toUpperCase(), i.name_ar, i.name_en, e.currency, i.tick ?? e.tick, i.lot ?? e.lot],
  );
  // connected providers that cover this market start reading the new instrument too
  await c.q(
    `insert into instrument_aliases (space, instrument_id, connection_id, provider_symbol)
     select $1, $2, x.id, case when jsonb_array_length(x.capabilities->'markets') = 1 then $3 else $3 || '@' || $4 end from connections x
     where x.space = $1 and x.kind = 'market_data' and x.status <> 'disconnected' and x.capabilities->'markets' ? $4 on conflict do nothing`,
    [c.space, r.id, i.symbol.toUpperCase(), i.exchange_id],
  );
  return r;
}
