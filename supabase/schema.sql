-- Complete sessions from the Quest browser (anon key).
-- Run this in the Supabase SQL editor after creating the project.
-- Anon can insert only. Anon cannot select, update or delete.

create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),
  participant_code text not null,
  "group" text not null,
  posture text,
  started_at timestamptz,
  completed_at timestamptz not null default now(),
  tlx jsonb,
  nausea jsonb,
  app_version text,
  trials jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists sessions_participant_code_idx
  on public.sessions (participant_code);

create index if not exists sessions_completed_at_idx
  on public.sessions (completed_at);

alter table public.sessions enable row level security;

revoke all on table public.sessions from anon, authenticated;
grant insert on table public.sessions to anon;

drop policy if exists "anon_insert_sessions" on public.sessions;
create policy "anon_insert_sessions"
  on public.sessions
  for insert
  to anon
  with check (true);
