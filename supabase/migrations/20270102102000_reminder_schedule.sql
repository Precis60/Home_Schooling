-- Runs the reminders function once a minute, but only when a lesson starts
-- within the next two hours and somebody has reminders turned on.
-- Deploy the "reminders" function before applying this.
create extension if not exists pg_cron;
create extension if not exists pg_net;

insert into public.hs_server_config (key, value)
values ('reminder_token', to_jsonb(encode(extensions.gen_random_bytes(32), 'hex')))
on conflict (key) do nothing;

select cron.schedule('hs-lesson-reminders', '* * * * *', $job$
  select net.http_post(
    url := 'https://rkmrzflpgrdqnfdexens.supabase.co/functions/v1/reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-reminder-token', c.value #>> '{}'),
    body := '{"action":"run"}'::jsonb)
  from public.hs_server_config c
  where c.key = 'reminder_token'
    and exists (select 1 from public.hs_push_subscriptions)
    and exists (
      select 1 from public.hs_tasks t
      where t.data->>'startDate' = to_char(now() at time zone 'Australia/Melbourne', 'YYYY-MM-DD')
        and t.data->>'startTime' ~ '^[0-2][0-9]:[0-5][0-9]$'
        and coalesce(t.data->>'status', '') not in ('Completed', 'Cancelled')
        and (t.data->>'startTime') between to_char(now() at time zone 'Australia/Melbourne', 'HH24:MI')
          and case when to_char(now() at time zone 'Australia/Melbourne', 'HH24') >= '22' then '23:59'
              else to_char((now() at time zone 'Australia/Melbourne') + interval '2 hours', 'HH24:MI') end)
$job$);

-- Keep the sent list short.
select cron.schedule('hs-reminder-tidy', '15 3 * * *', $job$
  delete from public.hs_push_sent where sent_at < now() - interval '7 days'
$job$);
