import 'server-only';
import { ApiError, type Q } from './db';
import type { Space } from './http';

/* Totals are computed in the database over live and archived sessions together, so a long history costs the browser
   nothing. Runs inside asUser: row level security limits every view to the signed-in owner. */

export type Scope = { market?: string; mode?: string; period?: string; cohort?: string };
const PAGE = 50;
const REQUIRED = "array['learn', 'observe', 'reason', 'discover', 'verify']";

/** Sessions in scope. Inside one comparison only the first complete session per agent and date counts, so a lucky rerun
 *  cannot replace a result; without a comparison every session is included. */
const PICKED = `s0 as (
    select *, row_number() over (partition by agent_key, version_key, day order by (status = 'done' and held) desc, created_at, run_id) turn
    from agent_sessions where space = $1 and market = $2 and mode = $3 and ($4::text is null or cohort = $4)),
  s1 as (select * from s0 where $4::text is null or turn = 1),
  s as (select coalesce(agent_key, '') agent, coalesce(version_key, '') version, x.* from s1 x
        where day in (select distinct day from s1 order by day desc limit $5))`;

const scopeArgs = (space: Space, f: Scope) => {
  const n = Number(f.period || 0);
  if (!Number.isInteger(n) || n < 0) throw new ApiError(422, 'form.invalid');
  return [space, f.market ?? '', f.mode ?? '', f.cohort || null, n || null];
};

export async function agentReport(q: Q, space: Space, f: Scope) {
  const scopes = await q<{ market: string; mode: string }>(
    'select market, currency, mode, count(*) sessions, max(day) last from agent_sessions where space = $1 group by 1, 2, 3 order by max(created_at) desc',
    [space],
  );
  const now = scopes.find((s) => s.market === f.market && s.mode === f.mode) ?? scopes.find((s) => s.market === f.market) ?? scopes[0];
  const directory = await q(
    `select coalesce(s.agent_key, '') agent, coalesce(s.version_key, '') version, max(s.display_name) as name, s.market, s.currency, s.mode, count(*) sessions, min(s.day) first, max(s.day) last,
       coalesce(sum(t.closed), 0) closed, coalesce(sum(t.open), 0) open, sum(t.net) net
     from agent_sessions s left join (select run_id, count(closed_at) closed, count(*) - count(closed_at) as open, sum(net) net from agent_trades where space = $1 group by 1) t using (run_id)
     where s.space = $1 group by 1, 2, s.market, s.currency, s.mode order by bool_and(s.agent_key is null), max(s.created_at) desc`,
    [space],
  );
  if (!now) return { scopes, directory, scope: null, cohorts: [], days: [], groups: [] };
  const scope = { market: now.market, mode: now.mode, period: f.period || '', cohort: f.cohort || '' };
  const args = scopeArgs(space, scope);
  const cohorts = await q(
    `select cohort, capital, count(distinct (agent_key, version_key)) agents, count(distinct day) dates, min(day) first, max(day) last, max(created_at) at
     from agent_sessions where space = $1 and market = $2 and mode = $3 and cohort is not null group by 1, 2 order by max(created_at) desc limit 50`,
    args.slice(0, 3),
  );
  const groups = await q<{ days: [string, number][] | null }>(
    `with ${PICKED},
      t as (select s.agent, s.version, s.day, x.closed_at, x.net, x.fees from s join agent_trades x using (run_id) where x.space = $1),
      moment as (select agent, version, closed_at, sum(net) net from t where closed_at is not null group by 1, 2, 3),
      line as (select *, sum(net) over (partition by agent, version order by closed_at) total from moment),
      fall as (select agent, version, max(peak - total) drawdown from (select *, greatest(0, max(total) over (partition by agent, version order by closed_at)) peak from line) z group by 1, 2),
      result as (select agent, version, count(closed_at) closed, count(*) - count(closed_at) as open, count(*) filter (where closed_at is not null and net > 0) wins,
                   sum(net) filter (where closed_at is not null) net, coalesce(sum(fees), 0) fees from t group by 1, 2),
      dated as (select agent, version, json_agg(json_build_array(day, net) order by day) days from (select agent, version, day, coalesce(sum(net), 0) net from t where closed_at is not null group by 1, 2, 3) z group by 1, 2),
      judged as (select s.agent, s.version, count(*) decisions from s join agent_decisions d using (run_id) where d.space = $1 group by 1, 2)
     select s.agent, s.version, max(s.display_name) as name, count(*) sessions, min(s.day) first, max(s.day) last, json_agg(distinct s.day) dates,
       coalesce(max(r.closed), 0) closed, coalesce(max(r.open), 0) open, coalesce(max(r.wins), 0) wins, max(r.net) net, coalesce(max(r.fees), 0) fees, max(f.drawdown) drawdown, coalesce(max(j.decisions), 0) decisions,
       (select days from dated d where d.agent = s.agent and d.version = s.version) days,
       md5(string_agg(concat_ws('|', s.day, s.cohort, s.capital, s.data_hash), ',' order by s.day)) conditions,
       $4::text is not null and s.agent <> '' and coalesce(max(r.open), 0) = 0 and bool_and(s.status = 'done' and s.held and s.capital > 0 and s.data_hash is not null) complete
     from s left join result r using (agent, version) left join fall f using (agent, version) left join judged j using (agent, version)
     group by s.agent, s.version order by (s.agent = ''), max(r.net) desc nulls last, 1, 2`,
    args,
  );
  const days = [...new Set(groups.flatMap((g) => (g as { dates?: string[] }).dates ?? []))].sort();
  return { scopes, directory, scope: { ...scope, currency: (now as { currency?: string }).currency }, cohorts, days, groups };
}

const VIEWS = {
  sessions: {
    from: `s left join lateral (select count(closed_at) closed, count(*) - count(closed_at) as open, sum(net) net, sum(fees) fees from agent_trades t where t.run_id = s.run_id) t on true
      left join lateral (select count(*) decisions from agent_decisions d where d.run_id = s.run_id) d on true`,
    cols: 's.run_id id, s.status, s.name, s.version, s.archived, s.held, s.cohort, t.closed, t.open, t.net, t.fees, d.decisions',
    at: 's.created_at',
    id: 's.run_id',
  },
  trades: {
    from: 's join agent_trades x using (run_id)',
    cols: 'x.id, x.symbol, x.opened_at, x.closed_at, x.qty, x.entry, x.exit, x.fees, x.net, x.reason, x.closed_by, x.strategy',
    at: 'x.opened_at',
    id: 'x.id',
  },
  orders: {
    from: 's join agent_orders x using (run_id)',
    cols: 'x.id, x.symbol, x.requested_at, x.side, x.status, x.qty, x.price, x.reason',
    at: 'x.requested_at',
    id: 'x.id',
  },
  decisions: {
    from: 's join agent_decisions x using (run_id)',
    cols: 'x.id, x.symbol, x.decided_at, x.track, x.verdict, x.reason, x.params, x.strategy',
    at: 'x.decided_at',
    id: 'x.id',
  },
};

/** One page of the detailed history of one agent version, newest first, and where the next page starts. */
export async function agentHistory(q: Q, space: Space, f: Scope & { view?: string; agent?: string; version?: string; cursor?: string }) {
  if (!f.view || !Object.hasOwn(VIEWS, f.view)) throw new ApiError(404, 'page.not_found');
  const v = VIEWS[f.view as keyof typeof VIEWS];
  let after: [string | null, string | null] = [null, null];
  if (f.cursor) {
    const m = /^(\d{4}-\d\d-\d\d[ T][\d:.]+[+-]\d\d)~([0-9a-f-]{36})$/.exec(Buffer.from(f.cursor, 'base64url').toString());
    if (!m) throw new ApiError(422, 'form.invalid');
    after = [m[1], m[2]];
  }
  const rows = await q<{ cursor_at: string; id: string }>(
    `with ${PICKED.replace('x.* from s1 x', 'x.*, x.display_name as name from s1 x')}
     select s.day, s.run_id, ${v.cols}, ${v.at}::text cursor_at from ${v.from}
     where s.agent = $6 and s.version = $7 and ($8::timestamptz is null or (${v.at}, ${v.id}) < ($8::timestamptz, $9::uuid))
     order by ${v.at} desc, ${v.id} desc limit ${PAGE + 1}`,
    [...scopeArgs(space, f), f.agent ?? '', f.version ?? '', ...after],
  );
  const more = rows.length > PAGE;
  const page = rows.slice(0, PAGE);
  const last = page.at(-1);
  return {
    rows: page.map((r) => ({ ...r, cursor_at: undefined })),
    next: more && last ? Buffer.from(`${last.cursor_at}~${last.id}`).toString('base64url') : null,
  };
}

/** Everything the owner needs to test an agent, permit it and use it. */
export async function agentAccess(q: Q, space: Space) {
  const checks = await q(
    `select distinct on (a.account_id, a.agent_key, a.version_key)
      a.id, a.agent_key, a.display_name, a.version_key, a.passed, a.created_at, a.expires_at, w.exchange_id, v.runtime, v.connection_id, v.manifest,
      p.id permission_id, coalesce(p.approved, false) approved, p.created_at decided_at,
      a.expires_at > clock_timestamp() and a.passed @> ${REQUIRED} eligible,
      (select json_agg(json_build_object('capability', k.capability, 'passed', k.passed, 'failures', k.failures, 'sent', k.sent) order by k.created_at) from agent_checks k where k.agent_version_id = v.id and k.evidence::text = a.evidence_ref) results
     from agent_assessments a join accounts w on w.id = a.account_id
     join agent_versions v on v.account_id = a.account_id and v.agent_key = a.agent_key and v.version_key = a.version_key
     left join lateral (select h.id, h.approved, h.created_at from agent_permissions h where h.assessment_id = a.id order by h.seq desc limit 1) p on true
     where a.space = $1 order by a.account_id, a.agent_key, a.version_key, a.created_at desc, a.id desc`,
    [space],
  );
  // a connection becomes an agent only when its model and prices are chosen, because its cost must be capped
  const models = await q(
    "select id, name, model->>'name' model, status, model->>'usd_in' is not null and model->>'usd_out' is not null priced from connections where space = $1 and kind = 'model' and status <> 'disconnected' order by created_at",
    [space],
  );
  const schedules = await q('select exchange_id, paused, grant_ref from schedules where space = $1 order by exchange_id', [space]);
  const tasks = await q(
    "select id, kind, status, error_code, block_code, progress, input, output, created_at from tasks where space = $1 and kind like 'agent.%' and created_at > now() - interval '1 day' order by created_at desc limit 10",
    [space],
  );
  return { checks, models, schedules, tasks };
}

/** Permissions given and withdrawn, and the test results behind them, whether or not a session ever ran. */
export const accessHistory = (q: Q, space: Space, before?: string) =>
  q(
    `select * from (
       select 'p' || p.seq id, p.created_at at, case when p.approved then 'granted' else 'withdrawn' end what, a.display_name, a.version_key, w.exchange_id, a.passed from agent_permissions p join agent_assessments a on a.id = p.assessment_id join accounts w on w.id = a.account_id where p.space = $1
       union all select a.id::text, a.created_at, 'tested', a.display_name, a.version_key, w.exchange_id, a.passed from agent_assessments a join accounts w on w.id = a.account_id where a.space = $1
       union all select 's' || g.seq, g.created_at, case when cardinality(g.citation_ids) > 0 then 'study_on' else 'study_off' end, a.display_name, a.version_key, w.exchange_id, a.passed from lesson_grants g join agent_assessments a on a.id = g.assessment_id join accounts w on w.id = a.account_id where g.space = $1) z
     where $2::timestamptz is null or at < $2::timestamptz order by at desc limit 50`,
    [space, before && !Number.isNaN(Date.parse(before)) ? before : null],
  );
