-- Milestone 4: analytics hub and "Ask Ospod".
--
-- Downloads are counted IAB-style from the raw request log (public.episode_downloads):
--   * one download per listener (salted IP hash + user agent) per episode per 24 hours,
--   * bots, Ospod's own checks and HEAD requests (range_start = -1) don't count.
-- An hourly job rolls the log up into public.download_counts so dashboards stay fast.

-- ---------------------------------------------------------------------------
-- Plans: which analytics features a workspace has
-- ---------------------------------------------------------------------------
-- 'downloads' on every plan; 'youtube', 'imports' (Apple/Spotify files) and 'ask' from Creator up.
-- Trials get everything.
create or replace function public.workspace_has_feature(ws uuid, feature text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select case
      when w.plan_status = 'canceled' then false
      when w.plan_status = 'trialing' and (w.trial_ends_at is null or w.trial_ends_at > now()) then true
      when feature = 'downloads' then true
      else w.plan <> 'starter'
    end
    from public.workspaces w where w.id = ws
  ), false);
$$;
revoke execute on function public.workspace_has_feature(uuid, text) from public, anon;
grant execute on function public.workspace_has_feature(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Which app a request came from, and whether it's a bot
-- ---------------------------------------------------------------------------
create or replace function public.podcast_app(ua text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when ua is null or ua = '' then 'Unknown'
    when ua ilike '%spotify%' then 'Spotify'
    when ua ilike '%overcast%' then 'Overcast'
    when ua ilike '%pocketcasts%' or ua ilike '%pocket casts%' then 'Pocket Casts'
    when ua ilike '%castbox%' then 'Castbox'
    when ua ilike '%podcastaddict%' or ua ilike '%podcast addict%' then 'Podcast Addict'
    when ua ilike '%castro%' then 'Castro'
    when ua ilike '%podverse%' then 'Podverse'
    when ua ilike '%fountain%' then 'Fountain'
    when ua ilike '%antennapod%' then 'AntennaPod'
    when ua ilike '%amazonmusic%' or ua ilike '%amazon music%' or ua ilike '%alexa%' or ua ilike '%echo/%' then 'Amazon Music & Alexa'
    when ua ilike '%iheart%' then 'iHeartRadio'
    when ua ilike '%deezer%' then 'Deezer'
    when ua ilike '%youtube%' or ua ilike '%google-podcasts%' or ua ilike '%googlepodcasts%' then 'YouTube Music'
    when ua ilike '%podcasts/%' or ua ilike '%applecoremedia%' or ua ilike '%itunes%' or ua ilike '%watchos%' or ua ilike '%audiotools%' then 'Apple Podcasts'
    when ua ilike '%mozilla%' or ua ilike '%chrome%' or ua ilike '%safari%' then 'Web browser'
    else 'Other apps'
  end;
$$;

create or replace function public.is_bot_agent(ua text)
returns boolean
language sql immutable set search_path = ''
as $$
  select ua is not null and ua ~* '(bot|crawl|spider|slurp|ospod|curl/|wget|python|go-http|java/|node-fetch|axios|httpclient|headless|lighthouse|pingdom|uptime|monitor|facebookexternalhit|preview|validator|feedparser|podcastindex|podnews)';
$$;
grant execute on function public.podcast_app(text), public.is_bot_agent(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Daily download counts (the rollup)
-- ---------------------------------------------------------------------------
create table if not exists public.download_counts (
  day         date not null,
  show_id     uuid not null references public.shows (id) on delete cascade,
  episode_id  uuid not null references public.episodes (id) on delete cascade,
  app         text not null,
  country     text not null,
  downloads   integer not null,
  primary key (episode_id, day, app, country)
);
create index if not exists download_counts_show_idx on public.download_counts (show_id, day);
create index if not exists download_counts_day_idx on public.download_counts (day);

alter table public.download_counts enable row level security;
drop policy if exists "download counts: members read" on public.download_counts;
create policy "download counts: members read" on public.download_counts
  for select to authenticated
  using (public.has_workspace_role(public.show_workspace(show_id), 'viewer') or public.is_super_admin());
grant select on public.download_counts to authenticated;
grant all on public.download_counts to service_role;

-- Last time the rollup ran (one row).
create table if not exists public.analytics_state (
  id                  boolean primary key default true check (id),
  downloads_rolled_at timestamptz
);
insert into public.analytics_state (id) values (true) on conflict do nothing;
alter table public.analytics_state enable row level security;
drop policy if exists "analytics state: signed in read" on public.analytics_state;
create policy "analytics state: signed in read" on public.analytics_state for select to authenticated using (true);
grant select on public.analytics_state to authenticated;
grant all on public.analytics_state to service_role;

-- Recounts every day from p_since (UTC) onwards. Safe to run repeatedly.
create or replace function public.refresh_download_counts(p_since date default (now() at time zone 'utc')::date - 2)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  rows_written integer;
begin
  delete from public.download_counts where day >= p_since;

  insert into public.download_counts (day, show_id, episode_id, app, country, downloads)
  select (r.created_at at time zone 'utc')::date, r.show_id, r.episode_id,
         public.podcast_app(r.user_agent), coalesce(nullif(upper(r.country), ''), '??'), count(*)
  from (
    select d.*,
           lag(d.created_at) over (partition by d.listener, coalesce(d.user_agent, ''), d.episode_id order by d.created_at) as prev_at
    from public.episode_downloads d
    -- Look one day further back, so a listener who started yesterday isn't counted again today.
    where d.created_at >= (p_since - 1)::timestamp at time zone 'utc'
      and coalesce(d.range_start, 0) >= 0
      and not public.is_bot_agent(d.user_agent)
  ) r
  where r.created_at >= p_since::timestamp at time zone 'utc'
    and (r.prev_at is null or r.created_at - r.prev_at >= interval '24 hours')
  group by 1, 2, 3, 4, 5;
  get diagnostics rows_written = row_count;

  update public.analytics_state set downloads_rolled_at = now() where id;
  return rows_written;
end;
$$;
revoke execute on function public.refresh_download_counts(date) from public, anon, authenticated;
grant execute on function public.refresh_download_counts(date) to service_role;

-- ---------------------------------------------------------------------------
-- YouTube numbers (fetched with the show's YouTube connection, cached here)
-- ---------------------------------------------------------------------------
create table if not exists public.youtube_video_stats (
  episode_id        uuid primary key references public.episodes (id) on delete cascade,
  show_id           uuid not null references public.shows (id) on delete cascade,
  video_id          text not null,
  views             bigint not null default 0,
  watch_minutes     bigint not null default 0,
  avg_view_seconds  integer not null default 0,
  likes             bigint not null default 0,
  comments          bigint not null default 0,
  fetched_at        timestamptz not null default now()
);
create table if not exists public.youtube_daily (
  show_id        uuid not null references public.shows (id) on delete cascade,
  day            date not null,
  views          bigint not null default 0,
  watch_minutes  bigint not null default 0,
  primary key (show_id, day)
);
alter table public.shows add column if not exists youtube_stats_at timestamptz;

alter table public.youtube_video_stats enable row level security;
alter table public.youtube_daily enable row level security;
drop policy if exists "youtube stats: members read" on public.youtube_video_stats;
create policy "youtube stats: members read" on public.youtube_video_stats
  for select to authenticated
  using (public.has_workspace_role(public.show_workspace(show_id), 'viewer') or public.is_super_admin());
drop policy if exists "youtube daily: members read" on public.youtube_daily;
create policy "youtube daily: members read" on public.youtube_daily
  for select to authenticated
  using (public.has_workspace_role(public.show_workspace(show_id), 'viewer') or public.is_super_admin());
grant select on public.youtube_video_stats, public.youtube_daily to authenticated;
grant all on public.youtube_video_stats, public.youtube_daily to service_role;

-- Saves fetched YouTube numbers. Editors and up, on plans with YouTube analytics.
-- p_videos: [{episode_id, video_id, views, watch_minutes, avg_view_seconds, likes, comments}]
-- p_days:   [{day, views, watch_minutes}]
create or replace function public.save_youtube_stats(p_show uuid, p_videos jsonb, p_days jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid := public.show_workspace(p_show);
begin
  if ws is null or not public.has_workspace_role(ws, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not public.workspace_has_feature(ws, 'youtube') then
    raise exception 'YouTube analytics are on the Creator plan and up.' using errcode = '42501';
  end if;

  insert into public.youtube_video_stats (episode_id, show_id, video_id, views, watch_minutes, avg_view_seconds, likes, comments, fetched_at)
  select v.episode_id, p_show, v.video_id, coalesce(v.views, 0), coalesce(v.watch_minutes, 0),
         coalesce(v.avg_view_seconds, 0), coalesce(v.likes, 0), coalesce(v.comments, 0), now()
  from jsonb_to_recordset(coalesce(p_videos, '[]')) as v(episode_id uuid, video_id text, views bigint, watch_minutes bigint,
                                                          avg_view_seconds integer, likes bigint, comments bigint)
  join public.episodes e on e.id = v.episode_id and e.show_id = p_show
  on conflict (episode_id) do update set
    video_id = excluded.video_id, views = excluded.views, watch_minutes = excluded.watch_minutes,
    avg_view_seconds = excluded.avg_view_seconds, likes = excluded.likes, comments = excluded.comments,
    fetched_at = excluded.fetched_at;

  insert into public.youtube_daily (show_id, day, views, watch_minutes)
  select p_show, d.day, coalesce(d.views, 0), coalesce(d.watch_minutes, 0)
  from jsonb_to_recordset(coalesce(p_days, '[]')) as d(day date, views bigint, watch_minutes bigint)
  where d.day is not null
  on conflict (show_id, day) do update set views = excluded.views, watch_minutes = excluded.watch_minutes;

  update public.shows set youtube_stats_at = now() where id = p_show;
end;
$$;
revoke execute on function public.save_youtube_stats(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_youtube_stats(uuid, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Apple Podcasts and Spotify numbers, from files the podcaster uploads
-- ---------------------------------------------------------------------------
create table if not exists public.platform_stats (
  id             bigint generated always as identity primary key,
  show_id        uuid not null references public.shows (id) on delete cascade,
  platform       text not null check (platform in ('apple', 'spotify')),
  episode_id     uuid references public.episodes (id) on delete set null,
  episode_title  text,
  day            date,
  -- plays, listeners, engaged, followers, hours (whatever the file had)
  metrics        jsonb not null default '{}',
  imported_at    timestamptz not null default now(),
  imported_by    uuid references public.profiles (id) on delete set null
);
create index if not exists platform_stats_show_idx on public.platform_stats (show_id, platform);
alter table public.platform_stats enable row level security;
drop policy if exists "platform stats: members read" on public.platform_stats;
create policy "platform stats: members read" on public.platform_stats
  for select to authenticated
  using (public.has_workspace_role(public.show_workspace(show_id), 'viewer') or public.is_super_admin());
grant select on public.platform_stats to authenticated;
grant all on public.platform_stats to service_role;

-- Replaces the show's numbers for one platform with a newly uploaded file. Episodes are matched by title.
-- p_rows: [{title, day, metrics}]
create or replace function public.import_platform_stats(p_show uuid, p_platform text, p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid := public.show_workspace(p_show);
  total integer;
  matched integer;
begin
  if ws is null or not public.has_workspace_role(ws, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not public.workspace_has_feature(ws, 'imports') then
    raise exception 'Apple and Spotify numbers are on the Creator plan and up.' using errcode = '42501';
  end if;
  if p_platform not in ('apple', 'spotify') then
    raise exception 'Unknown platform';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'The file has no rows we could read.';
  end if;
  if jsonb_array_length(p_rows) > 20000 then
    raise exception 'That file is too big. Export a shorter date range.';
  end if;

  delete from public.platform_stats where show_id = p_show and platform = p_platform;

  insert into public.platform_stats (show_id, platform, episode_id, episode_title, day, metrics, imported_by)
  select p_show, p_platform,
         (select e.id from public.episodes e
           where e.show_id = p_show and r.title is not null
             and lower(regexp_replace(e.title, '\W+', '', 'g')) = lower(regexp_replace(r.title, '\W+', '', 'g'))
           order by e.published_at desc nulls last limit 1),
         left(r.title, 300), r.day, coalesce(r.metrics, '{}'), auth.uid()
  from jsonb_to_recordset(p_rows) as r(title text, day date, metrics jsonb);

  select count(*), count(episode_id) into total, matched
  from public.platform_stats where show_id = p_show and platform = p_platform;
  return jsonb_build_object('rows', total, 'matched', matched);
end;
$$;
revoke execute on function public.import_platform_stats(uuid, text, jsonb) from public, anon;
grant execute on function public.import_platform_stats(uuid, text, jsonb) to authenticated;

create or replace function public.clear_platform_stats(p_show uuid, p_platform text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.has_workspace_role(public.show_workspace(p_show), 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from public.platform_stats where show_id = p_show and platform = p_platform;
end;
$$;
revoke execute on function public.clear_platform_stats(uuid, text) from public, anon;
grant execute on function public.clear_platform_stats(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- One show's analytics for a date range, in one call (dashboard and Ask Ospod)
-- ---------------------------------------------------------------------------
-- Runs with the caller's rights, so people only see shows they belong to.
create or replace function public.show_analytics(p_show uuid, p_from date, p_to date)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with c as (
    select * from public.download_counts where show_id = p_show and day between p_from and p_to
  ),
  eps as (
    select e.id, e.title, e.published_at, e.youtube_video_id
    from public.episodes e
    where e.show_id = p_show and e.status in ('published', 'scheduled') and e.published_at <= now()
  ),
  all_counts as (
    select episode_id, day, sum(downloads)::bigint downloads
    from public.download_counts where show_id = p_show group by 1, 2
  )
  select jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'total', (select coalesce(sum(downloads), 0) from c),
    'previous_total', (
      select coalesce(sum(downloads), 0) from public.download_counts
      where show_id = p_show and day between p_from - (p_to - p_from + 1) and p_from - 1),
    'all_time', (select coalesce(sum(downloads), 0) from public.download_counts where show_id = p_show),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', g.day::date, 'downloads', coalesce(x.n, 0)) order by g.day)
      from generate_series(p_from, p_to, interval '1 day') g(day)
      left join (select day, sum(downloads) n from c group by day) x on x.day = g.day::date
    ), '[]'),
    'episodes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'title', e.title, 'published_at', e.published_at,
        'downloads', coalesce((select sum(downloads) from c where c.episode_id = e.id), 0),
        'all_time', coalesce((select sum(downloads) from all_counts a where a.episode_id = e.id), 0),
        'first_7_days', (select coalesce(sum(downloads), 0) from all_counts a
                         where a.episode_id = e.id and a.day < (e.published_at at time zone 'utc')::date + 7),
        'first_30_days', (select coalesce(sum(downloads), 0) from all_counts a
                          where a.episode_id = e.id and a.day < (e.published_at at time zone 'utc')::date + 30),
        'days_live', greatest(0, (now()::date - (e.published_at at time zone 'utc')::date))
      ) order by e.published_at desc)
      from eps e
    ), '[]'),
    'apps', coalesce((
      select jsonb_agg(jsonb_build_object('name', app, 'downloads', n) order by n desc)
      from (select app, sum(downloads) n from c group by app) a
    ), '[]'),
    'countries', coalesce((
      select jsonb_agg(jsonb_build_object('code', country, 'downloads', n) order by n desc)
      from (select country, sum(downloads) n from c group by country) a
    ), '[]'),
    'youtube', jsonb_build_object(
      'fetched_at', (select youtube_stats_at from public.shows where id = p_show),
      'views', (select coalesce(sum(views), 0) from public.youtube_daily where show_id = p_show and day between p_from and p_to),
      'watch_minutes', (select coalesce(sum(watch_minutes), 0) from public.youtube_daily where show_id = p_show and day between p_from and p_to),
      'daily', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'views', views) order by day)
                         from public.youtube_daily where show_id = p_show and day between p_from and p_to), '[]'),
      'videos', coalesce((
        select jsonb_agg(jsonb_build_object('episode_id', v.episode_id, 'title', e.title, 'video_id', v.video_id,
                 'views', v.views, 'watch_minutes', v.watch_minutes, 'avg_view_seconds', v.avg_view_seconds,
                 'likes', v.likes, 'comments', v.comments) order by v.views desc)
        from public.youtube_video_stats v join public.episodes e on e.id = v.episode_id
        where v.show_id = p_show), '[]')
    ),
    'platforms', coalesce((
      select jsonb_object_agg(platform, info) from (
        select p.platform, jsonb_build_object(
          'imported_at', max(p.imported_at),
          'rows', count(*),
          -- Sums, except follower counts in daily files (each day is a running total: take the latest)
          -- and averages (avg_ keys), which can't be added up.
          'totals', (select jsonb_object_agg(k, s) from (
                       select k, case when k = 'followers' and bool_or(p2.day is not null)
                                      then (array_agg(v::numeric order by p2.day desc nulls last))[1]
                                      else sum(v::numeric) end s
                       from public.platform_stats p2, jsonb_each_text(p2.metrics) m(k, v)
                       where p2.show_id = p_show and p2.platform = p.platform and v ~ '^-?[0-9]+(\.[0-9]+)?$' and k not like 'avg\_%'
                       group by k) t),
          'episodes', coalesce((
            select jsonb_agg(jsonb_build_object('title', coalesce(e.title, p3.episode_title), 'episode_id', p3.episode_id, 'metrics', p3.metrics))
            from (select * from public.platform_stats p3 where p3.show_id = p_show and p3.platform = p.platform
                    and p3.episode_title is not null and p3.day is null
                  order by p3.id limit 200) p3
            left join public.episodes e on e.id = p3.episode_id), '[]')
        ) info
        from public.platform_stats p where p.show_id = p_show group by p.platform
      ) x
    ), '{}'),
    'rolled_at', (select downloads_rolled_at from public.analytics_state where id)
  );
$$;
grant execute on function public.show_analytics(uuid, date, date) to authenticated, service_role;

-- One episode's downloads: daily for its first 90 days, plus apps and countries.
create or replace function public.episode_analytics(p_episode uuid)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with e as (select id, published_at from public.episodes where id = p_episode),
  c as (select * from public.download_counts where episode_id = p_episode)
  select jsonb_build_object(
    'total', (select coalesce(sum(downloads), 0) from c),
    'first_7_days', (select coalesce(sum(downloads), 0) from c, e where c.day < (e.published_at at time zone 'utc')::date + 7),
    'first_30_days', (select coalesce(sum(downloads), 0) from c, e where c.day < (e.published_at at time zone 'utc')::date + 30),
    'last_30_days', (select coalesce(sum(downloads), 0) from c where c.day > now()::date - 30),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'downloads', n) order by day)
                       from (select day, sum(downloads) n from c group by day) d), '[]'),
    'apps', coalesce((select jsonb_agg(jsonb_build_object('name', app, 'downloads', n) order by n desc)
                      from (select app, sum(downloads) n from c group by app) a), '[]'),
    'countries', coalesce((select jsonb_agg(jsonb_build_object('code', country, 'downloads', n) order by n desc)
                           from (select country, sum(downloads) n from c group by country) a), '[]'),
    'youtube', (select to_jsonb(v) - 'show_id' - 'episode_id' from public.youtube_video_stats v where v.episode_id = p_episode)
  );
$$;
grant execute on function public.episode_analytics(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Ask Ospod: questions are answered by a background job
-- ---------------------------------------------------------------------------
create table if not exists public.ask_requests (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  show_id       uuid not null references public.shows (id) on delete cascade,
  asked_by      uuid references public.profiles (id) on delete set null,
  question      text not null check (length(question) between 1 and 2000),
  -- Earlier turns of the same chat: [{question, answer}]
  history       jsonb not null default '[]',
  status        text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  answer        text,
  error         text,
  created_at    timestamptz not null default now(),
  answered_at   timestamptz
);
create index if not exists ask_requests_asker_idx on public.ask_requests (asked_by, created_at desc);
alter table public.ask_requests enable row level security;
drop policy if exists "ask: asker reads" on public.ask_requests;
create policy "ask: asker reads" on public.ask_requests
  for select to authenticated using (asked_by = (select auth.uid()) or public.is_super_admin());
grant select on public.ask_requests to authenticated;
grant all on public.ask_requests to service_role;

create or replace function public.ask_ospod(p_show uuid, p_question text, p_history jsonb default '[]')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid := public.show_workspace(p_show);
  recent integer;
  new_id uuid;
begin
  if ws is null or not public.has_workspace_role(ws, 'viewer') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not public.workspace_has_feature(ws, 'ask') then
    raise exception 'Ask Ospod is on the Creator plan and up.' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_question, ''))) = 0 then
    raise exception 'Type a question first.';
  end if;
  select count(*) into recent from public.ask_requests
  where workspace_id = ws and created_at > now() - interval '1 hour';
  if recent >= 60 then
    raise exception 'That''s a lot of questions in an hour. Try again in a little while.';
  end if;

  insert into public.ask_requests (workspace_id, show_id, asked_by, question, history)
  values (ws, p_show, auth.uid(), left(trim(p_question), 2000),
          case when jsonb_typeof(p_history) = 'array' then p_history else '[]' end)
  returning id into new_id;
  return new_id;
end;
$$;
revoke execute on function public.ask_ospod(uuid, text, jsonb) from public, anon;
grant execute on function public.ask_ospod(uuid, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Admin console: downloads across the platform
-- ---------------------------------------------------------------------------
create or replace function public.admin_downloads(days integer default 30)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  since date := now()::date - greatest(days, 1) + 1;
  result jsonb;
begin
  if not public.is_super_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'total', (select coalesce(sum(downloads), 0) from public.download_counts where day >= since),
    'all_time', (select coalesce(sum(downloads), 0) from public.download_counts),
    'raw_requests', (select count(*) from public.episode_downloads where created_at >= since),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', g.day::date, 'downloads', coalesce(x.n, 0)) order by g.day)
      from generate_series(since, now()::date, interval '1 day') g(day)
      left join (select day, sum(downloads) n from public.download_counts where day >= since group by day) x on x.day = g.day::date
    ), '[]'),
    'top_shows', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'workspace', w.name, 'downloads', t.n) order by t.n desc)
      from (select show_id, sum(downloads) n from public.download_counts where day >= since group by show_id order by 2 desc limit 10) t
      join public.shows s on s.id = t.show_id join public.workspaces w on w.id = s.workspace_id
    ), '[]'),
    'apps', coalesce((
      select jsonb_agg(jsonb_build_object('name', app, 'downloads', n) order by n desc)
      from (select app, sum(downloads) n from public.download_counts where day >= since group by app) a
    ), '[]'),
    'rolled_at', (select downloads_rolled_at from public.analytics_state where id)
  ) into result;
  return result;
end;
$$;
revoke execute on function public.admin_downloads(integer) from public, anon;
grant execute on function public.admin_downloads(integer) to authenticated;

-- Count everything already logged.
select public.refresh_download_counts('2026-01-01');
