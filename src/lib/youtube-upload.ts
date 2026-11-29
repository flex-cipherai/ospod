import "server-only";
import { tasks } from "@trigger.dev/sdk";
import type { createClient } from "@/lib/supabase/server";
import { accessTokenFrom, createUploadSession, videoState, youtubeTitle, YouTubeError } from "@/lib/youtube";
import { plainFromNotes } from "@/lib/feeds/markdown";
import { clock } from "@/lib/podcast-meta";
import { feedUrl } from "@/lib/feeds/urls";
import type { uploadToYouTube } from "@/trigger/youtube-upload";

type Supabase = Awaited<ReturnType<typeof createClient>>;

type EpisodeForYouTube = {
  id: string;
  title: string;
  description: string | null;
  chapters: { start: number; title: string }[];
  published_at: string | null;
  status: string;
  audio_key: string | null;
  shows: { feed_slug: string; youtube_connection_id: string | null; youtube_privacy: "public" | "unlisted" | "private" };
};

/** YouTube description: the show notes as plain text, chapters (YouTube makes them clickable), and the podcast feed. */
function describe(ep: EpisodeForYouTube): string {
  const parts = [plainFromNotes(ep.description).slice(0, 4000)];
  const chapters = [...(ep.chapters ?? [])].sort((a, b) => a.start - b.start);
  // YouTube only turns timestamps into chapters if there are 3+ and the first is 0:00.
  if (chapters.length >= 3 && chapters[0].start === 0) {
    parts.push(`Chapters\n${chapters.map((c) => `${clock(c.start)} ${c.title}`).join("\n")}`);
  }
  parts.push(`Listen in any podcast app: ${feedUrl(ep.shows.feed_slug)}`);
  return parts.filter(Boolean).join("\n\n").slice(0, 4900);
}

/**
 * Starts uploading an episode to the show's connected YouTube channel. Never throws:
 * a YouTube problem shouldn't stop the episode publishing everywhere else.
 */
export async function startYouTubeUpload(supabase: Supabase, episodeId: string): Promise<{ ok: boolean; message?: string }> {
  const { data: ep } = await supabase
    .from("episodes")
    .select("id, title, description, chapters, published_at, status, audio_key, shows!inner(feed_slug, youtube_connection_id, youtube_privacy)")
    .eq("id", episodeId)
    .maybeSingle<EpisodeForYouTube>();
  if (!ep) return { ok: false, message: "Episode not found." };
  if (!ep.shows.youtube_connection_id) return { ok: false, message: "Connect a YouTube channel in Show settings first." };
  if (!ep.audio_key) return { ok: false, message: "This episode's audio isn't stored on Ospod yet." };

  const fail = async (message: string) => {
    await supabase.from("episodes").update({ youtube_status: "failed", youtube_error: message }).eq("id", episodeId);
    return { ok: false, message };
  };

  try {
    const { data: refresh, error } = await supabase.rpc("youtube_refresh_token", { p_connection: ep.shows.youtube_connection_id });
    if (error || !refresh) return await fail("We couldn't read the YouTube connection. Reconnect your channel in Show settings.");
    const access = await accessTokenFrom(refresh as string);
    const { data: draft } = await supabase.from("episode_ai_drafts").select("keywords").eq("episode_id", episodeId).maybeSingle();

    const sessionUrl = await createUploadSession(access, {
      title: youtubeTitle(ep.title),
      description: describe(ep),
      tags: ((draft?.keywords ?? []) as string[]).slice(0, 15),
      privacy: ep.shows.youtube_privacy,
      publishAt: ep.status === "scheduled" ? ep.published_at : null,
    });

    await supabase
      .from("episodes")
      .update({ youtube_status: "uploading", youtube_error: null, youtube_progress: 0, youtube_privacy: ep.shows.youtube_privacy, youtube_video_id: null })
      .eq("id", episodeId);
    await tasks.trigger<typeof uploadToYouTube>("youtube-upload", { episodeId, sessionUrl }, { idempotencyKey: `yt-${episodeId}-${Date.now()}` });
    return { ok: true };
  } catch (e) {
    console.error("startYouTubeUpload", e);
    return await fail(e instanceof YouTubeError ? e.message : "The YouTube upload couldn't start. Try again.");
  }
}

/** The video's current state on YouTube, for the episode page. Null if it can't be checked (e.g. viewer role). */
export async function youtubeVideoState(supabase: Supabase, connectionId: string, videoId: string) {
  try {
    const { data: refresh, error } = await supabase.rpc("youtube_refresh_token", { p_connection: connectionId });
    if (error || !refresh) return null;
    return await videoState(await accessTokenFrom(refresh as string), videoId);
  } catch {
    return null;
  }
}
