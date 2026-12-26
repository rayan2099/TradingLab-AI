import 'server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { act, day, id, market, one, opt, owned, requestId, sandboxOnly, task, text, type Action, type Ctx } from './action-kit';
import { CONNECT_ACTIONS } from './connect';
import { QUOTE_ACTIONS } from './quote-pilot';
import { ApiError } from './db';
import { webhookSecret } from './auth';
import { LIBRARY_ACTIONS } from './library';
import { TRADE_ACTIONS } from './trade';
import { imageType, readLesson } from './lesson-file';
import { CRITERIA, LIMITS, ranged, simpleSpec, specDiff, stable, type Spec } from './spec';

async function storeText(c: Ctx, source: string, version: number, file: string, raw: string) {
  const { body, passages: p } = readLesson(file, raw);
  if (!p.length) throw new ApiError(422, 'source.no_text');
  const v = await one<{ id: string }>(c.q, 'insert into source_versions (space, source_id, version, body) values ($1, $2, $3, $4) returning id', [
    c.space,
    source,
    version,
    body,
  ]);
  await c.q(
    'insert into passages (space, source_version_id, ordinal, start_off, end_off, body, locator) select $1, $2, o, s, e, b, l from unnest($3::int[], $4::int[], $5::int[], $6::text[], $7::text[]) z(o, s, e, b, l)',
    [c.space, v.id, p.map((_, i) => i + 1), p.map((x) => x.start), p.map((x) => x.end), p.map((x) => x.body), p.map((x) => x.locator)],
  );
  return p.length;
}
async function cite(c: Ctx, version: string, sourceId: string, quote: string) {
  const s = await one<{ id: string; at: number }>(
    c.q,
    'select id, position($1 in body) at from source_versions where source_id = $2 and space = $3 order by version desc limit 1',
    [quote, sourceId, c.space],
  );
  if (!s.at) throw new ApiError(422, 'source.quote_not_found');
  await c.q('insert into citations (space, knowledge_version_id, source_version_id, start_off, end_off, quote) values ($1, $2, $3, $4, $5, $6)', [
    c.space,
    version,
    s.id,
    s.at - 1,
    s.at - 1 + [...quote].length,
    quote,
  ]);
}
const userLabel = async (c: Ctx) => (await c.q<{ n: string | null }>('select display_name n from profiles where user_id = $1', [c.user]))[0]?.n || 'owner';

const quiz = z
  .array(
    z.object({
      q_ar: text(500),
      q_en: opt(500),
      options_ar: z.array(text(200)).min(2).max(5),
      options_en: z.array(z.string().max(200)).default([]),
      answer: z.number().int().min(0).max(4),
      why_ar: text(500),
      why_en: opt(500),
    }),
  )
  .max(10)
  .default([]);
const content = z.object({
  interpretation: opt(4000),
  conditions: opt(4000),
  exceptions: opt(4000),
  needs_clarification: opt(4000),
  explain_ar: opt(8000),
  explain_en: opt(8000),
  good_ar: opt(2000),
  good_en: opt(2000),
  bad_ar: opt(2000),
  bad_en: opt(2000),
  mistakes_ar: z.array(z.string().max(300)).max(10).default([]),
  mistakes_en: z.array(z.string().max(300)).max(10).default([]),
  quiz,
});
const names = { name_ar: text(120), name_en: text(120) };
const explain = z.object({
  origin_ar: opt(1000),
  origin_en: opt(1000),
  works_ar: opt(1000),
  works_en: opt(1000),
  stops_ar: opt(1000),
  stops_en: opt(1000),
  falsify_ar: opt(1000),
  falsify_en: opt(1000),
  change_ar: opt(1000),
  change_en: opt(1000),
});

async function newVersion(
  c: Ctx,
  strategy: string,
  version: number,
  spec: Spec,
  exchange: string,
  why: unknown,
  parent: { id: string; spec: Spec } | null,
  rules: string[],
) {
  const v = await one<{ id: string }>(
    c.q,
    'insert into strategy_versions (space, strategy_id, version, spec, scope, explain, spec_hash) values ($1, $2, $3, $4, $5, $6, $7) returning id',
    [
      c.space,
      strategy,
      version,
      JSON.stringify(spec),
      JSON.stringify({ exchanges: [exchange], timeframes: [spec.tf] }),
      JSON.stringify(why),
      createHash('sha256').update(stable(spec)).digest('hex'),
    ],
  );
  if (parent)
    await c.q('insert into strategy_lineage (space, version_id, parent_id, diff) values ($1, $2, $3, $4)', [
      c.space,
      v.id,
      parent.id,
      JSON.stringify(specDiff(parent.spec, spec)),
    ]);
  for (const r of rules) await c.q('insert into strategy_rules (space, strategy_version_id, knowledge_version_id) values ($1, $2, $3)', [c.space, v.id, r]);
  await c.q("insert into strategy_stages (space, version_id, stage, reason, actor) values ($1, $2, 'hypothesis', 'created', 'owner')", [c.space, v.id]);
  return v.id;
}

export const ACTIONS: Record<string, Action> = {
  ...CONNECT_ACTIONS,
  ...QUOTE_ACTIONS,
  ...LIBRARY_ACTIONS,
  /* ---------------------------------------------------------------- agents */
  // The database checks the evidence again and orders this against running agent steps (tl.check_permission).
  'agent.permission': act(z.object({ id, active: z.boolean(), previous: id.nullable() }), async (c, i) => {
    const a = await one<{ latest: string | null }>(
      c.q,
      `select tl.agent_lock(a.owner_id, a.space, a.account_id, a.agent_key, a.version_key),
         (select id from agent_permissions p where p.assessment_id = a.id order by p.seq desc limit 1) latest
       from agent_assessments a where a.id = $1 and a.space = $2`,
      [i.id, c.space],
    );
    if (a.latest !== i.previous) throw new ApiError(409, 'task.wrong_state');
    return one<{ id: string }>(c.q, 'insert into agent_permissions (space, assessment_id, approved) values ($1, $2, $3) returning id', [
      c.space,
      i.id,
      i.active,
    ]);
  }),
  'agent.assess': act(
    z.object({ exchange_id: market, runtime: z.string().regex(/^(model|synthetic\.[a-z]+)$/), connection_id: id.optional(), requestId }),
    async (c, i) => {
      if (i.runtime !== 'model') sandboxOnly(c);
      else if (!i.connection_id) throw new ApiError(422, 'form.invalid');
      else await owned(c, 'connections', i.connection_id);
      const { requestId: r, ...input } = i;
      return task(c, 'agent.assess', input, `assess:${r}`);
    },
  ),
  'agent.session': act(z.object({ permission_id: id, exchange_id: market, date: day, speed: z.number().min(1).max(100000), requestId }), async (c, i) => {
    const { requestId: r, ...input } = i;
    await owned(c, 'agent_permissions', i.permission_id);
    return task(c, 'agent.session', input, `agent-session:${r}`);
  }),
  'agent.compare': act(
    z.object({
      exchange_id: market,
      dates: z.array(day).min(1).max(20),
      capital: z.number().positive().max(1e9),
      permission_ids: z.array(id).max(6),
      include_rules: z.boolean(),
      requestId,
    }),
    async (c, i) => {
      const { requestId: r, ...input } = i;
      if (i.permission_ids.length + Number(i.include_rules) < 2) throw new ApiError(422, 'compare.members');
      for (const p of i.permission_ids) await owned(c, 'agent_permissions', p);
      return task(c, 'agent.compare', input, `agent-compare:${r}`);
    },
  ),
  // Choosing who runs a schedule grants nothing: the permission is checked when the session starts and at every step after it.
  'agent.schedule': act(z.object({ exchange_id: market, permission_id: id.nullable() }), async (c, i) => {
    if (i.permission_id) await owned(c, 'agent_permissions', i.permission_id);
    await c.q(
      `insert into schedules (space, exchange_id, paused, grant_ref) values ($1, $2, true, $3) on conflict (owner_id, space, exchange_id) do update set grant_ref = excluded.grant_ref, updated_at = now()`,
      [c.space, i.exchange_id, i.permission_id],
    );
    return {};
  }),

  /* ---------------------------------------------------------------- sandbox */
  'sandbox.start': act(z.object({ requestId }), async (c, i) => {
    sandboxOnly(c);
    return task(c, 'sandbox.seed', {}, `seed:${i.requestId}`);
  }),
  'sandbox.reset': act(z.object({}), async (c) => {
    sandboxOnly(c);
    await c.q('select reset_sandbox()');
    return {};
  }),

  /* ---------------------------------------------------------------- library */
  'source.add': act(
    z
      .object({
        title: text(300),
        author: text(200),
        origin: text(500),
        url: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).default(''),
        rights: z.enum(['owned', 'licensed', 'permitted', 'public_domain', 'unknown']),
        speaker: z.enum(['original', 'third_party']).default('original'),
        lang: z.enum(['ar', 'en']).default('ar'),
        body: z.string().max(500000).default(''),
        file: opt(200), // the name decides how the text is read: subtitles keep their times
        missing_note: opt(500),
      })
      .refine((x) => x.body.trim() || x.missing_note, { message: 'body' }),
    async (c, i) => {
      const has = i.body.trim().length > 0;
      if (has && i.file) {
        // sending the same files again adds nothing
        const [old] = await c.q<{ id: string }>(
          'select s.id from source_versions v join sources s on s.id = v.source_id where v.space = $1 and s.author = $2 and s.archived_at is null and v.checksum = $3 limit 1',
          [c.space, i.author, createHash('sha256').update(readLesson(i.file, i.body).body).digest('hex')],
        );
        if (old) return { id: old.id, repeated: true };
      }
      const s = await one<{ id: string }>(
        c.q,
        'insert into sources (space, title, author, origin, url, rights, speaker, lang, availability, missing_note) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id',
        [c.space, i.title, i.author, i.origin, i.url || null, i.rights, i.speaker, i.lang, has ? 'stored' : 'missing', i.missing_note || null],
      );
      let passages = 0;
      if (has) passages = await storeText(c, s.id, 1, i.file, i.body);
      return { id: s.id, passages };
    },
  ),
  'source.revise': act(z.object({ id, body: z.string().min(1).max(500000) }), async (c, i) => {
    await owned(c, 'sources', i.id);
    const { n } = await one<{ n: number }>(c.q, 'select coalesce(max(version), 0) + 1 n from source_versions where source_id = $1', [i.id]);
    await storeText(c, i.id, n, '', i.body);
    await c.q("update sources set availability = 'stored', missing_note = null where id = $1", [i.id]);
    return { version: n };
  }),
  'media.add': act(
    z
      .object({
        source_id: id,
        kind: z.enum(['image', 'video', 'audio']),
        caption: text(1000),
        url: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).default(''),
        at: z.union([z.literal(''), z.string().regex(/^(\d{1,2}:)?\d{1,3}:\d{2}$/)]).default(''),
        passage: z.number().int().min(1).optional(),
        data: z.string().max(2_800_000).default(''), // base64
      })
      .refine((x) => (x.data ? x.kind === 'image' : x.url), { message: 'url' }),
    async (c, i) => {
      await owned(c, 'sources', i.source_id);
      if (i.passage)
        await one(
          c.q,
          'select 1 from passages p join source_versions v on v.id = p.source_version_id where v.source_id = $1 and p.ordinal = $2 order by v.version desc limit 1',
          [i.source_id, i.passage],
        );
      const bytes = i.data ? Buffer.from(i.data, 'base64') : null;
      const mime = bytes && imageType(bytes);
      if (bytes && (!mime || bytes.length > 2_000_000)) throw new ApiError(422, 'media.not_image');
      const sum = bytes && createHash('sha256').update(bytes).digest('hex');
      if (sum) {
        const [old] = await c.q<{ id: string }>('select id from source_media where source_id = $1 and space = $2 and checksum = $3', [
          i.source_id,
          c.space,
          sum,
        ]);
        if (old) return { id: old.id, repeated: true };
      }
      const at = i.at ? i.at.split(':').reduce((a, x) => a * 60 + Number(x), 0) : null;
      return one(
        c.q,
        'insert into source_media (space, source_id, kind, caption, url, at_seconds, passage_ordinal, mime, data, checksum) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id',
        [c.space, i.source_id, i.kind, i.caption, i.url || null, at, i.passage ?? null, mime, bytes, sum],
      );
    },
  ),
  'media.remove': act(z.object({ id }), async (c, i) => {
    await owned(c, 'source_media', i.id);
    await c.q('delete from source_media where id = $1', [i.id]);
    return {};
  }),
  'source.archive': act(z.object({ id, archived: z.boolean() }), async (c, i) => {
    await owned(c, 'sources', i.id);
    await c.q('update sources set archived_at = case when $2 then now() end where id = $1', [i.id, i.archived]);
    return {};
  }),
  'item.add': act(
    z.object({
      kind: z.enum(['lesson', 'concept', 'rule', 'exception', 'hypothesis']),
      title_ar: text(200),
      title_en: text(200),
      category: text(60).default('general'),
      content,
      source_id: id.optional(),
      quote: opt(4000),
    }),
    async (c, i) => {
      if (i.kind === 'rule' && (!i.source_id || !i.quote)) throw new ApiError(422, 'rule.needs_quote');
      const item = await one<{ id: string }>(
        c.q,
        'insert into knowledge_items (space, kind, title_ar, title_en, category) values ($1,$2,$3,$4,$5) returning id',
        [c.space, i.kind, i.title_ar, i.title_en, i.category],
      );
      const v = await one<{ id: string }>(
        c.q,
        "insert into knowledge_versions (space, item_id, version, content, author_kind, author_label) values ($1, $2, 1, $3, 'user', $4) returning id",
        [c.space, item.id, JSON.stringify(i.content), await userLabel(c)],
      );
      if (i.source_id && i.quote) await cite(c, v.id, i.source_id, i.quote);
      return { id: item.id };
    },
  ),
  'item.revise': act(z.object({ id, content, change_reason: text(500), quote: opt(4000), source_id: id.optional() }), async (c, i) => {
    const old = await one<{ version_id: string; version: number; kind: string; content: object }>(
      c.q,
      'select version_id, version, kind, content from knowledge_current where id = $1 and space = $2',
      [i.id, c.space],
    );
    const v = await one<{ id: string }>(
      c.q,
      "insert into knowledge_versions (space, item_id, version, content, author_kind, author_label, change_reason) values ($1,$2,$3,$4,'user',$5,$6) returning id",
      [c.space, i.id, old.version + 1, JSON.stringify({ ...old.content, ...i.content }), await userLabel(c), i.change_reason],
    );
    if (i.source_id && i.quote) await cite(c, v.id, i.source_id, i.quote);
    else
      await c.q(
        'insert into citations (space, knowledge_version_id, source_version_id, start_off, end_off, quote) select space, $1, source_version_id, start_off, end_off, quote from citations where knowledge_version_id = $2',
        [v.id, old.version_id],
      );
    return { version: old.version + 1 };
  }),
  'item.review': act(z.object({ version_id: id, verdict: z.enum(['accepted', 'rejected', 'needs_work']), reason: text(1000) }), async (c, i) => {
    const v = await one<{ kind: string; cites: number }>(
      c.q,
      'select i.kind, (select count(*) from citations c where c.knowledge_version_id = v.id) cites from knowledge_versions v join knowledge_items i on i.id = v.item_id where v.id = $1 and v.space = $2',
      [i.version_id, c.space],
    );
    if (v.kind === 'rule' && i.verdict === 'accepted' && !v.cites) throw new ApiError(422, 'rule.needs_quote');
    await c.q('insert into reviews (space, knowledge_version_id, verdict, reason, reviewer) values ($1,$2,$3,$4,$5)', [
      c.space,
      i.version_id,
      i.verdict,
      i.reason,
      await userLabel(c),
    ]);
    return {};
  }),
  'item.archive': act(z.object({ id, archived: z.boolean() }), async (c, i) => {
    await owned(c, 'knowledge_items', i.id);
    await c.q('update knowledge_items set archived_at = case when $2 then now() end where id = $1', [i.id, i.archived]);
    return {};
  }),
  'conflict.add': act(
    z.object({ a: id, b: id, note: text(1000) }).refine((x) => x.a !== x.b),
    async (c, i) => {
      const v = (x: string) => one<{ version_id: string }>(c.q, 'select version_id from knowledge_current where id = $1 and space = $2', [x, c.space]);
      await c.q('insert into conflicts (space, a_version_id, b_version_id, note) values ($1,$2,$3,$4)', [
        c.space,
        (await v(i.a)).version_id,
        (await v(i.b)).version_id,
        i.note,
      ]);
      return {};
    },
  ),
  'conflict.resolve': act(z.object({ id, resolution: text(1000) }), async (c, i) => {
    await owned(c, 'conflicts', i.id);
    await c.q('update conflicts set resolution = $2, resolved_at = now() where id = $1', [i.id, i.resolution]);
    return {};
  }),
  'quiz.submit': act(z.object({ version_id: id, answers: z.array(z.number().int().min(0).max(4)).max(10) }), async (c, i) => {
    const v = await one<{ content: { quiz?: { answer: number }[] } }>(c.q, 'select content from knowledge_versions where id = $1 and space = $2', [
      i.version_id,
      c.space,
    ]);
    const qz = v.content.quiz ?? [];
    if (!qz.length || qz.length !== i.answers.length) throw new ApiError(422, 'form.invalid');
    const correct = qz.filter((x, k) => x.answer === i.answers[k]).length;
    await c.q('insert into quiz_attempts (space, knowledge_version_id, answers, correct, total) values ($1,$2,$3,$4,$5)', [
      c.space,
      i.version_id,
      JSON.stringify(i.answers),
      correct,
      qz.length,
    ]);
    return { correct, total: qz.length };
  }),
  'rule.extract': act(z.object({ source_id: id, requestId }), async (c, i) => {
    const v = await one<{ id: string }>(c.q, 'select id from source_versions where source_id = $1 and space = $2 order by version desc limit 1', [
      i.source_id,
      c.space,
    ]);
    return task(c, 'rule.extract', { source_version_id: v.id }, `extract:${i.requestId}`);
  }),

  /* ---------------------------------------------------------------- agent */
  'assignment.add': act(z.object({ text: text(4000), replaces: id.optional(), requestId }), async (c, i) => {
    if (i.replaces)
      // a clearer wording takes the place of the one that could not be read; work that already started is left alone
      await c.q(
        "update tasks set status = 'cancelled', updated_at = now() where id = $1 and space = $2 and kind = 'assignment' and status = 'blocked' and not checkpoint ? 'steps'",
        [i.replaces, c.space],
      );
    return task(c, 'assignment', { text: i.text }, `assign:${i.requestId}`, { title: i.text.slice(0, 140) });
  }),
  'task.control': act(z.object({ id, op: z.enum(['pause', 'resume', 'cancel', 'retry']) }), async (c, i) => {
    const t = await one<{ status: string }>(c.q, 'select status from tasks where id = $1 and space = $2 for update', [i.id, c.space]);
    const allowed = { pause: ['queued', 'running'], resume: ['paused'], cancel: ['queued', 'running', 'paused', 'blocked'], retry: ['failed', 'blocked'] }[
      i.op
    ];
    if (!allowed.includes(t.status)) throw new ApiError(409, 'task.wrong_state');
    const to = { pause: 'paused', resume: 'queued', cancel: 'cancelled', retry: 'queued' }[i.op];
    await c.q('update tasks set status = $2, run_after = now(), block_code = null, max_attempts = max_attempts + $3, updated_at = now() where id = $1', [
      i.id,
      to,
      i.op === 'retry' ? 3 : 0,
    ]);
    await c.q('insert into task_events (space, task_id, code) values ($1, $2, $3)', [c.space, i.id, `user_${i.op}`]);
    if (i.op === 'cancel')
      // cancelling an assignment also stops the step it is waiting for
      await c.q(
        "with x as (update tasks set status = 'cancelled', updated_at = now() where space = $1 and starts_with(idempotency_key, $2) and status in ('queued', 'running', 'paused', 'blocked') returning id) insert into task_events (space, task_id, code) select $1, id, 'user_cancel' from x",
        [c.space, `step:${i.id}:`],
      );
    return {};
  }),
  'schedule.set': act(z.object({ exchange_id: market, paused: z.boolean() }), async (c, i) => {
    await c.q(
      'insert into schedules (space, exchange_id, paused) values ($1, $2, $3) on conflict (owner_id, space, exchange_id) do update set paused = excluded.paused, once = false, next_run_at = null, updated_at = now()',
      [c.space, i.exchange_id, i.paused],
    );
    return {};
  }),
  'session.start': act(z.object({ exchange_id: market, date: day, speed: z.number().min(1).max(100000), requestId }), async (c, i) =>
    task(c, 'session.start', { exchange_id: i.exchange_id, date: i.date, speed: i.speed }, `session:${i.exchange_id}:${i.requestId}`),
  ),
  'session.control': act(
    z.object({ id, op: z.enum(['pause', 'resume', 'cancel', 'speed']), speed: z.number().min(1).max(100000).optional() }),
    async (c, i) => {
      const r = await one<{ status: string; mode: string }>(c.q, 'select status, mode from session_runs where id = $1 and space = $2 for update', [
        i.id,
        c.space,
      ]);
      if (i.op === 'resume') {
        const [external] = await c.q('select 1 from agent_run_attribution where run_id=$1 and space=$2 and grant_ref is not null', [i.id, c.space]);
        // an agent continues only after the worker has read its permission again
        if (external && r.status === 'paused') return task(c, 'agent.resume', { session_id: i.id }, `agent-resume:${i.id}:${Date.now()}`);
      }
      if (!(i.op === 'resume' ? ['paused'] : ['running', 'paused']).includes(r.status)) throw new ApiError(409, 'task.wrong_state');
      if (i.op === 'cancel') {
        const [p] = await c.q('select 1 from positions p join opportunities o on o.id = p.opportunity_id where o.run_id = $1 and p.closed_at is null', [i.id]);
        if (p) throw new ApiError(409, 'session.position_open');
      }
      if (i.op === 'speed') await c.q('update session_runs set speed = $2, wall_at = now() where id = $1', [i.id, i.speed ?? 300]);
      else
        await c.q('update session_runs set status = $2, wall_at = now() where id = $1', [
          i.id,
          { pause: 'paused', resume: 'running', cancel: 'cancelled' }[i.op],
        ]);
      return {};
    },
  ),

  /* ---------------------------------------------------------------- markets */
  'connection.add': act(
    z.object({ provider_key: z.enum(['synthetic_alpha', 'synthetic_beta', 'file_import', 'webhook_alerts']), name: text(80), requestId }),
    async (c, i) => {
      if (i.provider_key.startsWith('synthetic')) sandboxOnly(c);
      const [dup] = await c.q(
        "select id from connections where space = $1 and provider_key = $2 and status <> 'disconnected' and provider_key like 'synthetic%'",
        [c.space, i.provider_key],
      );
      if (dup) throw new ApiError(409, 'db.duplicate');
      const kind = i.provider_key === 'webhook_alerts' ? 'alerts' : 'market_data';
      const r = await one<{ id: string }>(c.q, 'insert into connections (space, provider_key, name, kind) values ($1,$2,$3,$4) returning id', [
        c.space,
        i.provider_key,
        i.name,
        kind,
      ]);
      return { id: r.id, ...(await task(c, 'connection.test', { connection_id: r.id }, `test:${i.requestId}`)) };
    },
  ),
  'connection.test': act(z.object({ id, requestId }), async (c, i) => {
    await owned(c, 'connections', i.id);
    return task(c, 'connection.test', { connection_id: i.id }, `test:${i.requestId}`);
  }),
  'connection.set': act(z.object({ id, op: z.enum(['suspend', 'resume', 'break', 'repair']) }), async (c, i) => {
    const now = await one<{ status: string }>(c.q, 'select status from connections where id = $1 and space = $2', [i.id, c.space]);
    if (now.status === 'disconnected') throw new ApiError(409, 'connect.disconnected');
    if (i.op === 'break' || i.op === 'repair') {
      sandboxOnly(c);
      await c.q('update connections set fault = $2 where id = $1', [i.id, i.op === 'break']);
    } else await c.q('update connections set status = $2 where id = $1', [i.id, { suspend: 'suspended', resume: 'not_tested' }[i.op]]);
    if (i.op === 'resume' || i.op === 'repair') await task(c, 'connection.test', { connection_id: i.id }, `test:${i.id}:${Date.now()}`);
    return {};
  }),
  'webhook.secret': act(z.object({ id }), async (c, i) => {
    const r = await one<{ kind: string }>(c.q, 'select kind from connections where id = $1 and space = $2', [i.id, c.space]);
    if (r.kind !== 'alerts') throw new ApiError(422, 'form.invalid');
    return { secret: webhookSecret(c.user, c.space, i.id), path: `/api/webhooks/alerts/${c.user}/${c.space}/${i.id}` };
  }),
  'instrument.add': act(
    z.object({
      exchange_id: market,
      symbol: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9.\-/]{1,20}$/),
      name_ar: text(120),
      name_en: text(120),
      tick: z.number().positive().optional(),
      lot: z.number().positive().optional(),
    }),
    async (c, i) => {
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
    },
  ),
  'candles.import': act(
    z.object({ connection_id: id, instrument_id: id, tf: z.enum(['5m', '1d']), csv: z.string().min(10).max(2_500_000), requestId }),
    async (c, i) => {
      const { requestId: key, ...input } = i;
      return task(c, 'candles.import', input, `import:${key}`);
    },
  ),
  'fx.add': act(
    z
      .object({ base: z.string().regex(/^[A-Z]{3}$/), quote: z.string().regex(/^[A-Z]{3}$/), rate: z.number().positive(), as_of: day, source: text(200) })
      .refine((x) => x.base !== x.quote),
    async (c, i) => {
      await c.q('insert into fx_rates (space, base, quote, rate, as_of, source) values ($1,$2,$3,$4,$5,$6)', [
        c.space,
        i.base,
        i.quote,
        i.rate,
        i.as_of,
        i.source,
      ]);
      return {};
    },
  ),

  /* ---------------------------------------------------------------- cases and mistakes */
  'case.decide': act(z.object({ case_id: id, version_id: id, declared_version_id: id.optional(), requestId }), async (c, i) => {
    const { requestId: key, ...input } = i;
    return task(c, 'case.decide', input, `case:${key}`);
  }),
  'case.build': act(z.object({ instrument_id: id, cutoff: z.iso.datetime({ offset: true }), requestId }), async (c, i) =>
    task(c, 'case.build', { instrument_id: i.instrument_id, cutoff: i.cutoff }, `build:${i.requestId}`),
  ),
  'finding.add': act(
    z.object({ decision_id: id, category: z.enum(['data', 'retrieval', 'understanding', 'application', 'risk', 'simulation']), note: text(2000) }),
    async (c, i) =>
      one(c.q, 'insert into findings (space, decision_id, category, note, author) values ($1,$2,$3,$4,$5) returning id', [
        c.space,
        i.decision_id,
        i.category,
        i.note,
        await userLabel(c),
      ]),
  ),
  'finding.retest': act(z.object({ id, version_id: id, requestId }), async (c, i) => {
    const f = await one<{ case_id: string | null }>(
      c.q,
      'select d.case_id from findings f join decisions d on d.id = f.decision_id where f.id = $1 and f.space = $2',
      [i.id, c.space],
    );
    if (!f.case_id) throw new ApiError(409, 'finding.case_only');
    return task(c, 'case.retest', { case_id: f.case_id, version_id: i.version_id, finding_id: i.id }, `retest:${i.requestId}`);
  }),

  /* ---------------------------------------------------------------- strategies */
  'strategy.create': act(
    z.object({
      kind: z.enum(['baseline', 'adapted', 'independent']),
      ...names,
      exchange_id: market,
      spec: simpleSpec,
      explain,
      rule_ids: z.array(id).max(10).default([]),
      parent_id: id.optional(),
      observation_id: id.optional(),
    }),
    async (c, i) => {
      if (i.kind === 'baseline' && !i.rule_ids.length) throw new ApiError(422, 'strategy.baseline_needs_rule');
      if (i.kind === 'adapted' && !i.parent_id) throw new ApiError(422, 'strategy.needs_parent');
      const rules: string[] = [];
      for (const r of i.rule_ids) {
        const [v] = await c.q<{ id: string }>("select id from approved_versions where item_id = $1 and space = $2 and kind = 'rule'", [r, c.space]);
        if (!v) throw new ApiError(422, 'lab.rule_not_accepted');
        rules.push(v.id);
      }
      const parent = i.parent_id
        ? await one<{ id: string; spec: Spec }>(c.q, 'select id, spec from strategy_versions where id = $1 and space = $2', [i.parent_id, c.space])
        : null;
      const s = await one<{ id: string }>(
        c.q,
        "insert into strategies (space, kind, name_ar, name_en, author_kind, author_label, observation_id) values ($1,$2,$3,$4,'user',$5,$6) returning id",
        [c.space, i.kind, i.name_ar, i.name_en, await userLabel(c), i.observation_id ?? null],
      );
      return { id: await newVersion(c, s.id, 1, i.spec as Spec, i.exchange_id, i.explain, parent, rules) };
    },
  ),
  'strategy.version': act(z.object({ from_id: id, spec: simpleSpec, change_ar: text(1000), change_en: opt(1000) }), async (c, i) => {
    const p = await one<{ id: string; strategy_id: string; spec: Spec; scope: { exchanges: string[] }; explain: object }>(
      c.q,
      'select * from strategy_versions where id = $1 and space = $2',
      [i.from_id, c.space],
    );
    if (stable(p.spec) === stable(i.spec)) throw new ApiError(422, 'strategy.no_change');
    const { n } = await one<{ n: number }>(c.q, 'select max(version) + 1 n from strategy_versions where strategy_id = $1', [p.strategy_id]);
    const rules = await c.q<{ k: string }>('select knowledge_version_id k from strategy_rules where strategy_version_id = $1', [p.id]);
    return {
      id: await newVersion(
        c,
        p.strategy_id,
        n,
        i.spec as Spec,
        p.scope.exchanges[0],
        { ...p.explain, change_ar: i.change_ar, change_en: i.change_en || i.change_ar },
        p,
        rules.map((r) => r.k),
      ),
    };
  }),
  'strategy.activate': act(z.object({ version_id: id.nullable(), exchange_id: market, reason: text(500) }), async (c, i) => {
    await c.q('insert into activations (space, exchange_id, version_id, reason, actor) values ($1,$2,$3,$4,$5)', [
      c.space,
      i.exchange_id,
      i.version_id,
      i.reason,
      'owner',
    ]);
    return {};
  }),
  'strategy.stage': act(z.object({ version_id: id, stage: z.enum(['approved', 'suspended', 'rejected', 'paper']), reason: text(500) }), async (c, i) => {
    const v = await one<{ stage: string }>(c.q, 'select stage from strategy_current where id = $1 and space = $2', [i.version_id, c.space]);
    // approval needs an earlier pass; lifting a suspension needs one too
    const passed = await c.q("select 1 from strategy_stages where version_id = $1 and stage = 'paper'", [i.version_id]);
    if ((i.stage === 'approved' && v.stage !== 'paper') || (i.stage === 'paper' && !(v.stage === 'suspended' && passed.length)))
      throw new ApiError(409, 'strategy.not_eligible');
    await c.q("insert into strategy_stages (space, version_id, stage, reason, params, actor) values ($1,$2,$3,'owner_decision',$4,'owner')", [
      c.space,
      i.version_id,
      i.stage,
      JSON.stringify({ note: i.reason }),
    ]);
    return {};
  }),
  'observation.add': act(z.object({ note: text(2000), requestId }), async (c, i) =>
    one(
      c.q,
      "insert into observations (space, note, author_kind, dedupe_key) values ($1,$2,'user',$3) on conflict (owner_id, space, dedupe_key) do update set dedupe_key = excluded.dedupe_key returning id",
      [c.space, i.note, i.requestId],
    ),
  ),
  'discover.start': act(z.object({ exchange_id: market, requestId }), async (c, i) =>
    task(c, 'strategy.discover', { exchange_id: i.exchange_id }, `discover:${i.requestId}`, { exploration: true }),
  ),

  /* ---------------------------------------------------------------- lab */
  'snapshot.build': act(
    z.object({ exchange_id: market, name: text(120), from: day, to: day, requestId }).refine((x) => x.from < x.to),
    async (c, i) => {
      const { requestId: key, ...input } = i;
      return task(c, 'snapshot.build', input, `snap:${key}`);
    },
  ),
  'experiment.run': act(
    z.object({
      name: text(120),
      snapshot_id: id,
      split: z.enum(['dev', 'validation', 'final']),
      version_ids: z.array(id).min(1).max(6),
      baseline_id: id.optional(),
      requestId,
    }),
    async (c, i) => {
      const { requestId: key, ...input } = i;
      return task(c, 'experiment.run', input, `exp:${key}`);
    },
  ),
  'criteria.set': act(z.object({ exchange_id: market, spec: ranged(CRITERIA) }), async (c, i) => {
    const { n } = await one<{ n: number }>(c.q, 'select coalesce(max(version), 0) + 1 n from criteria where space = $1 and exchange_id = $2', [
      c.space,
      i.exchange_id,
    ]);
    await c.q('insert into criteria (space, version, exchange_id, spec, approved_by) values ($1,$2,$3,$4,$5)', [
      c.space,
      n,
      i.exchange_id,
      JSON.stringify(i.spec),
      await userLabel(c),
    ]);
    return { version: n };
  }),

  /* ---------------------------------------------------------------- portfolio and risk */
  'policy.set': act(z.object({ exchange_id: market, limits: ranged(LIMITS) }), async (c, i) => {
    const { n } = await one<{ n: number }>(c.q, 'select coalesce(max(version), 0) + 1 n from risk_policies where space = $1 and exchange_id = $2', [
      c.space,
      i.exchange_id,
    ]);
    await c.q('insert into risk_policies (space, version, exchange_id, limits, approved_by) values ($1,$2,$3,$4,$5)', [
      c.space,
      n,
      i.exchange_id,
      JSON.stringify(i.limits),
      await userLabel(c),
    ]);
    return { version: n };
  }),
  'account.add': act(
    z.object({
      exchange_id: market,
      name: text(80),
      cash: z.number().positive().max(1e9),
      fee_bps: z.number().min(0).max(500),
      min_fee: z.number().min(0).max(1000),
      slippage_bps: z.number().min(0).max(500),
    }),
    async (c, i) => {
      const e = await one<{ currency: string; synthetic: boolean }>(c.q, 'select currency, synthetic from exchanges where id = $1', [i.exchange_id]);
      if (e.synthetic !== (c.space === 'sandbox')) throw new ApiError(422, 'space.wrong_market');
      const a = await one<{ id: string }>(c.q, 'insert into accounts (space, exchange_id, name, currency, costs) values ($1,$2,$3,$4,$5) returning id', [
        c.space,
        i.exchange_id,
        i.name,
        e.currency,
        JSON.stringify({ fee_bps: i.fee_bps, min_fee: i.min_fee, slippage_bps: i.slippage_bps }),
      ]);
      await c.q("insert into ledger (space, account_id, kind, amount, at, note, idempotency_key) values ($1,$2,'deposit',$3,now(),'opening',$4)", [
        c.space,
        a.id,
        i.cash,
        `open:${a.id}`,
      ]);
      return { id: a.id };
    },
  ),
  'cash.move': act(z.object({ account_id: id, amount: z.number().refine((x) => x !== 0 && Math.abs(x) <= 1e9), requestId }), async (c, i) => {
    const { cash } = await one<{ cash: number }>(c.q, 'select coalesce(sum(amount), 0) cash from ledger where account_id = $1 and space = $2', [
      i.account_id,
      c.space,
    ]);
    if (cash + i.amount < 0) throw new ApiError(409, 'risk.not_enough_cash');
    await c.q('insert into ledger (space, account_id, kind, amount, at, idempotency_key) values ($1,$2,$3,$4,now(),$5)', [
      c.space,
      i.account_id,
      i.amount > 0 ? 'deposit' : 'withdrawal',
      i.amount,
      i.requestId,
    ]);
    return {};
  }),
  'kill.set': act(z.object({ connection_id: id.nullable(), active: z.boolean(), reason: text(500) }), async (c, i) => {
    await c.q('insert into kill_switches (space, connection_id, active, reason, actor) values ($1,$2,$3,$4,$5)', [
      c.space,
      i.connection_id,
      i.active,
      i.reason,
      await userLabel(c),
    ]);
    return {};
  }),
  ...TRADE_ACTIONS,
  'review.save': act(
    z.object({ run_id: id, followed: z.enum(['yes', 'partly', 'no']), note: opt(2000), follow_up: opt(500), due: day.optional() }),
    async (c, i) => {
      await owned(c, 'session_runs', i.run_id);
      await c.q(
        "insert into session_reviews (space, run_id, followed, note) values ($1, $2, $3, $4) on conflict (owner_id, space, run_id) do update set created_at = case when session_reviews.followed = 'skipped' then now() else session_reviews.created_at end, followed = excluded.followed, note = excluded.note",
        [c.space, i.run_id, i.followed, i.note],
      );
      if (i.follow_up && !i.due) throw new ApiError(400, 'form.invalid');
      if (i.follow_up) await c.q('insert into follow_ups (space, body, due, run_id) values ($1, $2, $3, $4)', [c.space, i.follow_up, i.due, i.run_id]);
      return {};
    },
  ),
  /** Older sessions the owner does not want to go through one by one. The latest of each market stays open. */
  'review.skip': act(z.object({}), async (c) => {
    const r = await c.q(
      `insert into session_reviews (space, run_id, followed) select $1, x.id, 'skipped' from
         (select r.id, row_number() over (partition by r.exchange_id order by r.session_date desc, r.created_at desc) n from session_runs r where r.space = $1 and r.account_id is null and r.status = 'done') x
       where x.n > 1 on conflict (owner_id, space, run_id) do nothing returning id`,
      [c.space],
    );
    return { skipped: r.length };
  }),
  'follow.add': act(z.object({ body: text(500), due: day }), async (c, i) =>
    one(c.q, 'insert into follow_ups (space, body, due) values ($1, $2, $3) returning id', [c.space, i.body, i.due]),
  ),
  'follow.done': act(z.object({ id, outcome: opt(500) }), async (c, i) =>
    one(c.q, 'update follow_ups set done_at = now(), outcome = $3 where id = $1 and space = $2 and done_at is null returning id', [i.id, c.space, i.outcome]),
  ),
  'follow.move': act(z.object({ id, due: day }), async (c, i) =>
    one(c.q, 'update follow_ups set due = $3 where id = $1 and space = $2 and done_at is null returning id', [i.id, c.space, i.due]),
  ),
  'alert.read': act(
    z.object({ id: id.optional() }),
    async (c, i) => {
      await c.q('update alerts set read_at = now() where space = $1 and read_at is null and ($2::uuid is null or id = $2)', [c.space, i.id ?? null]);
      return {};
    },
    false,
  ),

  /* ---------------------------------------------------------------- settings */
  'budget.set': act(z.object({ limit_usd: z.number().min(0).max(1000), note: opt(300) }), async (c, i) => {
    await c.q('insert into budgets (space, limit_usd, note) values ($1,$2,$3)', [c.space, i.limit_usd, i.note]);
    return {};
  }),
  'profile.set': act(
    z.object({
      lang: z.enum(['ar', 'en']).optional(),
      base_currency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .nullable()
        .optional(),
      display_name: z.string().trim().max(80).optional(),
    }),
    async (c, i) => {
      await c.q('insert into profiles (user_id) values ($1) on conflict do nothing', [c.user]);
      if (i.lang) await c.q('update profiles set lang = $2 where user_id = $1', [c.user, i.lang]);
      if (i.base_currency !== undefined) await c.q('update profiles set base_currency = $2 where user_id = $1', [c.user, i.base_currency]);
      if (i.display_name !== undefined) await c.q('update profiles set display_name = $2 where user_id = $1', [c.user, i.display_name || null]);
      return {};
    },
    false,
  ),
};

export async function runAction(c: Ctx, name: string, raw: unknown) {
  const a = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (!a) throw new ApiError(404, 'page.not_found');
  const p = a.input.safeParse(raw);
  if (!p.success) throw new ApiError(422, 'form.invalid', { fields: p.error.issues.map((x) => x.path.join('.') || x.message).slice(0, 10) });
  const out = await a.run(c, p.data as never);
  if (a.audit && name !== 'sandbox.reset') {
    const d = p.data as Record<string, unknown>;
    const target = (d.id ?? d.version_id ?? d.case_id ?? d.exchange_id ?? (out as { id?: string })?.id ?? null) as string | null;
    const safe = Object.fromEntries(
      Object.entries(d).filter(
        ([k, v]) =>
          [
            'op',
            'verdict',
            'active',
            'paused',
            'stage',
            'split',
            'limit_usd',
            'limits',
            'spec',
            'provider_key',
            'speed',
            'kind',
            'collection',
            'rights',
            'count',
            'role',
            'mode',
            'channel',
          ].includes(k) && v !== undefined,
      ),
    );
    await c.q("insert into audit_log (space, actor, action, target, detail) values ($1, 'owner', $2, $3, $4)", [c.space, name, target, JSON.stringify(safe)]);
  }
  return out;
}
