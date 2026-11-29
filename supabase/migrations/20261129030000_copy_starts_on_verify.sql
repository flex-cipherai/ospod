-- Confirming ownership marks the episode copy as started, so the page shows progress straight away
-- (the background job is queued in the same request).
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
     set owner_verified_at = now(),
         feed_live_at = coalesce(feed_live_at, now()),
         media_copy_status = 'copying',
         media_copy_error = null
   where id = p_show;
  delete from public.show_verifications where show_id = p_show;
  return 'ok';
end;
$$;
