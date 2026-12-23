-- Runtime for external agents: dedicated paper environments, capability evidence, bounded requests,
-- controlled comparisons and a performance history that outlives every reset.

------------------------------------------------------------------ separate paper environments
alter table tl.accounts add column purpose text not null default 'main' check (length(purpose) between 1 and 400);
alter table tl.accounts drop constraint accounts_owner_id_space_exchange_id_key;
alter table tl.accounts add constraint accounts_purpose unique (owner_id, space, exchange_id, purpose);
-- Only the worker opens an environment for an agent; the owner's form always makes the main account.
create policy web_main_only on tl.accounts as restrictive for insert to tl_web with check (purpose = 'main');

create table tl.agent_versions (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  exchange_id text not null references tl.exchanges, account_id uuid not null, runtime text not null, connection_id uuid,
  agent_key text not null check (length(agent_key) between 1 and 150), version_key text not null check (length(version_key) between 1 and 180),
  display_name text not null check (length(display_name) between 1 and 150), manifest jsonb not null,
  unique (owner_id, space, id), unique (owner_id, space, account_id, agent_key, version_key),
  foreign key (owner_id, space, account_id) references tl.accounts (owner_id, space, id),
  foreign key (owner_id, space, connection_id) references tl.connections (owner_id, space, id));
-- One row per capability test. The reply may repeat lesson text, so the website cannot read that column.
create table tl.agent_checks (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  evidence uuid not null, agent_version_id uuid not null, capability text not null check (capability in ('learn', 'observe', 'reason', 'discover', 'verify')),
  passed boolean not null, failures jsonb not null default '[]', sent jsonb not null, reply jsonb,
  unique (evidence, capability), foreign key (owner_id, space, agent_version_id) references tl.agent_versions (owner_id, space, id));
create table tl.agent_comparisons (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  exchange_id text not null references tl.exchanges, task_id uuid not null, dates jsonb not null, capital numeric not null check (capital > 0),
  cohort text not null, conditions jsonb not null, members jsonb not null,
  unique (owner_id, space, id), foreign key (owner_id, space, task_id) references tl.tasks (owner_id, space, id));
-- One bounded question per run and step. It is committed before it is sent, so a restart never asks (or pays) twice.
create table tl.agent_requests (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null, space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  run_id uuid not null, step bigint not null, input_hash text not null, status text not null default 'asked' check (status in ('asked', 'answered', 'failed', 'lost')),
  reply jsonb, answered_at timestamptz, unique (run_id, step), foreign key (owner_id, space, run_id) references tl.session_runs (owner_id, space, id));
do $$ declare t text; begin
  foreach t in array array['agent_versions', 'agent_checks', 'agent_comparisons', 'agent_requests'] loop
    execute format('alter table tl.%I enable row level security', t);
    execute format('create policy owner_read on tl.%I for select to tl_web using (owner_id = (select tl.uid()))', t);
    execute format('create policy worker_all on tl.%I to tl_worker using (true) with check (true)', t);
    execute format('grant select, insert on tl.%I to tl_worker', t);
    if t <> 'agent_requests' then
      execute format('create trigger append_only before update or delete on tl.%I for each row execute function tl.forbid_change()', t);
    end if;
  end loop;
end $$;
grant select on tl.agent_versions, tl.agent_comparisons to tl_web;
grant select (id, owner_id, space, created_at, evidence, agent_version_id, capability, passed, failures, sent) on tl.agent_checks to tl_web;
grant select (id, owner_id, space, created_at, run_id, step, input_hash, status, answered_at) on tl.agent_requests to tl_web;
grant update (status, reply, answered_at) on tl.agent_requests to tl_worker;

alter table tl.session_runs add column account_id uuid;            -- null: the owner's main paper account
alter table tl.session_runs add column comparison_id uuid;
alter table tl.session_runs add foreign key (owner_id, space, account_id) references tl.accounts (owner_id, space, id);
alter table tl.session_runs add foreign key (owner_id, space, comparison_id) references tl.agent_comparisons (owner_id, space, id);
create policy web_main_only on tl.session_runs as restrictive for insert to tl_web with check (account_id is null and comparison_id is null);
alter table tl.positions add column exit_run_id uuid;              -- the run whose protective rules closed it, when recorded
alter table tl.schedules add column grant_ref uuid;                -- null: the built-in rules run the schedule
alter table tl.schedules add foreign key (owner_id, space, grant_ref) references tl.agent_permissions (owner_id, space, id);
grant update (grant_ref) on tl.schedules to tl_web;

------------------------------------------------------------------ one lock per agent version and account
create function tl.agent_lock(o uuid, s text, a uuid, k text, v text) returns void language sql volatile set search_path = '' as
$$ select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.concat_ws('|', o, s, a, k, v), 0)) $$;
grant execute on function tl.agent_lock(uuid, text, uuid, text, text) to tl_web, tl_worker;

-- New evidence takes the same lock as every approval and every agent action, so it supersedes them at one definite moment.
create function tl.order_assessment() returns trigger language plpgsql set search_path = '' as $$
begin
  perform tl.agent_lock(new.owner_id, new.space, new.account_id, new.agent_key, new.version_key);
  new.created_at := clock_timestamp();
  if new.expires_at > new.created_at + interval '90 days' then raise exception 'evidence must expire' using errcode = 'TL008'; end if;
  return new;
end $$;
create trigger order_assessment before insert on tl.agent_assessments for each row execute function tl.order_assessment();

-- The database checks eligibility itself, whatever the website sends. Taking access away is always possible.
create function tl.check_permission() returns trigger language plpgsql set search_path = '' as $$
declare a record;
begin
  select * into a from tl.agent_assessments x where x.id = new.assessment_id and x.owner_id = new.owner_id and x.space = new.space;
  if not found then raise exception 'unknown assessment' using errcode = '23503'; end if;
  perform tl.agent_lock(a.owner_id, a.space, a.account_id, a.agent_key, a.version_key);
  if new.approved and (a.expires_at <= clock_timestamp() or not a.passed @> array['learn', 'observe', 'reason', 'discover', 'verify']
      or exists (select 1 from tl.agent_assessments b where b.owner_id = a.owner_id and b.space = a.space and b.account_id = a.account_id
                 and b.agent_key = a.agent_key and b.version_key = a.version_key and (b.created_at, b.id) > (a.created_at, a.id))) then
    raise exception 'agent version is not eligible' using errcode = 'TL008';
  end if;
  return new;
end $$;
create trigger check_permission before insert on tl.agent_permissions for each row execute function tl.check_permission();

-- Last line of defence: a new buy that belongs to an external agent needs a permission that holds right now.
create function tl.guard_agent_order() returns trigger language plpgsql set search_path = '' as $$
declare g uuid;
begin
  if new.side = 'buy' then
    select t.grant_ref into g from tl.opportunities q join tl.agent_run_attribution t on t.run_id = q.run_id where q.id = new.opportunity_id;
    if g is not null and not exists (
      select 1 from tl.agent_permissions p join tl.agent_assessments a on a.id = p.assessment_id
      where p.id = g and p.approved and a.expires_at > clock_timestamp() and a.account_id = new.account_id
        and not exists (select 1 from tl.agent_permissions n where n.assessment_id = a.id and n.seq > p.seq)
        and not exists (select 1 from tl.agent_assessments b where b.owner_id = a.owner_id and b.space = a.space and b.account_id = a.account_id
                        and b.agent_key = a.agent_key and b.version_key = a.version_key and (b.created_at, b.id) > (a.created_at, a.id))) then
      raise exception 'agent has no permission for this order' using errcode = 'TL009';
    end if;
  end if;
  return new;
end $$;
create trigger guard_agent_order before insert on tl.orders for each row execute function tl.guard_agent_order();

------------------------------------------------------------------ performance history that is never deleted
create table tl.agent_history (
  owner_id uuid not null, space text not null, run_id uuid primary key, archived_at timestamptz not null default clock_timestamp(),
  session jsonb not null, trades jsonb not null, orders jsonb not null, decisions jsonb not null);
create index on tl.agent_history (owner_id, space);
alter table tl.agent_history enable row level security;
create policy owner_read on tl.agent_history for select to tl_web using (owner_id = (select tl.uid()));
grant select on tl.agent_history to tl_web;
create function tl.never_change() returns trigger language plpgsql set search_path = '' as $$
begin raise exception '% is permanent', tg_table_name using errcode = 'TL001'; end $$;
create trigger permanent before update or delete on tl.agent_history for each row execute function tl.never_change();
create trigger permanent_all before truncate on tl.agent_history for each statement execute function tl.never_change();

-- Live rows and archived rows in one shape, so every total and every page covers the whole history.
create view tl.agent_sessions with (security_invoker = true) as
select s.owner_id, s.space, s.id run_id, s.exchange_id market, e.currency, s.session_date as day, s.mode, s.status, s.created_at,
  a.agent_key, a.display_name, a.version_key, a.cohort, a.starting_capital capital, s.report->>'data_hash' data_hash,
  coalesce((s.report->>'conditions_held')::boolean, false) held, false archived
from tl.session_runs s join tl.exchanges e on e.id = s.exchange_id left join tl.agent_run_attribution a on a.run_id = s.id
union all
select h.owner_id, h.space, h.run_id, x.market, x.currency, x."day", x.mode, x.status, x.created_at, x.agent_key, x.display_name, x.version_key, x.cohort, x.capital, x.data_hash, x.held, true
from tl.agent_history h cross join lateral jsonb_to_record(h.session) x(market text, currency text, "day" date, mode text, status text, created_at timestamptz,
  agent_key text, display_name text, version_key text, cohort text, capital numeric, data_hash text, held boolean);
create view tl.agent_trades with (security_invoker = true) as
select p.owner_id, p.space, o.run_id, p.id, i.symbol, p.strategy_version_id strategy, p.opened_at, p.closed_at, p.qty, p.entry, p.exit, p.fees, p.net, p.exit_reason reason,
  case when p.exit_run_id <> o.run_id then coalesce((select t.display_name from tl.agent_run_attribution t where t.run_id = p.exit_run_id), 'TradingLab Rules') end closed_by
from tl.positions p join tl.opportunities o on o.id = p.opportunity_id join tl.instruments i on i.id = p.instrument_id
union all
select h.owner_id, h.space, h.run_id, x.* from tl.agent_history h cross join lateral jsonb_to_recordset(h.trades) x(id uuid, symbol text, strategy uuid, opened_at timestamptz, closed_at timestamptz,
  qty numeric, entry numeric, exit numeric, fees numeric, net numeric, reason text, closed_by text);
create view tl.agent_orders with (security_invoker = true) as
select b.owner_id, b.space, o.run_id, b.id, i.symbol, b.requested_at, b.side, b.status, b.qty, b.price, b.reason
from tl.orders b join tl.opportunities o on o.id = b.opportunity_id join tl.instruments i on i.id = b.instrument_id
union all
select h.owner_id, h.space, h.run_id, x.* from tl.agent_history h cross join lateral jsonb_to_recordset(h.orders) x(id uuid, symbol text, requested_at timestamptz, side text, status text, qty numeric, price numeric, reason text);
create view tl.agent_decisions with (security_invoker = true) as
select d.owner_id, d.space, d.run_id, d.id, i.symbol, coalesce(d.decided_at, d.cutoff) decided_at, d.track, d.verdict, d.reason, d.strategy_version_id strategy, d.params
from tl.decisions d join tl.instruments i on i.id = d.instrument_id where d.run_id is not null
union all
select h.owner_id, h.space, h.run_id, x.* from tl.agent_history h cross join lateral jsonb_to_recordset(h.decisions) x(id uuid, symbol text, decided_at timestamptz, track text, verdict text, reason text, strategy uuid, params jsonb);
grant select on tl.agent_sessions, tl.agent_trades, tl.agent_orders, tl.agent_decisions to tl_web, tl_worker;
grant select on tl.agent_history to tl_worker;
create policy worker_read on tl.agent_history for select to tl_worker using (true);

-- Erasing the sandbox first moves its results into the permanent history, in the same transaction.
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
  perform set_config('tl.resetting', 'on', true);
  foreach t in array array['quiz_attempts','conflicts','reviews','citations','strategy_rules','findings','case_outcomes','decisions','cases','alerts','ledger','positions','orders','agent_requests','agent_run_attribution',
    'opportunity_events','opportunities','watch_items','incidents','session_runs','agent_comparisons','schedules','agent_permissions','agent_assessments','agent_checks','agent_versions','accounts',
    'experiment_trades','experiment_results','experiments','snapshots','activations','strategy_stages','strategy_lineage',
    'strategy_versions','strategies','observations','risk_policies','criteria','kill_switches','webhook_events','candles','routes','role_defaults','oauth_flows','connection_secrets','instrument_aliases','instruments','connections','fx_rates',
    'model_passages','model_calls','cost_entries','task_events','tasks','budgets','knowledge_versions','knowledge_items','passages','source_versions','sources'] loop
    execute format('delete from tl.%I where owner_id = $1 and space = ''sandbox''', t) using me;
  end loop;
  perform set_config('tl.resetting', '', true);
end $$;
revoke all on function tl.reset_sandbox() from public;
grant execute on function tl.reset_sandbox() to tl_web;
