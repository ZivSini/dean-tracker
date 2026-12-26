-- Add daycare_schedule to child_profile for day-of-week context in AI predictions & insights

alter table public.child_profile
  add column if not exists daycare_schedule jsonb not null default '{}'::jsonb;

update public.child_profile
set daycare_schedule = '{
  "0": { "in_daycare": true, "drop_off": "07:30", "pick_up": "15:45" },
  "1": { "in_daycare": true, "drop_off": "07:30", "pick_up": "15:45" },
  "2": { "in_daycare": true, "drop_off": "07:30", "pick_up": "15:45" },
  "3": { "in_daycare": true, "drop_off": "07:30", "pick_up": "15:45" },
  "4": { "in_daycare": true, "drop_off": "07:30", "pick_up": "15:45" },
  "5": { "in_daycare": true, "drop_off": "07:30", "pick_up": "11:45" },
  "6": { "in_daycare": false }
}'::jsonb
where name = 'דין';
