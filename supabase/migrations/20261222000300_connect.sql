------------------------------------------------------------------ Quick Connect (addendum 2.3)
-- Provider templates are reference data: neither the website nor the worker can change an address in them.
create table tl.providers (
  key text primary key, position int not null,
  kind text not null check (kind in ('model', 'market_data', 'paper', 'research', 'custom')),
  hosts text[] not null default '{}',          -- documented domains, used to recognise a pasted link
  channels jsonb not null default '{}',        -- how to connect: api {base, fields}, mcp {url}
  docs_url text, key_url text,
  restricted boolean not null default false,   -- personal interactive use only: never learning, schedules or orders
  reviewed_on date);
alter table tl.providers enable row level security;
create policy read_all on tl.providers for select to tl_web, tl_worker using (true);
grant select on tl.providers to tl_web, tl_worker;
insert into tl.providers values
 ('openai', 1, 'model', '{openai.com}', '{"api":{"base":"https://api.openai.com/v1","fields":["api_key"]}}', 'https://developers.openai.com/api/reference/resources/models/methods/list', 'https://platform.openai.com/api-keys', false, '2026-12-22'),
 ('sahmk', 2, 'market_data', '{sahmk.sa}', '{"api":{"base":"https://api.sahmk.sa/api/v1","fields":["api_key"]},"mcp":{"url":"https://mcp.sahmk.sa/mcp"}}', 'https://sahmk.sa/developers', 'https://sahmk.sa/developers', false, '2026-12-22'),
 ('tasilab', 3, 'market_data', '{tasilab.com}', '{"api":{"base":"https://api.tasilab.com","fields":["api_key"]}}', 'https://tasilab.com/tadawul-api', 'https://tasilab.com/dashboard/?mode=signup&lang=en', false, '2026-12-22'),
 ('tradingview', 4, 'research', '{tradingview.com}', '{"mcp":{"url":"https://mcp.tradingview.com/mcp"}}', 'https://www.tradingview.com/mcp/docs', null, true, '2026-12-22'),
 ('alpaca_paper', 5, 'market_data', '{alpaca.markets}', '{"api":{"base":"https://paper-api.alpaca.markets","data":"https://data.alpaca.markets","fields":["key_id","secret"]}}', 'https://docs.alpaca.markets/us/docs/authentication', 'https://app.alpaca.markets/', false, '2026-12-22'),
 ('internal_paper', 6, 'paper', '{}', '{"internal":{"fields":[]}}', null, null, false, null),
 ('custom', 7, 'custom', '{}', '{"mcp":{},"api":{}}', null, null, false, null);

alter table tl.connections drop constraint connections_kind_check;
alter table tl.connections
  add constraint connections_kind_check check (kind in ('market_data', 'alerts', 'model', 'paper', 'research')),
  add channel text not null default 'builtin' check (channel in ('builtin', 'api', 'mcp', 'internal')),
  add endpoint text,                           -- custom providers only
  add auth_kind text not null default 'none' check (auth_kind in ('none', 'key', 'bearer', 'oauth')),
  add auth_header text,
  add api_map jsonb not null default '{}',     -- custom API: where candles are in the reply
  add account_mask text,
  add readiness text check (readiness in ('identity', 'ready', 'limited', 'reauth', 'unreachable', 'needs_setup')),
  add quote_at timestamptz, add delay_seconds int,
  add tools jsonb not null default '[]', add check_tool jsonb,
  add models jsonb not null default '[]', add model jsonb,
  add last_change jsonb,                       -- outcome of the latest save, rotation or sign-in
  add state text generated always as (case when status in ('not_tested', 'suspended', 'disconnected') then status else coalesce(readiness, status) end) stored;
grant update (check_tool, model, last_change, api_map, config) on tl.connections to tl_web;

-- Encrypted on the server with a key that is not in the database. The website may write or erase a sealed
-- value but has no right to read one back; only the worker can.
create table tl.connection_secrets (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')),
  connection_id uuid not null, purpose text not null check (purpose in ('live', 'candidate', 'flow', 'code')),
  sealed bytea not null, key_id text not null, created_at timestamptz not null default clock_timestamp(),
  unique (connection_id, purpose),
  foreign key (owner_id, space, connection_id) references tl.connections (owner_id, space, id));
create table tl.oauth_flows (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')),
  connection_id uuid not null, state text not null unique, issuer text not null, iss_required boolean not null default false,
  authorize_url text, expires_at timestamptz not null, used_at timestamptz, created_at timestamptz not null default clock_timestamp(),
  foreign key (owner_id, space, connection_id) references tl.connections (owner_id, space, id));
create table tl.role_defaults (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')),
  role text not null check (role in ('model', 'paper', 'research')), exchange_id text references tl.exchanges, connection_id uuid not null,
  updated_at timestamptz not null default now(), created_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct (owner_id, space, role, exchange_id),
  foreign key (owner_id, space, connection_id) references tl.connections (owner_id, space, id));
do $$ declare t text; begin
  foreach t in array array['connection_secrets', 'oauth_flows', 'role_defaults'] loop
    execute format('alter table tl.%I enable row level security', t);
    execute format('create policy owner_only on tl.%I to tl_web using (owner_id = (select tl.uid())) with check (owner_id = (select tl.uid()))', t);
    execute format('create policy worker_all on tl.%I to tl_worker using (true) with check (true)', t);
    execute format('grant select, insert, update, delete on tl.%I to tl_worker', t);
    execute format('create index on tl.%I (owner_id, space, connection_id)', t);
  end loop;
end $$;
grant insert, delete, select (id, owner_id, space, connection_id, purpose, created_at) on tl.connection_secrets to tl_web;
grant select, update (used_at, authorize_url) on tl.oauth_flows to tl_web;
grant select, insert, delete, update (connection_id, updated_at) on tl.role_defaults to tl_web;

-- A market can use one source for monitoring and another for replays; 'any' covers both.
alter table tl.routes add mode text not null default 'any' check (mode in ('any', 'monitor', 'replay'));
alter table tl.routes drop constraint routes_owner_id_space_exchange_id_key;
alter table tl.routes add constraint routes_scope unique (owner_id, space, exchange_id, mode);
grant delete on tl.routes to tl_web;

create function tl.guard_role() returns trigger language plpgsql set search_path = '' as $$
declare c uuid; k text; s text; need text := 'market_data'; ids uuid[];
begin
  if tg_table_name = 'routes' then ids := array[new.primary_id, new.fallback_id];
  else ids := array[new.connection_id]; need := new.role; end if;
  foreach c in array ids loop
    continue when c is null;
    select kind, status into k, s from tl.connections where id = c and owner_id = new.owner_id and space = new.space;
    if k is distinct from need then raise exception 'this connection cannot have that role' using errcode = 'TL006'; end if;
    if s = 'disconnected' and (tg_op = 'INSERT' or tg_table_name = 'role_defaults') then raise exception 'connection is disconnected' using errcode = 'TL007'; end if;
  end loop;
  return new;
end $$;
create trigger guard_role before insert or update on tl.routes for each row execute function tl.guard_role();
create trigger guard_role before insert or update on tl.role_defaults for each row execute function tl.guard_role();

create or replace function tl.reset_sandbox() returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := tl.uid(); t text;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform set_config('tl.resetting', 'on', true);
  foreach t in array array['quiz_attempts','conflicts','reviews','citations','strategy_rules','findings','case_outcomes','decisions','cases','alerts','ledger','positions','orders','accounts',
    'opportunity_events','opportunities','watch_items','incidents','session_runs','schedules','experiment_trades','experiment_results','experiments','snapshots','activations','strategy_stages','strategy_lineage',
    'strategy_versions','strategies','observations','risk_policies','criteria','kill_switches','webhook_events','candles','routes','role_defaults','oauth_flows','connection_secrets','instrument_aliases','instruments','connections','fx_rates',
    'model_passages','model_calls','cost_entries','task_events','tasks','budgets','knowledge_versions','knowledge_items','passages','source_versions','sources'] loop
    execute format('delete from tl.%I where owner_id = $1 and space = ''sandbox''', t) using me;
  end loop;
  perform set_config('tl.resetting', '', true);
end $$;
