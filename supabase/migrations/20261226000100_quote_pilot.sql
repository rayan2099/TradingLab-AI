-- Separate, opt-in paper experiment using delayed single-symbol quotes.
-- The main strategy portfolio and orders remain untouched.
create table tl.quote_pilots (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(),
  space text not null check (space = 'work'), created_at timestamptz not null default clock_timestamp(),
  session_date date not null, connection_id uuid not null, account_id uuid not null,
  symbols text[] not null check (symbols = array['1120','2010','2222']::text[]),
  capital numeric not null check (capital > 0), costs jsonb not null,
  status text not null default 'armed' check (status in ('armed','running','done','incomplete','stopped')),
  state jsonb not null default '{}', reason text,
  unique (owner_id, space, session_date), unique(owner_id,space,id),
  foreign key (owner_id, space, connection_id) references tl.connections (owner_id,space,id),
  foreign key (owner_id, space, account_id) references tl.accounts (owner_id,space,id));
alter table tl.quote_pilots enable row level security;
create policy quote_owner_read on tl.quote_pilots for select to tl_web using (owner_id=(select tl.uid()));
create policy quote_owner_arm on tl.quote_pilots for insert to tl_web with check (owner_id=(select tl.uid()) and status='armed');
create policy quote_owner_stop on tl.quote_pilots for update to tl_web
  using (owner_id=(select tl.uid()) and status in ('armed','running')) with check (owner_id=(select tl.uid()) and status='stopped');
create policy quote_worker on tl.quote_pilots to tl_worker using (true) with check (true);
grant select, insert(space,session_date,connection_id,account_id,symbols,capital,costs), update(status) on tl.quote_pilots to tl_web;
grant select,insert,update on tl.quote_pilots to tl_worker;

create table tl.quote_observations (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null,
  space text not null check (space = 'work'), created_at timestamptz not null default clock_timestamp(),
  pilot_id uuid not null, slot timestamptz not null, symbol text not null check (symbol in ('1120','2010','2222')),
  received_at timestamptz, market_at timestamptz, price numeric check (price > 0),
  volume numeric check (volume >= 0), result text not null default 'reserved',
  unique (pilot_id,slot,symbol),
  foreign key(owner_id,space,pilot_id) references tl.quote_pilots(owner_id,space,id));
alter table tl.quote_observations enable row level security;
create policy observation_owner_read on tl.quote_observations for select to tl_web using (owner_id=(select tl.uid()));
create policy observation_worker on tl.quote_observations to tl_worker using (true) with check (true);
grant select on tl.quote_observations to tl_web;
grant select,insert,update on tl.quote_observations to tl_worker;
