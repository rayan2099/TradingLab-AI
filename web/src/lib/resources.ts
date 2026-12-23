import 'server-only';
import { ApiError, type Q } from './db';
import type { Space } from './http';
import { everyWord } from './library';

/** One definition per list. The page table, its total, the summary cards and the export all read this,
 *  so a number on a card always equals the rows it opens. */
type Resource = {
  from: string;
  cols: string;
  search?: string[];
  words?: string;
  filters?: Record<string, string>;
  sort: Record<string, string>;
  order: string;
};

const VERSION_NAME = 'v.name_ar strategy_ar, v.name_en strategy_en, v.version strategy_version';
export const RESOURCES: Record<string, Resource> = {
  sources: {
    from: `sources x left join lateral (select id, version, checksum, length(body) chars from source_versions s where s.source_id = x.id order by version desc limit 1) s on true`,
    cols: 'x.id, x.title, x.author, x.origin, x.rights, x.speaker, x.availability, s.version, s.chars, x.archived_at, x.created_at',
    search: ['x.title', 'x.author', '(select string_agg(body, chr(10)) from source_versions b where b.id = s.id)'],
    filters: { rights: 'x.rights = ?', availability: 'x.availability = ?', archived: "(x.archived_at is not null) = (? = 'yes')" },
    sort: { title: 'x.title', created_at: 'x.created_at', author: 'x.author' },
    order: 'x.created_at desc',
  },
  knowledge: {
    from: 'knowledge_current x',
    cols: 'x.id, x.kind, x.title_ar, x.title_en, x.category, x.version, x.review, x.author_kind, x.author_label, x.archived_at, x.version_at',
    search: ['x.title_ar', 'x.title_en', 'x.content::text'],
    filters: {
      kind: 'x.kind = ?',
      review: 'x.review = ?',
      category: 'x.category = ?',
      archived: "(x.archived_at is not null) = (? = 'yes')",
      passed:
        "(exists (select 1 from quiz_attempts a where a.knowledge_version_id = x.version_id and a.correct = a.total) and x.review = 'accepted') = (? = 'yes')",
      approved: "(exists (select 1 from approved_versions a where a.item_id = x.id)) = (? = 'yes')",
    },
    sort: { title_ar: 'x.title_ar', title_en: 'x.title_en', version_at: 'x.version_at', review: 'x.review' },
    order: 'x.version_at desc',
  },
  library: {
    from: 'library_index x',
    cols: "x.id, x.item_id, x.kind, x.code, x.collection, x.lesson, x.basis, x.review, x.gap, case when x.kind in ('case', 'experiment') then left(x.title_ar, 300) else x.title_ar end title_ar, case when x.kind in ('case', 'experiment') then left(x.title_en, 300) else x.title_en end title_en",
    words: 'x.body',
    filters: { kind: 'x.kind = ?', review: 'x.review = ?', lesson: 'x.lesson = ?', collection: 'x.collection = ?' },
    sort: { code: 'x.code', review: 'x.review' },
    order: "x.collection nulls first, array_position(array['lesson', 'rule', 'exception', 'concept', 'case', 'experiment', 'hypothesis'], x.kind), x.code",
  },
  conflicts: {
    from: 'conflicts x join knowledge_versions a on a.id = x.a_version_id join knowledge_items ai on ai.id = a.item_id join knowledge_versions b on b.id = x.b_version_id join knowledge_items bi on bi.id = b.item_id',
    cols: 'x.id, x.note, x.resolution, x.resolved_at, x.created_at, ai.id a_id, ai.title_ar a_ar, ai.title_en a_en, bi.id b_id, bi.title_ar b_ar, bi.title_en b_en',
    sort: { created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  connections: {
    from: 'connections x',
    cols: 'x.id, x.name, x.provider_key, x.kind, x.status, x.state, x.channel, x.account_mask, x.quote_at, x.delay_seconds, x.capabilities, x.fault, x.last_ok_at, x.last_checked_at, x.last_error, x.requests, x.created_at',
    search: ['x.name', 'x.provider_key'],
    filters: { status: 'x.status = ?', state: 'x.state = ?', kind: 'x.kind = ?' },
    sort: { name: 'x.name', last_ok_at: 'x.last_ok_at' },
    order: 'x.created_at',
  },
  instruments: {
    from: 'instruments x join exchanges e on e.id = x.exchange_id',
    cols: 'x.id, x.symbol, x.name_ar, x.name_en, x.exchange_id, x.currency, x.tick, x.lot, (select count(*) from candles c where c.instrument_id = x.id) candles, (select max(close_ts) from candles c where c.instrument_id = x.id) last_candle, e.tz',
    search: ['x.symbol', 'x.name_ar', 'x.name_en'],
    filters: { market: 'x.exchange_id = ?' },
    sort: { symbol: 'x.symbol', exchange_id: 'x.exchange_id' },
    order: 'x.exchange_id, x.symbol',
  },
  incidents: {
    from: 'incidents x left join instruments i on i.id = x.instrument_id left join connections c on c.id = x.connection_id left join exchanges e on e.id = x.exchange_id',
    cols: 'x.id, x.kind, x.exchange_id, i.symbol, c.name connection, x.detail, x.opened_at, x.resolved_at, x.run_id, e.tz',
    filters: { market: 'x.exchange_id = ?', kind: 'x.kind = ?', platform: 'x.connection_id::text = ?', run: 'x.run_id::text = ?' },
    sort: { opened_at: 'x.opened_at' },
    order: 'x.opened_at desc',
  },
  opportunities: {
    from: `opportunities x join instruments i on i.id = x.instrument_id join strategy_current v on v.id = x.strategy_version_id join session_runs r on r.id = x.run_id
      join exchanges e on e.id = i.exchange_id left join routes t on t.exchange_id = i.exchange_id and t.owner_id = x.owner_id and t.space = x.space and t.mode = 'any' left join connections c on c.id = t.primary_id`,
    cols: `x.id, i.symbol, i.exchange_id, c.name platform, ${VERSION_NAME}, x.strategy_version_id, x.timeframe, x.state, x.reason, x.params, x.next_action, x.priority, x.signal_at, x.updated_at, r.mode, r.session_date, x.run_id, e.tz`,
    search: ['i.symbol', 'v.name_ar', 'v.name_en'],
    filters: {
      market: 'i.exchange_id = ?',
      state: 'x.state = any(string_to_array(?, $$,$$))',
      platform: '? in (t.primary_id::text, t.fallback_id::text)',
      run: 'x.run_id::text = ?',
      latest:
        "(r.created_at >= coalesce((select max(z.created_at) from session_runs z where z.exchange_id = r.exchange_id and z.account_id is null), r.created_at) and r.account_id is null) = (? = 'yes')",
    },
    sort: { updated_at: 'x.updated_at', priority: 'x.priority', symbol: 'i.symbol', state: 'x.state' },
    order: 'x.priority, x.updated_at desc',
  },
  watch: {
    from: `watch_items x join instruments i on i.id = x.instrument_id join session_runs r on r.id = x.run_id join exchanges e on e.id = i.exchange_id`,
    cols: 'x.id, i.symbol, i.name_ar, i.name_en, i.exchange_id, x.state, x.reason, x.params, x.priority, x.updated_at, r.session_date, x.run_id, e.tz',
    search: ['i.symbol'],
    filters: {
      market: 'i.exchange_id = ?',
      state: 'x.state = ?',
      run: 'x.run_id::text = ?',
      latest:
        "(r.created_at >= coalesce((select max(z.created_at) from session_runs z where z.exchange_id = r.exchange_id and z.account_id is null), r.created_at) and r.account_id is null) = (? = 'yes')",
    },
    sort: { priority: 'x.priority', symbol: 'i.symbol' },
    order: 'i.exchange_id, x.priority',
  },
  sessions: {
    from: 'session_runs x join exchanges e on e.id = x.exchange_id left join agent_run_attribution b on b.run_id = x.id',
    cols: "x.id, x.exchange_id, x.session_date, x.mode, x.status, x.phase, x.clock, x.speed, (x.report->>'net')::numeric net, e.currency, e.tz, x.created_at, b.display_name runner",
    filters: { market: 'x.exchange_id = ?', status: 'x.status = ?', mode: 'x.mode = ?' },
    sort: { session_date: 'x.session_date', created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  accounts: {
    from: `accounts x join exchanges e on e.id = x.exchange_id left join lateral (select sum(amount) cash, sum(amount) filter (where kind in ('deposit', 'withdrawal')) flows from ledger l where l.account_id = x.id) l on true
      left join lateral (select sum(net) realized, sum(qty * last_price) filter (where closed_at is null) held, sum((last_price - entry) * qty - fees) filter (where closed_at is null) unrealized, count(*) filter (where closed_at is null) open from positions p where p.account_id = x.id) p on true`,
    cols: 'x.id, x.name, x.purpose, x.exchange_id, x.currency, x.mode, x.costs, coalesce(l.cash, 0) cash, coalesce(l.flows, 0) flows, coalesce(p.realized, 0) realized, coalesce(p.unrealized, 0) unrealized, coalesce(p.held, 0) held, coalesce(l.cash, 0) + coalesce(p.held, 0) equity, p.open',
    filters: { market: 'x.exchange_id = ?', main: "(x.purpose = 'main') = (? = 'yes')" },
    sort: { name: 'x.name' },
    order: "x.exchange_id, x.purpose <> 'main', x.name",
  },
  positions: {
    from: 'positions x join accounts a on a.id = x.account_id join instruments i on i.id = x.instrument_id join strategy_current v on v.id = x.strategy_version_id join exchanges e on e.id = i.exchange_id',
    cols: `x.id, x.opportunity_id, a.name account, i.symbol, i.exchange_id, i.currency, ${VERSION_NAME}, x.qty, x.entry, x.stop, x.target, x.last_price, x.exit, x.exit_reason, x.fees, x.net, case when x.closed_at is null then (x.last_price - x.entry) * x.qty - x.fees end unrealized, x.opened_at, x.closed_at, e.tz`,
    search: ['i.symbol'],
    filters: { market: 'i.exchange_id = ?', open: "(x.closed_at is null) = (? = 'yes')" },
    sort: { opened_at: 'x.opened_at', net: 'x.net', symbol: 'i.symbol' },
    order: 'x.closed_at desc nulls first, x.opened_at desc',
  },
  orders: {
    from: 'orders x join accounts a on a.id = x.account_id join instruments i on i.id = x.instrument_id join exchanges e on e.id = i.exchange_id',
    cols: 'x.id, x.opportunity_id, a.name account, i.symbol, i.exchange_id, i.currency, x.side, x.qty, x.mode, x.status, x.reason, x.price, x.fee, x.slippage, x.requested_at, x.filled_at, e.tz',
    filters: { market: 'i.exchange_id = ?', status: 'x.status = ?' },
    sort: { requested_at: 'x.requested_at' },
    order: 'x.requested_at desc, x.created_at desc',
  },
  ledger: {
    from: 'ledger x join accounts a on a.id = x.account_id join exchanges e on e.id = a.exchange_id',
    cols: 'x.id, a.name account, a.currency, a.exchange_id, x.kind, x.amount, x.at, x.note, e.tz',
    filters: { market: 'a.exchange_id = ?', kind: 'x.kind = ?' },
    sort: { at: 'x.at', amount: 'x.amount' },
    order: 'x.at desc, x.created_at desc',
  },
  strategies: {
    from: 'strategy_current x left join active_now a on a.version_id = x.id and a.owner_id = x.owner_id and a.space = x.space',
    cols: 'x.id, x.strategy_id, x.name_ar strategy_ar, x.name_en strategy_en, x.version strategy_version, x.kind, x.author_kind, x.author_label, x.stage, x.stage_reason, x.stage_params, x.scope, a.version_id is not null active, x.created_at',
    search: ['x.name_ar', 'x.name_en'],
    filters: { kind: 'x.kind = ?', stage: 'x.stage = ?', market: "x.scope->'exchanges' ? ?::text", active: "(a.version_id is not null) = (? = 'yes')" },
    sort: { created_at: 'x.created_at', stage: 'x.stage', strategy_version: 'x.version' },
    order: 'x.created_at desc',
  },
  observations: {
    from: 'observations x',
    cols: 'x.id, x.code, x.params, x.note, jsonb_array_length(x.supports) supports, jsonb_array_length(x.opposes) opposes, x.author_kind, x.created_at',
    sort: { created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  experiments: {
    from: `experiments x join snapshots s on s.id = x.snapshot_id`,
    cols: 'x.id, x.name, x.kind, x.split, x.status, x.verdict, x.trials, s.exchange_id, (select count(*) from experiment_results r where r.experiment_id = x.id) arms, x.created_at',
    search: ['x.name'],
    filters: { market: 's.exchange_id = ?', split: 'x.split = ?', status: 'x.status = ?' },
    sort: { created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  trades: {
    from: 'experiment_trades x join experiment_results r on r.id = x.result_id join experiments e on e.id = r.experiment_id join snapshots s on s.id = e.snapshot_id join exchanges g on g.id = s.exchange_id',
    cols: 'x.id, x.symbol, x.qty, x.entry_at, x.exit_at, x.entry, x.exit, x.exit_reason, x.costs, x.net, x.r, g.currency, g.tz',
    filters: { result: 'x.result_id::text = ?' },
    sort: { entry_at: 'x.entry_at', net: 'x.net', r: 'x.r' },
    order: 'x.entry_at',
  },
  snapshots: {
    from: 'snapshots x',
    cols: 'x.id, x.name, x.exchange_id, x.manifest, x.content_hash, x.final_opened_at, x.created_at',
    filters: { market: 'x.exchange_id = ?' },
    sort: { created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  cases: {
    from: `cases x join instruments i on i.id = x.instrument_id join exchanges e on e.id = i.exchange_id
      left join lateral (select verdict, id from decisions d where d.case_id = x.id and d.track = 'case' order by created_at desc limit 1) d on true`,
    cols: 'x.id, x.title_ar, x.title_en, i.symbol, i.exchange_id, x.timeframe, x.cutoff, x.data_origin, d.verdict, e.tz, x.created_at',
    search: ['x.title_ar', 'x.title_en', 'i.symbol'],
    filters: { decided: "(d.id is not null) = (? = 'yes')", market: 'i.exchange_id = ?' },
    sort: { created_at: 'x.created_at', title_en: 'x.title_en' },
    order: 'x.title_en',
  },
  decisions: {
    from: `decisions x join instruments i on i.id = x.instrument_id join exchanges e on e.id = i.exchange_id join strategy_current v on v.id = x.strategy_version_id`,
    cols: `x.id, i.symbol, i.exchange_id, x.track, x.verdict, x.reason, x.params, x.cutoff, x.opportunity_id, x.case_id, ${VERSION_NAME}, e.tz, x.created_at`,
    filters: { market: 'i.exchange_id = ?', verdict: 'x.verdict = ?', track: 'x.track = ?', run: 'x.run_id::text = ?' },
    sort: { cutoff: 'x.cutoff' },
    order: 'x.cutoff desc, x.created_at desc',
  },
  findings: {
    from: 'findings x join decisions d on d.id = x.decision_id join instruments i on i.id = d.instrument_id',
    cols: 'x.id, x.category, x.note, x.status, x.author, i.symbol, d.verdict, d.case_id, d.opportunity_id, x.decision_id, x.retest_decision_id, x.created_at',
    filters: { status: 'x.status = ?', category: 'x.category = ?' },
    sort: { created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  tasks: {
    from: 'tasks x',
    cols: `x.id, x.kind, x.title, x.status, x.block_code, x.error_code, x.attempts, x.exploration, x.created_at, x.updated_at, (select sum(usd) from cost_entries c where c.task_id = x.id and c.kind = 'actual') usd`,
    search: ['x.kind', 'x.title'],
    filters: { status: 'x.status = ?', state: 'x.state = ?', kind: 'x.kind = ?' },
    sort: { created_at: 'x.created_at', updated_at: 'x.updated_at' },
    order: 'x.created_at desc',
  },
  alerts: {
    from: 'alerts x',
    cols: 'x.id, x.severity, x.code, x.params, x.mode, x.link, x.read_at, x.created_at',
    filters: { unread: "(x.read_at is null) = (? = 'yes')", severity: 'x.severity = any(string_to_array(?, $$,$$))' },
    sort: { created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  audit: {
    from: 'audit_log x',
    cols: 'x.id, x.actor, x.action, x.target, x.detail, x.created_at',
    search: ['x.action'],
    sort: { created_at: 'x.created_at' },
    order: 'x.created_at desc',
  },
  fx: { from: 'fx_rates x', cols: 'x.id, x.base, x.quote, x.rate, x.as_of, x.source', sort: { as_of: 'x.as_of' }, order: 'x.as_of desc' },
  risk_policies: {
    from: 'risk_policies x',
    cols: 'x.id, x.version, x.exchange_id, x.limits, x.approved_by, x.created_at',
    filters: { market: 'x.exchange_id = ?' },
    sort: { created_at: 'x.created_at' },
    order: 'x.exchange_id, x.version desc',
  },
  criteria: {
    from: 'criteria x',
    cols: 'x.id, x.version, x.exchange_id, x.spec, x.approved_by, x.created_at',
    filters: { market: 'x.exchange_id = ?' },
    sort: { created_at: 'x.created_at' },
    order: 'x.exchange_id, x.version desc',
  },
};

export type ListArgs = { filters?: Record<string, string>; q?: string; sort?: string; dir?: string; page?: number; size?: number };

function where(r: Resource, space: Space, a: ListArgs) {
  const args: unknown[] = [space];
  const parts = ['x.space = $1'];
  for (const [k, v] of Object.entries(a.filters ?? {})) {
    const f = r.filters?.[k];
    if (!f || !v) continue;
    args.push(v);
    const at = f.lastIndexOf('?'); // the last ? is the value; an earlier one is the jsonb operator
    parts.push(`(${f.slice(0, at)}$${args.length}::text${f.slice(at + 1).replace(/^::text/, '')})`);
  }
  if (a.q && r.search) {
    args.push(a.q.slice(0, 200));
    parts.push(`(${r.search.map((s) => `position(norm($${args.length}) in norm(${s})) > 0`).join(' or ')})`);
  }
  if (a.q?.trim() && r.words) {
    args.push(a.q.slice(0, 200));
    parts.push(everyWord(r.words, `$${args.length}`));
  }
  return { sql: parts.join(' and '), args };
}

export async function count(q: Q, space: Space, key: string, a: ListArgs = {}) {
  const r = RESOURCES[key];
  const w = where(r, space, a);
  return (await q<{ n: number }>(`select count(*) n from ${r.from} where ${w.sql}`, w.args))[0].n;
}

export async function list(q: Q, space: Space, key: string, a: ListArgs = {}) {
  const r = RESOURCES[key];
  if (!r) throw new ApiError(404, 'page.not_found');
  const w = where(r, space, a);
  const size = Math.min(Math.max(a.size ?? 25, 1), 5000);
  const by = a.sort && r.sort[a.sort] ? `${r.sort[a.sort]} ${a.dir === 'asc' ? 'asc' : 'desc'} nulls last, ` : '';
  const rows = await q(
    `select ${r.cols} from ${r.from} where ${w.sql} order by ${by}${r.order}, x.id limit ${size} offset ${Math.max(0, (a.page ?? 1) - 1) * size}`,
    w.args,
  );
  return { rows, total: await count(q, space, key, a) };
}
