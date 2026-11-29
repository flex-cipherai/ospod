-- Ospod Milestone 3 (part 2): moving shows from other hosts, and YouTube.

-- ---------------------------------------------------------------------------
-- Moving an imported show: ownership check by email, media copy, redirect detection
-- ---------------------------------------------------------------------------
alter table public.shows
  add column if not exists media_copy_status    text check (media_copy_status in ('copying', 'done', 'failed')),
  add column if not exists media_copy_error     text,
  add column if not exists redirect_checked_at  timestamptz;

create table if not exists public.show_verifications (
  show_id    uuid primary key references public.shows (id) on delete cascade,
  code_hash  text not null,
  sent_to    extensions.citext not null,
  attempts   integer not null default 0,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.show_verifications enable row level security;
-- No policies: only the functions below (and server jobs) touch it.
grant all on public.show_verifications to service_role;

-- Starts an ownership check: stores the hash of the code we're about to email.
create or replace function public.start_show_verification(p_show uuid, p_code_hash text, p_email text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  last_sent timestamptz;
begin
  if not public.has_workspace_role(public.show_workspace(p_show), 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select created_at into last_sent from public.show_verifications where show_id = p_show;
  if last_sent is not null and last_sent > now() - interval '60 seconds' then
    raise exception 'Please wait a minute before asking for another code.' using errcode = 'P0001', hint = 'too_soon';
  end if;
  insert into public.show_verifications (show_id, code_hash, sent_to, attempts, expires_at, created_at)
  values (p_show, p_code_hash, p_email, 0, now() + interval '30 minutes', now())
  on conflict (show_id) do update
    set code_hash = excluded.code_hash, sent_to = excluded.sent_to, attempts = 0,
        expires_at = excluded.expires_at, created_at = now();
end;
$$;

-- Checks a code. On success the show is verified and its Ospod feed goes public.
create or replace function public.confirm_show_verification(p_show uuid, p_code_hash text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v public.show_verifications%rowtype;
begin
  if not public.has_workspace_role(public.show_workspace(p_show), 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into v from public.show_verifications where show_id = p_show for update;
  if not found then return 'no_code'; end if;
  if v.expires_at < now() then return 'expired'; end if;
  if v.attempts >= 5 then return 'too_many'; end if;
  if v.code_hash <> p_code_hash then
    update public.show_verifications set attempts = attempts + 1 where show_id = p_show;
    return 'wrong';
  end if;
  update public.shows
     set owner_verified_at = now(), feed_live_at = coalesce(feed_live_at, now())
   where id = p_show;
  delete from public.show_verifications where show_id = p_show;
  return 'ok';
end;
$$;

revoke execute on function public.start_show_verification(uuid, text, text) from public, anon;
revoke execute on function public.confirm_show_verification(uuid, text) from public, anon;
grant execute on function public.start_show_verification(uuid, text, text) to authenticated, service_role;
grant execute on function public.confirm_show_verification(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- YouTube channels. Sign-in tokens are kept encrypted in Supabase Vault;
-- this table only holds a pointer to them.
-- ---------------------------------------------------------------------------
create table if not exists public.youtube_connections (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  channel_id        text not null,
  channel_title     text,
  channel_thumbnail text,
  token_secret_id   uuid,
  connected_by      uuid references public.profiles (id) on delete set null,
  created_at        timestamptz not null default now(),
  unique (workspace_id, channel_id)
);
alter table public.youtube_connections enable row level security;
drop policy if exists "youtube: members read" on public.youtube_connections;
create policy "youtube: members read" on public.youtube_connections
  for select to authenticated using (public.has_workspace_role(workspace_id, 'viewer') or public.is_super_admin());
grant select (id, workspace_id, channel_id, channel_title, channel_thumbnail, connected_by, created_at) on public.youtube_connections to authenticated;
grant all on public.youtube_connections to service_role;

alter table public.shows
  add column if not exists youtube_connection_id uuid references public.youtube_connections (id) on delete set null,
  add column if not exists youtube_privacy       text not null default 'public' check (youtube_privacy in ('public', 'unlisted', 'private')),
  add column if not exists youtube_auto          boolean not null default true;

alter table public.episodes
  add column if not exists youtube_video_id    text,
  add column if not exists youtube_status      text check (youtube_status in ('uploading', 'live', 'failed')),
  add column if not exists youtube_error       text,
  add column if not exists youtube_uploaded_at timestamptz;

-- Saves (or refreshes) a connected channel, storing its refresh token in Vault.
create or replace function public.save_youtube_connection(
  p_workspace uuid, p_channel_id text, p_title text, p_thumbnail text, p_refresh_token text
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  conn public.youtube_connections%rowtype;
  secret uuid;
begin
  if not public.has_workspace_role(p_workspace, 'admin') then
    raise exception 'Only workspace owners and admins can connect YouTube.' using errcode = '42501';
  end if;
  select * into conn from public.youtube_connections where workspace_id = p_workspace and channel_id = p_channel_id;
  if found and conn.token_secret_id is not null then
    perform vault.update_secret(conn.token_secret_id, p_refresh_token);
    update public.youtube_connections
       set channel_title = p_title, channel_thumbnail = p_thumbnail, connected_by = auth.uid()
     where id = conn.id;
    return conn.id;
  end if;
  secret := vault.create_secret(p_refresh_token, 'youtube-' || p_workspace || '-' || p_channel_id, 'YouTube refresh token');
  insert into public.youtube_connections (workspace_id, channel_id, channel_title, channel_thumbnail, token_secret_id, connected_by)
  values (p_workspace, p_channel_id, p_title, p_thumbnail, secret, auth.uid())
  returning id into conn.id;
  return conn.id;
end;
$$;

-- The refresh token, for the server to upload on the workspace's behalf. Editors and up only.
create or replace function public.youtube_refresh_token(p_connection uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  conn public.youtube_connections%rowtype;
  token text;
begin
  select * into conn from public.youtube_connections where id = p_connection;
  if not found or not public.has_workspace_role(conn.workspace_id, 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select decrypted_secret into token from vault.decrypted_secrets where id = conn.token_secret_id;
  return token;
end;
$$;

create or replace function public.disconnect_youtube(p_connection uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  conn public.youtube_connections%rowtype;
begin
  select * into conn from public.youtube_connections where id = p_connection;
  if not found then return; end if;
  if not public.has_workspace_role(conn.workspace_id, 'admin') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from public.youtube_connections where id = conn.id;
  if conn.token_secret_id is not null then
    delete from vault.secrets where id = conn.token_secret_id;
  end if;
end;
$$;

revoke execute on function public.save_youtube_connection(uuid, text, text, text, text) from public, anon;
revoke execute on function public.youtube_refresh_token(uuid) from public, anon;
revoke execute on function public.disconnect_youtube(uuid) from public, anon;
grant execute on function public.save_youtube_connection(uuid, text, text, text, text) to authenticated;
grant execute on function public.youtube_refresh_token(uuid) to authenticated;
grant execute on function public.disconnect_youtube(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Feeds: send the real file type (imported shows can have M4A audio).
-- ---------------------------------------------------------------------------
create or replace function public.public_feed(p_slug text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'show', jsonb_build_object(
      'id', s.id, 'title', s.title, 'description', s.description, 'author', s.author,
      'owner_email', s.owner_email, 'language', s.language, 'category', s.category,
      'subcategory', s.subcategory, 'explicit', s.explicit, 'artwork_url', s.artwork_url,
      'website_url', s.website_url, 'copyright', s.copyright, 'show_type', s.show_type,
      'feed_slug', s.feed_slug, 'updated_at', s.updated_at),
    'episodes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'guid', e.guid, 'title', e.title, 'description', e.description,
        'published_at', e.published_at, 'episode_type', e.episode_type,
        'season_number', e.season_number, 'episode_number', e.episode_number,
        'explicit', e.explicit, 'duration_seconds', e.duration_seconds,
        'artwork_url', e.artwork_url, 'link', e.link,
        'audio_bytes', e.audio_bytes,
        'audio_mime', coalesce(e.audio_mime, 'audio/mpeg'),
        'has_chapters', jsonb_array_length(e.chapters) > 0,
        'has_transcript', exists (select 1 from public.episode_transcripts t where t.episode_id = e.id)
      ) order by e.published_at desc)
      from public.episodes e
      where e.show_id = s.id
        and e.status in ('published', 'scheduled')
        and e.published_at <= now()
        and (e.audio_key is not null or e.source_media_url is not null or e.audio_url is not null)
    ), '[]'::jsonb)
  )
  from public.shows s
  where s.feed_slug::text = lower(p_slug) and public.feed_is_public(s);
$$;

-- ---------------------------------------------------------------------------
-- Lock down show columns: podcasters edit their show's details, but feed
-- status, ownership checks and migration dates are set only by the functions
-- above and below (or by server jobs).
-- ---------------------------------------------------------------------------
revoke insert, update on public.shows from authenticated;
grant insert (workspace_id, title, description, author, owner_email, language, category, subcategory, explicit,
              artwork_url, format, feed_slug, website_url, copyright, show_type, imported_from_feed, imported_at, status)
  on public.shows to authenticated;
grant update (title, description, author, owner_email, language, category, subcategory, explicit, artwork_url,
              format, feed_slug, website_url, copyright, show_type, status,
              youtube_connection_id, youtube_privacy, youtube_auto)
  on public.shows to authenticated;

-- A new show's feed goes live with its first published episode. Imported shows go live only after the ownership check.
create or replace function public.mark_feed_live(p_show uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.has_workspace_role(public.show_workspace(p_show), 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.shows
     set feed_live_at = coalesce(feed_live_at, now()), status = 'active'
   where id = p_show and imported_from_feed is null;
end;
$$;
revoke execute on function public.mark_feed_live(uuid) from public, anon;
grant execute on function public.mark_feed_live(uuid) to authenticated;
