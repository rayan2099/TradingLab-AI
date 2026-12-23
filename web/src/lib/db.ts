import 'server-only';
import { Pool, types, type PoolClient } from 'pg';

types.setTypeParser(1700, Number); // numeric
types.setTypeParser(20, Number); // bigint (counts)
types.setTypeParser(1082, (v) => v); // date stays YYYY-MM-DD

const g = globalThis as unknown as { tlPool?: Pool };
function pool() {
  if (!process.env.WEB_DATABASE_URL) throw new ApiError(503, 'db.not_configured');
  g.tlPool ??= new Pool({ connectionString: process.env.WEB_DATABASE_URL, max: 8, connectionTimeoutMillis: 5000 });
  if (!g.tlPool.listenerCount('error')) g.tlPool.on('error', () => {}); // an idle connection dropping is handled by the next query
  return g.tlPool;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public params: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export type Q = <T = Record<string, unknown>>(sql: string, args?: unknown[]) => Promise<T[]>;

/** Runs fn in one transaction whose row level security identity is this user. */
export async function asUser<T>(userId: string, fn: (q: Q, c: PoolClient) => Promise<T>): Promise<T> {
  let c: PoolClient;
  try {
    c = await pool().connect();
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(503, 'db.unavailable');
  }
  try {
    await c.query('begin');
    await c.query("select set_config('tl.user_id', $1, true), set_config('search_path', 'tl', true), set_config('timezone', 'UTC', true)", [userId]);
    const out = await fn(async (sql, args) => (await c.query(sql, args as unknown[])).rows, c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const rawQuery = async (sql: string, args: unknown[] = []) => (await pool().query(sql, args)).rows;

const PG: Record<string, [number, string]> = {
  TL001: [409, 'db.append_only'],
  TL002: [422, 'source.quote_not_found'],
  TL003: [409, 'strategy.not_eligible'],
  TL004: [409, 'risk.kill_switch'],
  TL005: [409, 'risk.no_policy'],
  TL006: [422, 'connect.role_not_allowed'],
  TL007: [409, 'connect.disconnected'],
  TL008: [409, 'agent.not_eligible'],
  TL009: [409, 'agent.no_grant'],
  TL010: [409, 'knowledge.not_approved'],
  TL011: [409, 'strategy.foundation'],
  '23505': [409, 'db.duplicate'],
  '23503': [404, 'task.record_not_found'],
  '23514': [422, 'form.invalid'],
  '42501': [403, 'auth.forbidden'],
  '22P02': [404, 'task.record_not_found'],
};
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const code = (e as { code?: string })?.code ?? '';
  if (PG[code]) return new ApiError(...PG[code]);
  console.error('request failed', (e as Error)?.name, code); // never the message: it can contain user content
  return new ApiError(500, 'server.error');
}
