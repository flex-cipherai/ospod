-- Clips say which step they're on while being made, so the Clips page can show what's happening.
--   starting  : the video machine is starting up
--   reading   : fetching the episode, transcript and cover art
--   picking   : (trailers) choosing the best moments
--   rendering : drawing captions and making the video (progress counts up)
--   saving    : uploading the finished file
alter table public.clips
  add column if not exists stage text check (stage in ('starting', 'reading', 'picking', 'rendering', 'saving')),
  add column if not exists started_at timestamptz;
