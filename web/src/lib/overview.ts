import 'server-only';
import type { Q } from './db';
import type { Space } from './http';
import { count, list } from './resources';

/** Readiness gates. Each is a fact in the database and links to the records behind it. */
const GATES: { stage: string; key: string; sql: string; link: string }[] = [
  {
    stage: 'connect',
    key: 'source_stored',
    sql: "exists (select 1 from sources s join source_versions v on v.source_id = s.id where s.space = $1 and s.rights <> 'unknown')",
    link: 'library?tab=sources',
  },
  {
    stage: 'connect',
    key: 'connector_tested',
    sql: "exists (select 1 from connections where space = $1 and kind = 'market_data' and last_ok_at is not null)",
    link: 'settings/connections',
  },
  {
    stage: 'understand',
    key: 'rule_accepted',
    sql: "exists (select 1 from approved_versions where space = $1 and kind = 'rule')",
    link: 'library?tab=rule&approved=yes',
  },
  {
    stage: 'understand',
    key: 'cases_correct',
    sql: `(select count(*) >= 3 and bool_and(ok) from (select distinct on (d.case_id) d.verdict = o.reference_verdict ok from decisions d join case_outcomes o on o.case_id = d.case_id where d.space = $1 and d.track = 'case' and o.reference_verdict <> 'unlabelled' order by d.case_id, d.created_at) z)`,
    link: 'testing?tab=cases',
  },
  {
    stage: 'discover',
    key: 'baseline_exists',
    sql: "exists (select 1 from strategy_current where space = $1 and kind = 'baseline')",
    link: 'strategies?kind=baseline',
  },
  { stage: 'discover', key: 'candidate_exists', sql: "exists (select 1 from strategy_current where space = $1 and kind <> 'baseline')", link: 'strategies' },
  { stage: 'verify', key: 'criteria_approved', sql: 'exists (select 1 from criteria where space = $1)', link: 'testing?tab=criteria' },
  {
    stage: 'verify',
    key: 'final_passed',
    sql: "exists (select 1 from experiment_results r join experiments e on e.id = r.experiment_id where r.space = $1 and e.split = 'final' and r.outcome = 'passed')",
    link: 'testing?tab=experiments&split=final',
  },
  { stage: 'paper', key: 'policy_approved', sql: 'exists (select 1 from risk_policies where space = $1)', link: 'portfolio?tab=risk' },
  {
    stage: 'paper',
    key: 'session_completed',
    sql: "exists (select 1 from session_runs where space = $1 and status = 'done')",
    link: 'opportunities?tab=sessions&status=done',
  },
  {
    stage: 'paper',
    key: 'forward_sample',
    sql: "(select count(*) >= 30 from positions p join opportunities o on o.id = p.opportunity_id join session_runs r on r.id = o.run_id where p.space = $1 and p.closed_at is not null and r.account_id is null and r.mode = 'monitor')",
    link: 'portfolio?tab=positions&open=no',
  },
  { stage: 'execution', key: 'kill_tested', sql: 'exists (select 1 from kill_switches where space = $1 and active)', link: 'portfolio?tab=risk' },
  { stage: 'execution', key: 'separate_mandate', sql: 'false and $1::text is not null', link: 'measure' },
];

export async function readiness(q: Q, space: Space) {
  const [row] = await q<Record<string, boolean>>(`select ${GATES.map((g) => `coalesce(${g.sql}, false) "${g.key}"`).join(', ')}`, [space]);
  return GATES.map(({ stage, key, link }) => ({ stage, key, link, met: row[key] }));
}

export async function coverage(q: Q, space: Space) {
  const [r] = await q(
    `select (select count(*) from sources where space = $1 and archived_at is null) original,
     (select count(distinct source_id) from source_versions v join sources s on s.id = v.source_id where s.space = $1 and s.archived_at is null) stored,
     (select count(distinct v.source_id) from passages p join source_versions v on v.id = p.source_version_id join sources s on s.id = v.source_id where p.space = $1 and s.archived_at is null) indexed,
     (select count(distinct v.source_id) from passages p join source_versions v on v.id = p.source_version_id join sources s on s.id = v.source_id where p.space = $1 and s.archived_at is null and s.rights <> 'unknown') retrievable,
     (select count(distinct v.source_id) from model_passages m join passages p on p.id = m.passage_id join source_versions v on v.id = p.source_version_id where m.space = $1 and m.included) used,
     (select count(*) from passages where space = $1) passages, (select count(distinct passage_id) from model_passages where space = $1 and included) passages_sent, (select count(*) from passages p where p.space = $1 and p.source_version_id in (select p2.source_version_id from model_passages m join passages p2 on p2.id = m.passage_id where m.space = $1 and m.included) and not exists (select 1 from model_passages m where m.passage_id = p.id and m.included)) passages_left_out,
     (select count(distinct passage_id) from model_passages m join model_calls c on c.id = m.model_call_id where m.space = $1 and included and not c.simulated) passages_real_model`,
    [space],
  );
  const missing = await q(
    "select id, title, missing_note, availability, rights from sources where space = $1 and archived_at is null and (availability = 'missing' or rights = 'unknown') order by created_at",
    [space],
  );
  return { ...r, missing };
}

/** Latest formal result per market, and paper results. The two are never added together. */
export async function performance(q: Q, space: Space, market?: string) {
  const historical = await q(
    `select distinct on (s.exchange_id) s.exchange_id, g.currency, e.id experiment_id, e.split, r.outcome, r.outcome_params, r.metrics - 'spec' metrics, v.id version_id, v.name_ar strategy_ar, v.name_en strategy_en, v.version strategy_version
     from experiment_results r join experiments e on e.id = r.experiment_id join snapshots s on s.id = e.snapshot_id join exchanges g on g.id = s.exchange_id join strategy_current v on v.id = r.version_id left join active_now a on a.exchange_id = s.exchange_id and a.owner_id = r.owner_id and a.space = r.space
     where r.space = $1 and e.split <> 'dev' and e.status = 'done' and ($2::text is null or s.exchange_id = $2) order by s.exchange_id, (v.id = a.version_id) desc nulls last, (e.split = 'final') desc, r.created_at desc`,
    [space, market || null],
  );
  const paper = await q(
    `select a.exchange_id, a.currency, r.mode, count(*) trades, sum(p.net) net, sum(p.fees) fees, count(*) filter (where p.net > 0) wins, min(p.opened_at) first, max(p.closed_at) last,
       (select sum(amount) from ledger l where l.account_id = a.id and l.kind in ('deposit', 'withdrawal')) capital
     from positions p join accounts a on a.id = p.account_id join opportunities o on o.id = p.opportunity_id join session_runs r on r.id = o.run_id where p.space = $1 and a.purpose = 'main' and p.closed_at is not null and ($2::text is null or a.exchange_id = $2) group by a.id, a.exchange_id, a.currency, r.mode order by 1, 3`,
    [space, market || null],
  );
  const curve = await q<{ account_id: string; net: number; capital: number; exchange_id: string; mode: string }>(
    `select p.account_id, p.net, a.exchange_id, r.mode, (select sum(amount) from ledger l where l.account_id = a.id and l.kind in ('deposit', 'withdrawal')) capital from positions p join accounts a on a.id = p.account_id join opportunities o on o.id = p.opportunity_id join session_runs r on r.id = o.run_id where p.space = $1 and a.purpose = 'main' and p.closed_at is not null order by p.closed_at`,
    [space],
  );
  const dd = new Map<string, { eq: number; peak: number; dd: number }>();
  for (const x of curve) {
    const k = x.exchange_id + x.mode;
    const s = dd.get(k) ?? { eq: x.capital, peak: x.capital, dd: 0 };
    s.eq += x.net;
    s.peak = Math.max(s.peak, s.eq);
    s.dd = Math.max(s.dd, (1 - s.eq / s.peak) * 100);
    dd.set(k, s);
  }
  return { historical, paper: paper.map((p) => ({ ...p, max_drawdown_pct: dd.get(String(p.exchange_id) + p.mode)?.dd ?? null })) };
}

export const CARDS = {
  daily: [
    { key: 'watched', resource: 'watch', filters: { latest: 'yes' }, link: 'opportunities?tab=watch&latest=yes' },
    {
      key: 'investigating',
      resource: 'opportunities',
      filters: { state: 'investigating', latest: 'yes' },
      link: 'opportunities?state=investigating&latest=yes',
    },
    {
      key: 'qualified',
      resource: 'opportunities',
      filters: { state: 'qualified,in_position', latest: 'yes' },
      link: 'opportunities?state=qualified,in_position&latest=yes',
    },
    { key: 'open_positions', resource: 'positions', filters: { open: 'yes' }, link: 'portfolio?tab=positions&open=yes' },
  ],
  mission: [
    { key: 'sources', resource: 'sources', filters: { availability: 'stored', archived: 'no' }, link: 'library?tab=sources&availability=stored&archived=no' },
    { key: 'lessons_passed', resource: 'knowledge', filters: { kind: 'lesson', passed: 'yes' }, link: 'library?tab=lesson&passed=yes' },
    { key: 'rules_approved', resource: 'knowledge', filters: { kind: 'rule', approved: 'yes' }, link: 'library?tab=rule&approved=yes' },
    { key: 'cases_tested', resource: 'cases', filters: { decided: 'yes' }, link: 'testing?tab=cases&decided=yes' },
  ],
} as const;

export async function shell(q: Q, space: Space, userId: string) {
  const [profile] = await q('select lang, base_currency, display_name from profiles where user_id = $1', [userId]);
  const [w] = await q("select at, version, now() - at < interval '30 seconds' alive from worker_heartbeats order by at desc limit 1");
  const [t] = await q(
    "select id, kind, title, status, block_code, updated_at from tasks where space = $1 and status in ('running', 'queued', 'blocked') order by (status = 'running') desc, (status = 'queued') desc, updated_at desc limit 1",
    [space],
  );
  const [last] = await q('select max(updated_at) at from tasks where space = $1', [space]);
  const running = await q(
    "select x.id, x.exchange_id, x.phase, x.status, x.mode, x.clock, x.session_date from session_runs x where space = $1 and status in ('running', 'paused') order by created_at desc",
    [space],
  );
  const exchanges = await q(
    `select e.*, e.open_time::text open_time, e.close_time::text close_time, s.paused, s.next_run_at, s.id schedule_id, (select json_agg(d) from exchange_days d where d.exchange_id = e.id and d.day between current_date - 1 and current_date + 30) days, r.primary_id, r.fallback_id
     from exchanges e left join schedules s on s.exchange_id = e.id and s.space = $1 left join routes r on r.exchange_id = e.id and r.space = $1 and r.mode = 'any' where e.synthetic = ($1 = 'sandbox') order by e.id`,
    [space],
  );
  const connections = await q(
    'select id, name, status, state, kind, provider_key, last_ok_at, last_error, fault from connections where space = $1 order by created_at',
    [space],
  );
  const accounts = await q("select id, name, exchange_id, currency, mode from accounts where space = $1 and purpose = 'main' order by exchange_id", [space]);
  const kills = await q('select connection_id, active, reason, actor, created_at from kill_now where space = $1 and active', [space]);
  const [n] = await q('select count(*) n from alerts where space = $1 and read_at is null', [space]);
  return {
    profile,
    worker: w ?? null,
    task: t ?? null,
    last_activity: last?.at ?? null,
    running,
    exchanges,
    connections,
    accounts,
    kills,
    unread: n.n,
    now: new Date(),
  };
}

export async function overview(q: Q, space: Space, market?: string, platform?: string) {
  const f = { ...(market ? { market } : {}), ...(platform ? { platform } : {}) };
  const cards = async (set: (typeof CARDS)[keyof typeof CARDS]) => {
    const out = [];
    for (const c of set) {
      const has = c.resource === 'watch' || c.resource === 'opportunities' || c.resource === 'positions' || c.resource === 'cases';
      const filters = { ...c.filters, ...(has && market ? { market } : {}), ...(c.resource === 'opportunities' && platform ? { platform } : {}) };
      out.push({
        key: c.key,
        value: await count(q, space, c.resource, { filters }),
        link: c.link + (has && market ? `&market=${market}` : '') + (c.resource === 'opportunities' && platform ? `&platform=${platform}` : ''),
      });
    }
    return out;
  };
  const next = await q(
    "select distinct on (exchange_id) id, exchange_id, report->'next_session' next from session_runs where space = $1 and account_id is null and report is not null and ($2::text is null or exchange_id = $2) order by exchange_id, created_at desc",
    [space, market || null],
  );
  return {
    performance: await performance(q, space, market),
    gates: await readiness(q, space),
    daily: await cards(CARDS.daily),
    mission: await cards(CARDS.mission),
    today: await list(q, space, 'opportunities', { filters: { ...f, latest: 'yes' }, size: 8 }),
    next,
    sessions: await list(q, space, 'sessions', { filters: market ? { market } : {}, size: 8 }),
    alerts: await list(q, space, 'alerts', { filters: { unread: 'yes', severity: 'warning,critical' }, size: 6 }),
    empty: (await count(q, space, 'sources')) + (await count(q, space, 'connections')) + (await count(q, space, 'tasks')) === 0,
  };
}

/** When each success measure was last checked, and the target the owner approved for it. */
export async function measures(q: Q, space: Space) {
  const [checked] = await q(
    `select (select max(finished_at) from experiments where space = $1 and split <> 'dev') perf, (select max(created_at) from strategy_stages where space = $1) learning, (select max(created_at) from model_calls where space = $1) access,
     (select max(created_at) from decisions where space = $1 and track = 'case') mastery, (select max(clock) from session_runs where space = $1) daily, (select max(created_at) from kill_switches where space = $1) execution`,
    [space],
  );
  return {
    checked,
    criteria: await q('select distinct on (exchange_id) exchange_id, version, spec from criteria where space = $1 order by exchange_id, version desc', [space]),
  };
}
