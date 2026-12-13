-- Daily how-to video check-up, run inside the database with pg_cron + pg_net (no secrets needed).
create extension if not exists pg_net;
create extension if not exists pg_cron;

create table public.video_checks (
  request_id bigint primary key,
  chore_id uuid not null references public.chores on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.video_checks enable row level security;
revoke all on public.video_checks from anon, authenticated;

-- step 1: send one request per linked video (YouTube/Vimeo through their oEmbed endpoints)
create function public.video_checkup_send() returns int language plpgsql security definer set search_path = '' as
$$ declare c record; n int := 0; u text; rid bigint;
begin
  delete from public.video_checks where created_at < now() - interval '2 days';
  for c in select id, video_url from public.chores where not archived and video_url like 'http%' loop
    u := case
      when c.video_url ~* '^https?://([a-z]+\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)/'
        then 'https://www.youtube.com/oembed?format=json&url=' || replace(replace(c.video_url, '&', '%26'), '?', '%3F')
      when c.video_url ~* '^https?://(www\.)?vimeo\.com/'
        then 'https://vimeo.com/api/oembed.json?url=' || replace(c.video_url, '&', '%26')
      else c.video_url end;
    select net.http_get(url := u, timeout_milliseconds := 8000) into rid;
    insert into public.video_checks (request_id, chore_id) values (rid, c.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- step 2: read the answers, mark links, tell whoever added a link that broke
create function public.video_checkup_collect() returns int language plpgsql security definer set search_path = '' as
$$ declare r record; n int := 0; works boolean;
begin
  for r in
    select v.request_id, c.id, c.family_id, c.name, c.video_status, c.created_by, h.status_code
    from public.video_checks v
    join public.chores c on c.id = v.chore_id
    join net._http_response h on h.id = v.request_id
  loop
    works := coalesce(r.status_code between 200 and 399, false);
    update public.chores set video_status = case when works then 'ok' else 'broken' end, video_checked_at = now()
      where id = r.id;
    if not works and r.video_status <> 'broken' then
      insert into public.notes (family_id, user_id, text)
      select r.family_id, p.id,
        'The how-to video for "' || r.name || '" no longer works. Players see the starter video until you add a new one.'
      from public.profiles p
      where p.family_id = r.family_id and (p.id = r.created_by or (r.created_by is null and p.role = 'parent'));
    end if;
    delete from public.video_checks where request_id = r.request_id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.video_checkup_send, public.video_checkup_collect from public, anon, authenticated;

select cron.schedule('video-checkup-send', '17 9 * * *', 'select public.video_checkup_send()');
select cron.schedule('video-checkup-collect', '27 9 * * *', 'select public.video_checkup_collect()');
