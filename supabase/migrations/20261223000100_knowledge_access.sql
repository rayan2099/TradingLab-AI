-- Shared knowledge access: a private library with its links, and read-only study tools for agents the owner allows.
-- An imported item keeps the code it has in its own registry, the collection (whose teaching it is) and what each unit is based on.
alter table tl.knowledge_items add column collection text check (length(collection) between 1 and 60);
alter table tl.knowledge_items add column code text check (length(code) between 1 and 60);
alter table tl.knowledge_items add column basis text check (length(basis) between 1 and 40);
alter table tl.knowledge_items add column lesson text check (length(lesson) between 1 and 60);      -- code of the lesson it comes from
alter table tl.knowledge_items add column gap text check (length(gap) <= 300);          -- what is missing from the source text
create unique index knowledge_items_code on tl.knowledge_items (owner_id, space, code) where code is not null;
grant update (collection, code, basis, lesson, gap) on tl.knowledge_items to tl_web;

-- Only exact, reviewed source excerpts. Keep quiz JSON, outcomes and neighbouring text out.
create view tl.teaching_excerpts with (security_invoker=true) as
select c.owner_id,c.space,c.id as citation_id,c.knowledge_version_id,c.source_version_id,
       c.start_off,c.end_off,c.quote,v.kind,v.version,v.title_ar,v.title_en,s.lang,
       s.title as source_title,s.author,s.speaker,k.code,k.collection,k.basis,k.gap
from tl.citations c
join tl.approved_versions v on v.id=c.knowledge_version_id and v.owner_id=c.owner_id and v.space=c.space
join tl.knowledge_items k on k.id=v.item_id and k.owner_id=c.owner_id and k.space=c.space
join tl.source_versions sv on sv.id=c.source_version_id and sv.owner_id=c.owner_id and sv.space=c.space
join tl.sources s on s.id=sv.source_id and s.owner_id=c.owner_id and s.space=c.space
where v.kind in ('lesson','concept','rule','exception')
and k.category in ('general','entry','exit','risk','teaching')
and s.archived_at is null and s.availability='stored'
and s.rights in ('owned','licensed','permitted','public_domain') and s.speaker in ('original','third_party')
and length(trim(c.quote))>0 and length(c.quote)<=4000 and c.end_off-c.start_off=length(c.quote)
and not exists (select 1 from tl.source_versions newer where newer.source_id=sv.source_id
    and newer.owner_id=c.owner_id and newer.space=c.space and newer.version>sv.version)
and not exists (select 1 from tl.conflicts f where f.owner_id=c.owner_id and f.space=c.space
    and f.resolved_at is null and (f.a_version_id=v.id or f.b_version_id=v.id))
and exists (select 1 from tl.passages p where p.owner_id=c.owner_id and p.space=c.space
    and p.source_version_id=c.source_version_id and p.start_off<c.end_off and p.end_off>c.start_off);
revoke all on tl.teaching_excerpts from public;
grant select on tl.teaching_excerpts to tl_worker,tl_web;

-- An empty snapshot revokes access. A new assessment has no inherited access.
create table tl.lesson_grants (
  id uuid primary key default gen_random_uuid(), seq bigint generated always as identity,
  owner_id uuid not null default tl.uid(), space text not null, assessment_id uuid not null,
  citation_ids uuid[] not null check(cardinality(citation_ids)<=512 and array_position(citation_ids,null) is null),
  created_at timestamptz not null default clock_timestamp(),
  unique(owner_id,space,id),
  foreign key(owner_id,space,assessment_id) references tl.agent_assessments(owner_id,space,id)
);
create index lesson_latest on tl.lesson_grants(assessment_id,seq desc);
create table tl.lesson_receipts (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null,
  grant_id uuid not null, session_ref uuid not null,
  operation text not null check(operation in ('knowledge_search','knowledge_get','knowledge_list')),
  manifest text not null check(length(manifest)=64),
  results jsonb not null check(jsonb_typeof(results)='array' and jsonb_array_length(results)<=5),
  created_at timestamptz not null default clock_timestamp(),
  foreign key(owner_id,space,grant_id) references tl.lesson_grants(owner_id,space,id)
);
create index lesson_recent on tl.lesson_receipts(owner_id,space,created_at desc);
alter table tl.lesson_grants enable row level security;
alter table tl.lesson_receipts enable row level security;
revoke all on tl.lesson_grants,tl.lesson_receipts from public,tl_web,tl_worker;
create policy lesson_owner on tl.lesson_grants to tl_web using(owner_id=(select tl.uid())) with check(owner_id=(select tl.uid()));
create policy receipt_owner on tl.lesson_receipts for select to tl_web using(owner_id=(select tl.uid()));
create policy lesson_reader on tl.lesson_grants for select to tl_worker using(true);
create policy receipt_writer on tl.lesson_receipts to tl_worker using(true) with check(true);
grant select on tl.lesson_grants,tl.lesson_receipts to tl_web,tl_worker;
grant insert(space,assessment_id,citation_ids) on tl.lesson_grants to tl_web;
grant insert(owner_id,space,grant_id,session_ref,operation,manifest,results) on tl.lesson_receipts to tl_worker;
create trigger append_only before update or delete on tl.lesson_grants for each row execute function tl.forbid_change();
create trigger append_only before update or delete on tl.lesson_receipts for each row execute function tl.forbid_change();


------------------------------------------------------------------ study access is checked by the database too
create function tl.check_lesson_grant() returns trigger language plpgsql set search_path = '' as $$
declare a record;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.assessment_id::text, 0));
  if cardinality(new.citation_ids) = 0 then return new; end if;   -- taking access away is always possible
  select * into a from tl.agent_assessments x where x.id = new.assessment_id and x.owner_id = new.owner_id and x.space = new.space;
  if not found or a.expires_at <= clock_timestamp() or not 'learn' = any (a.passed)
     or exists (select 1 from tl.agent_assessments b where b.owner_id = a.owner_id and b.space = a.space and b.account_id = a.account_id
                and b.agent_key = a.agent_key and b.version_key = a.version_key and (b.created_at, b.id) > (a.created_at, a.id)) then
    raise exception 'agent version may not study' using errcode = 'TL008';
  end if;
  if (select count(distinct t.citation_id) from tl.teaching_excerpts t where t.owner_id = new.owner_id and t.space = new.space and t.citation_id = any (new.citation_ids)) <> cardinality(new.citation_ids) then
    raise exception 'an excerpt is not approved' using errcode = 'TL010';
  end if;
  return new;
end $$;
create trigger check_lesson_grant before insert on tl.lesson_grants for each row execute function tl.check_lesson_grant();

-- A key lets one tested agent version reach the study tools over HTTP. Only its fingerprint is stored.
create table tl.agent_keys (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  agent_version_id uuid not null, key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'), hint text not null check (length(hint) <= 12),
  revoked_at timestamptz, unique (owner_id, space, id), foreign key (owner_id, space, agent_version_id) references tl.agent_versions (owner_id, space, id));
alter table tl.agent_keys enable row level security;
create policy owner_only on tl.agent_keys to tl_web using (owner_id = (select tl.uid())) with check (owner_id = (select tl.uid()));
create policy worker_read on tl.agent_keys for select to tl_worker using (true);
grant select (id, owner_id, space, created_at, agent_version_id, hint, revoked_at), insert (space, agent_version_id, key_hash, hint), update (revoked_at) on tl.agent_keys to tl_web;
grant select on tl.agent_keys to tl_worker;

-- One study session belongs to one permission. When the permission changes, the session is over.
create table tl.study_sessions (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  grant_id uuid not null, agent_version_id uuid not null, channel text not null check (channel in ('worker', 'api', 'mcp')), key_id uuid, task_id uuid, expires_at timestamptz not null, ended_at timestamptz,
  unique (owner_id, space, id),
  foreign key (owner_id, space, grant_id) references tl.lesson_grants (owner_id, space, id), foreign key (owner_id, space, agent_version_id) references tl.agent_versions (owner_id, space, id),
  foreign key (owner_id, space, key_id) references tl.agent_keys (owner_id, space, id), foreign key (owner_id, space, task_id) references tl.tasks (owner_id, space, id));
-- After each delivery the agent must repeat words that the server picks. A match shows that the text reached it. It does not show understanding.
create table tl.lesson_confirmations (
  receipt_id uuid primary key references tl.lesson_receipts (id), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')),
  citation_id uuid not null, from_word int not null check (from_word >= 1), words int not null check (words between 1 and 12), matched boolean, answered_at timestamptz);
-- What an agent concluded, the excerpts it relied on, and the separate strategy it proposed.
create table tl.agent_studies (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  session_id uuid not null unique, task_id uuid, question text not null, summary text not null check (length(summary) <= 2000), citation_ids uuid[] not null,
  baseline_id uuid, strategy_version_id uuid, reject_if jsonb, refused text, unique (owner_id, space, id),
  foreign key (owner_id, space, session_id) references tl.study_sessions (owner_id, space, id), foreign key (owner_id, space, task_id) references tl.tasks (owner_id, space, id));
-- One test of what an agent can do with the approved library. Failures are kept like successes.
create table tl.agent_library_tests (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  agent_version_id uuid not null, session_id uuid not null unique, task_id uuid not null, passed text[] not null, failures jsonb not null, entries jsonb not null, examples int not null, unique (owner_id, space, id),
  foreign key (owner_id, space, agent_version_id) references tl.agent_versions (owner_id, space, id), foreign key (owner_id, space, session_id) references tl.study_sessions (owner_id, space, id),
  foreign key (owner_id, space, task_id) references tl.tasks (owner_id, space, id));
do $$ declare t text; begin
  foreach t in array array['agent_library_tests', 'study_sessions', 'lesson_confirmations', 'agent_studies'] loop
    execute format('alter table tl.%I enable row level security', t);
    execute format('create policy owner_read on tl.%I for select to tl_web using (owner_id = (select tl.uid()))', t);
    execute format('create policy worker_all on tl.%I to tl_worker using (true) with check (true)', t);
    execute format('grant select on tl.%I to tl_web', t);
    execute format('grant select, insert on tl.%I to tl_worker', t);
  end loop;
end $$;
grant update (ended_at) on tl.study_sessions to tl_worker;
grant update (matched, answered_at) on tl.lesson_confirmations to tl_worker;
create trigger append_only before update or delete on tl.agent_library_tests for each row execute function tl.forbid_change();
create trigger append_only before update or delete on tl.agent_studies for each row execute function tl.forbid_change();
-- An answer is given once.
create function tl.confirm_once() returns trigger language plpgsql set search_path = '' as $$
begin if old.matched is not null then raise exception 'already answered' using errcode = 'TL001'; end if; return new; end $$;
create trigger confirm_once before update on tl.lesson_confirmations for each row execute function tl.confirm_once();

------------------------------------------------------------------ links, case studies and proposed experiments of an imported library
create table tl.knowledge_links (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  from_item uuid not null, to_item uuid not null, unique (owner_id, space, from_item, to_item), check (from_item <> to_item),
  foreign key (owner_id, space, from_item) references tl.knowledge_items (owner_id, space, id), foreign key (owner_id, space, to_item) references tl.knowledge_items (owner_id, space, id));
create index knowledge_links_to on tl.knowledge_links (to_item);
-- A case may be updated by a later lesson, so one code can have several parts. Both kinds stay with the owner: no agent tool reads this table.
create table tl.library_records (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  collection text not null check (length(collection) between 1 and 60), kind text not null check (kind in ('case', 'experiment')),
  code text not null check (length(code) between 1 and 60), part int not null default 1 check (part > 0), item_id uuid not null, source_version_id uuid not null, start_off int not null check (start_off >= 0), end_off int not null,
  quote text not null check (length(quote) > 0), body text not null check (length(body) > 0), unique (owner_id, space, code, part), unique (owner_id, space, id),
  foreign key (owner_id, space, item_id) references tl.knowledge_items (owner_id, space, id), foreign key (owner_id, space, source_version_id) references tl.source_versions (owner_id, space, id));
create trigger check_quote before insert on tl.library_records for each row execute function tl.check_quote();

do $$ declare t text; begin
  foreach t in array array['knowledge_links', 'library_records'] loop
    execute format('alter table tl.%I enable row level security', t);
    execute format('create policy owner_only on tl.%I to tl_web using (owner_id = (select tl.uid())) with check (owner_id = (select tl.uid()))', t);
    execute format('create policy worker_read on tl.%I for select to tl_worker using (true)', t);
    execute format('grant select, insert on tl.%I to tl_web', t);
    execute format('grant select on tl.%I to tl_worker', t);
    execute format('create trigger append_only before update or delete on tl.%I for each row execute function tl.forbid_change()', t);
  end loop;
end $$;

------------------------------------------------------------------ the reference method stays the foundation
-- Abu Abdullah's collection (AA) and the lessons the owner adds directly are the foundation. Material of any other
-- collection may inspire a separate strategy. It can never become part of a baseline.
create function tl.is_foundation(collection text) returns boolean language sql immutable set search_path = '' as $$ select coalesce(collection, 'AA') = 'AA' $$;
grant execute on function tl.is_foundation(text) to tl_web, tl_worker;
create function tl.guard_foundation() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from tl.strategy_versions v join tl.strategies s on s.id = v.strategy_id where v.id = new.strategy_version_id and s.kind = 'baseline')
     and exists (select 1 from tl.knowledge_versions v join tl.knowledge_items i on i.id = v.item_id where v.id = new.knowledge_version_id and not tl.is_foundation(i.collection)) then
    raise exception 'another collection cannot change the baseline' using errcode = 'TL011';
  end if;
  return new;
end $$;
create trigger guard_foundation before insert on tl.strategy_rules for each row execute function tl.guard_foundation();

-- After hundreds of rows arrive at once the planner still believes the tables are empty and picks plans that take minutes.
create function tl.library_arrived() returns void language plpgsql security definer set search_path = '' as $$
begin
  analyze tl.sources, tl.source_versions, tl.passages, tl.knowledge_items, tl.knowledge_versions, tl.citations, tl.reviews, tl.knowledge_links, tl.library_records;
end $$;
revoke all on function tl.library_arrived() from public;
grant execute on function tl.library_arrived() to tl_web;

------------------------------------------------------------------ search in Arabic and English
-- General trading words in both languages, so that a question in one language finds text in the other.
create table tl.search_terms (en text not null, ar text not null, primary key (en, ar));
grant select on tl.search_terms to tl_web, tl_worker;
insert into tl.search_terms values
  ('volume', 'فوليوم'), ('volume', 'حجم'), ('volume', 'كميات'), ('stop', 'وقف'), ('target', 'هدف'), ('target', 'أهداف'), ('risk', 'مخاطرة'), ('risk', 'مخاطر'), ('buyer', 'مشتري'), ('seller', 'بائع'), ('buy', 'شراء'), ('sell', 'بيع'),
  ('trapped', 'متعلق'), ('trapped', 'عالق'), ('trap', 'مصيدة'), ('trap', 'مصائد'), ('divergence', 'دايفرجنس'), ('support', 'دعم'), ('resistance', 'مقاومة'), ('breakout', 'اختراق'), ('breakdown', 'كسر'), ('break', 'كسر'), ('retest', 'اختبار'), ('test', 'اختبار'), ('entry', 'دخول'), ('exit', 'خروج'),
  ('liquidity', 'سيولة'), ('trend', 'اتجاه'), ('trend', 'مسار'), ('zone', 'منطقة'), ('zone', 'مناطق'), ('candle', 'شمعة'), ('candle', 'شموع'), ('engulfing', 'ابتلاعية'), ('fakey', 'فيكي'), ('inside', 'إنسايد'), ('puzzle', 'بازل'), ('accumulation', 'تجميع'), ('distribution', 'تصريف'),
  ('negotiation', 'مفاوضات'), ('correction', 'تصحيح'), ('timeframe', 'فاصل'), ('timeframe', 'فواصل'), ('session', 'جلسة'), ('close', 'إغلاق'), ('open', 'افتتاح'), ('profit', 'ربح'), ('profit', 'أرباح'), ('loss', 'خسارة'), ('portfolio', 'محفظة'), ('discipline', 'انضباط'),
  ('pattern', 'نموذج'), ('high', 'قمة'), ('low', 'قاع'), ('price', 'سعر'), ('demand', 'طلب'), ('supply', 'عرض'), ('recovery', 'تعافي'), ('confirmation', 'تأكيد'), ('confirmation', 'مؤكد'), ('background', 'خلفية'), ('range', 'عرضي'), ('gap', 'فجوة'), ('position', 'مركز'),
  ('lesson', 'درس'), ('rule', 'قاعدة'), ('exception', 'استثناء'), ('strategy', 'استراتيجية'), ('market', 'سوق'), ('invalidation', 'إبطال'), ('hidden', 'خفي'), ('scaling', 'تقسيم'), ('trailing', 'ملاحقة'), ('memory', 'ذاكرة');
-- A search word and what it may look like in the text: normalised, without the Arabic article, and in the other language.
create function tl.word_forms(w text) returns text[] language sql stable set search_path = '' as $$
  with x as (select tl.norm(w) n), y as (select case when n ~ '^(و|ف|ب|ك)?ال' and length(n) > 4 then regexp_replace(n, '^(و|ف|ب|ك)?ال', '') when n ~ '^لل' and length(n) > 4 then substr(n, 3) else n end n from x)
  select array(select y.n from y union select tl.norm(t.ar) from tl.search_terms t, y where y.n in (t.en, t.en || 's', t.en || 'es')
               union select t.en from tl.search_terms t, y where tl.norm(t.ar) = y.n or y.n in (t.en || 's', t.en || 'es')) $$;
grant execute on function tl.word_forms(text) to tl_web, tl_worker;
-- Every entry of the library in one list. English unit names and the Arabic text of a lesson are searched together.
create view tl.library_index with (security_invoker = true) as
select k.owner_id, k.space, k.id, k.kind, i.code, i.collection, k.title_ar, k.title_en, i.basis, i.gap, k.review, k.archived_at, k.version_at created_at, k.id item_id,
  i.lesson,
  concat_ws(E'\n', i.code, k.title_ar, k.title_en, k.content - 'quiz', (select string_agg(c.quote, E'\n') from tl.citations c where c.knowledge_version_id = k.version_id)) body
from tl.knowledge_current k join tl.knowledge_items i on i.id = k.id
union all
select r.owner_id, r.space, r.id, r.kind, r.code, r.collection, r.body, r.body, null, null, null, null, r.created_at, r.item_id, i.code,
  concat_ws(E'\n', r.code, r.quote, i.title_ar)
from tl.library_records r join tl.knowledge_items i on i.id = r.item_id;
grant select on tl.library_index to tl_web, tl_worker;

------------------------------------------------------------------ retrieval history that outlives a sandbox reset
create table tl.agent_retrieval_history (id uuid primary key, owner_id uuid not null, space text not null, archived_at timestamptz not null default clock_timestamp(), data jsonb not null);
create index on tl.agent_retrieval_history (owner_id, space);
alter table tl.agent_retrieval_history enable row level security;
create policy owner_read on tl.agent_retrieval_history for select to tl_web using (owner_id = (select tl.uid()));
grant select on tl.agent_retrieval_history to tl_web;
create trigger permanent before update or delete on tl.agent_retrieval_history for each row execute function tl.never_change();
create trigger permanent_all before truncate on tl.agent_retrieval_history for each statement execute function tl.never_change();
-- `results` names the excerpts by code, title, version and position. The lesson text itself is never part of the history.
create view tl.agent_retrievals with (security_invoker = true) as
select r.owner_id, r.space, r.id, r.created_at, a.agent_key, a.version_key, a.display_name, w.exchange_id market, s.channel, r.session_ref, r.operation, r.manifest, r.results,
  f.matched confirmed, coalesce((select array_agg(c) from tl.agent_studies z cross join unnest(z.citation_ids) c where z.session_id = s.id and r.results @> jsonb_build_array(jsonb_build_object('citation_id', c))), '{}') used, false archived
from tl.lesson_receipts r join tl.lesson_grants g on g.id = r.grant_id join tl.agent_assessments a on a.id = g.assessment_id join tl.accounts w on w.id = a.account_id
left join tl.study_sessions s on s.id = r.session_ref left join tl.lesson_confirmations f on f.receipt_id = r.id
union all
select h.owner_id, h.space, h.id, x.created_at, x.agent_key, x.version_key, x.display_name, x.market, x.channel, x.session_ref, x.operation, x.manifest, x.results, x.confirmed, x.used, true
from tl.agent_retrieval_history h cross join lateral jsonb_to_record(h.data) x(created_at timestamptz, agent_key text, version_key text, display_name text, market text, channel text, session_ref uuid, operation text, manifest text,
  results jsonb, confirmed boolean, used uuid[]);
grant select on tl.agent_retrievals to tl_web, tl_worker;

-- The reset of 006, which now also keeps the retrieval history and removes the new tables first.
create or replace function tl.reset_sandbox() returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := tl.uid(); t text;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform 1 from tl.session_runs where owner_id = me and space = 'sandbox' for update;   -- a step in progress finishes first
  insert into tl.agent_history (owner_id, space, run_id, session, trades, orders, decisions)
  select s.owner_id, s.space, s.run_id, to_jsonb(s) - array['owner_id', 'space', 'run_id', 'archived'],
    coalesce((select jsonb_agg(to_jsonb(x) - array['owner_id', 'space', 'run_id']) from tl.agent_trades x where x.run_id = s.run_id), '[]'),
    coalesce((select jsonb_agg(to_jsonb(x) - array['owner_id', 'space', 'run_id']) from tl.agent_orders x where x.run_id = s.run_id), '[]'),
    coalesce((select jsonb_agg(to_jsonb(x) - array['owner_id', 'space', 'run_id']) from tl.agent_decisions x where x.run_id = s.run_id), '[]')
  from tl.agent_sessions s where s.owner_id = me and s.space = 'sandbox' and not s.archived;
  insert into tl.agent_retrieval_history (id, owner_id, space, data)
  select x.id, x.owner_id, x.space, to_jsonb(x) - array['id', 'owner_id', 'space', 'archived'] from tl.agent_retrievals x where x.owner_id = me and x.space = 'sandbox' and not x.archived;
  perform set_config('tl.resetting', 'on', true);
  foreach t in array array['agent_library_tests','agent_studies','lesson_confirmations','lesson_receipts','study_sessions','agent_keys','lesson_grants','library_records','knowledge_links',
    'quiz_attempts','conflicts','reviews','citations','strategy_rules','findings','case_outcomes','decisions','cases','alerts','ledger','positions','orders','agent_requests','agent_run_attribution',
    'opportunity_events','opportunities','watch_items','incidents','session_runs','agent_comparisons','schedules','agent_permissions','agent_assessments','agent_checks','agent_versions','accounts',
    'experiment_trades','experiment_results','experiments','snapshots','activations','strategy_stages','strategy_lineage',
    'strategy_versions','strategies','observations','risk_policies','criteria','kill_switches','webhook_events','candles','routes','role_defaults','oauth_flows','connection_secrets','instrument_aliases','instruments','connections','fx_rates',
    'model_passages','model_calls','cost_entries','task_events','tasks','budgets','knowledge_versions','knowledge_items','passages','source_versions','sources'] loop
    execute format('delete from tl.%I where owner_id = $1 and space = ''sandbox''', t) using me;
  end loop;
  perform set_config('tl.resetting', '', true);
end $$;
