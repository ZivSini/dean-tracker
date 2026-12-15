-- Web Push subscriptions table, RLS, and pg_cron schedule

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_email text not null,
  user_name text,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  morning_enabled boolean not null default true,
  morning_time text not null default '07:00',
  afternoon_enabled boolean not null default true,
  afternoon_time text not null default '16:00',
  evening_enabled boolean not null default true,
  evening_time text not null default '20:30',
  timezone text not null default 'Asia/Jerusalem',
  last_sent_morning_date date,
  last_sent_afternoon_date date,
  last_sent_evening_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_push_subscriptions_updated_at on public.push_subscriptions;
create trigger trg_push_subscriptions_updated_at
  before update on public.push_subscriptions
  for each row
  execute function public.set_updated_at();

alter table public.push_subscriptions enable row level security;

revoke all on public.push_subscriptions from anon, public;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant usage, select on sequence push_subscriptions_id_seq to authenticated;

grant select, update, delete on public.push_subscriptions to service_role;
grant usage, select on sequence push_subscriptions_id_seq to service_role;

drop policy if exists "Allow parents manage own push_subscriptions" on public.push_subscriptions;
create policy "Allow parents manage own push_subscriptions"
  on public.push_subscriptions for all
  to authenticated
  using (
    lower(user_email) = lower((select auth.jwt() ->> 'email'))
    and exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  )
  with check (
    lower(user_email) = lower((select auth.jwt() ->> 'email'))
    and exists (
      select 1 from public.allowed_parents ap
      where lower(ap.email) = lower((select auth.jwt() ->> 'email'))
    )
  );

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.unschedule('send-push-reminders-every-5m')
where exists (select 1 from cron.job where jobname = 'send-push-reminders-every-5m');

select cron.schedule(
  'send-push-reminders-every-5m',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://dfbxhwihbymlcqptlfem.supabase.co/functions/v1/send-push-reminders',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{"mode": "cron"}'::jsonb
  );
  $$
);
