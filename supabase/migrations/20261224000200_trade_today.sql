-- Trade Today: what the owner set each time they let the agent trade. Paper only, like every account in this release.
-- The settings of a plan never change. A new decision is a new row, so the log shows what applied when.
create table tl.trade_plans (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  exchange_id text not null references tl.exchanges, mode text not null check (mode in ('replay', 'monitor')), session_date date, once boolean not null default true,
  capital numeric not null check (capital > 0), moved numeric not null default 0, currency text not null, limits jsonb not null, strategy_version_id uuid not null, task_id uuid, request_id uuid not null, ended_at timestamptz,
  check ((mode = 'replay') = (session_date is not null and task_id is not null)), unique (owner_id, space, id), unique (owner_id, space, request_id),
  foreign key (owner_id, space, strategy_version_id) references tl.strategy_versions (owner_id, space, id), foreign key (owner_id, space, task_id) references tl.tasks (owner_id, space, id));
create index on tl.trade_plans (owner_id, space, exchange_id, created_at desc);
create index on tl.trade_plans (strategy_version_id);
create index on tl.trade_plans (task_id);
alter table tl.trade_plans enable row level security;
create policy owner_only on tl.trade_plans to tl_web using (owner_id = (select tl.uid())) with check (owner_id = (select tl.uid()));
grant select, insert (space, exchange_id, mode, session_date, once, capital, moved, currency, limits, strategy_version_id, task_id, request_id), update (ended_at) on tl.trade_plans to tl_web;

-- "Today only": the schedule opens one session and then switches itself off.
alter table tl.schedules add column once boolean not null default false;
grant update (once) on tl.schedules to tl_web;

-- The reset of 20261224000100, which now removes the plans first.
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
  foreach t in array array['trade_plans','follow_ups','session_reviews','agent_library_tests','agent_studies','lesson_confirmations','lesson_receipts','study_sessions','agent_keys','lesson_grants','library_records','knowledge_links',
    'quiz_attempts','conflicts','reviews','citations','strategy_rules','findings','case_outcomes','decisions','cases','alerts','ledger','positions','orders','agent_requests','agent_run_attribution',
    'opportunity_events','opportunities','watch_items','incidents','session_runs','agent_comparisons','schedules','agent_permissions','agent_assessments','agent_checks','agent_versions','accounts',
    'experiment_trades','experiment_results','experiments','snapshots','activations','strategy_stages','strategy_lineage',
    'strategy_versions','strategies','observations','risk_policies','criteria','kill_switches','webhook_events','candles','routes','role_defaults','oauth_flows','connection_secrets','instrument_aliases','instruments','connections','fx_rates',
    'model_passages','model_calls','cost_entries','task_events','tasks','budgets','knowledge_versions','knowledge_items','passages','source_versions','sources'] loop
    execute format('delete from tl.%I where owner_id = $1 and space = ''sandbox''', t) using me;
  end loop;
  perform set_config('tl.resetting', '', true);
end $$;
