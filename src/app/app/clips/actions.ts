"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { tasks } from "@trigger.dev/sdk";
import { createClient } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/auth";
import { copyObject, deleteObjects, mediaKeys, objectSize, r2Config, signedDownloadUrl } from "@/lib/media/r2";
import { accessTokenFrom, createUploadSession, youtubeTitle, YouTubeError } from "@/lib/youtube";
import { feedUrl } from "@/lib/feeds/urls";
import type { renderClip } from "@/trigger/render-clip";
import type { uploadClipToYouTube } from "@/trigger/clip-youtube-upload";

const UUID = /^[0-9a-f-]{36}$/i;
type Result = { ok: true; clipId?: string } | { ok: false; message: string };

/** Database errors meant for people (allowance, validation) pass through; others become a generic message. */
function friendly(message: string | undefined, fallback: string): string {
  if (!message || message === "not allowed" || /violates|syntax|function|column|relation/i.test(message)) return fallback;
  return message;
}

async function startRender(clipId: string) {
  await tasks.trigger<typeof renderClip>("render-clip", { clipId }, { idempotencyKey: `clip-${clipId}` });
}

export async function createClip(input: {
  episodeId: string;
  start: number;
  end: number;
  shape: string;
  title: string;
  hook: string;
  captions: boolean;
}): Promise<Result> {
  await requireWorkspace("editor");
  if (!UUID.test(input.episodeId)) return { ok: false, message: "We couldn't find that episode." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_clip", {
    p_episode: input.episodeId,
    p_start: Number(input.start),
    p_end: Number(input.end),
    p_shape: input.shape,
    p_title: input.title.slice(0, 200),
    p_hook: input.hook.slice(0, 300),
    p_captions: input.captions,
  });
  if (error || !data) return { ok: false, message: friendly(error?.message, "We couldn't make that clip. Please try again.") };
  try {
    await startRender(data as string);
  } catch (e) {
    console.error("createClip trigger", e);
    await supabase.rpc("delete_clip", { p_clip: data });
    return { ok: false, message: "Clip rendering isn't available right now. Please try again in a moment." };
  }
  revalidatePath("/app/clips");
  return { ok: true, clipId: data as string };
}

export async function createTrailer(showId: string, shape: string): Promise<Result> {
  await requireWorkspace("editor");
  if (!UUID.test(showId)) return { ok: false, message: "Pick a show first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_trailer", { p_show: showId, p_shape: shape });
  if (error || !data) return { ok: false, message: friendly(error?.message, "We couldn't start the trailer. Please try again.") };
  try {
    await startRender(data as string);
  } catch (e) {
    console.error("createTrailer trigger", e);
    await supabase.rpc("delete_clip", { p_clip: data });
    return { ok: false, message: "Trailer making isn't available right now. Please try again in a moment." };
  }
  revalidatePath("/app/clips");
  return { ok: true, clipId: data as string };
}

export async function deleteClip(clipId: string) {
  await requireWorkspace("editor");
  if (!UUID.test(clipId)) return;
  const supabase = await createClient();
  const { data } = await supabase.rpc("delete_clip", { p_clip: clipId });
  const keys = (data ?? {}) as { video_key?: string | null; audio_key?: string | null };
  await deleteObjects([keys.video_key, keys.audio_key]);
  revalidatePath("/app/clips");
}

export async function renameClip(clipId: string, formData: FormData): Promise<Result> {
  await requireWorkspace("editor");
  if (!UUID.test(clipId)) return { ok: false, message: "We couldn't find that clip." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("rename_clip", { p_clip: clipId, p_title: String(formData.get("title") ?? "") });
  if (error) return { ok: false, message: friendly(error.message, "We couldn't rename it.") };
  revalidatePath("/app/clips");
  return { ok: true };
}

/** Posts a clip to the show's connected YouTube channel (vertical and square clips appear as Shorts). */
export async function sendClipToYouTube(clipId: string): Promise<Result> {
  const workspace = await requireWorkspace("editor");
  if (!UUID.test(clipId)) return { ok: false, message: "We couldn't find that clip." };
  const supabase = await createClient();
  const { data: clip } = await supabase
    .from("clips")
    .select("id, title, hook, kind, shape, status, shows!inner(workspace_id, feed_slug, youtube_connection_id, youtube_privacy)")
    .eq("id", clipId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (!clip) return { ok: false, message: "We couldn't find that clip." };
  const show = clip.shows as unknown as { feed_slug: string; youtube_connection_id: string | null; youtube_privacy: "public" | "unlisted" | "private" };
  if (!show.youtube_connection_id) return { ok: false, message: "Connect a YouTube channel in Show settings first." };
  if (clip.status !== "ready") return { ok: false, message: "The clip isn't ready yet." };

  const fail = async (message: string) => {
    await supabase.rpc("fail_clip_youtube", { p_clip: clipId, p_error: message });
    revalidatePath("/app/clips");
    return { ok: false as const, message };
  };
  try {
    const { data: refresh, error } = await supabase.rpc("youtube_refresh_token", { p_connection: show.youtube_connection_id });
    if (error || !refresh) return await fail("We couldn't read the YouTube connection. Reconnect your channel in Show settings.");
    const access = await accessTokenFrom(refresh as string);
    const short = clip.shape !== "wide";
    const sessionUrl = await createUploadSession(access, {
      title: youtubeTitle(short ? `${clip.title.slice(0, 90)} #Shorts` : clip.title),
      description: [clip.hook, `Listen to the full show in any podcast app: ${feedUrl(show.feed_slug)}`, short ? "#Shorts #podcast" : "#podcast"]
        .filter(Boolean)
        .join("\n\n"),
      tags: ["podcast"],
      privacy: show.youtube_privacy,
      publishAt: null,
    });
    const { error: startError } = await supabase.rpc("start_clip_youtube", { p_clip: clipId });
    if (startError) return { ok: false, message: friendly(startError.message, "The upload couldn't start.") };
    await tasks.trigger<typeof uploadClipToYouTube>("clip-youtube-upload", { clipId, sessionUrl }, { idempotencyKey: `clip-yt-${clipId}-${Date.now()}` });
    revalidatePath("/app/clips");
    return { ok: true };
  } catch (e) {
    console.error("sendClipToYouTube", e);
    return await fail(e instanceof YouTubeError ? e.message : "The YouTube upload couldn't start. Try again.");
  }
}

/** Saves a finished trailer as a draft trailer episode, then opens it so it can be published. */
export async function saveTrailerAsEpisode(clipId: string) {
  const workspace = await requireWorkspace("editor");
  if (!UUID.test(clipId)) return;
  const supabase = await createClient();
  const { data: clip } = await supabase
    .from("clips")
    .select("id, show_id, title, description, hook, audio_key, duration_seconds, status, trailer_episode_id")
    .eq("id", clipId)
    .eq("workspace_id", workspace.id)
    .eq("kind", "trailer")
    .maybeSingle();
  if (!clip || clip.status !== "ready" || !clip.audio_key) return;
  if (clip.trailer_episode_id) redirect(`/app/shows/${clip.show_id}/episodes/${clip.trailer_episode_id}`);

  const { data: episode, error } = await supabase
    .from("episodes")
    .insert({
      show_id: clip.show_id,
      title: clip.title,
      title_auto: false,
      description: clip.description ?? clip.hook,
      episode_type: "trailer",
      status: "draft",
      media_kind: "audio",
      processing_stage: "ready",
    })
    .select("id")
    .single();
  if (error || !episode) {
    console.error("saveTrailerAsEpisode", error);
    return;
  }
  const key = mediaKeys(workspace.id, clip.show_id, episode.id).audio;
  let bytes = 0;
  try {
    await copyObject(clip.audio_key, key);
    bytes = await objectSize(key);
  } catch (e) {
    console.error("saveTrailerAsEpisode copy", e);
    await supabase.from("episodes").delete().eq("id", episode.id);
    return;
  }
  await supabase
    .from("episodes")
    .update({ audio_key: key, audio_bytes: bytes, audio_mime: "audio/mpeg", duration_seconds: Math.round(Number(clip.duration_seconds ?? 0)) })
    .eq("id", episode.id);
  await supabase.rpc("link_trailer_episode", { p_clip: clipId, p_episode: episode.id });
  revalidatePath("/app/clips");
  redirect(`/app/shows/${clip.show_id}/episodes/${episode.id}`);
}

export type ClipStatus = {
  id: string;
  status: "queued" | "rendering" | "ready" | "failed";
  stage: "starting" | "reading" | "picking" | "rendering" | "saving" | null;
  progress: number;
  error: string | null;
  created_at: string;
  started_at: string | null;
  youtube_status: "uploading" | "live" | "failed" | null;
  youtube_progress: number | null;
};

/** Light check of clips still being made, for the live progress on the Clips page. */
export async function clipStatuses(ids: string[]): Promise<ClipStatus[]> {
  const workspace = await requireWorkspace("viewer");
  const clean = ids.filter((id) => UUID.test(id)).slice(0, 50);
  if (clean.length === 0) return [];
  const supabase = await createClient();
  const { data } = await supabase
    .from("clips")
    .select("id, status, stage, progress, error, created_at, started_at, youtube_status, youtube_progress")
    .eq("workspace_id", workspace.id)
    .in("id", clean);
  return (data ?? []) as ClipStatus[];
}

export type ClipSource = {
  episodeId: string;
  title: string;
  ideas: { start: number; end: number; hook: string; why: string }[];
  audioUrl: string | null;
  duration: number | null;
};

/** What the clip maker needs for one episode: Ospod's suggested moments and the audio to preview. */
export async function clipSource(episodeId: string): Promise<ClipSource | null> {
  const workspace = await requireWorkspace("editor");
  if (!UUID.test(episodeId)) return null;
  const supabase = await createClient();
  const { data: ep } = await supabase
    .from("episodes")
    .select("id, title, audio_key, duration_seconds, shows!inner(workspace_id)")
    .eq("id", episodeId)
    .eq("shows.workspace_id", workspace.id)
    .maybeSingle();
  if (!ep?.audio_key) return null;
  const { data: draft } = await supabase.from("episode_ai_drafts").select("clip_ideas").eq("episode_id", episodeId).maybeSingle();
  return {
    episodeId: ep.id,
    title: ep.title,
    ideas: ((draft?.clip_ideas ?? []) as ClipSource["ideas"]).filter((c) => c.end > c.start),
    audioUrl: r2Config() ? await signedDownloadUrl(ep.audio_key, 60 * 60 * 6) : null,
    duration: ep.duration_seconds,
  };
}
