-- The Saudi price test can follow a scanned list instead of three fixed shares. Tests already recorded keep their list.
alter table tl.quote_pilots add column universe text not null default 'fixed' check (universe in ('fixed','scan'));
alter table tl.quote_pilots add column last_slot timestamptz;
alter table tl.quote_pilots drop constraint quote_pilots_symbols_check;
alter table tl.quote_pilots add constraint quote_pilots_symbols_check
  check (case universe when 'scan' then symbols = '{}'::text[] else symbols = array['1120','2010','2222']::text[] end);
alter table tl.quote_observations drop constraint quote_observations_symbol_check;
alter table tl.quote_observations add constraint quote_observations_symbol_check check (symbol ~ '^[0-9]{4}$');
grant insert (universe) on tl.quote_pilots to tl_web;
