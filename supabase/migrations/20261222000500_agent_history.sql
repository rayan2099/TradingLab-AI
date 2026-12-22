-- A recorded actor belongs to one run. Never infer an actor from today's model settings.
create table tl.agent_run_attribution (
  owner_id uuid not null,
  space text not null check(space in ('work','sandbox')),
  run_id uuid primary key,
  agent_key text not null check(length(agent_key) between 1 and 150),
  display_name text not null check(length(display_name) between 1 and 150),
  version_key text not null check(length(version_key) between 1 and 180),
  cohort text,
  starting_capital numeric check(starting_capital>0),
  grant_ref uuid,
  created_at timestamptz not null default clock_timestamp(),
  foreign key(owner_id,space,run_id) references tl.session_runs(owner_id,space,id),
  check((agent_key='builtin:rules') = (grant_ref is null))
);
create index agent_runs_owner on tl.agent_run_attribution(owner_id,space,agent_key,version_key);
alter table tl.agent_run_attribution enable row level security;
create policy own_agent_runs on tl.agent_run_attribution for select to tl_web using (owner_id=(select tl.uid()));
create policy worker_agent_runs on tl.agent_run_attribution to tl_worker using (true) with check (true);
revoke all on tl.agent_run_attribution from public,tl_worker,tl_web;
grant select on tl.agent_run_attribution to tl_web;
grant select,insert on tl.agent_run_attribution to tl_worker;
create trigger append_only before update or delete on tl.agent_run_attribution for each row execute function tl.forbid_change();

-- The worker supplies evidence. The owner chooses access independently.
create table tl.agent_assessments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  space text not null check(space in ('work','sandbox')),
  account_id uuid not null,
  agent_key text not null check(length(agent_key) between 1 and 150 and agent_key <> 'builtin:rules'),
  version_key text not null check(length(version_key) between 1 and 180),
  display_name text not null check(length(display_name) between 1 and 150),
  evidence_ref text not null check(length(trim(evidence_ref))>0),
  passed text[] not null default '{}',
  expires_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(owner_id,space,id),
  unique(owner_id,space,account_id,agent_key,version_key,evidence_ref),
  foreign key(owner_id,space,account_id) references tl.accounts(owner_id,space,id)
);
create table tl.agent_permissions (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  owner_id uuid not null default tl.uid(),
  space text not null check(space in ('work','sandbox')),
  assessment_id uuid not null,
  approved boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(owner_id,space,id),
  foreign key(owner_id,space,assessment_id) references tl.agent_assessments(owner_id,space,id)
);
create index agent_evidence_latest on tl.agent_assessments(owner_id,space,account_id,agent_key,version_key,created_at desc,id desc);
create index agent_permission_latest on tl.agent_permissions(assessment_id,seq desc);
alter table tl.agent_assessments enable row level security;
alter table tl.agent_permissions enable row level security;
revoke all on tl.agent_assessments, tl.agent_permissions from public,tl_worker,tl_web;
grant select on tl.agent_assessments, tl.agent_permissions to tl_web,tl_worker;
grant insert on tl.agent_assessments to tl_worker;
grant insert(space,assessment_id,approved) on tl.agent_permissions to tl_web;
create policy own_agent_checks on tl.agent_assessments for select to tl_web using (owner_id=(select tl.uid()));
create policy own_agent_access on tl.agent_permissions to tl_web using (owner_id=(select tl.uid())) with check (owner_id=(select tl.uid()));
create policy worker_checks on tl.agent_assessments to tl_worker using (true) with check (true);
create policy worker_permissions on tl.agent_permissions for select to tl_worker using (true);
create trigger append_only before update or delete on tl.agent_assessments for each row execute function tl.forbid_change();
create trigger append_only before update or delete on tl.agent_permissions for each row execute function tl.forbid_change();
alter table tl.agent_run_attribution add foreign key(owner_id,space,grant_ref) references tl.agent_permissions(owner_id,space,id);
