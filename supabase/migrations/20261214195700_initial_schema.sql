-- Initial Supabase schema for dean-tracker
-- Tables: daily_records, activity_tags, ai_insights_cache

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.daily_records (
  date date primary key,
  wake_up_time time,
  night_wakings text check (night_wakings in ('NONE', 'ONCE', 'TWICE', 'MULTIPLE')),
  nap_start time,
  nap_end time,
  nap_duration_minutes integer check (nap_duration_minutes >= 0 and nap_duration_minutes <= 360),
  afternoon_activity text,
  bed_time time,
  sleep_difficulty text check (sleep_difficulty in ('EASY', 'MEDIUM', 'HARD')),
  bedtime_duration_minutes integer check (bedtime_duration_minutes >= 0 and bedtime_duration_minutes <= 240),
  notes text,
  morning_updated_by text,
  afternoon_updated_by text,
  evening_updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_daily_records_updated_at on public.daily_records;
create trigger trg_daily_records_updated_at
  before update on public.daily_records
  for each row
  execute function public.set_updated_at();

create table if not exists public.activity_tags (
  id bigint generated always as identity primary key,
  name text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.ai_insights_cache (
  id bigint generated always as identity primary key,
  cache_key text not null unique,
  period_days integer not null default 7,
  records_hash text not null,
  insights_json jsonb not null,
  model text,
  created_at timestamptz not null default now(),
  expires_at timestamptz
);

create index if not exists idx_ai_insights_cache_expires_at on public.ai_insights_cache (expires_at);

alter table public.daily_records enable row level security;
alter table public.activity_tags enable row level security;
alter table public.ai_insights_cache enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update on public.daily_records to anon, authenticated;
grant select, insert on public.activity_tags to anon, authenticated;
grant select on public.ai_insights_cache to anon, authenticated;

drop policy if exists "Allow read daily_records" on public.daily_records;
create policy "Allow read daily_records"
  on public.daily_records for select
  to anon, authenticated
  using (true);

drop policy if exists "Allow insert daily_records" on public.daily_records;
create policy "Allow insert daily_records"
  on public.daily_records for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Allow update daily_records" on public.daily_records;
create policy "Allow update daily_records"
  on public.daily_records for update
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow read activity_tags" on public.activity_tags;
create policy "Allow read activity_tags"
  on public.activity_tags for select
  to anon, authenticated
  using (true);

drop policy if exists "Allow insert activity_tags" on public.activity_tags;
create policy "Allow insert activity_tags"
  on public.activity_tags for insert
  to anon, authenticated
  with check (length(trim(name)) > 0);

drop policy if exists "Allow read ai_insights_cache" on public.ai_insights_cache;
create policy "Allow read ai_insights_cache"
  on public.ai_insights_cache for select
  to anon, authenticated
  using (true);
