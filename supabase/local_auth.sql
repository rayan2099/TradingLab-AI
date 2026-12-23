-- LOCAL DEVELOPMENT AND TESTS ONLY. Hosted environments use Supabase Auth instead.
create extension if not exists pgcrypto;
create schema if not exists tl_local;
create table if not exists tl_local.users (id uuid primary key default gen_random_uuid(), email text unique not null, password_hash text not null, created_at timestamptz not null default now());
grant usage on schema tl_local to tl_web;
grant select, insert on tl_local.users to tl_web;
