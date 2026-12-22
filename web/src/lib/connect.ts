import 'server-only';
import { z } from 'zod';
import { act, id, market, one, requestId, task, text, type Action, type Ctx } from './action-kit';
import { ApiError, type Q } from './db';
import type { Space } from './http';
import { keyId, seal, vaultProblem, type Sealable } from './vault';

/* The website describes a connection and seals its key. The worker is the only part that contacts a provider. */

type Conn = Sealable & {
  name: string;
  kind: string;
  channel: string;
  auth_kind: string;
  status: string;
  capabilities: { markets?: string[]; timeframes?: string[]; delayed?: boolean };
  config: Record<string, unknown>;
  api_map: Record<string, unknown>;
  models: string[];
  model: Record<string, unknown> | null;
  tools: { name: string; read_only: boolean }[];
};
type Provider = { key: string; kind: string; hosts: string[]; channels: Record<string, { fields?: string[]; url?: string }>; restricted: boolean };

const NAMES: Record<string, string> = {
  openai: 'OpenAI',
  sahmk: 'SAHMK',
  tasilab: 'Tasilab',
  tradingview: 'TradingView',
  alpaca_paper: 'Alpaca Paper',
  internal_paper: 'TradingLab',
};
const secret = z
  .string()
  .trim()
  .min(4)
  .max(4000)
  .regex(/^[\x21-\x7e]+$/);
const creds = z.strictObject({ api_key: secret.optional(), key_id: secret.optional(), secret: secret.optional() });
const HIDDEN = /(key|token|secret|password|auth|sig)[a-z_]*=/i;
const field = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_.\-]{1,60}$/);
const apiMap = z.strictObject({
  path: z
    .string()
    .trim()
    .max(300)
    .regex(/^[A-Za-z0-9_\-./?&={}:,~%]+$/)
    .refine((x) => !HIDDEN.test(x) && x.includes('{symbol}')),
  rows: z.string().trim().max(80).optional(),
  t: field,
  o: field,
  h: field,
  l: field,
  c: field,
  v: field.optional(),
});
const symbol = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9.\-/]{1,20}$/);

const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
async function address(c: Ctx, raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ApiError(422, 'connect.address');
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.search || !u.hostname.includes('.')) throw new ApiError(422, 'connect.address');
  // a documented provider is always used through its template, which carries its own limits
  const known = await c.q<{ hosts: string[] }>('select hosts from providers');
  if (known.some((p) => p.hosts.some((h) => under(u.hostname, h)))) throw new ApiError(422, 'connect.use_template');
  if (c.space === 'sandbox' && !under(u.hostname, 'demo.test')) throw new ApiError(422, 'connect.demo_only');
  return u.toString().replace(/\/$/, '');
}
async function needVault(c: Ctx) {
  const why = await vaultProblem(c.q);
  if (why) throw new ApiError(503, why);
}
const conn = (c: Ctx, cid: string) => one<Conn>(c.q, 'select * from connections where id = $1 and space = $2 for update', [cid, c.space]);
async function store(c: Ctx, x: Sealable, purpose: 'candidate' | 'code', value: Record<string, unknown>) {
  // the website may erase and write a sealed value, never read one
  await c.q('delete from connection_secrets where connection_id = $1 and purpose = $2', [x.id, purpose]);
  await c.q('insert into connection_secrets (space, connection_id, purpose, sealed, key_id) values ($1, $2, $3, $4, $5)', [
    c.space,
    x.id,
    purpose,
    seal(x, purpose, value),
    keyId(),
  ]);
}
function fields(c: Ctx, provider: string, need: string[], given: z.output<typeof creds>) {
  const out: Record<string, string> = {};
  for (const k of need) {
    const v = given[k as keyof typeof given];
    if (!v) throw new ApiError(422, 'connect.missing_key');
    out[k] = v;
  }
  if (c.space === 'sandbox' && Object.values(out).some((v) => !v.startsWith('demo-'))) throw new ApiError(422, 'connect.demo_only');
  if (provider === 'alpaca_paper' && /^AK/i.test(out.key_id)) throw new ApiError(422, 'connect.live_key');
  return out;
}
const needs = (p: Provider, channel: string, auth: string) =>
  p.key === 'custom' ? (['key', 'bearer'].includes(auth) ? ['api_key'] : []) : (p.channels[channel]?.fields ?? []);
const check = (c: Ctx, cid: string, req: string) => task(c, 'connection.test', { connection_id: cid }, `test:${req}`);

export const CONNECT_ACTIONS: Record<string, Action> = {
  'connect.add': act(
    z.object({
      provider_key: z.enum(['openai', 'sahmk', 'tasilab', 'tradingview', 'alpaca_paper', 'internal_paper', 'custom']),
      channel: z.enum(['api', 'mcp', 'internal']).optional(),
      name: text(80).optional(),
      creds: creds.default({}),
      endpoint: z.string().trim().max(300).optional(),
      auth: z.enum(['none', 'key', 'bearer', 'oauth']).optional(),
      auth_header: z
        .string()
        .trim()
        .regex(/^(X-[A-Za-z0-9-]{1,40}|Api-Key|ApiKey)$/i)
        .optional(),
      api_map: apiMap.optional(),
      exchange_id: market.optional(),
      symbol: symbol.optional(),
      requestId,
    }),
    async (c, i) => {
      const [again] = await c.q<{ id: string; input: { connection_id: string } }>(
        'select id, input from tasks where space = $1 and idempotency_key = any($2)',
        [c.space, [`test:${i.requestId}`, `signin:${i.requestId}`]],
      );
      if (again) return { id: again.input.connection_id, task_id: again.id, repeated: true };
      const p = await one<Provider>(c.q, 'select * from providers where key = $1', [i.provider_key]);
      const channel = i.channel ?? Object.keys(p.channels)[0];
      if (!Object.hasOwn(p.channels, channel)) throw new ApiError(422, 'form.invalid');
      const custom = p.key === 'custom';
      const auth = custom ? (i.auth ?? 'none') : channel === 'mcp' ? 'oauth' : channel === 'internal' ? 'none' : p.key === 'openai' ? 'bearer' : 'key';
      if (channel !== 'mcp' && auth === 'oauth') throw new ApiError(422, 'form.invalid');
      const endpoint = custom ? await address(c, i.endpoint ?? '') : null;
      const config: Record<string, unknown> = {};
      if (custom && channel === 'api') {
        if (!i.api_map || !i.exchange_id || !i.symbol) throw new ApiError(422, 'connect.map_needed');
        const e = await one<{ synthetic: boolean }>(c.q, 'select synthetic from exchanges where id = $1', [i.exchange_id]);
        if (e.synthetic !== (c.space === 'sandbox')) throw new ApiError(422, 'space.wrong_market');
        Object.assign(config, { market: i.exchange_id, symbol: i.symbol });
      }
      if (channel === 'internal') {
        const [dup] = await c.q("select 1 from connections where space = $1 and provider_key = 'internal_paper' and status <> 'disconnected'", [c.space]);
        if (dup) throw new ApiError(409, 'db.duplicate');
      }
      const need = needs(p, channel, auth);
      const given = fields(c, p.key, need, i.creds);
      if (need.length || auth === 'oauth') await needVault(c);
      const kind = channel === 'mcp' ? 'research' : custom ? 'market_data' : p.kind;
      const x = await one<Conn>(
        c.q,
        `insert into connections (space, provider_key, name, kind, channel, endpoint, auth_kind, auth_header, api_map, config)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
        [
          c.space,
          p.key,
          i.name ?? (endpoint ? new URL(endpoint).hostname : NAMES[p.key]) + (channel === 'mcp' && !custom && Object.keys(p.channels).length > 1 ? ' MCP' : ''),
          kind,
          channel,
          endpoint,
          auth,
          auth === 'key' && custom ? (i.auth_header ?? 'X-API-Key') : null,
          JSON.stringify(i.api_map ?? {}),
          JSON.stringify(config),
        ],
      );
      if (need.length) await store(c, x, 'candidate', given);
      const t = auth === 'oauth' ? await task(c, 'connection.sign_in', { connection_id: x.id }, `signin:${i.requestId}`) : await check(c, x.id, i.requestId);
      return { id: x.id, ...t };
    },
  ),
  'connect.rotate': act(z.object({ id, creds, requestId }), async (c, i) => {
    const x = await conn(c, i.id);
    if (x.status === 'disconnected') throw new ApiError(409, 'connect.disconnected');
    const p = await one<Provider>(c.q, 'select * from providers where key = $1', [x.provider_key]);
    const need = needs(p, x.channel, x.auth_kind);
    if (!need.length) throw new ApiError(422, 'form.invalid');
    const given = fields(c, p.key, need, i.creds);
    await needVault(c);
    await store(c, x, 'candidate', given);
    return { id: x.id, ...(await check(c, x.id, i.requestId)) };
  }),
  'connect.signin': act(z.object({ id, requestId }), async (c, i) => {
    const x = await conn(c, i.id);
    if (x.auth_kind !== 'oauth') throw new ApiError(422, 'form.invalid');
    if (x.status === 'disconnected') throw new ApiError(409, 'connect.disconnected');
    await needVault(c);
    return { id: x.id, ...(await task(c, 'connection.sign_in', { connection_id: x.id }, `signin:${i.requestId}`)) };
  }),
  'connect.cancel': act(z.object({ id }), async (c, i) => {
    await conn(c, i.id);
    await endFlows(c, i.id, 'cancelled');
    return {};
  }),
  'connect.edit': act(
    z.object({ id, name: text(80).optional(), api_map: apiMap.optional(), exchange_id: market.optional(), symbol: symbol.optional(), requestId }),
    async (c, i) => {
      const x = await conn(c, i.id);
      if (i.name) await c.q('update connections set name = $2 where id = $1', [i.id, i.name]);
      if (!i.api_map) return { id: x.id };
      if (x.provider_key !== 'custom' || x.channel !== 'api') throw new ApiError(422, 'form.invalid');
      const e = await one<{ synthetic: boolean }>(c.q, 'select synthetic from exchanges where id = $1', [i.exchange_id ?? x.config.market]);
      if (e.synthetic !== (c.space === 'sandbox')) throw new ApiError(422, 'space.wrong_market');
      await c.q('update connections set api_map = $2, config = config || $3::jsonb where id = $1', [
        i.id,
        JSON.stringify(i.api_map),
        JSON.stringify({ market: i.exchange_id ?? x.config.market, symbol: i.symbol ?? x.config.symbol }),
      ]);
      return { id: x.id, ...(await check(c, x.id, i.requestId)) };
    },
  ),
  'connect.model': act(
    z.object({ id, name: text(200), usd_in: z.number().positive().max(1000), usd_out: z.number().positive().max(1000), requestId }),
    async (c, i) => {
      const x = await conn(c, i.id);
      if (x.kind !== 'model' || !x.models.includes(i.name)) throw new ApiError(422, 'connect.model_unknown');
      await c.q('update connections set model = $2 where id = $1', [i.id, JSON.stringify({ name: i.name, usd_in: i.usd_in, usd_out: i.usd_out })]);
      return { id: x.id, ...(await check(c, x.id, i.requestId)) };
    },
  ),
  'connect.tool': act(z.object({ id, tool: text(128), args: z.record(field, z.string().max(200)).default({}), requestId }), async (c, i) => {
    const x = await conn(c, i.id);
    // only a tool the server itself marks as reading can be chosen, and only the owner chooses it
    if (x.provider_key !== 'custom' || !x.tools.some((t) => t.name === i.tool && t.read_only)) throw new ApiError(422, 'connect.tool_unsafe');
    await c.q('update connections set check_tool = $2 where id = $1', [i.id, JSON.stringify({ name: i.tool, args: i.args })]);
    return { id: x.id, ...(await check(c, x.id, i.requestId)) };
  }),
  'connect.role': act(
    z.object({
      id,
      role: z.enum(['market_data', 'backup', 'model', 'paper', 'research']),
      exchange_id: market.nullish(),
      mode: z.enum(['any', 'monitor', 'replay']).default('any'),
      on: z.boolean(),
    }),
    async (c, i) => {
      const x = await conn(c, i.id);
      const feed = i.role === 'market_data' || i.role === 'backup';
      if (!i.on) {
        if (feed) await dropRoute(c, i.id, null, 'and r.exchange_id = $3 and r.mode = $4', [i.exchange_id, i.mode]);
        else
          await c.q('delete from role_defaults where connection_id = $1 and role = $2 and exchange_id is not distinct from $3', [
            i.id,
            i.role,
            i.exchange_id ?? null,
          ]);
        return { id: i.id };
      }
      if (x.status !== 'connected') throw new ApiError(409, 'connect.not_ready');
      if (!feed) {
        await c.q(
          'insert into role_defaults (space, role, exchange_id, connection_id) values ($1, $2, $3, $4) on conflict (owner_id, space, role, exchange_id) do update set connection_id = excluded.connection_id, updated_at = now()',
          [c.space, i.role, i.role === 'paper' ? (i.exchange_id ?? null) : null, i.id],
        );
        return { id: i.id };
      }
      if (!i.exchange_id || !x.capabilities.markets?.includes(i.exchange_id)) throw new ApiError(422, 'connect.market_not_covered');
      const [r] = await c.q<{ id: string; primary_id: string; fallback_id: string | null }>(
        'select id, primary_id, fallback_id from routes where space = $1 and exchange_id = $2 and mode = $3 for update',
        [c.space, i.exchange_id, i.mode],
      );
      if (!r) {
        if (i.role === 'backup') throw new ApiError(409, 'connect.primary_first');
        await c.q('insert into routes (space, exchange_id, mode, primary_id) values ($1, $2, $3, $4)', [c.space, i.exchange_id, i.mode, i.id]);
      } else if (i.role === 'backup') {
        if (r.primary_id === i.id) throw new ApiError(409, 'connect.already_primary');
        await c.q('update routes set fallback_id = $2, updated_at = now() where id = $1', [r.id, i.id]);
      } else if (r.primary_id !== i.id)
        // when the backup becomes the main source, the two change places
        await c.q(
          'update routes set primary_id = $2, fallback_id = case when fallback_id = $2 then primary_id else fallback_id end, updated_at = now() where id = $1',
          [r.id, i.id],
        );
      return { id: i.id };
    },
  ),
  'connect.end': act(z.object({ id, replacement_id: id.nullish(), requestId }), async (c, i) => {
    const x = await conn(c, i.id);
    if (x.status === 'disconnected') return { id: x.id };
    let to: Conn | null = null;
    if (i.replacement_id) {
      if (i.replacement_id === i.id) throw new ApiError(422, 'form.invalid');
      to = await conn(c, i.replacement_id);
      if (to.kind !== x.kind || to.status !== 'connected') throw new ApiError(409, 'connect.not_ready');
      await c.q('update role_defaults set connection_id = $2, updated_at = now() where connection_id = $1', [x.id, to.id]);
    } else await c.q('delete from role_defaults where connection_id = $1', [x.id]);
    await dropRoute(c, x.id, to, '', []);
    await endFlows(c, x.id, null);
    // blocked from this moment: the worker reads the status before every request
    await c.q("update connections set status = 'disconnected' where id = $1", [x.id]);
    // a sign-in is kept sealed just long enough for the worker to cancel it at the provider; a key is erased here
    if (x.auth_kind !== 'oauth') await c.q('delete from connection_secrets where connection_id = $1', [x.id]);
    return { id: x.id, ...(await task(c, 'connection.forget', { connection_id: x.id }, `forget:${x.id}`)) };
  }),
};

async function endFlows(c: Ctx, cid: string, result: string | null) {
  await c.q('update oauth_flows set used_at = now(), authorize_url = null where connection_id = $1 and used_at is null', [cid]);
  if (result) await c.q('update connections set last_change = $2 where id = $1', [cid, JSON.stringify({ result, reason: null, at: new Date().toISOString() })]);
}
/** Takes a connection out of the feed order: the replacement moves in, otherwise the backup does, otherwise the market has no source. */
async function dropRoute(c: Ctx, cid: string, to: Conn | null, where: string, args: unknown[]) {
  const all = await c.q<{ id: string; exchange_id: string; primary_id: string; fallback_id: string | null }>(
    `select r.* from routes r where r.space = $1 and $2 in (r.primary_id, r.fallback_id) ${where} for update`,
    [c.space, cid, ...args],
  );
  for (const r of all) {
    const next = to?.capabilities.markets?.includes(r.exchange_id) ? to.id : null;
    const others = [r.primary_id, r.fallback_id].filter((v) => v && v !== cid) as string[];
    const order = r.primary_id === cid ? [next, ...others] : [...others, next];
    const [p, f] = [...new Set(order.filter(Boolean))];
    if (p) await c.q('update routes set primary_id = $2, fallback_id = $3, updated_at = now() where id = $1', [r.id, p, f ?? null]);
    else await c.q('delete from routes where id = $1', [r.id]);
  }
}

/** The provider sent the browser back. Returns where to go; the code is sealed and exchanged by the worker. */
export async function callback(q: Q, user: string, p: URLSearchParams): Promise<string> {
  const [f] = await q<{ id: string; connection_id: string; space: Space; issuer: string; iss_required: boolean; live: boolean }>(
    'select id, connection_id, space, issuer, iss_required, used_at is null and expires_at > now() live from oauth_flows where state = $1 for update',
    [p.get('state') ?? ''],
  );
  if (!f) return '/work/settings/connections?result=unknown';
  const back = `/${f.space}/settings/connections?card=${f.connection_id}`;
  const c: Ctx = { q, space: f.space, user };
  if (!f.live) return `${back}&result=expired`;
  const iss = p.get('iss');
  const code = p.get('code');
  if (iss ? iss !== f.issuer : f.iss_required) {
    await endFlows(c, f.connection_id, 'wrong_issuer');
    return back;
  }
  if (p.get('error') || !code || code.length > 4000) {
    await endFlows(c, f.connection_id, p.get('error') === 'access_denied' ? 'denied' : 'cancelled');
    return back;
  }
  if (await vaultProblem(q)) return `${back}&result=vault`;
  await store(c, await conn(c, f.connection_id), 'code', { code, state: p.get('state'), iss });
  await q('update oauth_flows set used_at = now(), authorize_url = null where id = $1', [f.id]);
  await task(c, 'connection.signed_in', { connection_id: f.connection_id }, `signed:${f.id}`);
  return back;
}

/* ------------------------------------------------------------ reading */
const COLS = `x.id, x.name, x.provider_key, x.kind, x.channel, x.endpoint, x.auth_kind, x.status, x.state, x.readiness, x.last_error, x.capabilities, x.account_mask, x.quote_at,
  x.delay_seconds, x.last_ok_at, x.last_checked_at, x.last_change, x.tools, x.check_tool, x.models, x.model, x.api_map, x.config, x.fault, x.created_at`;

export async function connections(q: Q, space: Space) {
  const rows = await q<{ id: string }>(
    `select ${COLS},
       coalesce((select json_agg(json_build_object('role', case when r.primary_id = x.id then 'market_data' else 'backup' end, 'exchange_id', r.exchange_id, 'mode', r.mode) order by r.exchange_id, r.mode)
         from routes r where x.id in (r.primary_id, r.fallback_id)), '[]') routes,
       coalesce((select json_agg(json_build_object('role', d.role, 'exchange_id', d.exchange_id)) from role_defaults d where d.connection_id = x.id), '[]') roles,
       (select f.authorize_url from oauth_flows f where f.connection_id = x.id and f.used_at is null and f.expires_at > now() order by f.created_at desc limit 1) authorize_url,
       exists (select 1 from tasks t where t.space = x.space and t.kind like 'connection.%' and t.status in ('queued', 'running') and t.input->>'connection_id' = x.id::text) busy
     from connections x where x.space = $1 order by (x.status = 'disconnected'), x.created_at`,
    [space],
  );
  const providers = await q('select * from providers order by position');
  return { vault: await vaultProblem(q), providers, connections: rows, basics: await basics(q, space) };
}

/** The three things the agent needs, each with its own state. */
async function basics(q: Q, space: Space) {
  const [m] = await q<{ id: string; name: string; state: string; last_error: string | null }>(
    "select x.id, x.name, x.state, x.last_error from role_defaults d join connections x on x.id = d.connection_id where d.space = $1 and d.role = 'model'",
    [space],
  );
  const feeds = await q<{ id: string; name: string; state: string; last_error: string | null; exchange_id: string }>(
    "select x.id, x.name, x.state, x.last_error, r.exchange_id from routes r join connections x on x.id = r.primary_id where r.space = $1 and r.mode = 'any' order by r.exchange_id",
    [space],
  );
  const [w] = await q<{ id: string; name: string; state: string; last_error: string | null }>(
    "select id, name, state, last_error from connections where space = $1 and provider_key = 'internal_paper' and status <> 'disconnected'",
    [space],
  );
  const [a] = await q<{ n: number }>("select count(*) n from accounts where space = $1 and purpose = 'main'", [space]);
  return {
    model: m ?? (space === 'sandbox' ? { state: 'simulated' } : process.env.MODEL_PROVIDER ? { name: process.env.MODEL_PROVIDER, state: 'server' } : null),
    feeds,
    paper: w ?? (a.n ? { state: 'builtin', accounts: a.n } : null),
  };
}

export async function impact(q: Q, space: Space, cid: string) {
  const x = await one<Conn>(q, 'select * from connections where id = $1 and space = $2', [cid, space]);
  const routes = await q<{ exchange_id: string }>(
    `select r.exchange_id, r.mode, case when r.primary_id = $1 then 'market_data' else 'backup' end as role, o.name other
     from routes r left join connections o on o.id = case when r.primary_id = $1 then r.fallback_id else r.primary_id end where $1 in (r.primary_id, r.fallback_id) order by 1`,
    [cid],
  );
  const roles = await q('select role, exchange_id from role_defaults where connection_id = $1', [cid]);
  const markets = [...new Set(routes.map((r) => r.exchange_id))];
  const sessions = await q(
    "select id, exchange_id, session_date, mode, status from session_runs where space = $1 and exchange_id = any($2) and status in ('running', 'paused')",
    [space, markets],
  );
  const schedules = await q(
    'select exchange_id, next_run_at from schedules where space = $1 and exchange_id = any($2) and not paused and next_run_at is not null',
    [space, markets],
  );
  const strategies = await q(
    'select v.id, v.name_ar, v.name_en, v.version, a.exchange_id from active_now a join strategy_current v on v.id = a.version_id where a.space = $1 and a.exchange_id = any($2)',
    [space, markets],
  );
  const replacements = await q(
    "select id, name, state, capabilities->'markets' markets from connections where space = $1 and kind = $2 and id <> $3 and status = 'connected' order by created_at",
    [space, x.kind, cid],
  );
  return { routes, roles, sessions, schedules, strategies, replacements };
}

/** Looks only. It starts no task, no session and contacts no provider. */
export async function sessionReadiness(q: Q, space: Space, market?: string) {
  const [w] = await q<{ alive: boolean }>("select at > now() - interval '30 seconds' alive from worker_heartbeats order by at desc limit 1");
  const markets = await q<{ id: string; name_ar: string; name_en: string; tz: string; calendar_status: string }>(
    "select id, name_ar, name_en, tz, calendar_status from exchanges where synthetic = ($1 = 'sandbox') and ($2::text is null or id = $2) order by id",
    [space, market || null],
  );
  const kills = await q<{ connection_id: string | null }>('select connection_id from kill_now where space = $1 and active', [space]);
  const out = [];
  for (const e of markets) {
    const routes = await q<{ mode: string; primary_id: string; fallback_id: string | null }>(
      'select mode, primary_id, fallback_id from routes where space = $1 and exchange_id = $2',
      [space, e.id],
    );
    const route = routes.find((r) => r.mode === 'monitor') ?? routes.find((r) => r.mode === 'any');
    const feeds = route
      ? await q<{
          id: string;
          name: string;
          state: string;
          status: string;
          delay_seconds: number | null;
          quote_at: Date | null;
          last_candle: Date | null;
          capabilities: Conn['capabilities'];
          last_error: string | null;
        }>(
          `select x.id, x.name, x.state, x.status, x.delay_seconds, x.quote_at, x.capabilities, x.last_error,
             (select max(c.close_ts) from candles c join instruments i on i.id = c.instrument_id where c.connection_id = x.id and i.exchange_id = $2) last_candle
           from connections x where x.id = any($1) order by x.id <> $3`,
          [[route.primary_id, route.fallback_id].filter(Boolean), e.id, route.primary_id],
        )
      : [];
    const usable = feeds.filter((f) => f.status === 'connected' && !kills.some((k) => k.connection_id === f.id));
    const have = [...new Set(usable.flatMap((f) => f.capabilities.timeframes ?? []))];
    const [n] = await q<{ n: number }>('select count(*) n from instruments where space = $1 and exchange_id = $2', [space, e.id]);
    const active = await q<{ spec: Record<string, unknown> }>(
      `select v.id, v.name_ar, v.name_en, v.version, v.spec, a.version_id is not null as active from strategy_current v left join active_now a on a.version_id = v.id and a.exchange_id = $2
       where v.space = $1 and v.scope->'exchanges' ? $2 and (a.version_id is not null or v.stage in ('independent', 'paper')) order by a.version_id is null, v.created_at limit 6`,
      [space, e.id],
    );
    const strategies = active.map(({ spec, ...s }) => {
      const need = JSON.stringify(spec).includes('"role":"context"') ? ['1d', '5m'] : ['5m'];
      return { ...s, need, missing: need.filter((t) => !have.includes(t)) } as unknown as Record<string, unknown> & { active: boolean; missing: string[] };
    });
    const [acc] = await q<{ id: string; name: string; currency: string; cash: number }>(
      "select a.id, a.name, a.currency, (select coalesce(sum(amount), 0) from ledger l where l.account_id = a.id) cash from accounts a where a.space = $1 and a.exchange_id = $2 and a.purpose = 'main'",
      [space, e.id],
    );
    const [pol] = await q<{ version: number; limits: { max_data_age_min: number } }>(
      'select version, limits from risk_policies where space = $1 and exchange_id = $2 order by version desc limit 1',
      [space, e.id],
    );
    const [wallet] = await q<{ status: string }>(
      "select x.status from role_defaults d join connections x on x.id = d.connection_id where d.space = $1 and d.role = 'paper' and coalesce(d.exchange_id, $2) = $2 order by d.exchange_id is null limit 1",
      [space, e.id],
    );
    const src = usable[0] ?? feeds[0] ?? null;
    const last = src && [src.quote_at, src.last_candle].filter(Boolean).sort((a, b) => +b! - +a!)[0];
    const delay = src ? (src.capabilities.delayed ? Math.max(900, src.delay_seconds ?? 0) : src.delay_seconds) : null; // the session judges a delayed bar when it is released, never sooner
    const act = strategies.find((s) => s.active);
    const monitor = [
      !w?.alive && 'worker_down',
      !n.n && 'no_instruments',
      !route ? 'no_route' : !usable.length ? 'source_down' : !have.includes('5m') && 'no_5m',
      !act && 'no_strategy',
    ].filter(Boolean);
    const paper = [
      monitor.length > 0 && 'monitor_first',
      !acc ? 'no_account' : acc.cash <= 0 && 'no_cash',
      !pol && 'no_policy',
      kills.some((k) => !k.connection_id) && 'kill_switch',
      wallet && wallet.status !== 'connected' && 'wallet_stopped',
      pol && delay != null && delay / 60 > pol.limits.max_data_age_min && 'too_delayed',
    ].filter(Boolean);
    out.push({
      ...e,
      source: src && { id: src.id, name: src.name, state: src.state, last_error: src.last_error },
      backup: feeds[1] ? { id: feeds[1].id, name: feeds[1].name, state: feeds[1].state } : null,
      last_price_at: last ?? null,
      delay_seconds: delay,
      need: [...new Set(strategies.flatMap((s) => s.need as string[]))].sort(),
      have: have.filter((t) => ['1d', '5m'].includes(t)).sort(),
      strategies,
      account: acc ?? null,
      policy: pol ? { version: pol.version } : null,
      monitor,
      paper,
    });
  }
  return { at: new Date(), markets: out };
}
