-- Market time and receipt time are two facts. `cutoff` is the end of the newest bar a decision used;
-- `decided_at` is when that bar was in hand. For a feed without delay they are equal.
alter table tl.decisions add column decided_at timestamptz;
-- `arrived_at` is when the provider released a bar; `received_at` is when this system stored it.
alter table tl.candles add column received_at timestamptz not null default now();
-- The close an order was sized on, so money promised to a waiting order is not promised twice.
alter table tl.orders add column ref_price numeric;

------------------------------------------------------------------ lesson import
-- Pictures and recordings that belong to a lesson. A recording is a link with a time; it is never counted as read text.
create table tl.source_media (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null default tl.uid(), space text not null check (space in ('work', 'sandbox')), created_at timestamptz not null default clock_timestamp(),
  source_id uuid not null, kind text not null check (kind in ('image', 'video', 'audio')), caption text not null check (length(caption) between 1 and 1000),
  url text check (url ~ '^https?://'), at_seconds int check (at_seconds between 0 and 360000), passage_ordinal int check (passage_ordinal > 0),
  mime text check (mime in ('image/png', 'image/jpeg', 'image/webp')), data bytea check (length(data) <= 2000000), checksum text,
  foreign key (owner_id, space, source_id) references tl.sources (owner_id, space, id) on delete cascade,
  check ((data is null) = (mime is null)), check (data is not null or url is not null), check (data is null or kind = 'image'));
alter table tl.source_media enable row level security;
create policy owner_only on tl.source_media to tl_web using (owner_id = (select tl.uid())) with check (owner_id = (select tl.uid()));
create policy worker_read on tl.source_media for select to tl_worker using (true);
grant select, insert, delete on tl.source_media to tl_web;
grant select on tl.source_media to tl_worker;
create index source_media_source on tl.source_media (source_id);
