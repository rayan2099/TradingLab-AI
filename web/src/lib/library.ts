import 'server-only';
import { z } from 'zod';
import { act, id, one, owned, requestId, task, text, type Action } from './action-kit';
import { ApiError, type Q } from './db';
import type { Space } from './http';
import { createHash, randomBytes } from 'node:crypto';

/** A search in either language: every word must appear, in one of the forms the database knows for it. The words become patterns once per search. */
export const everyWord = (column: string, arg: string) =>
  `norm(${column}) ~ all (array(select (select string_agg(regexp_replace(f, '([^[:alnum:][:space:]])', '\\\\\\1', 'g'), '|') from unnest(word_forms(w)) f) from regexp_split_to_table(trim(${arg}), '\\s+') w))`;

/** What an imported collection holds and what still waits for the owner, counted from the stored records. */
export async function collections(q: Q, space: Space) {
  const rows = await q(
    `select i.collection, count(*) filter (where k.kind = 'lesson') lessons, count(*) filter (where k.kind <> 'lesson') units,
       count(*) filter (where k.review = 'pending') pending, count(*) filter (where k.review = 'accepted') accepted,
       json_agg(json_build_object('id', i.id, 'code', i.code, 'gap', i.gap) order by i.code) filter (where i.gap is not null) gaps,
       (select count(*) from knowledge_links l join knowledge_items a on a.id = l.from_item where a.space = $1 and a.collection = i.collection) links,
       (select count(distinct code) from library_records r where r.space = $1 and r.collection = i.collection and r.kind = 'case') cases,
       (select count(distinct code) from library_records r where r.space = $1 and r.collection = i.collection and r.kind = 'experiment') experiments,
       (select count(*) from citations c join knowledge_versions v on v.id = c.knowledge_version_id join knowledge_items a on a.id = v.item_id where a.space = $1 and a.collection = i.collection) citations,
       (select count(*) from teaching_excerpts e where e.space = $1 and e.collection = i.collection) released,
       (select json_object_agg(rights, n) from (select s.rights, count(distinct s.id) n from citations c join knowledge_versions v on v.id = c.knowledge_version_id join knowledge_items a on a.id = v.item_id
          join source_versions sv on sv.id = c.source_version_id join sources s on s.id = sv.source_id where a.space = $1 and a.collection = i.collection group by 1) z) rights
     from knowledge_items i join knowledge_current k on k.id = i.id where i.space = $1 and i.collection is not null and i.archived_at is null group by i.collection order by 1`,
    [space],
  );
  return { collections: rows };
}

/** How one entry of a collection connects to the others. */
export async function connected(q: Q, space: Space, item: string) {
  const [about] = await q('select code, collection, basis, lesson, gap from knowledge_items where id = $1 and space = $2', [item, space]);
  const to = (mine: string, other: string) =>
    q(
      `select i.id, i.code, i.title_ar, i.title_en, i.basis from knowledge_links l join knowledge_items i on i.id = l.${other} where l.${mine} = $1 order by i.code`,
      [item],
    );
  return {
    about,
    links: await to('from_item', 'to_item'),
    linked: await to('to_item', 'from_item'),
    units: about?.collection
      ? await q(
          "select id, code, title_ar, title_en, basis from knowledge_items where space = $1 and collection = $2 and lesson = $3 and kind <> 'lesson' and id <> $4 and $3 = $5 order by code",
          [space, about.collection, about.lesson, item, about.code],
        )
      : [],
    records: await q('select id, kind, code, part, body from library_records where item_id = $1 order by kind, code, part', [item]),
  };
}

/** Approved excerpts by lesson, and who may study them. The text itself stays on the library page. */
export async function studyAccess(q: Q, space: Space) {
  const groups = await q(
    `select key, max(title_ar) title_ar, max(title_en) title_en, max(collection) collection, count(*) n from (
       select coalesce(i.lesson, i.id::text) key, coalesce(l.title_ar, e.title_ar) title_ar, coalesce(l.title_en, e.title_en) title_en, e.collection
       from teaching_excerpts e join knowledge_versions v on v.id = e.knowledge_version_id join knowledge_items i on i.id = v.item_id
       left join knowledge_items l on l.owner_id = i.owner_id and l.space = i.space and l.code = i.lesson where e.space = $1) z group by key order by max(collection) nulls first, key`,
    [space],
  );
  const agents = await q(
    `select a.id, v.id version_id, a.display_name, a.agent_key, a.version_key, w.exchange_id, a.expires_at > clock_timestamp() and 'learn' = any(a.passed) can_study, g.id grant_id, coalesce(cardinality(g.citation_ids), 0) allowed, g.created_at granted_at,
       coalesce((select json_agg(distinct coalesce(i.lesson, i.id::text)) from citations c join knowledge_versions k on k.id = c.knowledge_version_id join knowledge_items i on i.id = k.item_id where c.id = any(g.citation_ids)), '[]') chosen,
       coalesce(cardinality(g.citation_ids), 0) = (select count(*) from teaching_excerpts e where e.space = $1 and e.citation_id = any(g.citation_ids)) current,
       coalesce((select json_agg(json_build_object('id', k.id, 'hint', k.hint, 'created_at', k.created_at) order by k.created_at) from agent_keys k where k.agent_version_id = v.id and k.revoked_at is null), '[]') keys,
       (select row_to_json(x) from (select l.created_at, l.passed, l.failures, l.entries, l.examples from agent_library_tests l where l.agent_version_id = v.id order by l.created_at desc limit 1) x) library_test
     from (select distinct on (account_id, agent_key, version_key) * from agent_assessments where space = $1 order by account_id, agent_key, version_key, created_at desc, id desc) a
     join accounts w on w.id = a.account_id join agent_versions v on v.account_id = a.account_id and v.agent_key = a.agent_key and v.version_key = a.version_key
     left join lateral (select * from lesson_grants h where h.assessment_id = a.id order by h.seq desc limit 1) g on true order by a.created_at desc`,
    [space],
  );
  const studies = await q(
    `select z.id, z.created_at, z.question, z.summary, cardinality(z.citation_ids) used, z.refused, z.reject_if, v.display_name, s.channel, z.strategy_version_id, c.name_ar, c.name_en, c.stage, b.name_ar base_ar, b.name_en base_en, z.baseline_id
     from agent_studies z join study_sessions s on s.id = z.session_id join agent_versions v on v.id = s.agent_version_id left join strategy_current c on c.id = z.strategy_version_id left join strategy_current b on b.id = z.baseline_id
     where z.space = $1 order by z.created_at desc limit 20`,
    [space],
  );
  return { groups, agents, studies };
}

const PAGE = 20;
/** Retrievals of every agent, newest first, erased sandboxes included. The owner also sees the exact text, while it is stored. */
export async function retrievals(q: Q, space: Space, f: { before?: string; agent?: string }) {
  const before = f.before && !Number.isNaN(Date.parse(f.before)) ? f.before : null;
  const rows = await q(
    `select r.*, r.created_at::text cursor_at, (select json_object_agg(c.id, c.quote) from citations c where c.space = $1 and c.id in (select (x ->> 'citation_id')::uuid from jsonb_array_elements(r.results) x)) quotes
     from agent_retrievals r where r.space = $1 and ($2::timestamptz is null or r.created_at < $2::timestamptz) and ($3 = '' or r.agent_key = $3) order by r.created_at desc limit ${PAGE + 1}`,
    [space, before, f.agent ?? ''],
  );
  const agents = await q(
    `select agent_key, max(display_name) display_name, count(*) retrievals, coalesce(sum(jsonb_array_length(results)), 0) excerpts, count(*) filter (where confirmed) confirmed, count(distinct session_ref) sessions, max(created_at) last
     from agent_retrievals where space = $1 group by 1 order by max(created_at) desc`,
    [space],
  );
  return { rows: rows.slice(0, PAGE), more: rows.length > PAGE, agents };
}

export const LIBRARY_ACTIONS: Record<string, Action> = {
  // Two statements only the owner can make: that the text may be used, and that the entries were reviewed.
  'library.approve': act(
    z.object({ collection: text(60), rights: z.enum(['owned', 'licensed', 'permitted', 'public_domain']), reviewed: z.literal(true) }),
    async (c, i) => {
      await c.q(
        `update sources s set rights = $3 where s.space = $1 and s.rights = 'unknown' and s.id in (select sv.source_id from source_versions sv join citations x on x.source_version_id = sv.id
           join knowledge_versions v on v.id = x.knowledge_version_id join knowledge_items k on k.id = v.item_id where k.space = $1 and k.collection = $2)`,
        [c.space, i.collection, i.rights],
      );
      const done = await c.q(
        `insert into reviews (space, knowledge_version_id, verdict, reason, reviewer) select $1, k.version_id, 'accepted', 'اعتُمد مع المجموعة كاملة · Approved with the whole collection', 'owner' from knowledge_current k join knowledge_items i on i.id = k.id
         where k.space = $1 and i.collection = $2 and k.review = 'pending' and k.archived_at is null returning id`,
        [c.space, i.collection],
      );
      await c.q('select library_arrived()', []);
      return { accepted: done.length };
    },
  ),
  // The database checks the test, the agent version and every excerpt again (tl.check_lesson_grant).
  'agent.lessons': act(
    z.object({ id, previous: id.nullable(), lessons: z.array(text(60)).max(512), count: z.number().int().min(0).max(512), reviewed: z.boolean() }),
    async (c, i) => {
      if (i.lessons.length && !i.reviewed) throw new ApiError(422, 'form.invalid', { fields: ['reviewed'] });
      const a = await one<{ latest: string | null }>(
        c.q,
        `select pg_advisory_xact_lock(hashtextextended(a.id::text, 0)), (select g.id from lesson_grants g where g.assessment_id = a.id order by seq desc limit 1) latest from agent_assessments a where a.id = $1 and a.space = $2`,
        [i.id, c.space],
      );
      if (a.latest !== i.previous) throw new ApiError(409, 'task.wrong_state');
      const ids = (
        await c.q<{ id: string }>(
          `select e.citation_id id from teaching_excerpts e join knowledge_versions v on v.id = e.knowledge_version_id join knowledge_items k on k.id = v.item_id
           where e.space = $1 and coalesce(k.lesson, k.id::text) = any($2::text[]) order by 1`,
          [c.space, i.lessons],
        )
      ).map((x) => x.id);
      if (ids.length !== i.count) throw new ApiError(409, 'task.wrong_state'); // the library changed since the owner looked
      return one<{ id: string }>(c.q, 'insert into lesson_grants (space, assessment_id, citation_ids) values ($1, $2, $3) returning id', [c.space, i.id, ids]);
    },
  ),
  // The key is returned once and only its fingerprint is stored.
  'agent.key': act(z.object({ version_id: id }), async (c, i) => {
    await owned(c, 'agent_versions', i.version_id);
    const key = `tlk_${randomBytes(32).toString('base64url')}`;
    const k = await one<{ id: string }>(c.q, 'insert into agent_keys (space, agent_version_id, key_hash, hint) values ($1, $2, $3, $4) returning id', [
      c.space,
      i.version_id,
      createHash('sha256').update(key).digest('hex'),
      key.slice(-4),
    ]);
    return { id: k.id, key };
  }),
  'agent.unkey': act(z.object({ id }), (c, i) =>
    one(c.q, 'update agent_keys set revoked_at = now() where id = $1 and space = $2 and revoked_at is null returning id', [i.id, c.space]),
  ),
  'agent.study': act(z.object({ version_id: id, question: text(200), requestId }), async (c, i) => {
    await owned(c, 'agent_versions', i.version_id);
    return task(c, 'agent.study', { agent_version_id: i.version_id, question: i.question }, `agent-study:${i.requestId}`);
  }),
  'agent.library': act(z.object({ version_id: id, requestId }), async (c, i) => {
    await owned(c, 'agent_versions', i.version_id);
    return task(c, 'agent.library', { agent_version_id: i.version_id }, `agent-library:${i.requestId}`);
  }),
};
