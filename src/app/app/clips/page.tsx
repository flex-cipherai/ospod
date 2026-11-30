import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { PageHeader } from "@/components/app-shell";
import { Card, Notice, Skeleton } from "@/components/ui";
import { requireWorkspace, roleAtLeast } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { r2Config, signedDownloadUrl } from "@/lib/media/r2";
import { allowanceFor, type ClipAllowance } from "@/lib/clips";
import { slugify } from "@/lib/podcast-meta";
import { ClipCard, type ClipView } from "./clip-card";
import { TrailerMaker } from "./trailer-maker";
import { AutoRefresh } from "./auto-refresh";

export const metadata: Metadata = { title: "Clips" };

export default function ClipsPage({ searchParams }: PageProps<"/app/clips">) {
  return (
    <>
      <PageHeader title="Clips" description="Short captioned videos and trailers made from your episodes." />
      <Suspense fallback={<Skeleton className="h-[600px] rounded-[20px]" />}>
        <ClipsContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

type Row = Omit<ClipView, "videoUrl" | "downloadUrl" | "audioDownloadUrl" | "episodeTitle" | "showTitle" | "youtubeConnected"> & {
  video_key: string | null;
  audio_key: string | null;
  episodes: { title: string } | null;
  shows: { title: string; youtube_connection_id: string | null };
};

async function ClipsContent({ searchParams }: { searchParams: PageProps<"/app/clips">["searchParams"] }) {
  await connection();
  const [query, workspace] = await Promise.all([searchParams, requireWorkspace()]);
  const supabase = await createClient();
  const canEdit = roleAtLeast(workspace.role, "editor");

  const [{ data: rows }, { data: allowance }, { data: shows }] = await Promise.all([
    supabase
      .from("clips")
      .select(
        "id, kind, title, hook, shape, status, progress, error, duration_seconds, created_at, segments, trailer_episode_id, show_id, youtube_status, youtube_video_id, youtube_error, youtube_progress, video_key, audio_key, episodes(title), shows!inner(title, youtube_connection_id)",
      )
      .eq("workspace_id", workspace.id)
      .order("created_at", { ascending: false })
      .limit(100)
      .returns<Row[]>(),
    supabase.rpc("clip_allowance", { ws: workspace.id }),
    supabase.from("shows").select("id, title").eq("workspace_id", workspace.id).neq("status", "archived").order("created_at"),
  ]);

  const storage = !!r2Config();
  const clips: ClipView[] = await Promise.all(
    (rows ?? []).map(async (r) => {
      const ready = r.status === "ready" && storage;
      const name = slugify(r.title) || "clip";
      return {
        id: r.id,
        kind: r.kind,
        title: r.title,
        hook: r.hook,
        shape: r.shape,
        status: r.status,
        progress: r.progress,
        error: r.error,
        duration_seconds: r.duration_seconds,
        created_at: r.created_at,
        segments: r.segments,
        trailer_episode_id: r.trailer_episode_id,
        show_id: r.show_id,
        youtube_status: r.youtube_status,
        youtube_video_id: r.youtube_video_id,
        youtube_error: r.youtube_error,
        youtube_progress: r.youtube_progress,
        episodeTitle: r.episodes?.title ?? null,
        showTitle: r.shows.title,
        youtubeConnected: !!r.shows.youtube_connection_id,
        videoUrl: ready && r.video_key ? await signedDownloadUrl(r.video_key, 60 * 60 * 6) : null,
        downloadUrl: ready && r.video_key ? await signedDownloadUrl(r.video_key, 60 * 60 * 6, `${name}.mp4`) : null,
        audioDownloadUrl: ready && r.audio_key ? await signedDownloadUrl(r.audio_key, 60 * 60 * 6, `${name}.mp3`) : null,
      };
    }),
  );
  const busy = clips.some((c) => c.status === "queued" || c.status === "rendering" || c.youtube_status === "uploading");
  const clipAllowance = allowanceFor(allowance as ClipAllowance | null, "clip");
  const trailerAllowance = allowanceFor(allowance as ClipAllowance | null, "trailer");

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(320px,1fr)]">
      <AutoRefresh active={busy} />
      <div className="space-y-4">
        {query.new && (
          <Notice tone="success">
            <strong>Your clip is being made.</strong> It usually takes a minute or two; you can leave this page.
          </Notice>
        )}
        {clips.length === 0 ? (
          <Card className="p-8">
            <h2 className="text-[22px] font-bold">No clips yet</h2>
            <p className="mt-2 max-w-xl text-[15px] text-slate">
              Open an episode and use <strong>Make a clip</strong>: pick one of the moments Ospod found, or set your own start and end. Clips come
              out vertical for TikTok, Reels and Shorts, square, or wide, with captions.
            </p>
            <Link href="/app/shows" className="mt-4 inline-block font-semibold text-ink underline underline-offset-2">
              Go to your shows
            </Link>
          </Card>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {clips.map((c) => (
              <li key={c.id}>
                <ClipCard clip={c} canEdit={canEdit} highlight={query.new === c.id} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-6">
        <Card className="p-6">
          <h2 className="text-[17px] font-bold">This month</h2>
          <p className="mt-1 text-[15px] text-slate">{clipAllowance.text}</p>
          <p className="mt-1 text-[15px] text-slate">{trailerAllowance.text}</p>
        </Card>
        <Card className="p-6">
          <TrailerMaker shows={(shows ?? []) as { id: string; title: string }[]} canEdit={canEdit} allowance={trailerAllowance} />
        </Card>
        <Card className="p-6">
          <h2 className="text-[17px] font-bold">Posting to TikTok and Instagram</h2>
          <p className="mt-1 text-sm text-slate">
            TikTok and Instagram have to approve Ospod before it can post for you, which takes a few weeks. Until then, download a clip and
            upload it in their app. YouTube Shorts work now if your show has a YouTube channel connected.
          </p>
        </Card>
      </div>
    </div>
  );
}
