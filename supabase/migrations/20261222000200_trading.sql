------------------------------------------------------------------ connections and market data
create table tl.connections (like tl._base including all,
  provider_key text not null, name text not null, kind text not null check (kind in ('market_data', 'alerts')),
  status text not null default 'not_tested' check (status in ('not_tested', 'connected', 'degraded', 'error', 'suspended', 'disconnected')),
  capabilities jsonb not null default '{}', config jsonb not null default '{}',
  fault boolean not null default false,      -- sandbox outage switch
  last_ok_at timestamptz, last_checked_at timestamptz, last_error text, requests int not null default 0);
select tl._own('connections', 'select, insert'); grant update (name, status, fault) on tl.connections to tl_web;

create table tl.instruments (like tl._base including all, exchange_id text not null references tl.exchanges,
  symbol text not null, name_ar text not null, name_en text not null, currency text not null, tick numeric not null check (tick > 0), lot numeric not null check (lot > 0),
  unique (owner_id, space, exchange_id, symbol));
select tl._own('instruments', 'select, insert');

create table tl.instrument_aliases (like tl._base including all, instrument_id uuid not null, connection_id uuid not null, provider_symbol text not null,
  unique (connection_id, provider_symbol));
select tl._own('instrument_aliases', 'select, insert'); select tl._ref('instrument_aliases', 'instrument_id', 'instruments'); select tl._ref('instrument_aliases', 'connection_id', 'connections');

create table tl.routes (like tl._base including all, exchange_id text not null references tl.exchanges, primary_id uuid not null, fallback_id uuid,
  updated_at timestamptz not null default now(), unique (owner_id, space, exchange_id), check (primary_id is distinct from fallback_id));
select tl._own('routes', 'select, insert'); grant update (primary_id, fallback_id, updated_at) on tl.routes to tl_web;
select tl._ref('routes', 'primary_id', 'connections'); select tl._ref('routes', 'fallback_id', 'connections');

create table tl.candles (
  owner_id uuid not null, space text not null check (space in ('work', 'sandbox')),
  instrument_id uuid not null, connection_id uuid not null, tf text not null check (tf in ('1w', '1d', '1h', '15m', '5m')),
  open_ts timestamptz not null, close_ts timestamptz not null, arrived_at timestamptz not null,
  o numeric not null, h numeric not null, l numeric not null, c numeric not null, v numeric,
  origin text not null default 'native' check (origin in ('native', 'aggregated')), delayed boolean not null default false,
  primary key (instrument_id, connection_id, tf, open_ts),
  foreign key (owner_id, space, instrument_id) references tl.instruments (owner_id, space, id),
  foreign key (owner_id, space, connection_id) references tl.connections (owner_id, space, id),
  check (close_ts > open_ts and h >= greatest(o, c, l) and l <= least(o, c) and l > 0));
create index on tl.candles (connection_id);
select tl._secure('candles', 'select');
create trigger append_only before update or delete on tl.candles for each row execute function tl.forbid_change();
revoke update on tl.candles from tl_worker;

create table tl.incidents (like tl._base including all, kind text not null check (kind in ('gap', 'conflict', 'stale', 'outage', 'switch', 'late', 'calendar')),
  exchange_id text references tl.exchanges, instrument_id uuid, connection_id uuid, run_id uuid, detail jsonb not null default '{}',
  opened_at timestamptz not null, resolved_at timestamptz, dedupe_key text not null, unique (owner_id, space, dedupe_key));
select tl._own('incidents'); select tl._ref('incidents', 'instrument_id', 'instruments'); select tl._ref('incidents', 'connection_id', 'connections');

create table tl.fx_rates (like tl._base including all, base text not null, quote text not null, rate numeric not null check (rate > 0), as_of timestamptz not null, source text not null check (length(source) > 0));
select tl._own('fx_rates', 'select, insert'); select tl._freeze('fx_rates');

create table tl.webhook_events (like tl._base including all, connection_id uuid not null, event_key text not null, payload jsonb not null, event_at timestamptz not null,
  unique (connection_id, event_key));
select tl._own('webhook_events', 'select, insert'); select tl._freeze('webhook_events'); select tl._ref('webhook_events', 'connection_id', 'connections');

------------------------------------------------------------------ strategies
create table tl.observations (like tl._base including all, code text, params jsonb not null default '{}', note text,
  supports jsonb not null default '[]', opposes jsonb not null default '[]', author_kind text not null check (author_kind in ('user', 'agent')),
  dedupe_key text not null, unique (owner_id, space, dedupe_key));
select tl._own('observations', 'select, insert'); select tl._freeze('observations');

create table tl.strategies (like tl._base including all, kind text not null check (kind in ('baseline', 'adapted', 'hybrid', 'independent')),
  name_ar text not null, name_en text not null, author_kind text not null check (author_kind in ('user', 'agent')), author_label text not null, observation_id uuid);
select tl._own('strategies', 'select, insert'); select tl._freeze('strategies'); select tl._ref('strategies', 'observation_id', 'observations');

create table tl.strategy_versions (like tl._base including all, strategy_id uuid not null, version int not null, spec jsonb not null, scope jsonb not null,
  explain jsonb not null, spec_hash text not null, unique (strategy_id, version));
select tl._own('strategy_versions', 'select, insert'); select tl._freeze('strategy_versions'); select tl._ref('strategy_versions', 'strategy_id', 'strategies');

create table tl.strategy_rules (like tl._base including all, strategy_version_id uuid not null, knowledge_version_id uuid not null, unique (strategy_version_id, knowledge_version_id));
select tl._own('strategy_rules', 'select, insert'); select tl._freeze('strategy_rules');
select tl._ref('strategy_rules', 'strategy_version_id', 'strategy_versions'); select tl._ref('strategy_rules', 'knowledge_version_id', 'knowledge_versions');

create table tl.strategy_lineage (like tl._base including all, version_id uuid not null, parent_id uuid not null, diff jsonb not null default '[]', check (version_id <> parent_id), unique (version_id, parent_id));
select tl._own('strategy_lineage', 'select, insert'); select tl._freeze('strategy_lineage');
select tl._ref('strategy_lineage', 'version_id', 'strategy_versions'); select tl._ref('strategy_lineage', 'parent_id', 'strategy_versions');

create table tl.strategy_stages (like tl._base including all, version_id uuid not null,
  stage text not null check (stage in ('hypothesis', 'testing', 'independent', 'paper', 'approved', 'rejected', 'suspended')),
  reason text not null, params jsonb not null default '{}', experiment_id uuid, actor text not null);
select tl._own('strategy_stages', 'select, insert'); select tl._freeze('strategy_stages'); select tl._ref('strategy_stages', 'version_id', 'strategy_versions');

create view tl.strategy_current with (security_invoker = true) as
select v.id, v.owner_id, v.space, v.created_at, v.strategy_id, v.version, v.spec, v.scope, v.explain, v.spec_hash,
  s.kind, s.name_ar, s.name_en, s.author_kind, s.author_label, s.observation_id, coalesce(g.stage, 'hypothesis') as stage, g.reason as stage_reason, g.params as stage_params, g.experiment_id as stage_experiment
from tl.strategy_versions v join tl.strategies s on s.id = v.strategy_id
left join lateral (select * from tl.strategy_stages g where g.version_id = v.id order by created_at desc, id limit 1) g on true;
grant select on tl.strategy_current to tl_web, tl_worker;

-- The active paper version per exchange. Only the owner (tl_web) can change it for real work;
-- the worker may only write sandbox rows (demo seed). Going back is another row, never a rewrite.
create table tl.activations (like tl._base including all, exchange_id text not null references tl.exchanges, version_id uuid, reason text not null, actor text not null);
select tl._own('activations', 'select, insert'); select tl._freeze('activations'); select tl._ref('activations', 'version_id', 'strategy_versions');
drop policy worker_all on tl.activations;
create policy worker_read on tl.activations for select to tl_worker using (true);
create policy worker_sandbox on tl.activations for insert to tl_worker with check (space = 'sandbox');
create function tl.check_activation() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.version_id is not null and not exists (select 1 from tl.strategy_current c where c.id = new.version_id and c.stage in ('paper', 'approved') and c.scope->'exchanges' ? new.exchange_id) then
    raise exception 'version has not passed evaluation for this market' using errcode = 'TL003';
  end if;
  return new;
end $$;
create trigger check_activation before insert on tl.activations for each row execute function tl.check_activation();
create view tl.active_now with (security_invoker = true) as
select distinct on (owner_id, space, exchange_id) * from tl.activations order by owner_id, space, exchange_id, created_at desc, id;
grant select on tl.active_now to tl_web, tl_worker;

------------------------------------------------------------------ experiments
create table tl.snapshots (like tl._base including all, exchange_id text not null references tl.exchanges, name text not null, content_hash text not null,
  manifest jsonb not null, splits jsonb not null, final_opened_at timestamptz);
select tl._own('snapshots');
-- Bars stay in a worker-only table so the held-out period cannot be read through the app.
create table tl.snapshot_blobs (snapshot_id uuid primary key references tl.snapshots on delete cascade, data bytea not null);
alter table tl.snapshot_blobs enable row level security;
create policy worker_all on tl.snapshot_blobs to tl_worker using (true) with check (true);
grant select, insert on tl.snapshot_blobs to tl_worker;

create table tl.criteria (like tl._base including all, version int not null, exchange_id text not null references tl.exchanges, spec jsonb not null, approved_by text not null, unique (owner_id, space, exchange_id, version));
select tl._own('criteria', 'select, insert'); select tl._freeze('criteria');
create table tl.risk_policies (like tl._base including all, version int not null, exchange_id text not null references tl.exchanges, limits jsonb not null, approved_by text not null, unique (owner_id, space, exchange_id, version));
select tl._own('risk_policies', 'select, insert'); select tl._freeze('risk_policies');
do $$ declare t text; begin
  foreach t in array array['criteria', 'risk_policies'] loop   -- the agent cannot write its own limits outside the sandbox
    execute format('drop policy worker_all on tl.%I', t);
    execute format('create policy worker_read on tl.%I for select to tl_worker using (true)', t);
    execute format('create policy worker_sandbox on tl.%I for insert to tl_worker with check (space = ''sandbox'')', t);
  end loop;
end $$;

create table tl.experiments (like tl._base including all, name text not null, kind text not null check (kind in ('comparison', 'ablation')), snapshot_id uuid not null,
  split text not null check (split in ('dev', 'validation', 'final')), version_ids uuid[] not null, baseline_id uuid, config jsonb not null, criteria_id uuid,
  task_id uuid, status text not null default 'running' check (status in ('running', 'done', 'failed')), trials int not null default 1, verdict text, summary jsonb, finished_at timestamptz);
select tl._own('experiments'); select tl._ref('experiments', 'snapshot_id', 'snapshots'); select tl._ref('experiments', 'criteria_id', 'criteria'); select tl._ref('experiments', 'task_id', 'tasks');
create table tl.experiment_results (like tl._base including all, experiment_id uuid not null, version_id uuid, arm text not null, metrics jsonb not null, equity jsonb not null,
  outcome text not null, outcome_params jsonb not null default '{}', result_hash text not null, unique (experiment_id, arm));
select tl._own('experiment_results'); select tl._freeze('experiment_results');
select tl._ref('experiment_results', 'experiment_id', 'experiments'); select tl._ref('experiment_results', 'version_id', 'strategy_versions');
create table tl.experiment_trades (like tl._base including all, result_id uuid not null, symbol text not null, qty numeric not null, signal_at timestamptz not null, entry_at timestamptz not null, exit_at timestamptz not null,
  entry numeric not null, stop numeric not null, target numeric not null, exit numeric not null, exit_reason text not null, gross numeric not null, costs numeric not null, net numeric not null, r numeric not null);
select tl._own('experiment_trades'); select tl._freeze('experiment_trades'); select tl._ref('experiment_trades', 'result_id', 'experiment_results');

------------------------------------------------------------------ daily operations
create table tl.schedules (like tl._base including all, exchange_id text not null references tl.exchanges, paused boolean not null default false,
  next_phase text, next_run_at timestamptz, last_phase text, last_run_at timestamptz, updated_at timestamptz not null default now(), unique (owner_id, space, exchange_id));
select tl._own('schedules', 'select, insert'); grant update (paused, next_run_at, next_phase, updated_at) on tl.schedules to tl_web;

create table tl.session_runs (like tl._base including all, exchange_id text not null references tl.exchanges, session_date date not null,
  mode text not null check (mode in ('replay', 'monitor')), speed numeric not null default 300 check (speed between 1 and 100000),
  status text not null default 'running' check (status in ('running', 'paused', 'done', 'cancelled', 'failed')),
  phase text not null default 'prepare' check (phase in ('prepare', 'preopen', 'open', 'review', 'done')),
  clock timestamptz not null, opens_at timestamptz not null, closes_at timestamptz not null, wall_at timestamptz not null default now(),
  checkpoint jsonb not null default '{}', report jsonb, idempotency_key text not null, unique (owner_id, space, idempotency_key));
select tl._own('session_runs', 'select, insert'); grant update (status, speed, wall_at) on tl.session_runs to tl_web;
select tl._ref('incidents', 'run_id', 'session_runs');

create table tl.watch_items (like tl._base including all, run_id uuid not null, instrument_id uuid not null, state text not null check (state in ('ready', 'pending', 'excluded')),
  reason text not null, params jsonb not null default '{}', priority int not null default 0, updated_at timestamptz not null default now(), unique (run_id, instrument_id));
select tl._own('watch_items'); select tl._ref('watch_items', 'run_id', 'session_runs'); select tl._ref('watch_items', 'instrument_id', 'instruments');

create table tl.opportunities (like tl._base including all, run_id uuid not null, instrument_id uuid not null, strategy_version_id uuid not null, timeframe text not null,
  state text not null check (state in ('investigating', 'qualified', 'rejected', 'abstained', 'expired', 'in_position', 'closed')),
  reason text not null, params jsonb not null default '{}', next_action text not null, priority int not null default 0, signal_at timestamptz not null, updated_at timestamptz not null, dedupe_key text not null,
  unique (owner_id, space, dedupe_key));
select tl._own('opportunities'); select tl._ref('opportunities', 'run_id', 'session_runs'); select tl._ref('opportunities', 'instrument_id', 'instruments'); select tl._ref('opportunities', 'strategy_version_id', 'strategy_versions');
create table tl.opportunity_events (like tl._base including all, opportunity_id uuid not null, state text not null, reason text not null, params jsonb not null default '{}', at timestamptz not null);
select tl._own('opportunity_events'); select tl._freeze('opportunity_events'); select tl._ref('opportunity_events', 'opportunity_id', 'opportunities');

create table tl.cases (like tl._base including all, instrument_id uuid not null, title_ar text not null, title_en text not null, timeframe text not null, cutoff timestamptz not null, bars jsonb not null, context jsonb not null, data_origin text not null);
select tl._own('cases'); select tl._freeze('cases'); select tl._ref('cases', 'instrument_id', 'instruments');

create table tl.decisions (like tl._base including all, track text not null check (track in ('active', 'shadow', 'case', 'retest')), opportunity_id uuid, case_id uuid, run_id uuid,
  instrument_id uuid not null, strategy_version_id uuid not null, cutoff timestamptz not null, verdict text not null check (verdict in ('qualified', 'wait', 'reject', 'abstain')),
  reason text not null, params jsonb not null default '{}', evidence jsonb not null, passages jsonb not null default '[]', inputs_hash text not null, engine_version text not null, task_id uuid);
select tl._own('decisions'); select tl._freeze('decisions');
select tl._ref('decisions', 'opportunity_id', 'opportunities'); select tl._ref('decisions', 'case_id', 'cases'); select tl._ref('decisions', 'run_id', 'session_runs');
select tl._ref('decisions', 'instrument_id', 'instruments'); select tl._ref('decisions', 'strategy_version_id', 'strategy_versions');

-- The answer and later prices become readable only after a decision for the case is stored.
create table tl.case_outcomes (like tl._base including all, case_id uuid not null unique, reference_verdict text not null, reference_reason text not null, reference_ar text not null, reference_en text not null, future_bars jsonb not null);
select tl._own('case_outcomes'); select tl._freeze('case_outcomes'); select tl._ref('case_outcomes', 'case_id', 'cases');
drop policy owner_only on tl.case_outcomes;
create policy after_decision on tl.case_outcomes for select to tl_web using (owner_id = (select tl.uid()) and exists (select 1 from tl.decisions d where d.case_id = case_outcomes.case_id and d.track = 'case'));

create table tl.findings (like tl._base including all, decision_id uuid not null, category text not null check (category in ('data', 'retrieval', 'understanding', 'application', 'risk', 'simulation')),
  note text not null, status text not null default 'open' check (status in ('open', 'retested', 'closed')), retest_decision_id uuid, author text not null, unique (decision_id, category));
select tl._own('findings', 'select, insert'); grant update (status) on tl.findings to tl_web;
select tl._ref('findings', 'decision_id', 'decisions'); select tl._ref('findings', 'retest_decision_id', 'decisions');

------------------------------------------------------------------ paper trading and risk
create table tl.kill_switches (like tl._base including all, connection_id uuid, active boolean not null, reason text not null, actor text not null);
select tl._own('kill_switches', 'select, insert'); select tl._freeze('kill_switches'); select tl._ref('kill_switches', 'connection_id', 'connections');
create view tl.kill_now with (security_invoker = true) as
select distinct on (owner_id, space, connection_id) * from tl.kill_switches order by owner_id, space, connection_id, created_at desc, id;
grant select on tl.kill_now to tl_web, tl_worker;

create table tl.accounts (like tl._base including all, exchange_id text not null references tl.exchanges, name text not null, currency text not null,
  mode text not null default 'paper' check (mode = 'paper'),          -- there is no other mode in this release
  costs jsonb not null, unique (owner_id, space, exchange_id));
select tl._own('accounts', 'select, insert'); select tl._freeze('accounts');

create table tl.orders (like tl._base including all, account_id uuid not null, opportunity_id uuid, instrument_id uuid not null, side text not null check (side in ('buy', 'sell')), qty numeric not null check (qty > 0),
  mode text not null default 'paper' check (mode = 'paper'), status text not null default 'pending' check (status in ('pending', 'filled', 'cancelled')), reason text not null,
  stop numeric, target numeric, requested_at timestamptz not null, filled_at timestamptz, price numeric, fee numeric, slippage numeric, idempotency_key text not null, unique (owner_id, space, idempotency_key));
select tl._own('orders'); select tl._ref('orders', 'account_id', 'accounts'); select tl._ref('orders', 'opportunity_id', 'opportunities'); select tl._ref('orders', 'instrument_id', 'instruments');
create function tl.guard_order() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.side = 'buy' then
    if exists (select 1 from tl.kill_now k where k.owner_id = new.owner_id and k.space = new.space and k.connection_id is null and k.active) then
      raise exception 'emergency stop is active' using errcode = 'TL004';
    end if;
    if not exists (select 1 from tl.risk_policies p join tl.accounts a on a.exchange_id = p.exchange_id and a.owner_id = p.owner_id and a.space = p.space where a.id = new.account_id) then
      raise exception 'no approved risk policy' using errcode = 'TL005';
    end if;
  end if;
  return new;
end $$;
create trigger guard_order before insert on tl.orders for each row execute function tl.guard_order();

create table tl.positions (like tl._base including all, account_id uuid not null, instrument_id uuid not null, opportunity_id uuid not null, strategy_version_id uuid not null,
  qty numeric not null check (qty > 0), entry numeric not null, stop numeric not null, target numeric not null, last_price numeric not null, bars_held int not null default 0, opened_at timestamptz not null, closed_at timestamptz,
  exit numeric, exit_reason text, fees numeric not null default 0, net numeric, updated_at timestamptz not null);
select tl._own('positions'); select tl._ref('positions', 'account_id', 'accounts'); select tl._ref('positions', 'instrument_id', 'instruments');
select tl._ref('positions', 'opportunity_id', 'opportunities'); select tl._ref('positions', 'strategy_version_id', 'strategy_versions');
create unique index one_open_position on tl.positions (account_id, instrument_id) where closed_at is null;

create table tl.ledger (like tl._base including all, account_id uuid not null, kind text not null check (kind in ('deposit', 'withdrawal', 'buy', 'sell', 'fee')), amount numeric not null, order_id uuid, at timestamptz not null, note text, idempotency_key text not null, unique (owner_id, space, idempotency_key));
select tl._own('ledger', 'select, insert'); select tl._freeze('ledger'); select tl._ref('ledger', 'account_id', 'accounts'); select tl._ref('ledger', 'order_id', 'orders');
drop policy owner_only on tl.ledger;
create policy owner_read on tl.ledger for select to tl_web using (owner_id = (select tl.uid()));
create policy owner_cash on tl.ledger for insert to tl_web with check (owner_id = (select tl.uid()) and kind in ('deposit', 'withdrawal'));

create table tl.alerts (like tl._base including all, severity text not null check (severity in ('info', 'warning', 'critical')), code text not null, params jsonb not null default '{}', mode text not null, link text,
  dedupe_key text not null, read_at timestamptz, unique (owner_id, space, dedupe_key));
select tl._own('alerts', 'select, insert'); grant update (read_at) on tl.alerts to tl_web;

------------------------------------------------------------------ sandbox reset: deletes only the caller's sandbox rows
create function tl.reset_sandbox() returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := tl.uid(); t text;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform set_config('tl.resetting', 'on', true);
  foreach t in array array['quiz_attempts','conflicts','reviews','citations','strategy_rules','findings','case_outcomes','decisions','cases','alerts','ledger','positions','orders','accounts',
    'opportunity_events','opportunities','watch_items','incidents','session_runs','schedules','experiment_trades','experiment_results','experiments','snapshots','activations','strategy_stages','strategy_lineage',
    'strategy_versions','strategies','observations','risk_policies','criteria','kill_switches','webhook_events','candles','routes','instrument_aliases','instruments','connections','fx_rates',
    'model_passages','model_calls','cost_entries','task_events','tasks','budgets','knowledge_versions','knowledge_items','passages','source_versions','sources'] loop
    execute format('delete from tl.%I where owner_id = $1 and space = ''sandbox''', t) using me;
  end loop;
  perform set_config('tl.resetting', '', true);
end $$;
revoke all on function tl.reset_sandbox() from public;
grant execute on function tl.reset_sandbox() to tl_web;
grant execute on function tl.uid(), tl.norm(text) to tl_web, tl_worker;
drop function tl._own(text, text); drop function tl._secure(text, text); drop function tl._freeze(text); drop function tl._ref(text, text, text); drop table tl._base;
