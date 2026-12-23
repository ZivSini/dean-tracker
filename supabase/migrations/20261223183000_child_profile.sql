-- Store child profile metadata (Dean's birth date: 2025-01-19) for age-aware AI sleep recommendations

create table if not exists public.child_profile (
  id bigint generated always as identity primary key,
  name text not null unique,
  birth_date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_child_profile_updated_at on public.child_profile;
create trigger trg_child_profile_updated_at
  before update on public.child_profile
  for each row
  execute function public.set_updated_at();

insert into public.child_profile (name, birth_date) values
  ('דין', '2025-01-19')
on conflict (name) do update set birth_date = excluded.birth_date;

alter table public.child_profile enable row level security;

revoke all on public.child_profile from anon, public;
grant select, update on public.child_profile to authenticated;
grant select on public.child_profile to service_role;

drop policy if exists "Allow read child_profile" on public.child_profile;
create policy "Allow read child_profile"
  on public.child_profile for select
  to authenticated
  using (
    exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

drop policy if exists "Allow update child_profile" on public.child_profile;
create policy "Allow update child_profile"
  on public.child_profile for update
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
