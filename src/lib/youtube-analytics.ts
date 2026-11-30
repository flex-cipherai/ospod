import "server-only";
import type { createClient } from "@/lib/supabase/server";
import { accessTokenFrom, YouTubeError } from "@/lib/youtube";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * Fetches views and watch time for a show's episodes on YouTube and saves them.
 * Live counts (views, likes, comments) come from the YouTube Data API; watch time comes from
 * YouTube Analytics, which runs two to three days behind. Must be called by an editor or above.
 */
export async function refreshYouTubeStats(supabase: Supabase, showId: string): Promise<{ ok: boolean; message?: string; videos?: number }> {
  const { data: show } = await supabase.from("shows").select("id, youtube_connection_id").eq("id", showId).maybeSingle();
  if (!show) return { ok: false, message: "Show not found." };
  if (!show.youtube_connection_id) return { ok: false, message: "Connect a YouTube channel in Show settings first." };

  const { data: episodes } = await supabase
    .from("episodes")
    .select("id, youtube_video_id")
    .eq("show_id", showId)
    .not("youtube_video_id", "is", null);
  const videos = (episodes ?? []).filter((e): e is { id: string; youtube_video_id: string } => !!e.youtube_video_id);
  const byVideo = new Map(videos.map((v) => [v.youtube_video_id, v.id]));

  try {
    const { data: refresh, error } = await supabase.rpc("youtube_refresh_token", { p_connection: show.youtube_connection_id });
    if (error || !refresh) return { ok: false, message: "We couldn't read the YouTube connection. Reconnect your channel in Show settings." };
    const token = await accessTokenFrom(refresh as string);

    const stats = new Map<string, { views: number; likes: number; comments: number; watch_minutes: number; avg_view_seconds: number }>();
    const days: { day: string; views: number; watch_minutes: number }[] = [];
    const ids = [...byVideo.keys()];

    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const data = await google<{ items?: { id: string; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }>(
        token,
        `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${chunk.join(",")}`,
      );
      for (const item of data.items ?? []) {
        stats.set(item.id, {
          views: Number(item.statistics?.viewCount ?? 0),
          likes: Number(item.statistics?.likeCount ?? 0),
          comments: Number(item.statistics?.commentCount ?? 0),
          watch_minutes: 0,
          avg_view_seconds: 0,
        });
      }
    }

    if (ids.length > 0) {
      const today = new Date().toISOString().slice(0, 10);
      const ninetyDaysAgo = new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10);
      for (let i = 0; i < ids.length; i += 200) {
        const filter = encodeURIComponent(`video==${ids.slice(i, i + 200).join(",")}`);
        const perVideo = await google<Report>(
          token,
          `https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE&startDate=2005-01-01&endDate=${today}` +
            `&metrics=estimatedMinutesWatched,averageViewDuration&dimensions=video&filters=${filter}&maxResults=200`,
        );
        for (const row of rows(perVideo)) {
          const s = stats.get(String(row.video));
          if (s) {
            s.watch_minutes = Number(row.estimatedMinutesWatched ?? 0);
            s.avg_view_seconds = Math.round(Number(row.averageViewDuration ?? 0));
          }
        }
        const daily = await google<Report>(
          token,
          `https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE&startDate=${ninetyDaysAgo}&endDate=${today}` +
            `&metrics=views,estimatedMinutesWatched&dimensions=day&filters=${filter}&sort=day`,
        );
        for (const row of rows(daily)) {
          const existing = days.find((d) => d.day === row.day);
          if (existing) {
            existing.views += Number(row.views ?? 0);
            existing.watch_minutes += Number(row.estimatedMinutesWatched ?? 0);
          } else {
            days.push({ day: String(row.day), views: Number(row.views ?? 0), watch_minutes: Number(row.estimatedMinutesWatched ?? 0) });
          }
        }
      }
    }

    const payload = [...stats.entries()].map(([videoId, s]) => ({ episode_id: byVideo.get(videoId), video_id: videoId, ...s }));
    const { error: saveError } = await supabase.rpc("save_youtube_stats", { p_show: showId, p_videos: payload, p_days: days });
    if (saveError) return { ok: false, message: saveError.message.includes("Creator") ? saveError.message : "We couldn't save the YouTube numbers." };
    return { ok: true, videos: payload.length };
  } catch (e) {
    return { ok: false, message: e instanceof YouTubeError ? e.message : "YouTube didn't answer. Please try again in a minute." };
  }
}

type Report = { columnHeaders?: { name: string }[]; rows?: (string | number)[][] };

function rows(report: Report): Record<string, string | number>[] {
  const names = (report.columnHeaders ?? []).map((h) => h.name);
  return (report.rows ?? []).map((r) => Object.fromEntries(r.map((v, i) => [names[i], v])));
}

async function google<T>(token: string, url: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 400);
    if (res.status === 403 && /insufficient|scope|permission/i.test(text)) {
      throw new YouTubeError("Ospod needs permission to read your YouTube analytics. Reconnect your channel in Show settings.");
    }
    if (/quota/i.test(text)) throw new YouTubeError("YouTube's daily limit for Ospod has been reached. Try again tomorrow.");
    throw new YouTubeError(`YouTube didn't return the numbers (${res.status}).`);
  }
  return (await res.json()) as T;
}
