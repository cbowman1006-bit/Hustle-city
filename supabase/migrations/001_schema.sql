-- Hustle City: core schema
-- Families (a single-plan player is a family of one), players, chores, job attempts
-- with before/after photos, rewards shop, school grades and in-app notes.

create table public.families (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  plan text not null default 'single' check (plan in ('single','family')),
  ai_addon boolean not null default false,
  invite_code text not null unique default upper(substr(md5(random()::text), 1, 6)),
  tz text not null default 'America/New_York',
  decay_pct int not null default 25 check (decay_pct between 0 and 100),       -- % of pay lost per late day
  decay_floor int not null default 25 check (decay_floor between 0 and 100),   -- lowest % a late job pays
  ontime_bonus int not null default 25 check (ontime_bonus between 0 and 200), -- % extra for beating the scheduled time
  streak_step int not null default 5 check (streak_step between 0 and 50),     -- % extra per streak day
  streak_cap int not null default 50 check (streak_cap between 0 and 200),
  steal_enabled boolean not null default true,
  steal_grace_hours int not null default 2 check (steal_grace_hours between 0 and 168),
  approve_members boolean not null default true, -- non-parents' jobs need a parent's OK
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  family_id uuid references public.families on delete set null,
  name text not null check (char_length(name) between 1 and 40),
  role text not null default 'member' check (role in ('parent','member','kid')),
  birth_year int,
  cash int not null default 0,
  xp int not null default 0,
  streak int not null default 0,
  last_day date,
  created_at timestamptz not null default now()
);
create index on public.profiles (family_id);

create table public.chores (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families on delete cascade,
  owner_id uuid references public.profiles on delete set null,   -- null = anyone's job
  created_by uuid references public.profiles on delete set null,
  name text not null check (char_length(name) between 1 and 60),
  place text not null default 'home' check (place in ('home','laundry','market','gym','bank','park','school')),
  every text not null default 'daily' check (every in ('daily','weekly','once')),
  pay int not null default 25 check (pay between 1 and 1000),
  due_time time,                      -- optional schedule: finish by this time for the on-time bonus
  min_minutes int not null default 5 check (min_minutes between 0 and 240), -- before -> after gap
  stealable boolean not null default true,
  video_url text check (video_url is null or video_url ~ '^(https?://|storage:)'),
  video_status text not null default 'none' check (video_status in ('none','unchecked','ok','broken')),
  video_checked_at timestamptz,
  last_done date,
  archived boolean not null default false,
  created_on date not null default current_date,
  created_at timestamptz not null default now()
);
create index on public.chores (family_id);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families on delete cascade,
  chore_id uuid not null references public.chores on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  chore_name text not null,
  stolen boolean not null default false,
  before_path text not null,
  before_at timestamptz not null default now(),
  after_path text,
  after_at timestamptz,
  status text not null default 'started' check (status in ('started','pending','approved','rejected')),
  pay int,
  breakdown jsonb,
  prev_last_done date,
  note text,
  created_at timestamptz not null default now()
);
create index on public.jobs (family_id, created_at desc);

create table public.rewards (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  kind text not null default 'item' check (kind in ('cash','item','experience')),
  price int not null check (price between 1 and 1000000),
  detail text check (char_length(detail) <= 120),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index on public.rewards (family_id);

create table public.redemptions (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families on delete cascade,
  reward_id uuid references public.rewards on delete set null,
  user_id uuid not null references public.profiles on delete cascade,
  reward_name text not null,
  price int not null,
  status text not null default 'pending' check (status in ('pending','approved','denied')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index on public.redemptions (family_id, created_at desc);

create table public.grades (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  subject text not null check (char_length(subject) between 1 and 40),
  grade text not null check (grade in ('A','B','C','D','F')),
  photo_path text not null,
  bonus int not null default 0,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now()
);
create index on public.grades (family_id, created_at desc);

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  text text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.notes (user_id, created_at desc);

-- ---------- helpers ----------
create function public.my_family() returns uuid language sql stable security definer set search_path = '' as
$$ select family_id from public.profiles where id = auth.uid() $$;

create function public.is_parent() returns boolean language sql stable security definer set search_path = '' as
$$ select coalesce((select role = 'parent' from public.profiles where id = auth.uid()), false) $$;

create function public.family_plan() returns text language sql stable security definer set search_path = '' as
$$ select f.plan from public.families f where f.id = public.my_family() $$;

create function public.local_today(fid uuid) returns date language sql stable security definer set search_path = '' as
$$ select (now() at time zone f.tz)::date from public.families f where f.id = fid $$;

create function public.chore_due_day(c public.chores) returns date language sql stable set search_path = '' as
$$ select case when c.every = 'once' or c.last_done is null then c.created_on
               when c.every = 'daily' then c.last_done + 1
               else c.last_done + 7 end $$;

create function public.chore_late_days(c public.chores) returns int language sql stable security definer set search_path = '' as
$$ select greatest(0, public.local_today(c.family_id) - public.chore_due_day(c)) $$;

create function public.chore_pay_now(c public.chores) returns int language sql stable security definer set search_path = '' as
$$ select greatest(ceil(c.pay * f.decay_floor / 100.0),
                   c.pay - floor(c.pay * f.decay_pct * public.chore_late_days(c) / 100.0))::int
   from public.families f where f.id = c.family_id $$;

create function public.chore_steal_open_at(c public.chores) returns timestamptz language sql stable security definer set search_path = '' as
$$ select ((public.chore_due_day(c) + coalesce(c.due_time, '23:59'::time)) at time zone f.tz)
          + make_interval(hours => f.steal_grace_hours)
   from public.families f where f.id = c.family_id $$;

create view public.chores_live with (security_invoker = true) as
select c.*,
       public.chore_due_day(c) as due_day,
       public.chore_late_days(c) as late_days,
       public.chore_pay_now(c) as pay_now,
       public.chore_steal_open_at(c) as steal_open_at,
       public.local_today(c.family_id) as today
from public.chores c
where not c.archived;

-- chores: local created_on, video status reset when the link changes
create function public.chores_before_write() returns trigger language plpgsql security definer set search_path = '' as
$$ begin
  if tg_op = 'INSERT' then
    new.created_on := public.local_today(new.family_id);
  end if;
  if tg_op = 'INSERT' or new.video_url is distinct from old.video_url then
    new.video_status := case when new.video_url is null then 'none'
                             when new.video_url like 'storage:%' then 'ok' else 'unchecked' end;
    new.video_checked_at := null;
  end if;
  return new;
end $$;
create trigger chores_before_write before insert or update on public.chores
  for each row execute function public.chores_before_write();

-- ---------- new accounts ----------
create function public.seed_family(fid uuid, uid uuid) returns void language plpgsql security definer set search_path = '' as
$$ begin
  insert into public.chores (family_id, owner_id, created_by, name, place, every, pay, due_time, min_minutes) values
    (fid, uid, uid, 'Wash the dishes', 'home', 'daily', 20, '20:00', 5),
    (fid, uid, uid, 'Make the bed', 'home', 'daily', 10, '09:00', 1),
    (fid, uid, uid, 'Do a load of laundry', 'laundry', 'weekly', 60, null, 10),
    (fid, uid, uid, 'Buy groceries', 'market', 'weekly', 50, null, 15),
    (fid, uid, uid, '30-minute workout', 'gym', 'daily', 40, null, 30),
    (fid, uid, uid, 'Walk outside for 20 min', 'park', 'daily', 25, null, 20);
  insert into public.rewards (family_id, name, kind, price, detail) values
    (fid, '$5 real cash', 'cash', 500, 'Paid out by a parent'),
    (fid, 'Takeout night', 'experience', 800, 'Pick the place'),
    (fid, 'Friend comes over', 'experience', 600, 'Afternoon or sleepover'),
    (fid, 'New game or book', 'item', 2500, 'Up to $20');
end $$;

create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as
$$ declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  a jsonb := coalesce(new.raw_app_meta_data, '{}'::jsonb);
  fid uuid; byr int; tzv text; nm text;
begin
  nm := left(coalesce(nullif(trim(m->>'name'), ''), 'Player'), 40);
  byr := case when (m->>'birth_year') ~ '^\d{4}$' then (m->>'birth_year')::int end;

  -- kid accounts are only made by a parent through the add-kid function (app metadata is server-only)
  if a ? 'kid_family' then
    insert into public.profiles (id, family_id, name, role, birth_year)
    values (new.id, (a->>'kid_family')::uuid, nm, 'kid', byr);
    return new;
  end if;

  if byr is null or extract(year from now())::int - byr < 13 then
    raise exception 'Players under 13 need a parent to create their account';
  end if;

  if coalesce(m->>'invite_code', '') <> '' then
    select id into fid from public.families where invite_code = upper(trim(m->>'invite_code')) and plan = 'family';
    if fid is null then raise exception 'That family code was not found'; end if;
    insert into public.profiles (id, family_id, name, role, birth_year) values (new.id, fid, nm, 'member', byr);
    insert into public.notes (family_id, user_id, text)
      select fid, p.id, nm || ' joined your family.' from public.profiles p where p.family_id = fid and p.role = 'parent';
    return new;
  end if;

  tzv := coalesce(m->>'tz', 'America/New_York');
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = tzv) then tzv := 'America/New_York'; end if;
  insert into public.families (name, plan, tz)
  values (left(coalesce(nullif(trim(m->>'family_name'), ''), nm || '''s crew'), 60),
          case when m->>'plan' = 'family' then 'family' else 'single' end, tzv)
  returning id into fid;
  insert into public.profiles (id, family_id, name, role, birth_year) values (new.id, fid, nm, 'parent', byr);
  perform public.seed_family(fid, new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.check_invite(p_code text) returns text language sql stable security definer set search_path = '' as
$$ select name from public.families where invite_code = upper(trim(p_code)) and plan = 'family' $$;

-- ---------- jobs ----------
create function public.note(fid uuid, uid uuid, msg text) returns void language sql security definer set search_path = '' as
$$ insert into public.notes (family_id, user_id, text) values (fid, uid, msg) $$;

create function public.credit_job(p_job uuid) returns void language plpgsql security definer set search_path = '' as
$$ declare j public.jobs; c public.chores; f public.families; d date; who text;
begin
  select * into j from public.jobs where id = p_job;
  select * into c from public.chores where id = j.chore_id;
  select * into f from public.families where id = j.family_id;
  d := (j.after_at at time zone f.tz)::date;
  update public.profiles set
    cash = cash + j.pay, xp = xp + j.pay,
    streak = case when last_day = d then streak when last_day = d - 1 then streak + 1 else 1 end,
    last_day = greatest(coalesce(last_day, d), d)
  where id = j.user_id;
  if j.stolen and c.owner_id is not null and c.owner_id <> j.user_id then
    select name into who from public.profiles where id = j.user_id;
    update public.profiles set streak = 0 where id = c.owner_id;
    perform public.note(j.family_id, c.owner_id,
      who || ' stole your job "' || j.chore_name || '" and took $' || j.pay || '. Your streak is gone.');
  end if;
end $$;

create function public.start_job(p_chore uuid, p_before text) returns public.jobs language plpgsql security definer set search_path = '' as
$$ declare me public.profiles; c public.chores; f public.families; j public.jobs; st boolean := false;
begin
  select * into me from public.profiles where id = auth.uid();
  select * into c from public.chores where id = p_chore and family_id = me.family_id and not archived;
  if not found then raise exception 'Job not found'; end if;
  select * into f from public.families where id = c.family_id;
  if public.chore_due_day(c) > public.local_today(c.family_id) then raise exception 'This job is not due yet'; end if;
  if c.owner_id is not null and c.owner_id <> me.id then
    if not (f.steal_enabled and c.stealable) then raise exception 'This job belongs to someone else'; end if;
    if now() < public.chore_steal_open_at(c) then raise exception 'This job is not up for grabs yet'; end if;
    st := true;
  end if;
  if split_part(p_before, '/', 1) <> me.family_id::text or split_part(p_before, '/', 2) <> me.id::text then
    raise exception 'Bad photo';
  end if;
  delete from public.jobs where chore_id = c.id and user_id = me.id and status = 'started';
  insert into public.jobs (family_id, chore_id, user_id, chore_name, stolen, before_path)
  values (c.family_id, c.id, me.id, c.name, st, p_before) returning * into j;
  if st then
    perform public.note(c.family_id, c.owner_id, me.name || ' is stealing your job "' || c.name || '"! Finish it first.');
  end if;
  return j;
end $$;

create function public.finish_job(p_job uuid, p_after text) returns public.jobs language plpgsql security definer set search_path = '' as
$$ declare me public.profiles; j public.jobs; c public.chores; f public.families;
  base int; late int; ontime int := 0; sbonus int := 0; ns int; td date; needs boolean;
begin
  select * into me from public.profiles where id = auth.uid();
  select * into j from public.jobs where id = p_job and user_id = me.id and status = 'started' for update;
  if not found then raise exception 'Job not found'; end if;
  select * into c from public.chores where id = j.chore_id for update;
  select * into f from public.families where id = j.family_id;
  if c.archived or public.chore_due_day(c) > public.local_today(c.family_id) then
    delete from public.jobs where id = j.id;
    raise exception 'Someone already finished this job';
  end if;
  if now() - j.before_at < make_interval(mins => c.min_minutes) then
    raise exception 'Too fast. This job needs at least % minutes between photos.', c.min_minutes;
  end if;
  if p_after = j.before_path or split_part(p_after, '/', 1) <> me.family_id::text or split_part(p_after, '/', 2) <> me.id::text then
    raise exception 'Bad photo';
  end if;
  td := public.local_today(f.id);
  late := public.chore_late_days(c);
  base := public.chore_pay_now(c);
  if late = 0 and c.due_time is not null and (now() at time zone f.tz)::time <= c.due_time then
    ontime := round(base * f.ontime_bonus / 100.0);
  end if;
  ns := case when me.last_day = td then me.streak when me.last_day = td - 1 then me.streak + 1 else 1 end;
  sbonus := round(base * least(f.streak_cap, f.streak_step * (ns - 1)) / 100.0);
  needs := me.role <> 'parent' and f.approve_members;
  update public.jobs set after_path = p_after, after_at = now(), pay = base + ontime + sbonus,
    breakdown = jsonb_build_object('pay', c.pay, 'late_days', late, 'pay_now', base, 'ontime', ontime,
                                   'streak', sbonus, 'streak_days', ns, 'lost', c.pay - base),
    prev_last_done = c.last_done,
    status = case when needs then 'pending' else 'approved' end
  where id = j.id returning * into j;
  update public.chores set last_done = td, archived = (every = 'once') where id = c.id;
  if needs then
    perform public.note(f.id, p.id, me.name || ' finished "' || c.name || '". Check the photos.')
      from public.profiles p where p.family_id = f.id and p.role = 'parent';
  else
    perform public.credit_job(j.id);
  end if;
  return j;
end $$;

create function public.cancel_job(p_job uuid) returns void language sql security definer set search_path = '' as
$$ delete from public.jobs where id = p_job and user_id = auth.uid() and status = 'started' $$;

create function public.decide_job(p_job uuid, p_ok boolean, p_note text default null) returns void language plpgsql security definer set search_path = '' as
$$ declare j public.jobs;
begin
  if not public.is_parent() then raise exception 'Parents only'; end if;
  select * into j from public.jobs where id = p_job and family_id = public.my_family() and status = 'pending' for update;
  if not found then raise exception 'Nothing to approve'; end if;
  if p_ok then
    update public.jobs set status = 'approved', note = p_note where id = j.id;
    perform public.credit_job(j.id);
    perform public.note(j.family_id, j.user_id, 'Approved: "' || j.chore_name || '" +$' || j.pay);
  else
    update public.jobs set status = 'rejected', note = p_note where id = j.id;
    update public.chores set last_done = j.prev_last_done, archived = false where id = j.chore_id;
    perform public.note(j.family_id, j.user_id, 'Sent back: "' || j.chore_name || '"' || coalesce(' - ' || p_note, '') || '. Try again.');
  end if;
end $$;

-- ---------- grades ----------
create function public.submit_grade(p_subject text, p_grade text, p_photo text) returns public.grades language plpgsql security definer set search_path = '' as
$$ declare me public.profiles; g public.grades; prev text; b int; auto boolean;
begin
  select * into me from public.profiles where id = auth.uid();
  if split_part(p_photo, '/', 1) <> me.family_id::text or split_part(p_photo, '/', 2) <> me.id::text then raise exception 'Bad photo'; end if;
  b := case p_grade when 'A' then 100 when 'B' then 60 when 'C' then 25 else 0 end;
  select grade into prev from public.grades
    where user_id = me.id and lower(subject) = lower(trim(p_subject)) and status = 'approved' order by created_at desc limit 1;
  if prev is not null and position(p_grade in 'ABCDF') < position(prev in 'ABCDF') then b := b + 50; end if;
  auto := me.role = 'parent';
  insert into public.grades (family_id, user_id, subject, grade, photo_path, bonus, status)
  values (me.family_id, me.id, trim(p_subject), p_grade, p_photo, b, case when auto then 'approved' else 'pending' end)
  returning * into g;
  if auto then
    update public.profiles set cash = cash + b, xp = xp + b where id = me.id;
  else
    perform public.note(me.family_id, p.id, me.name || ' turned in a grade: ' || p_grade || ' in ' || g.subject || '.')
      from public.profiles p where p.family_id = me.family_id and p.role = 'parent';
  end if;
  return g;
end $$;

create function public.decide_grade(p_id uuid, p_ok boolean) returns void language plpgsql security definer set search_path = '' as
$$ declare g public.grades;
begin
  if not public.is_parent() then raise exception 'Parents only'; end if;
  select * into g from public.grades where id = p_id and family_id = public.my_family() and status = 'pending' for update;
  if not found then raise exception 'Nothing to approve'; end if;
  update public.grades set status = case when p_ok then 'approved' else 'rejected' end where id = g.id;
  if p_ok then
    update public.profiles set cash = cash + g.bonus, xp = xp + g.bonus where id = g.user_id;
    perform public.note(g.family_id, g.user_id, 'Grade approved: ' || g.grade || ' in ' || g.subject || ' +$' || g.bonus);
  else
    perform public.note(g.family_id, g.user_id, 'Grade not approved: ' || g.subject);
  end if;
end $$;

-- ---------- reward shop ----------
create function public.request_reward(p_reward uuid) returns public.redemptions language plpgsql security definer set search_path = '' as
$$ declare me public.profiles; r public.rewards; x public.redemptions;
begin
  select * into me from public.profiles where id = auth.uid() for update;
  select * into r from public.rewards where id = p_reward and family_id = me.family_id and active;
  if not found then raise exception 'Reward not found'; end if;
  if me.cash < r.price then raise exception 'Not enough cash yet'; end if;
  if me.role = 'parent' then
    update public.profiles set cash = cash - r.price where id = me.id;
    insert into public.redemptions (family_id, reward_id, user_id, reward_name, price, status, decided_at)
    values (me.family_id, r.id, me.id, r.name, r.price, 'approved', now()) returning * into x;
  else
    insert into public.redemptions (family_id, reward_id, user_id, reward_name, price)
    values (me.family_id, r.id, me.id, r.name, r.price) returning * into x;
    perform public.note(me.family_id, p.id, me.name || ' wants "' || r.name || '" for $' || r.price || '.')
      from public.profiles p where p.family_id = me.family_id and p.role = 'parent';
  end if;
  return x;
end $$;

create function public.decide_redemption(p_id uuid, p_ok boolean) returns void language plpgsql security definer set search_path = '' as
$$ declare x public.redemptions; bal int;
begin
  if not public.is_parent() then raise exception 'Parents only'; end if;
  select * into x from public.redemptions where id = p_id and family_id = public.my_family() and status = 'pending' for update;
  if not found then raise exception 'Nothing to approve'; end if;
  if p_ok then
    select cash into bal from public.profiles where id = x.user_id for update;
    if bal < x.price then raise exception 'They do not have enough cash anymore'; end if;
    update public.profiles set cash = cash - x.price where id = x.user_id;
  end if;
  update public.redemptions set status = case when p_ok then 'approved' else 'denied' end, decided_at = now() where id = x.id;
  perform public.note(x.family_id, x.user_id,
    case when p_ok then 'Approved: "' || x.reward_name || '". Enjoy it!' else 'Not this time: "' || x.reward_name || '".' end);
end $$;

-- ---------- family management ----------
create function public.set_member_role(p_user uuid, p_role text) returns void language plpgsql security definer set search_path = '' as
$$ begin
  if not public.is_parent() then raise exception 'Parents only'; end if;
  if p_role not in ('parent','member') then raise exception 'Bad role'; end if;
  if p_user = auth.uid() and p_role <> 'parent'
     and (select count(*) from public.profiles where family_id = public.my_family() and role = 'parent') < 2 then
    raise exception 'Your family needs at least one parent';
  end if;
  update public.profiles set role = p_role
  where id = p_user and family_id = public.my_family() and role <> 'kid';
end $$;

create function public.remove_member(p_user uuid) returns void language plpgsql security definer set search_path = '' as
$$ begin
  if not public.is_parent() then raise exception 'Parents only'; end if;
  if p_user = auth.uid() then raise exception 'You cannot remove yourself'; end if;
  update public.chores set owner_id = null where owner_id = p_user and family_id = public.my_family();
  update public.profiles set family_id = null where id = p_user and family_id = public.my_family();
end $$;

create function public.set_plan(p_plan text) returns void language plpgsql security definer set search_path = '' as
$$ begin
  -- beta: plans are free to switch until payments are added
  if not public.is_parent() then raise exception 'Parents only'; end if;
  if p_plan not in ('single','family') then raise exception 'Bad plan'; end if;
  update public.families set plan = p_plan where id = public.my_family();
end $$;

create function public.new_invite_code() returns text language plpgsql security definer set search_path = '' as
$$ declare code text;
begin
  if not public.is_parent() then raise exception 'Parents only'; end if;
  code := upper(substr(md5(random()::text), 1, 6));
  update public.families set invite_code = code where id = public.my_family();
  return code;
end $$;

-- ---------- security ----------
alter table public.families enable row level security;
alter table public.profiles enable row level security;
alter table public.chores enable row level security;
alter table public.jobs enable row level security;
alter table public.rewards enable row level security;
alter table public.redemptions enable row level security;
alter table public.grades enable row level security;
alter table public.notes enable row level security;

create policy fam_read on public.families for select to authenticated using (id = public.my_family());
create policy fam_edit on public.families for update to authenticated using (id = public.my_family() and public.is_parent());
create policy prof_read on public.profiles for select to authenticated using (family_id = public.my_family() or id = auth.uid());
create policy prof_edit on public.profiles for update to authenticated using (id = auth.uid());
create policy chore_read on public.chores for select to authenticated using (family_id = public.my_family());
create policy chore_add on public.chores for insert to authenticated with check (
  family_id = public.my_family() and public.is_parent()
  and (owner_id is null or exists (select 1 from public.profiles p where p.id = owner_id and p.family_id = public.my_family()))
  and (video_url is null or public.family_plan() = 'family'));
create policy chore_edit on public.chores for update to authenticated using (family_id = public.my_family() and public.is_parent())
  with check (family_id = public.my_family()
  and (owner_id is null or exists (select 1 from public.profiles p where p.id = owner_id and p.family_id = public.my_family()))
  and (video_url is null or public.family_plan() = 'family'));
create policy chore_del on public.chores for delete to authenticated using (family_id = public.my_family() and public.is_parent());
create policy job_read on public.jobs for select to authenticated using (family_id = public.my_family());
create policy rew_read on public.rewards for select to authenticated using (family_id = public.my_family());
create policy rew_add on public.rewards for insert to authenticated with check (family_id = public.my_family() and public.is_parent());
create policy rew_edit on public.rewards for update to authenticated using (family_id = public.my_family() and public.is_parent());
create policy rew_del on public.rewards for delete to authenticated using (family_id = public.my_family() and public.is_parent());
create policy red_read on public.redemptions for select to authenticated using (family_id = public.my_family());
create policy grade_read on public.grades for select to authenticated using (family_id = public.my_family());
create policy note_read on public.notes for select to authenticated using (user_id = auth.uid());
create policy note_edit on public.notes for update to authenticated using (user_id = auth.uid());

-- column-level limits: cash, streaks, roles and job results only change through the functions above
revoke insert, update, delete on all tables in schema public from anon, authenticated;
grant update (name, tz, decay_pct, decay_floor, ontime_bonus, streak_step, streak_cap, steal_enabled, steal_grace_hours, approve_members)
  on public.families to authenticated;
grant update (name) on public.profiles to authenticated;
grant insert (family_id, owner_id, created_by, name, place, every, pay, due_time, min_minutes, stealable, video_url),
      update (owner_id, name, place, every, pay, due_time, min_minutes, stealable, video_url),
      delete on public.chores to authenticated;
grant insert (family_id, name, kind, price, detail), update (name, kind, price, detail, active), delete on public.rewards to authenticated;
grant update (read) on public.notes to authenticated;
revoke select on all tables in schema public from anon;

revoke execute on all functions in schema public from public, anon;
grant execute on function public.my_family, public.is_parent, public.family_plan, public.local_today,
  public.chore_due_day, public.chore_late_days, public.chore_pay_now, public.chore_steal_open_at,
  public.start_job, public.finish_job, public.cancel_job, public.decide_job,
  public.submit_grade, public.decide_grade, public.request_reward, public.decide_redemption,
  public.set_member_role, public.remove_member, public.set_plan, public.new_invite_code to authenticated;
grant execute on function public.check_invite to anon, authenticated;
revoke execute on function public.credit_job, public.note, public.seed_family, public.handle_new_user, public.chores_before_write
  from authenticated;

-- ---------- photo + video storage ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('proofs', 'proofs', false, 10485760, array['image/jpeg','image/png','image/webp']),
  ('videos', 'videos', false, 52428800, array['video/mp4','video/webm','video/quicktime']);

create policy proofs_add on storage.objects for insert to authenticated with check (
  bucket_id = 'proofs' and (storage.foldername(name))[1] = public.my_family()::text
  and (storage.foldername(name))[2] = auth.uid()::text);
create policy proofs_read on storage.objects for select to authenticated using (
  bucket_id = 'proofs' and (storage.foldername(name))[1] = public.my_family()::text);
create policy videos_add on storage.objects for insert to authenticated with check (
  bucket_id = 'videos' and (storage.foldername(name))[1] = public.my_family()::text
  and public.is_parent() and public.family_plan() = 'family');
create policy videos_read on storage.objects for select to authenticated using (
  bucket_id = 'videos' and (storage.foldername(name))[1] = public.my_family()::text);
create policy videos_del on storage.objects for delete to authenticated using (
  bucket_id = 'videos' and (storage.foldername(name))[1] = public.my_family()::text and public.is_parent());

-- ---------- live sync ----------
alter publication supabase_realtime add table
  public.families, public.profiles, public.chores, public.jobs, public.rewards, public.redemptions, public.grades, public.notes;
