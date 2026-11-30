-- Milestone 5: clips and trailers.
--   clips            one row per clip or trailer (rendered by Trigger.dev jobs, stored in R2)
--   clip_allowance   how many clips/trailers a workspace may make this month (from its plan)
--   create_clip      checks access and allowance, then queues a clip
--   create_trailer   same for an AI trailer (the job picks the moments)
--   delete_clip      hides a clip (it still counts toward the month's allowance)
--   admin_clips      platform totals for the admin console

-- Word timings for burned-in captions (new transcriptions): [[start, end, "word"], ...]
alter table public.episode_transcripts add column if not exists words jsonb;

-- Rendering time is logged like other usage.
alter table public.usage_events drop constraint if exists usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check check (kind in
  ('upload_bytes', 'processing_seconds', 'transcription_seconds', 'ai_input_tokens', 'ai_output_tokens', 'render_seconds'));

create table if not exists public.clips (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  show_id            uuid not null references public.shows (id) on delete cascade,
  -- The episode a clip comes from (null for trailers, which join several).
  episode_id         uuid references public.episodes (id) on delete cascade,
  kind               text not null default 'clip' check (kind in ('clip', 'trailer')),
  title              text not null check (char_length(title) between 1 and 200),
  hook               text check (char_length(hook) <= 300),
  -- Trailers: show notes for the trailer episode
  description        text,
  start_seconds      numeric check (start_seconds >= 0),
  end_seconds        numeric,
  -- Trailers: the moments chosen, [{episode_id, start, end, hook}]
  segments           jsonb not null default '[]',
  shape              text not null default 'vertical' check (shape in ('vertical', 'square', 'wide')),
  captions           boolean not null default true,
  status             text not null default 'queued' check (status in ('queued', 'rendering', 'ready', 'failed')),
  progress           integer not null default 0 check (progress between 0 and 100),
  error              text,
  video_key          text,
  video_bytes        bigint,
  audio_key          text,
  duration_seconds   numeric,
  render_seconds     integer,
  -- Trailers saved as an episode
  trailer_episode_id uuid references public.episodes (id) on delete set null,
  youtube_video_id   text,
  youtube_status     text check (youtube_status in ('uploading', 'live', 'failed')),
  youtube_error      text,
  youtube_progress   integer,
  created_by         uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz,
  deleted_at         timestamptz,
  check (kind = 'trailer' or (episode_id is not null and end_seconds > start_seconds))
);
create index if not exists clips_workspace_idx on public.clips (workspace_id, created_at desc);
create index if not exists clips_episode_idx on public.clips (episode_id);

alter table public.clips enable row level security;
drop policy if exists "clips: members read" on public.clips;
create policy "clips: members read" on public.clips
  for select to authenticated
  using ((deleted_at is null and public.has_workspace_role(workspace_id, 'viewer')) or public.is_super_admin());
grant select on public.clips to authenticated;
grant all on public.clips to service_role;

-- ---------------------------------------------------------------------------
-- Allowance: clips and trailers per calendar month (UTC), from the plan.
-- Active trials get Creator's 10 clips plus 1 trailer, so trailers can be tried.
-- null limit = unlimited (Network). Failed renders don't count; deleted clips do.
-- ---------------------------------------------------------------------------
create or replace function public.clip_allowance(ws uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with w as (
    select w.plan, w.plan_status, w.trial_ends_at,
           (w.plan_status = 'trialing' and (w.trial_ends_at is null or w.trial_ends_at > now())) as on_trial
    from public.workspaces w where w.id = ws
  ),
  lim as (
    select
      case when w.plan_status = 'canceled' then 0
           when w.on_trial then 10
           when w.plan = 'starter' then 0 when w.plan = 'creator' then 10 when w.plan = 'pro' then 40
           when w.plan = 'studio' then 150 else null end as clips,
      case when w.plan_status = 'canceled' then 0
           when w.on_trial then 1
           when w.plan in ('starter', 'creator') then 0 when w.plan = 'pro' then 1
           when w.plan = 'studio' then 4 else null end as trailers,
      w.on_trial
    from w
  ),
  used as (
    select count(*) filter (where kind = 'clip') as clips, count(*) filter (where kind = 'trailer') as trailers
    from public.clips
    where workspace_id = ws and status <> 'failed' and created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
  )
  select jsonb_build_object(
    'clips_limit', lim.clips, 'clips_used', used.clips,
    'trailers_limit', lim.trailers, 'trailers_used', used.trailers,
    'trial', lim.on_trial
  )
  from lim, used
  -- Members only (background jobs have no signed-in user).
  where auth.uid() is null or public.has_workspace_role(ws, 'viewer') or public.is_super_admin();
$$;
revoke execute on function public.clip_allowance(uuid) from public, anon;
grant execute on function public.clip_allowance(uuid) to authenticated, service_role;

-- Can this workspace make one more of this kind? Raises a friendly error if not.
create or replace function public.check_clip_allowance(ws uuid, p_kind text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a jsonb;
  lim integer;
  used integer;
begin
  -- One check at a time per workspace, so two clicks can't both take the last clip.
  perform pg_advisory_xact_lock(hashtext('clips:' || ws::text));
  a := public.clip_allowance(ws);
  lim := (a ->> (p_kind || 's_limit'))::integer;
  used := (a ->> (p_kind || 's_used'))::integer;
  if lim is null then return; end if;
  if lim = 0 then
    if p_kind = 'clip' then
      raise exception 'Clips are on the Creator plan and up.' using errcode = '42501';
    else
      raise exception 'AI trailers are on the Pro plan and up.' using errcode = '42501';
    end if;
  end if;
  if used >= lim then
    raise exception 'You''ve used all your % for this month (% of %). More arrive on the 1st, or upgrade your plan.',
      case when p_kind = 'clip' then 'clips' else 'trailers' end, used, lim using errcode = '42501';
  end if;
end;
$$;
revoke execute on function public.check_clip_allowance(uuid, text) from public, anon, authenticated;

create or replace function public.create_clip(
  p_episode uuid, p_start numeric, p_end numeric, p_shape text, p_title text, p_hook text default null, p_captions boolean default true
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ep record;
  new_id uuid;
begin
  select e.id, e.show_id, e.duration_seconds, e.audio_key, e.original_key, e.media_kind, s.workspace_id
  into ep
  from public.episodes e join public.shows s on s.id = e.show_id
  where e.id = p_episode;
  if ep.id is null or not public.has_workspace_role(ep.workspace_id, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if ep.audio_key is null then
    raise exception 'This episode isn''t ready yet. Wait for Ospod to finish preparing it.';
  end if;
  if p_shape not in ('vertical', 'square', 'wide') then
    raise exception 'Pick a shape for the clip.';
  end if;
  if p_start is null or p_end is null or p_start < 0 or p_end <= p_start then
    raise exception 'The clip has to end after it starts.';
  end if;
  if p_end - p_start < 5 then
    raise exception 'Clips need to be at least 5 seconds long.';
  end if;
  if p_end - p_start > 180 then
    raise exception 'Clips can be up to 3 minutes long.';
  end if;
  if ep.duration_seconds is not null and p_start >= ep.duration_seconds then
    raise exception 'That start time is after the end of the episode.';
  end if;
  perform public.check_clip_allowance(ep.workspace_id, 'clip');

  insert into public.clips (workspace_id, show_id, episode_id, kind, title, hook, start_seconds, end_seconds, shape, captions, created_by)
  values (ep.workspace_id, ep.show_id, ep.id, 'clip',
          left(coalesce(nullif(trim(p_title), ''), 'Clip'), 200), nullif(left(trim(coalesce(p_hook, '')), 300), ''),
          round(p_start, 2),
          round(case when ep.duration_seconds is not null then least(p_end, ep.duration_seconds) else p_end end, 2),
          p_shape, coalesce(p_captions, true), auth.uid())
  returning id into new_id;
  return new_id;
end;
$$;
revoke execute on function public.create_clip(uuid, numeric, numeric, text, text, text, boolean) from public, anon;
grant execute on function public.create_clip(uuid, numeric, numeric, text, text, text, boolean) to authenticated;

create or replace function public.create_trailer(p_show uuid, p_shape text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid := public.show_workspace(p_show);
  ready integer;
  new_id uuid;
begin
  if ws is null or not public.has_workspace_role(ws, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_shape not in ('vertical', 'square', 'wide') then
    raise exception 'Pick a shape for the trailer.';
  end if;
  select count(*) into ready
  from public.episodes e join public.episode_transcripts t on t.episode_id = e.id
  where e.show_id = p_show and e.audio_key is not null;
  if ready = 0 then
    raise exception 'Trailers are made from your episodes'' transcripts. Upload an episode and let Ospod prepare it first.';
  end if;
  perform public.check_clip_allowance(ws, 'trailer');

  insert into public.clips (workspace_id, show_id, kind, title, shape, created_by)
  values (ws, p_show, 'trailer', 'Show trailer', p_shape, auth.uid())
  returning id into new_id;
  return new_id;
end;
$$;
revoke execute on function public.create_trailer(uuid, text) from public, anon;
grant execute on function public.create_trailer(uuid, text) to authenticated;

-- Hides a clip and returns its file keys so the website can delete the files.
create or replace function public.delete_clip(p_clip uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.clips%rowtype;
begin
  select * into c from public.clips where id = p_clip and deleted_at is null;
  if c.id is null or not public.has_workspace_role(c.workspace_id, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.clips set deleted_at = now(), video_key = null, audio_key = null where id = p_clip;
  return jsonb_build_object('video_key', c.video_key, 'audio_key', c.audio_key);
end;
$$;
revoke execute on function public.delete_clip(uuid) from public, anon;
grant execute on function public.delete_clip(uuid) to authenticated;

-- Renames a clip (used as its YouTube title).
create or replace function public.rename_clip(p_clip uuid, p_title text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.clips where id = p_clip and deleted_at is null;
  if ws is null or not public.has_workspace_role(ws, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_title, ''))) = 0 then
    raise exception 'Give the clip a title.';
  end if;
  update public.clips set title = left(trim(p_title), 200) where id = p_clip;
end;
$$;
revoke execute on function public.rename_clip(uuid, text) from public, anon;
grant execute on function public.rename_clip(uuid, text) to authenticated;

-- Marks a clip as uploading to YouTube (editors), so the website can then start the job.
create or replace function public.start_clip_youtube(p_clip uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.clips%rowtype;
begin
  select * into c from public.clips where id = p_clip and deleted_at is null;
  if c.id is null or not public.has_workspace_role(c.workspace_id, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if c.status <> 'ready' then
    raise exception 'The clip isn''t ready yet.';
  end if;
  update public.clips
  set youtube_status = 'uploading', youtube_error = null, youtube_progress = 0, youtube_video_id = null
  where id = p_clip;
end;
$$;
revoke execute on function public.start_clip_youtube(uuid) from public, anon;
grant execute on function public.start_clip_youtube(uuid) to authenticated;

create or replace function public.fail_clip_youtube(p_clip uuid, p_error text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.clips where id = p_clip;
  if ws is null or not public.has_workspace_role(ws, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.clips set youtube_status = 'failed', youtube_error = left(p_error, 500) where id = p_clip;
end;
$$;
revoke execute on function public.fail_clip_youtube(uuid, text) from public, anon;
grant execute on function public.fail_clip_youtube(uuid, text) to authenticated;

-- Saves a finished trailer as a draft trailer episode (the website copies the audio file first).
create or replace function public.link_trailer_episode(p_clip uuid, p_episode uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.clips where id = p_clip and kind = 'trailer' and deleted_at is null;
  if ws is null or not public.has_workspace_role(ws, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.clips set trailer_episode_id = p_episode where id = p_clip;
end;
$$;
revoke execute on function public.link_trailer_episode(uuid, uuid) from public, anon;
grant execute on function public.link_trailer_episode(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Admin console: clips across the platform
-- ---------------------------------------------------------------------------
create or replace function public.admin_clips(days integer default 30)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  since timestamptz := now() - make_interval(days => greatest(days, 1));
begin
  if not public.is_super_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'clips', count(*) filter (where kind = 'clip' and status = 'ready'),
      'trailers', count(*) filter (where kind = 'trailer' and status = 'ready'),
      'failed', count(*) filter (where status = 'failed'),
      'in_progress', count(*) filter (where status in ('queued', 'rendering')),
      'render_seconds', coalesce(sum(render_seconds), 0),
      'clip_seconds', coalesce(sum(duration_seconds) filter (where status = 'ready'), 0),
      'workspaces', count(distinct workspace_id)
    )
    from public.clips where created_at >= since
  );
end;
$$;
revoke execute on function public.admin_clips(integer) from public, anon;
grant execute on function public.admin_clips(integer) to authenticated;
