-- The owner's day: what they concluded about each finished session, and what they still have to do.
-- Both are the owner's own notes. The worker has no access to them, so no agent or rule can read them, and nothing here approves or places anything.
create table tl.session_reviews (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  run_id uuid not null, followed text not null check (followed in ('yes', 'partly', 'no', 'skipped')), note text not null default '' check (length(note) <= 2000),
  unique (owner_id, space, run_id), foreign key (owner_id, space, run_id) references tl.session_runs (owner_id, space, id));
create index on tl.session_reviews (run_id);
create table tl.follow_ups (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  body text not null check (length(body) between 1 and 500), due date not null, run_id uuid, done_at timestamptz, outcome text not null default '' check (length(outcome) <= 500),
  foreign key (owner_id, space, run_id) references tl.session_runs (owner_id, space, id));
create index on tl.follow_ups (run_id);
create index on tl.follow_ups (owner_id, space, due) where done_at is null;
do $$ declare t text; begin
  foreach t in array array['session_reviews', 'follow_ups'] loop
    execute format('alter table tl.%I enable row level security', t);
    execute format('create policy owner_only on tl.%I to tl_web using (owner_id = (select tl.uid())) with check (owner_id = (select tl.uid()))', t);
  end loop;
end $$;
grant select, insert (space, run_id, followed, note), update (followed, note, created_at) on tl.session_reviews to tl_web;
grant select, insert (space, body, due, run_id), update (due, done_at, outcome) on tl.follow_ups to tl_web;

-- A session is reviewed only once it is over, whoever asks.
create function tl.check_session_review() returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from tl.session_runs r where r.id = new.run_id and r.owner_id = new.owner_id and r.space = new.space and r.status = 'done' and r.account_id is null) then
    raise exception 'only a finished session of the main account is reviewed' using errcode = 'TL003';
  end if;
  return new;
end $$;
create trigger check_session_review before insert on tl.session_reviews for each row execute function tl.check_session_review();

-- The reset of 20261223000100, which now removes the two new tables first.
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
  foreach t in array array['follow_ups','session_reviews','agent_library_tests','agent_studies','lesson_confirmations','lesson_receipts','study_sessions','agent_keys','lesson_grants','library_records','knowledge_links',
    'quiz_attempts','conflicts','reviews','citations','strategy_rules','findings','case_outcomes','decisions','cases','alerts','ledger','positions','orders','agent_requests','agent_run_attribution',
    'opportunity_events','opportunities','watch_items','incidents','session_runs','agent_comparisons','schedules','agent_permissions','agent_assessments','agent_checks','agent_versions','accounts',
    'experiment_trades','experiment_results','experiments','snapshots','activations','strategy_stages','strategy_lineage',
    'strategy_versions','strategies','observations','risk_policies','criteria','kill_switches','webhook_events','candles','routes','role_defaults','oauth_flows','connection_secrets','instrument_aliases','instruments','connections','fx_rates',
    'model_passages','model_calls','cost_entries','task_events','tasks','budgets','knowledge_versions','knowledge_items','passages','source_versions','sources'] loop
    execute format('delete from tl.%I where owner_id = $1 and space = ''sandbox''', t) using me;
  end loop;
  perform set_config('tl.resetting', '', true);
end $$;
