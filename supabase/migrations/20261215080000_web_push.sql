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
  )
  where exists (
    select 1
    from public.push_subscriptions ps
    cross join lateral (
      select
        (now() at time zone coalesce(ps.timezone, 'Asia/Jerusalem'))::date as today_d,
        to_char(now() at time zone coalesce(ps.timezone, 'Asia/Jerusalem'), 'HH24:MI') as now_hm
    ) t
    left join public.daily_records dr on dr.date = t.today_d
    where
      (
        ps.morning_enabled
        and t.now_hm >= ps.morning_time
        and (ps.last_sent_morning_date is null or ps.last_sent_morning_date < t.today_d)
        and (dr.date is null or (dr.wake_up_time is null and dr.night_wakings is null))
      )
      or (
        ps.afternoon_enabled
        and t.now_hm >= ps.afternoon_time
        and (ps.last_sent_afternoon_date is null or ps.last_sent_afternoon_date < t.today_d)
        and (dr.date is null or (dr.nap_start is null and dr.nap_end is null and dr.nap_duration_minutes is null and dr.afternoon_activity is null))
      )
      or (
        ps.evening_enabled
        and t.now_hm >= ps.evening_time
        and (ps.last_sent_evening_date is null or ps.last_sent_evening_date < t.today_d)
        and (dr.date is null or (dr.bed_time is null and dr.sleep_difficulty is null and dr.bedtime_duration_minutes is null))
      )
  );
  $$
);
