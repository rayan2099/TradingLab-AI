import 'server-only';
import { ApiError, type Q } from './db';
import type { Space } from './http';
import { connected } from './library';
import { list } from './resources';

type Row = Record<string, unknown>;
const need = <T>(rows: T[]): T => {
  if (!rows[0]) throw new ApiError(404, 'page.not_found');
  return rows[0];
};

async function chart(q: Q, instrument: string, from: Date, to: Date, known: Date) {
  // the same source order the session used; only candles that had arrived by `known`
  return q(
    `select distinct on (c.open_ts) extract(epoch from c.open_ts)::bigint t, extract(epoch from c.close_ts)::bigint e, c.o, c.h, c.l, c.c, c.v, n.name source
     from candles c join connections n on n.id = c.connection_id join instruments i on i.id = c.instrument_id left join routes r on r.exchange_id = i.exchange_id and r.owner_id = c.owner_id and r.space = c.space and r.mode = 'any'
     where c.instrument_id = $1 and c.tf = '5m' and c.open_ts >= $2 and c.close_ts <= $3 and c.arrived_at <= $4 order by c.open_ts, (c.connection_id = r.primary_id) desc`,
    [instrument, from, to, known],
  );
}

const passages = (q: Q, ids: string[]) =>
  q(
    `select p.id, p.ordinal, p.body, s.title, s.author, s.speaker, s.id source_id, v.version from passages p join source_versions v on v.id = p.source_version_id join sources s on s.id = v.source_id where p.id = any($1::uuid[])`,
    [ids],
  );

export const DETAILS: Record<string, (q: Q, space: Space, id: string) => Promise<Row>> = {
  source: async (q, space, id) => {
    const source = need(await q('select * from sources where id = $1 and space = $2', [id, space]));
    const versions = await q('select id, version, body, checksum, created_at from source_versions where source_id = $1 order by version desc', [id]);
    const parts = versions[0]
      ? await q('select id, ordinal, start_off, end_off, body, locator from passages where source_version_id = $1 order by ordinal', [versions[0].id])
      : [];
    const used = await q(
      `select distinct i.id, i.kind, i.title_ar, i.title_en from citations c join knowledge_versions v on v.id = c.knowledge_version_id join knowledge_items i on i.id = v.item_id join source_versions s on s.id = c.source_version_id where s.source_id = $1`,
      [id],
    );
    const media = await q(
      'select id, kind, caption, url, at_seconds, passage_ordinal, mime is not null stored, created_at from source_media where source_id = $1 order by passage_ordinal nulls last, at_seconds nulls last, created_at',
      [id],
    );
    // every rule taken from this source, the testable version built on it, and what that version decided while citing these words
    const chain = await q(
      `select i.id, i.title_ar, i.title_en, v.version, coalesce((select verdict from reviews r where r.knowledge_version_id = v.id order by created_at desc, id limit 1), 'pending') review,
         coalesce((select json_agg(json_build_object('id', c.id, 'name_ar', c.name_ar, 'name_en', c.name_en, 'version', c.version, 'stage', c.stage,
           'decisions', (select count(*) from decisions d where d.strategy_version_id = c.id and exists (select 1 from passages p join source_versions sv on sv.id = p.source_version_id where sv.source_id = $1 and d.passages ? p.id::text)),
           'last', (select json_build_object('verdict', d.verdict, 'case_id', d.case_id, 'opportunity_id', d.opportunity_id, 'at', d.created_at) from decisions d where d.strategy_version_id = c.id order by d.created_at desc limit 1)) order by c.created_at)
           from strategy_rules sr join strategy_current c on c.id = sr.strategy_version_id where sr.knowledge_version_id = v.id), '[]') strategies
       from knowledge_items i join knowledge_versions v on v.item_id = i.id
       where i.kind in ('rule', 'exception') and i.archived_at is null and exists (select 1 from citations x join source_versions sv on sv.id = x.source_version_id where x.knowledge_version_id = v.id and sv.source_id = $1)
         and (v.version = (select max(version) from knowledge_versions z where z.item_id = i.id) or exists (select 1 from strategy_rules sr where sr.knowledge_version_id = v.id))
       order by i.created_at, v.version`,
      [id],
    );
    return { source, versions, passages: parts, used, media, chain };
  },
  item: async (q, space, id) => {
    const item = need(await q('select * from knowledge_current where id = $1 and space = $2', [id, space]));
    const versions = await q(
      `select v.*, coalesce((select json_agg(r order by r.created_at desc) from reviews r where r.knowledge_version_id = v.id), '[]') reviews,
       coalesce((select json_agg(json_build_object('quote', c.quote, 'start', c.start_off, 'end', c.end_off, 'source_id', s.id, 'title', s.title, 'author', s.author, 'speaker', s.speaker, 'version', sv.version, 'locator', (select p.locator from passages p where p.source_version_id = c.source_version_id and p.start_off <= c.start_off and p.end_off > c.start_off limit 1)) order by c.start_off) from citations c join source_versions sv on sv.id = c.source_version_id join sources s on s.id = sv.source_id where c.knowledge_version_id = v.id), '[]') citations
       from knowledge_versions v where item_id = $1 order by version desc`,
      [id],
    );
    const attempts = await q(
      'select a.correct, a.total, a.created_at from quiz_attempts a join knowledge_versions v on v.id = a.knowledge_version_id where v.item_id = $1 order by a.created_at desc limit 5',
      [id],
    );
    const strategies = await q(
      'select distinct c.id, c.name_ar strategy_ar, c.name_en strategy_en, c.version strategy_version, c.stage, c.scope from strategy_rules r join knowledge_versions v on v.id = r.knowledge_version_id join strategy_current c on c.id = r.strategy_version_id where v.item_id = $1',
      [id],
    );
    return { item, versions, attempts, strategies, connected: await connected(q, space, id) };
  },
  connection: async (q, space, id) => {
    const connection = need(await q('select * from connections where id = $1 and space = $2', [id, space]));
    const routes = await q('select exchange_id, mode, primary_id, fallback_id from routes where primary_id = $1 or fallback_id = $1', [id]);
    const incidents = (await list(q, space, 'incidents', { filters: { platform: id }, size: 20 })).rows;
    const aliases = await q(
      'select a.provider_symbol, i.symbol, i.exchange_id, i.id from instrument_aliases a join instruments i on i.id = a.instrument_id where a.connection_id = $1 order by 1',
      [id],
    );
    const events = await q('select event_key, event_at, created_at, payload from webhook_events where connection_id = $1 order by created_at desc limit 20', [
      id,
    ]);
    return { connection, routes, incidents, aliases, events };
  },
  opportunity: async (q, space, id) => {
    const o = need(
      await q<Row & { instrument_id: string; signal_at: Date; opens_at: Date; clock: Date }>(
        `select x.*, i.symbol, i.name_ar, i.name_en, i.exchange_id, i.currency, e.tz, r.mode, r.session_date, r.opens_at, r.closes_at, r.clock, r.status run_status, v.name_ar strategy_ar, v.name_en strategy_en, v.version strategy_version, v.spec, v.kind strategy_kind, v.author_label, v.author_kind
         from opportunities x join instruments i on i.id = x.instrument_id join exchanges e on e.id = i.exchange_id join session_runs r on r.id = x.run_id join strategy_current v on v.id = x.strategy_version_id where x.id = $1 and x.space = $2`,
        [id, space],
      ),
    );
    const events = await q('select state, reason, params, at from opportunity_events where opportunity_id = $1 order by at, created_at', [id]);
    const decisions = await q<Row & { passages: string[] }>('select * from decisions where opportunity_id = $1 order by created_at', [id]);
    const orders = await q(
      'select side, qty, status, reason, price, fee, slippage, requested_at, filled_at from orders where opportunity_id = $1 order by requested_at',
      [id],
    );
    const position = (await q('select * from positions where opportunity_id = $1', [id]))[0] ?? null;
    const findings = await q('select f.* from findings f join decisions d on d.id = f.decision_id where d.opportunity_id = $1', [id]);
    return {
      opportunity: o,
      events,
      decisions,
      orders,
      position,
      findings,
      passages: await passages(q, [...new Set(decisions.flatMap((d) => d.passages))]),
      candles: await chart(q, o.instrument_id, o.opens_at, o.clock, o.clock),
    };
  },
  session: async (q, space, id) => {
    const session = need(
      await q(
        'select x.*, e.name_ar, e.name_en, e.currency, e.tz, e.calendar_status, e.synthetic, b.display_name runner, b.grant_ref is not null by_agent from session_runs x join exchanges e on e.id = x.exchange_id left join agent_run_attribution b on b.run_id = x.id where x.id = $1 and x.space = $2',
        [id, space],
      ),
    );
    const watch = (await list(q, space, 'watch', { filters: { run: id }, size: 200 })).rows;
    const opportunities = (await list(q, space, 'opportunities', { filters: { run: id }, size: 200 })).rows;
    const incidents = (await list(q, space, 'incidents', { filters: { run: id }, size: 100 })).rows;
    const shadow = await q(
      "select d.id, d.verdict, d.reason, d.params, d.cutoff, i.symbol, v.name_ar strategy_ar, v.name_en strategy_en, v.version strategy_version from decisions d join instruments i on i.id = d.instrument_id join strategy_current v on v.id = d.strategy_version_id where d.run_id = $1 and d.track = 'shadow' order by d.cutoff",
      [id],
    );
    const [review] = await q('select followed, note, created_at from session_reviews where run_id = $1', [id]);
    const trades = await q(
      'select p.id, p.opportunity_id, i.symbol, p.entry, p.exit, p.exit_reason, p.net, p.opened_at, p.closed_at from positions p join instruments i on i.id = p.instrument_id where p.closed_at is not null and (p.exit_run_id = $1 or p.exit_run_id is null and p.opportunity_id in (select o.id from opportunities o where o.run_id = $1)) order by p.closed_at',
      [id],
    );
    return { session, watch, opportunities, incidents, shadow, review: review ?? null, trades };
  },
  strategy: async (q, space, id) => {
    const version = need(await q<Row & { strategy_id: string; spec: unknown }>('select * from strategy_current where id = $1 and space = $2', [id, space]));
    const siblings = await q('select id, version strategy_version, stage, created_at from strategy_current where strategy_id = $1 order by version desc', [
      version.strategy_id,
    ]);
    const parents = await q(
      'select l.diff, c.id, c.name_ar strategy_ar, c.name_en strategy_en, c.version strategy_version, c.kind, c.stage from strategy_lineage l join strategy_current c on c.id = l.parent_id where l.version_id = $1',
      [id],
    );
    const children = await q(
      'select c.id, c.name_ar strategy_ar, c.name_en strategy_en, c.version strategy_version, c.kind, c.stage from strategy_lineage l join strategy_current c on c.id = l.version_id where l.parent_id = $1',
      [id],
    );
    const stages = await q(
      'select stage, reason, params, experiment_id, actor, created_at from strategy_stages where version_id = $1 order by created_at desc',
      [id],
    );
    const results = await q(
      `select r.id, r.arm, r.outcome, r.outcome_params, r.metrics - 'spec' metrics, e.id experiment_id, e.name, e.split, e.trials, s.exchange_id, s.manifest->>'origin' origin, g.currency from experiment_results r join experiments e on e.id = r.experiment_id join snapshots s on s.id = e.snapshot_id join exchanges g on g.id = s.exchange_id where r.version_id = $1 order by r.created_at desc`,
      [id],
    );
    const paper = await q(
      "select i.exchange_id, i.currency, count(*) trades, sum(p.net) net, sum(p.fees) fees, min(p.opened_at) first, max(p.closed_at) last from positions p join instruments i on i.id = p.instrument_id join accounts a on a.id = p.account_id where p.strategy_version_id = $1 and a.purpose = 'main' and p.closed_at is not null group by 1, 2",
      [id],
    );
    const rules = await q(
      `select i.id, i.title_ar, i.title_en, v.version, coalesce((select verdict from reviews r where r.knowledge_version_id = v.id order by created_at desc limit 1), 'pending') review,
       (select json_agg(json_build_object('quote', c.quote, 'source_id', s.id, 'title', s.title, 'author', s.author)) from citations c join source_versions sv on sv.id = c.source_version_id join sources s on s.id = sv.source_id where c.knowledge_version_id = v.id) citations
       from strategy_rules sr join knowledge_versions v on v.id = sr.knowledge_version_id join knowledge_items i on i.id = v.item_id where sr.strategy_version_id = $1`,
      [id],
    );
    const observation = version.observation_id ? (await q('select * from observations where id = $1', [version.observation_id]))[0] : null;
    const activations = await q(
      'select a.exchange_id, a.version_id, a.reason, a.actor, a.created_at, c.version strategy_version, c.name_ar strategy_ar, c.name_en strategy_en from activations a left join strategy_current c on c.id = a.version_id where a.space = $1 and a.exchange_id = any(select jsonb_array_elements_text($2::jsonb)) order by a.created_at desc limit 20',
      [space, JSON.stringify((version.scope as { exchanges: string[] }).exchanges)],
    );
    const active = await q('select exchange_id, version_id from active_now where space = $1', [space]);
    return { version, siblings, parents, children, stages, results, paper, rules, observation, activations, active };
  },
  observation: async (q, space, id) => {
    const observation = need(await q('select * from observations where id = $1 and space = $2', [id, space]));
    return {
      observation,
      strategies: await q(
        'select id, name_ar strategy_ar, name_en strategy_en, version strategy_version, kind, stage from strategy_current where observation_id = $1',
        [id],
      ),
    };
  },
  experiment: async (q, space, id) => {
    const experiment = need(
      await q(
        'select x.*, s.name snapshot_name, s.content_hash, s.manifest, s.splits, s.exchange_id, g.currency, g.tz from experiments x join snapshots s on s.id = x.snapshot_id join exchanges g on g.id = s.exchange_id where x.id = $1 and x.space = $2',
        [id, space],
      ),
    );
    const results = await q(
      'select r.id, r.arm, r.version_id, r.metrics, r.equity, r.outcome, r.outcome_params, r.result_hash, v.name_ar strategy_ar, v.name_en strategy_en, v.version strategy_version, v.kind from experiment_results r left join strategy_current v on v.id = r.version_id where r.experiment_id = $1 order by r.created_at',
      [id],
    );
    return { experiment, results };
  },
  case: async (q, space, id) => {
    const row = need(
      await q(
        'select x.*, i.symbol, i.exchange_id, i.currency, e.tz from cases x join instruments i on i.id = x.instrument_id join exchanges e on e.id = i.exchange_id where x.id = $1 and x.space = $2',
        [id, space],
      ),
    );
    const decisions = await q<Row & { passages: string[] }>(
      'select d.*, v.name_ar strategy_ar, v.name_en strategy_en, v.version strategy_version from decisions d join strategy_current v on v.id = d.strategy_version_id where d.case_id = $1 order by d.created_at desc',
      [id],
    );
    const outcome = (await q('select * from case_outcomes where case_id = $1', [id]))[0] ?? null; // empty until a decision is stored
    const findings = await q('select f.* from findings f join decisions d on d.id = f.decision_id where d.case_id = $1 order by f.created_at desc', [id]);
    return { case: row, decisions, outcome, findings, passages: await passages(q, [...new Set(decisions.flatMap((d) => d.passages))]) };
  },
  task: async (q, space, id) => {
    const task = need(await q('select * from tasks where id = $1 and space = $2', [id, space]));
    if (task.kind === 'candles.import') task.input = { ...(task.input as Row), csv: '…' };
    const steps = await q(
      'select id, kind, status, block_code, error_code, output, updated_at from tasks where space = $1 and starts_with(idempotency_key, $2) order by created_at',
      [space, `step:${id}:`],
    );
    const events = await q('select code, params, created_at from task_events where task_id = $1 order by created_at', [id]);
    const costs = await q('select kind, usd, created_at from cost_entries where task_id = $1 order by created_at', [id]);
    const calls = await q(
      `select c.*, coalesce((select json_agg(json_build_object('id', p.id, 'ordinal', p.ordinal, 'title', s.title, 'version', v.version, 'included', m.included, 'reason', m.reason) order by p.ordinal) from model_passages m join passages p on p.id = m.passage_id join source_versions v on v.id = p.source_version_id join sources s on s.id = v.source_id where m.model_call_id = c.id), '[]') passages from model_calls c where c.task_id = $1`,
      [id],
    );
    return { task, steps, events, costs, calls };
  },
};
