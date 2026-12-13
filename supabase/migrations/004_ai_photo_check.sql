-- AI photo check add-on.
-- With families.ai_addon on, finish_job parks the job in 'checking'. The ai-check edge function
-- shows both photos to Claude and calls ai_decide: pass -> paid, fail -> back to the player with a
-- reason, unsure -> a parent decides. Any AI failure falls back to the basic flow, so jobs never get stuck.

alter table public.families
  add column ai_used int not null default 0,
  add column ai_period date not null default date_trunc('month', now())::date,
  add column ai_limit int not null default 250;

alter table public.jobs
  add column ai jsonb,
  add column ai_tries int not null default 0;
alter table public.jobs drop constraint jobs_status_check;
alter table public.jobs add constraint jobs_status_check
  check (status in ('started','checking','pending','approved','rejected'));

-- finish_job: same checks and pay math as before; only the final step changes when the add-on is on.
create or replace function public.finish_job(p_job uuid, p_after text) returns public.jobs language plpgsql security definer set search_path = '' as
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
    status = case when f.ai_addon then 'checking' when needs then 'pending' else 'approved' end
  where id = j.id returning * into j;
  update public.chores set last_done = td, archived = (every = 'once') where id = c.id;
  if f.ai_addon then
    null; -- the ai-check function decides next
  elsif needs then
    perform public.note(f.id, p.id, me.name || ' finished "' || c.name || '". Check the photos.')
      from public.profiles p where p.family_id = f.id and p.role = 'parent';
  else
    perform public.credit_job(j.id);
  end if;
  return j;
end $$;

-- Counts one AI check against the family's monthly allowance. Returns false when it's used up.
create function public.ai_take(p_family uuid) returns boolean language plpgsql security definer set search_path = '' as
$$ declare f public.families; m date := date_trunc('month', now())::date;
begin
  select * into f from public.families where id = p_family for update;
  if f.ai_period <> m then update public.families set ai_period = m, ai_used = 0 where id = p_family; f.ai_used := 0; end if;
  if f.ai_used >= f.ai_limit then return false; end if;
  update public.families set ai_used = ai_used + 1 where id = p_family;
  return true;
end $$;

-- Applies the outcome of a check. p_verdict: done | not_done | unsure | error.
-- 'error' (AI down, no key, allowance used up) behaves exactly like the basic plan.
create function public.ai_decide(p_job uuid, p_verdict text, p_reason text, p_ai jsonb) returns text language plpgsql security definer set search_path = '' as
$$ declare j public.jobs; me public.profiles; f public.families; has_parent boolean; needs boolean; outcome text;
begin
  select * into j from public.jobs where id = p_job and status = 'checking' for update;
  if not found then return 'skipped'; end if;
  select * into me from public.profiles where id = j.user_id;
  select * into f from public.families where id = j.family_id;
  has_parent := exists (select 1 from public.profiles p where p.family_id = f.id and p.role = 'parent' and p.id <> me.id);
  needs := me.role <> 'parent' and f.approve_members;

  if p_verdict = 'not_done' then
    -- second miss on the same job goes to a parent instead of looping forever
    if j.ai_tries >= 1 and has_parent then p_verdict := 'unsure';
    else
      update public.jobs set status = 'started', after_path = null, after_at = null, ai = p_ai,
        ai_tries = ai_tries + 1, note = p_reason where id = j.id;
      update public.chores set last_done = j.prev_last_done, archived = false where id = j.chore_id;
      perform public.note(f.id, me.id, 'Not yet: "' || j.chore_name || '". ' || p_reason || ' Take a new after photo.');
      return 'retry';
    end if;
  end if;

  if p_verdict = 'done' then
    update public.jobs set status = 'approved', ai = p_ai, note = p_reason where id = j.id;
    perform public.credit_job(j.id);
    if me.role <> 'parent' then
      perform public.note(f.id, p.id, 'AI approved ' || me.name || '''s "' || j.chore_name || '" +$' || j.pay || '.')
        from public.profiles p where p.family_id = f.id and p.role = 'parent';
    end if;
    return 'approved';
  end if;

  -- unsure or error: a parent decides if there is one to ask, otherwise the basic rules apply
  outcome := case when p_verdict = 'unsure' and has_parent then 'pending'
                  when p_verdict = 'error' and needs then 'pending'
                  else 'approved' end;
  update public.jobs set status = outcome, ai = p_ai, note = p_reason where id = j.id;
  if outcome = 'pending' then
    perform public.note(f.id, p.id, me.name || ' finished "' || j.chore_name || '". ' ||
      case when p_verdict = 'unsure' then 'The AI wasn''t sure: ' || p_reason || ' ' else '' end || 'Check the photos.')
      from public.profiles p where p.family_id = f.id and p.role = 'parent' and p.id <> me.id;
  else
    perform public.credit_job(j.id);
  end if;
  return outcome;
end $$;

-- beta: the add-on is free to switch on until payments are added
create function public.set_ai_addon(p_on boolean) returns void language plpgsql security definer set search_path = '' as
$$ begin
  if not public.is_parent() then raise exception 'Parents only'; end if;
  update public.families set ai_addon = p_on where id = public.my_family();
end $$;

revoke execute on function public.ai_take, public.ai_decide from public, anon, authenticated;
grant execute on function public.set_ai_addon to authenticated;
