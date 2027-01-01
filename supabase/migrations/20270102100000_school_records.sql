-- School records: lesson plans, submissions, marks, skills, courses, training,
-- goals, per-person settings, phone reminders and the (off by default) tutor.
-- Additive only. No existing row, column or policy is removed.

-- ---------------------------------------------------------------------------
-- Revisions: lets the browser notice that somebody else saved first.
-- ---------------------------------------------------------------------------
alter table public.hs_tasks add column if not exists revision integer not null default 0;
alter table public.hs_spaces add column if not exists revision integer not null default 0;

create or replace function hs_private.hs_bump_revision()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function hs_private.hs_bump_revision() from public, anon, authenticated;

drop trigger if exists hs_tasks_revision on public.hs_tasks;
create trigger hs_tasks_revision before update on public.hs_tasks
  for each row execute function hs_private.hs_bump_revision();
drop trigger if exists hs_spaces_revision on public.hs_spaces;
create trigger hs_spaces_revision before update on public.hs_spaces
  for each row execute function hs_private.hs_bump_revision();

create or replace function hs_private.hs_touch()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;
revoke all on function hs_private.hs_touch() from public, anon, authenticated;

create or replace function hs_private.hs_is_area(area text)
returns boolean
language sql
immutable
set search_path = ''
as $fn$
  select area in ('english','maths','science','humanities','arts','languages','hpe','technology');
$fn$;
revoke all on function hs_private.hs_is_area(text) from public, anon;
grant execute on function hs_private.hs_is_area(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Lesson plans. The manager writes them, the student reads their own.
-- ---------------------------------------------------------------------------
create table if not exists public.hs_lesson_plans (
  task_id text primary key references public.hs_tasks(id) on delete cascade,
  learning_areas text[] not null default '{}'
    check (learning_areas <@ array['english','maths','science','humanities','arts','languages','hpe','technology']),
  goal text not null default '' check (char_length(goal) <= 4000),
  success text not null default '' check (char_length(success) <= 4000),
  links jsonb not null default '[]'::jsonb check (jsonb_typeof(links) = 'array' and pg_column_size(links) < 20000),
  updated_at timestamptz not null default now()
);

-- What the student hands in. Work files use the existing lesson file links.
create table if not exists public.hs_submissions (
  task_id text primary key references public.hs_tasks(id) on delete cascade,
  student_id uuid not null references auth.users(id),
  reflection text not null default '' check (char_length(reflection) <= 10000),
  confidence smallint check (confidence between 1 and 5),
  submitted_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists hs_submissions_student on public.hs_submissions (student_id);

-- ---------------------------------------------------------------------------
-- Courses and marks. Only the manager can write these.
-- ---------------------------------------------------------------------------
create table if not exists public.hs_courses (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references auth.users(id),
  title text not null check (char_length(title) between 1 and 200),
  learning_area text check (learning_area is null or hs_private.hs_is_area(learning_area)),
  school_year integer not null check (school_year between 2020 and 2045),
  year_level smallint not null check (year_level between 1 and 12),
  credits numeric(4,2) not null default 1 check (credits between 0 and 10),
  final_mark numeric(5,2) check (final_mark between 0 and 100),
  taught_by text not null default 'parent' check (taught_by in ('parent','online','school')),
  provider text not null default '' check (char_length(provider) <= 200),
  materials text not null default '' check (char_length(materials) <= 4000),
  description text not null default '' check (char_length(description) <= 8000),
  core_area text not null default 'none' check (core_area in ('none','english','maths','science','social','additional')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hs_courses_student on public.hs_courses (student_id);

create table if not exists public.hs_assessments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references auth.users(id),
  -- A mark outlives the lesson it came from.
  task_id text references public.hs_tasks(id) on delete set null,
  course_id uuid references public.hs_courses(id) on delete set null,
  title text not null check (char_length(title) between 1 and 300),
  learning_area text not null check (hs_private.hs_is_area(learning_area)),
  score numeric(7,2) check (score >= 0),
  max_score numeric(7,2) check (max_score > 0),
  feedback text not null default '' check (char_length(feedback) <= 10000),
  assessed_on date not null default ((now() at time zone 'Australia/Melbourne')::date),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((score is null) = (max_score is null))
);
create index if not exists hs_assessments_student on public.hs_assessments (student_id, assessed_on);
create index if not exists hs_assessments_task on public.hs_assessments (task_id);
create index if not exists hs_assessments_course on public.hs_assessments (course_id);

create table if not exists public.hs_skills (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references auth.users(id),
  learning_area text not null check (hs_private.hs_is_area(learning_area)),
  name text not null check (char_length(name) between 1 and 200),
  level smallint not null default 0 check (level between 0 and 4),
  note text not null default '' check (char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hs_skills_student on public.hs_skills (student_id);

-- ---------------------------------------------------------------------------
-- Training log. The student can log their own.
-- ---------------------------------------------------------------------------
create table if not exists public.hs_training (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references auth.users(id),
  session_date date not null,
  kind text not null check (kind in ('football','swimming','gym','basketball','running','recovery','other')),
  minutes integer not null check (minutes between 1 and 600),
  effort smallint not null check (effort between 1 and 10),
  note text not null default '' check (char_length(note) <= 2000),
  created_at timestamptz not null default now()
);
create index if not exists hs_training_student on public.hs_training (student_id, session_date);

-- ---------------------------------------------------------------------------
-- Goals. student_id null means "all students".
-- ---------------------------------------------------------------------------
create table if not exists public.hs_goals (
  id text primary key check (char_length(id) between 1 and 80),
  student_id uuid references auth.users(id),
  name text not null check (char_length(name) between 1 and 300),
  target integer not null default 0 check (target between 0 and 100000),
  list_id text not null default '',
  start_date date,
  end_date date,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hs_goals_student on public.hs_goals (student_id);

-- Templates, automations and saved views, one row per person and kind.
create table if not exists public.hs_user_state (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null check (key in ('templates','automations','savedViews')),
  data jsonb not null default '[]'::jsonb check (jsonb_typeof(data) = 'array'),
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- ---------------------------------------------------------------------------
-- Phone reminders
-- ---------------------------------------------------------------------------
create table if not exists public.hs_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  -- The sender only ever calls the browser makers' own push services.
  endpoint text not null unique check (
    char_length(endpoint) <= 1000 and endpoint ~
    '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/'
  ),
  p256dh text not null check (char_length(p256dh) between 20 and 200),
  auth text not null check (char_length(auth) between 10 and 100),
  lead_minutes smallint not null default 10 check (lead_minutes between 0 and 120),
  created_at timestamptz not null default now()
);
create index if not exists hs_push_subscriptions_user on public.hs_push_subscriptions (user_id);

create table if not exists public.hs_push_sent (
  subscription_id uuid not null references public.hs_push_subscriptions(id) on delete cascade,
  task_id text not null,
  starts_at text not null,
  sent_at timestamptz not null default now(),
  primary key (subscription_id, task_id, starts_at)
);

-- Server-only values (push signing key, scheduler token). No browser access.
create table if not exists public.hs_server_config (
  key text primary key,
  value jsonb not null
);

-- ---------------------------------------------------------------------------
-- Tutor. Off until the manager turns it on and an API key is configured.
-- ---------------------------------------------------------------------------
create table if not exists public.hs_tutor_settings (
  id text primary key default 'main' check (id = 'main'),
  enabled boolean not null default false,
  daily_messages integer not null default 30 check (daily_messages between 1 and 200),
  monthly_tokens integer not null default 1000000 check (monthly_tokens between 1000 and 20000000),
  updated_at timestamptz not null default now()
);
insert into public.hs_tutor_settings (id) values ('main') on conflict do nothing;

create table if not exists public.hs_tutor_messages (
  id bigint generated always as identity primary key,
  student_id uuid not null references auth.users(id),
  task_id text references public.hs_tasks(id) on delete set null,
  role text not null check (role in ('user','assistant')),
  content text not null check (char_length(content) <= 20000),
  tokens integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists hs_tutor_messages_student on public.hs_tutor_messages (student_id, created_at);
create index if not exists hs_tutor_messages_task on public.hs_tutor_messages (task_id);

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------
do $do$
declare t text;
begin
  foreach t in array array['hs_lesson_plans','hs_submissions','hs_courses','hs_assessments','hs_skills','hs_goals','hs_user_state','hs_tutor_settings']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format('create trigger %I before update on public.%I for each row execute function hs_private.hs_touch()', t || '_touch', t);
  end loop;
end
$do$;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
do $do$
declare t text;
begin
  foreach t in array array['hs_lesson_plans','hs_submissions','hs_courses','hs_assessments','hs_skills','hs_training','hs_goals','hs_user_state','hs_push_subscriptions','hs_push_sent','hs_server_config','hs_tutor_settings','hs_tutor_messages']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  foreach t in array array['hs_lesson_plans','hs_submissions','hs_courses','hs_assessments','hs_skills','hs_training','hs_goals']
  loop
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || ' manager all', t);
    execute format('create policy %I on public.%I for all to authenticated using ((select public.hs_is_manager())) with check ((select public.hs_is_manager()))', t || ' manager all', t);
  end loop;
  foreach t in array array['hs_courses','hs_assessments','hs_skills','hs_training']
  loop
    execute format('drop policy if exists %I on public.%I', t || ' student read', t);
    execute format('create policy %I on public.%I for select to authenticated using (student_id = (select auth.uid()))', t || ' student read', t);
  end loop;
end
$do$;

-- The lookup on hs_tasks runs under that table's own policies, so "exists"
-- is true only for a lesson the person can already open.
create policy "hs_lesson_plans student read" on public.hs_lesson_plans
  for select to authenticated
  using (exists (select 1 from public.hs_tasks t where t.id = task_id));

create policy "hs_submissions student read" on public.hs_submissions
  for select to authenticated
  using (student_id = (select auth.uid()));
create policy "hs_submissions student insert" on public.hs_submissions
  for insert to authenticated
  with check (student_id = (select auth.uid()) and exists (select 1 from public.hs_tasks t where t.id = task_id));
create policy "hs_submissions student update" on public.hs_submissions
  for update to authenticated
  using (student_id = (select auth.uid()))
  with check (student_id = (select auth.uid()) and exists (select 1 from public.hs_tasks t where t.id = task_id));

create policy "hs_training student insert" on public.hs_training
  for insert to authenticated with check (student_id = (select auth.uid()));
create policy "hs_training student update" on public.hs_training
  for update to authenticated using (student_id = (select auth.uid())) with check (student_id = (select auth.uid()));
create policy "hs_training student delete" on public.hs_training
  for delete to authenticated using (student_id = (select auth.uid()));

create policy "hs_goals student read" on public.hs_goals
  for select to authenticated using (student_id = (select auth.uid()) or student_id is null);
create policy "hs_goals student insert" on public.hs_goals
  for insert to authenticated with check (student_id = (select auth.uid()) and created_by = (select auth.uid()));
-- A student can change goals they made, not the ones a manager set for them.
create policy "hs_goals student update" on public.hs_goals
  for update to authenticated
  using (student_id = (select auth.uid()) and created_by = (select auth.uid()))
  with check (student_id = (select auth.uid()) and created_by = (select auth.uid()));
create policy "hs_goals student delete" on public.hs_goals
  for delete to authenticated using (student_id = (select auth.uid()) and created_by = (select auth.uid()));

grant select, insert, update, delete on public.hs_user_state to authenticated;
create policy "hs_user_state own" on public.hs_user_state
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.hs_push_subscriptions to authenticated;
create policy "hs_push_subscriptions own" on public.hs_push_subscriptions
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- hs_push_sent and hs_server_config: no policies and no grants on purpose.

grant select on public.hs_tutor_settings to authenticated;
grant update (enabled, daily_messages, monthly_tokens) on public.hs_tutor_settings to authenticated;
create policy "hs_tutor_settings read" on public.hs_tutor_settings
  for select to authenticated using (true);
create policy "hs_tutor_settings manager update" on public.hs_tutor_settings
  for update to authenticated using ((select public.hs_is_manager())) with check ((select public.hs_is_manager()));

-- Messages are written by the server only, so a chat cannot be edited or removed.
grant select on public.hs_tutor_messages to authenticated;
create policy "hs_tutor_messages read" on public.hs_tutor_messages
  for select to authenticated using (student_id = (select auth.uid()) or (select public.hs_is_manager()));
