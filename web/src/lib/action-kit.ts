import 'server-only';
import { z } from 'zod';
import { ApiError, type Q } from './db';
import type { Space } from './http';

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
