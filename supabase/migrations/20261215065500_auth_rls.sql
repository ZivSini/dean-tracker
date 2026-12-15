-- Lock down RLS to authenticated users in allowed_parents only

create table if not exists public.allowed_parents (
  email text primary key,
  display_name text not null,
  created_at timestamptz not null default now()
);

insert into public.allowed_parents (email, display_name) values
  ('ziv264@gmail.com', 'זיו'),
  ('sapir.mal13@gmail.com', 'ספיר')
on conflict (email) do update set display_name = excluded.display_name;

alter table public.allowed_parents enable row level security;

revoke all on public.allowed_parents from anon, public;
grant select on public.allowed_parents to authenticated;

drop policy if exists "Allow parents to read own whitelist row" on public.allowed_parents;
create policy "Allow parents to read own whitelist row"
  on public.allowed_parents for select
  to authenticated
  using (lower(email) = lower((select auth.jwt() ->> 'email')));

revoke all on public.daily_records from anon, public;
revoke all on public.activity_tags from anon, public;
revoke all on public.ai_insights_cache from anon, public;

grant select, insert, update on public.daily_records to authenticated;
grant select, insert on public.activity_tags to authenticated;
grant select on public.ai_insights_cache to authenticated;

grant select on public.allowed_parents to service_role;
grant select on public.daily_records to service_role;
grant select, insert, update on public.ai_insights_cache to service_role;
grant usage, select on all sequences in schema public to service_role;

drop policy if exists "Allow read daily_records" on public.daily_records;
create policy "Allow read daily_records"
  on public.daily_records for select
  to authenticated
  using (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

drop policy if exists "Allow insert daily_records" on public.daily_records;
create policy "Allow insert daily_records"
  on public.daily_records for insert
  to authenticated
  with check (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

drop policy if exists "Allow update daily_records" on public.daily_records;
create policy "Allow update daily_records"
  on public.daily_records for update
  to authenticated
  using (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  )
  with check (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

drop policy if exists "Allow read activity_tags" on public.activity_tags;
create policy "Allow read activity_tags"
  on public.activity_tags for select
  to authenticated
  using (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

drop policy if exists "Allow insert activity_tags" on public.activity_tags;
create policy "Allow insert activity_tags"
  on public.activity_tags for insert
  to authenticated
  with check (
    length(trim(name)) > 0
    and exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

drop policy if exists "Allow read ai_insights_cache" on public.ai_insights_cache;
create policy "Allow read ai_insights_cache"
  on public.ai_insights_cache for select
  to authenticated
  using (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );
