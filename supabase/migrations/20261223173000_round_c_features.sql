-- Round C features: exception_tag on daily_records, DELETE RLS for daily_records & activity_tags, and Realtime publication

alter table public.daily_records
  add column if not exists exception_tag text
  check (exception_tag in ('SICK', 'TEETHING', 'TRAVEL', 'OTHER'));

grant delete on public.daily_records to authenticated;
grant delete on public.activity_tags to authenticated;

drop policy if exists "Allow delete daily_records" on public.daily_records;
create policy "Allow delete daily_records"
  on public.daily_records for delete
  to authenticated
  using (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

drop policy if exists "Allow delete activity_tags" on public.activity_tags;
create policy "Allow delete activity_tags"
  on public.activity_tags for delete
  to authenticated
  using (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'daily_records'
  ) then
    alter publication supabase_realtime add table public.daily_records;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'activity_tags'
  ) then
    alter publication supabase_realtime add table public.activity_tags;
  end if;
end;
$$;
