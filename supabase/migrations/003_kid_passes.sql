-- One-time passes the add-kid function creates (service role only) right before making a kid's login.
-- (Auth adds app metadata after the user row is inserted, so the signup trigger can't rely on it.)
create table public.kid_passes (
  token uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families on delete cascade,
  expires_at timestamptz not null default now() + interval '5 minutes'
);
alter table public.kid_passes enable row level security;
revoke all on public.kid_passes from anon, authenticated;
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as
$$ declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  fid uuid; byr int; tzv text; nm text;
begin
  nm := left(coalesce(nullif(trim(m->>'name'), ''), 'Player'), 40);
  byr := case when (m->>'birth_year') ~ '^\d{4}$' then (m->>'birth_year')::int end;

  -- kid accounts: only valid with an unexpired one-time pass made by a parent through add-kid
  if coalesce(m->>'kid_pass', '') ~ '^[0-9a-f-]{36}$' then
    delete from public.kid_passes where token = (m->>'kid_pass')::uuid and expires_at > now() returning family_id into fid;
    if fid is null then raise exception 'Kid pass expired'; end if;
    insert into public.profiles (id, family_id, name, role, birth_year) values (new.id, fid, nm, 'kid', byr);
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
revoke execute on function public.handle_new_user from public, anon, authenticated;
