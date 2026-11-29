-- YouTube upload progress (0-100) and the visibility each video was uploaded with.
alter table public.episodes
  add column if not exists youtube_progress smallint check (youtube_progress between 0 and 100),
  add column if not exists youtube_privacy  text check (youtube_privacy in ('public', 'unlisted', 'private'));
