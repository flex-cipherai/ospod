-- Records that an imported show's old feed now redirects to Ospod. Only for shows whose owner has been verified.
create or replace function public.mark_show_migrated(p_show uuid, p_redirected boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.has_workspace_role(public.show_workspace(p_show), 'editor') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.shows
     set redirect_checked_at = now(),
         migrated_at = case when p_redirected then coalesce(migrated_at, now()) else migrated_at end,
         status = case when p_redirected then 'active' else status end
   where id = p_show and owner_verified_at is not null;
end;
$$;
revoke execute on function public.mark_show_migrated(uuid, boolean) from public, anon;
grant execute on function public.mark_show_migrated(uuid, boolean) to authenticated;
