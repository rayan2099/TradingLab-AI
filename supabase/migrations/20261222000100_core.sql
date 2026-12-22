-- TradingLab AI core schema.
-- Everything lives in schema "tl", which must NOT be added to Supabase's exposed
-- API schemas. The web server connects as tl_web (row level security applies) and
-- the worker connects as tl_worker. Passwords are set outside git.
create schema if not exists tl;
revoke all on schema tl from public;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'tl_web') then
    create role tl_web login noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'tl_worker') then
    create role tl_worker login noinherit;
  end if;
end $$;
grant usage on schema tl to tl_web, tl_worker;

create function tl.uid() returns uuid language sql stable set search_path = '' as
$$ select nullif(current_setting('tl.user_id', true), '')::uuid $$;

-- Arabic/Latin search normalisation: drops diacritics and unifies letter variants.
create function tl.norm(t text) returns text language sql immutable parallel safe set search_path = '' as
$$ select lower(translate(regexp_replace(coalesce(t, ''), '[\u064B-\u065F\u0670\u0640]', '', 'g'), 'أإآٱىةؤئ', 'اااايهوي')) $$;

-- Append-only guard. Only a sandbox reset may delete, and only sandbox rows.
create function tl.forbid_change() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and old.space = 'sandbox' and current_setting('tl.resetting', true) = 'on' then
    return old;
  end if;
  raise exception 'record in % is append-only', tg_table_name using errcode = 'TL001';
end $$;

-- Template of the columns every user-owned table shares.
create table tl._base (
  id uuid not null default gen_random_uuid(),
  owner_id uuid not null default tl.uid(),
  space text not null check (space in ('work', 'sandbox')),
  created_at timestamptz not null default clock_timestamp()   -- "latest row wins" views need distinct times inside one transaction
);

-- Adds keys, row level security and role policies to a user-owned table.
create function tl._own(tbl text, web_privs text default 'select') returns void language plpgsql set search_path = '' as $$
begin
  execute format('alter table tl.%I add primary key (id)', tbl);
  execute format('alter table tl.%I add unique (owner_id, space, id)', tbl);
  execute format('create index on tl.%I (owner_id, space, created_at desc)', tbl);
  perform tl._secure(tbl, web_privs);
end $$;
create function tl._secure(tbl text, web_privs text) returns void language plpgsql set search_path = '' as $$
begin
  execute format('alter table tl.%I enable row level security', tbl);
  execute format('create policy owner_only on tl.%I to tl_web using (owner_id = (select tl.uid())) with check (owner_id = (select tl.uid()))', tbl);
  execute format('create policy worker_all on tl.%I to tl_worker using (true) with check (true)', tbl);
  execute format('grant %s on tl.%I to tl_web', web_privs, tbl);
  execute format('grant select, insert, update on tl.%I to tl_worker', tbl);
end $$;
create function tl._freeze(tbl text) returns void language plpgsql set search_path = '' as $$
begin
  execute format('create trigger append_only before update or delete on tl.%I for each row execute function tl.forbid_change()', tbl);
  execute format('revoke update, delete on tl.%I from tl_web, tl_worker', tbl);
end $$;
-- Composite reference: a row can only point at a record of the same owner and space.
create function tl._ref(child text, col text, parent text) returns void language plpgsql set search_path = '' as $$
begin
  execute format('alter table tl.%I add foreign key (owner_id, space, %I) references tl.%I (owner_id, space, id)', child, col, parent);
  execute format('create index on tl.%I (%I)', child, col);
end $$;

------------------------------------------------------------------ people
create table tl.profiles (
  user_id uuid primary key,
  display_name text,
  lang text not null default 'ar' check (lang in ('ar', 'en')),
  base_currency text check (base_currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now()
);
alter table tl.profiles enable row level security;
create policy self_only on tl.profiles to tl_web using (user_id = (select tl.uid())) with check (user_id = (select tl.uid()));
create policy worker_read on tl.profiles for select to tl_worker using (true);
grant select, insert, update on tl.profiles to tl_web;
grant select on tl.profiles to tl_worker;

------------------------------------------------------------------ markets (shared reference data)
create table tl.exchanges (
  id text primary key,
  name_ar text not null, name_en text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  tz text not null,
  weekdays int[] not null,              -- ISO: Monday = 1
  open_time time not null, close_time time not null,
  continuous boolean not null default false,
  tick numeric not null check (tick > 0),
  lot numeric not null check (lot > 0),
  synthetic boolean not null default false,
  calendar_status text not null default 'needs_verification' check (calendar_status in ('needs_verification', 'verified', 'synthetic'))
);
create table tl.exchange_days (
  exchange_id text not null references tl.exchanges, day date not null,
  kind text not null check (kind in ('closed', 'early')), close_time time,
  name_ar text, name_en text, source text not null,
  primary key (exchange_id, day)
);
create table tl.worker_heartbeats (
  worker_id text primary key, at timestamptz not null default now(),
  version text not null, info jsonb not null default '{}'
);
do $$ declare t text; begin
  foreach t in array array['exchanges', 'exchange_days', 'worker_heartbeats'] loop
    execute format('alter table tl.%I enable row level security', t);
    execute format('create policy read_all on tl.%I for select to tl_web, tl_worker using (true)', t);
    execute format('grant select on tl.%I to tl_web, tl_worker', t);
  end loop;
end $$;
create policy beat on tl.worker_heartbeats to tl_worker using (true) with check (true);
grant insert, update on tl.worker_heartbeats to tl_worker;

insert into tl.exchanges values
 ('SYNR', 'سوق الواحة (اصطناعي)', 'Oasis Exchange (synthetic)', 'SAR', 'Asia/Riyadh', '{7,1,2,3,4}', '10:00', '15:00', false, 0.01, 1, true, 'synthetic'),
 ('SYNN', 'سوق المرفأ (اصطناعي)', 'Harbor Exchange (synthetic)', 'USD', 'America/New_York', '{1,2,3,4,5}', '09:30', '16:00', false, 0.01, 1, true, 'synthetic'),
 ('XSAU', 'السوق المالية السعودية', 'Saudi Exchange', 'SAR', 'Asia/Riyadh', '{7,1,2,3,4}', '10:00', '15:00', false, 0.01, 1, false, 'needs_verification'),
 ('XNYS', 'بورصة نيويورك', 'New York Stock Exchange', 'USD', 'America/New_York', '{1,2,3,4,5}', '09:30', '16:00', false, 0.01, 1, false, 'needs_verification'),
 ('CRYP', 'الأصول الرقمية (سوق مستمر)', 'Digital assets (continuous)', 'USD', 'UTC', '{1,2,3,4,5,6,7}', '00:00', '00:00', true, 0.01, 0.0001, false, 'verified');
insert into tl.exchange_days values
 ('SYNR', '2026-11-11', 'closed', null, 'عطلة اصطناعية', 'Synthetic holiday', 'synthetic'),
 ('SYNN', '2026-11-26', 'closed', null, 'عطلة اصطناعية', 'Synthetic holiday', 'synthetic'),
 ('SYNN', '2026-11-27', 'early', '13:00', 'إغلاق مبكر اصطناعي', 'Synthetic early close', 'synthetic');

------------------------------------------------------------------ audit, budget, tasks
create table tl.audit_log (like tl._base including all, actor text not null, action text not null, target text, detail jsonb not null default '{}');
select tl._own('audit_log', 'select, insert'); select tl._freeze('audit_log');

create table tl.budgets (like tl._base including all, limit_usd numeric not null check (limit_usd >= 0), note text, approved_by uuid not null default tl.uid());
select tl._own('budgets', 'select, insert'); select tl._freeze('budgets');

create table tl.tasks (like tl._base including all,
  kind text not null, title text, input jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'running', 'paused', 'done', 'failed', 'cancelled', 'blocked')),
  exploration boolean not null default false,
  idempotency_key text not null, attempts int not null default 0, max_attempts int not null default 3,
  checkpoint jsonb not null default '{}', progress numeric not null default 0,
  output jsonb, block_code text, error_code text,
  run_after timestamptz not null default now(), lease_until timestamptz, lease_by text,
  started_at timestamptz, finished_at timestamptz, updated_at timestamptz not null default now(),
  unique (owner_id, space, idempotency_key));
select tl._own('tasks', 'select, insert');
grant update (status, run_after, max_attempts, updated_at, block_code, error_code) on tl.tasks to tl_web;
create index tasks_claim on tl.tasks (run_after) where status in ('queued', 'running');

create table tl.task_events (like tl._base including all, task_id uuid not null, code text not null, params jsonb not null default '{}');
select tl._own('task_events', 'select, insert'); select tl._freeze('task_events'); select tl._ref('task_events', 'task_id', 'tasks');

create table tl.cost_entries (like tl._base including all, task_id uuid not null, kind text not null check (kind in ('reserve', 'release', 'actual')), usd numeric not null);
select tl._own('cost_entries'); select tl._freeze('cost_entries'); select tl._ref('cost_entries', 'task_id', 'tasks');

------------------------------------------------------------------ knowledge
create table tl.sources (like tl._base including all,
  title text not null, author text not null, origin text not null, url text,
  rights text not null check (rights in ('owned', 'licensed', 'permitted', 'public_domain', 'unknown')),
  speaker text not null default 'original' check (speaker in ('original', 'third_party', 'agent', 'synthetic')),
  lang text not null default 'ar' check (lang in ('ar', 'en')),
  availability text not null default 'stored' check (availability in ('stored', 'missing')),
  missing_note text, archived_at timestamptz);
select tl._own('sources', 'select, insert'); grant update (title, author, origin, url, rights, archived_at, availability, missing_note) on tl.sources to tl_web;

create table tl.source_versions (like tl._base including all, source_id uuid not null, version int not null, body text not null check (length(body) between 1 and 500000),
  checksum text not null default '', unique (source_id, version));
create function tl.set_checksum() returns trigger language plpgsql set search_path = '' as $$
begin new.checksum := encode(sha256(convert_to(new.body, 'UTF8')), 'hex'); return new; end $$;
create trigger set_checksum before insert on tl.source_versions for each row execute function tl.set_checksum();
select tl._own('source_versions', 'select, insert'); select tl._freeze('source_versions'); select tl._ref('source_versions', 'source_id', 'sources');

create table tl.passages (like tl._base including all, source_version_id uuid not null, ordinal int not null,
  start_off int not null, end_off int not null, body text not null, locator text, unique (source_version_id, ordinal));
select tl._own('passages', 'select, insert'); select tl._freeze('passages'); select tl._ref('passages', 'source_version_id', 'source_versions');

create table tl.knowledge_items (like tl._base including all,
  kind text not null check (kind in ('lesson', 'concept', 'rule', 'exception', 'hypothesis')),
  title_ar text not null, title_en text not null, category text not null default 'general', archived_at timestamptz);
select tl._own('knowledge_items', 'select, insert'); grant update (title_ar, title_en, category, archived_at) on tl.knowledge_items to tl_web;

create table tl.knowledge_versions (like tl._base including all, item_id uuid not null, version int not null, content jsonb not null,
  author_kind text not null check (author_kind in ('user', 'agent', 'simulator')), author_label text not null, change_reason text, unique (item_id, version));
select tl._own('knowledge_versions', 'select, insert'); select tl._freeze('knowledge_versions'); select tl._ref('knowledge_versions', 'item_id', 'knowledge_items');

create table tl.citations (like tl._base including all, knowledge_version_id uuid not null, source_version_id uuid not null,
  start_off int not null check (start_off >= 0), end_off int not null, quote text not null check (length(quote) > 0));
select tl._own('citations', 'select, insert'); select tl._freeze('citations');
select tl._ref('citations', 'knowledge_version_id', 'knowledge_versions'); select tl._ref('citations', 'source_version_id', 'source_versions');
create function tl.check_quote() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from tl.source_versions s where s.id = new.source_version_id
                 and substr(s.body, new.start_off + 1, new.end_off - new.start_off) = new.quote) then
    raise exception 'quote does not match the source at this position' using errcode = 'TL002';
  end if;
  return new;
end $$;
create trigger check_quote before insert on tl.citations for each row execute function tl.check_quote();

create table tl.reviews (like tl._base including all, knowledge_version_id uuid not null, verdict text not null check (verdict in ('accepted', 'rejected', 'needs_work')),
  reason text not null check (length(reason) > 0), reviewer text not null);
select tl._own('reviews', 'select, insert'); select tl._freeze('reviews'); select tl._ref('reviews', 'knowledge_version_id', 'knowledge_versions');

create table tl.conflicts (like tl._base including all, a_version_id uuid not null, b_version_id uuid not null, note text not null, resolution text, resolved_at timestamptz);
select tl._own('conflicts', 'select, insert'); grant update (resolution, resolved_at) on tl.conflicts to tl_web;
select tl._ref('conflicts', 'a_version_id', 'knowledge_versions'); select tl._ref('conflicts', 'b_version_id', 'knowledge_versions');

create table tl.quiz_attempts (like tl._base including all, knowledge_version_id uuid not null, answers jsonb not null, correct int not null, total int not null);
select tl._own('quiz_attempts', 'select, insert'); select tl._freeze('quiz_attempts'); select tl._ref('quiz_attempts', 'knowledge_version_id', 'knowledge_versions');

create view tl.knowledge_current with (security_invoker = true) as
select i.*, v.id as version_id, v.version, v.content, v.author_kind, v.author_label, v.created_at as version_at,
  coalesce(r.verdict, 'pending') as review, r.reason as review_reason
from tl.knowledge_items i
join lateral (select * from tl.knowledge_versions v where v.item_id = i.id order by version desc limit 1) v on true
left join lateral (select * from tl.reviews r where r.knowledge_version_id = v.id order by created_at desc, id limit 1) r on true;
-- Newest version of a rule that is accepted right now (an unreviewed edit does not displace it).
create view tl.approved_versions with (security_invoker = true) as
select distinct on (v.item_id) v.*, i.kind, i.title_ar, i.title_en from tl.knowledge_versions v
join tl.knowledge_items i on i.id = v.item_id
join lateral (select verdict from tl.reviews r where r.knowledge_version_id = v.id order by created_at desc, id limit 1) r on r.verdict = 'accepted'
where i.archived_at is null order by v.item_id, v.version desc;
grant select on tl.knowledge_current, tl.approved_versions to tl_web, tl_worker;

create table tl.model_calls (like tl._base including all, task_id uuid not null, provider text not null, model text not null, simulated boolean not null,
  request_redacted jsonb not null, status text not null, tokens_in int, tokens_out int, usd numeric);
select tl._own('model_calls'); select tl._freeze('model_calls'); select tl._ref('model_calls', 'task_id', 'tasks');
create table tl.model_passages (like tl._base including all, model_call_id uuid not null, passage_id uuid not null, included boolean not null, reason text not null);
select tl._own('model_passages'); select tl._freeze('model_passages'); select tl._ref('model_passages', 'model_call_id', 'model_calls'); select tl._ref('model_passages', 'passage_id', 'passages');
