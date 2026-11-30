"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { clsx } from "clsx";
import { Download, ExternalLink, Loader2, MonitorPlay, Mic2, Trash2 } from "lucide-react";
import { Badge, Card, buttonClass } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { clock } from "@/lib/podcast-meta";
import { deleteClip, saveTrailerAsEpisode, sendClipToYouTube } from "./actions";

export type ClipView = {
  id: string;
  kind: "clip" | "trailer";
  title: string;
  hook: string | null;
  shape: "vertical" | "square" | "wide";
  status: "queued" | "rendering" | "ready" | "failed";
  progress: number;
  error: string | null;
  duration_seconds: number | null;
  created_at: string;
  segments: { episode_id: string; title: string; start: number; end: number; line: string }[];
  trailer_episode_id: string | null;
  show_id: string;
  youtube_status: "uploading" | "live" | "failed" | null;
  youtube_video_id: string | null;
  youtube_error: string | null;
  youtube_progress: number | null;
  episodeTitle: string | null;
  showTitle: string;
  youtubeConnected: boolean;
  videoUrl: string | null;
  downloadUrl: string | null;
  audioDownloadUrl: string | null;
};

const SHAPE_LABEL = { vertical: "Vertical", square: "Square", wide: "Wide" } as const;
const ASPECT = { vertical: "aspect-[9/16] max-h-[420px]", square: "aspect-square", wide: "aspect-video" } as const;

export function ClipCard({ clip, canEdit, highlight }: { clip: ClipView; canEdit: boolean; highlight: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const working = clip.status === "queued" || clip.status === "rendering";

  const toYouTube = () =>
    start(async () => {
      setMessage(null);
      const res = await sendClipToYouTube(clip.id);
      if (!res.ok) setMessage(res.message);
      router.refresh();
    });

  return (
    <Card className={clsx("flex h-full flex-col overflow-hidden", highlight && "ring-2 ring-gold")}>
      <div className="flex justify-center bg-ink">
        {clip.status === "ready" && clip.videoUrl ? (
          <video src={clip.videoUrl} controls preload="metadata" playsInline className={clsx("w-full bg-ink object-contain", ASPECT[clip.shape])} />
        ) : (
          <div className={clsx("flex w-full flex-col items-center justify-center gap-3 p-6 text-center text-white", ASPECT[clip.shape], "max-h-[260px]")}>
            {working ? (
              <>
                <Loader2 size={28} className="animate-spin text-gold" aria-hidden="true" />
                <p className="font-semibold">
                  {clip.status === "queued" ? "Waiting to start…" : clip.kind === "trailer" && clip.progress < 20 ? "Picking the best moments…" : "Making your clip…"}
                </p>
                <div className="h-2 w-3/4 overflow-hidden rounded-full bg-white/15" role="progressbar" aria-valuenow={clip.progress} aria-valuemin={0} aria-valuemax={100} aria-label="Progress">
                  <div className="h-full rounded-full bg-gold transition-[width] duration-500" style={{ width: `${Math.max(3, clip.progress)}%` }} />
                </div>
                <p className="text-sm text-mist">{clip.progress}%</p>
              </>
            ) : (
              <p className="text-sm text-mist">{clip.status === "failed" ? "This one didn't work." : "Preview unavailable."}</p>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {clip.kind === "trailer" ? <Badge tone="gold">Trailer</Badge> : null}
            <Badge>{SHAPE_LABEL[clip.shape]}</Badge>
            {clip.duration_seconds ? <Badge>{Math.round(clip.duration_seconds)} s</Badge> : null}
            {clip.status === "failed" && <Badge tone="danger">Failed</Badge>}
          </div>
          <h3 className="font-bold leading-snug">{clip.title}</h3>
          <p className="text-sm text-muted">{clip.episodeTitle ?? clip.showTitle}</p>
        </div>

        {clip.status === "failed" && clip.error && <p className="rounded-xl bg-danger-soft p-3 text-sm text-danger">{clip.error}</p>}

        {clip.kind === "trailer" && clip.segments.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer font-semibold text-slate">Moments used ({clip.segments.length})</summary>
            <ol className="mt-2 space-y-1.5">
              {clip.segments.map((s, i) => (
                <li key={i} className="text-slate">
                  <span className="text-muted tabular-nums">
                    {clock(s.start)}–{clock(s.end)}
                  </span>{" "}
                  {s.title}: <q>{s.line}</q>
                </li>
              ))}
            </ol>
          </details>
        )}

        {clip.status === "ready" && (
          <div className="mt-auto space-y-2">
            <div className="flex flex-wrap gap-2">
              {clip.downloadUrl && (
                <a href={clip.downloadUrl} className={buttonClass({ variant: "secondary", size: "sm" })}>
                  <Download size={16} aria-hidden="true" /> Download video
                </a>
              )}
              {clip.audioDownloadUrl && (
                <a href={clip.audioDownloadUrl} className={buttonClass({ variant: "ghost", size: "sm" })}>
                  <Download size={16} aria-hidden="true" /> Audio
                </a>
              )}
            </div>

            {clip.kind === "trailer" && canEdit && (
              clip.trailer_episode_id ? (
                <Link href={`/app/shows/${clip.show_id}/episodes/${clip.trailer_episode_id}`} className={buttonClass({ variant: "ghost", size: "sm" })}>
                  <Mic2 size={16} aria-hidden="true" /> Open the trailer episode
                </Link>
              ) : (
                <form action={saveTrailerAsEpisode.bind(null, clip.id)}>
                  <SubmitButton className={buttonClass({ variant: "primary", size: "sm" })}>
                    <Mic2 size={16} aria-hidden="true" /> Save as trailer episode
                  </SubmitButton>
                </form>
              )
            )}

            {/* YouTube */}
            {clip.youtube_status === "uploading" ? (
              <div className="space-y-1.5">
                <p className="text-sm font-semibold">Sending to YouTube ({clip.youtube_progress ?? 0}%)</p>
                <div className="h-2 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuenow={clip.youtube_progress ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label="YouTube upload progress">
                  <div className="h-full rounded-full bg-[#FF0000] transition-[width] duration-500" style={{ width: `${Math.max(3, clip.youtube_progress ?? 0)}%` }} />
                </div>
              </div>
            ) : clip.youtube_status === "live" && clip.youtube_video_id ? (
              <a
                href={clip.shape === "wide" ? `https://www.youtube.com/watch?v=${clip.youtube_video_id}` : `https://www.youtube.com/shorts/${clip.youtube_video_id}`}
                target="_blank"
                rel="noreferrer"
                className={buttonClass({ variant: "ghost", size: "sm" })}
              >
                <MonitorPlay size={16} className="text-[#FF0000]" aria-hidden="true" /> On YouTube <ExternalLink size={14} aria-hidden="true" />
              </a>
            ) : canEdit && clip.youtubeConnected ? (
              <>
                {clip.youtube_status === "failed" && clip.youtube_error && <p className="text-sm text-danger">{clip.youtube_error}</p>}
                <button type="button" onClick={toYouTube} disabled={pending} className={buttonClass({ variant: "ghost", size: "sm" })}>
                  {pending ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <MonitorPlay size={16} className="text-[#FF0000]" aria-hidden="true" />}
                  {clip.shape === "wide" ? "Post to YouTube" : "Post as a YouTube Short"}
                </button>
              </>
            ) : null}
            {message && <p role="alert" className="text-sm text-danger">{message}</p>}
          </div>
        )}

        {canEdit && !working && (
          <details className="mt-auto pt-1">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-muted hover:text-danger">
              <Trash2 size={14} aria-hidden="true" /> Delete
            </summary>
            <form action={deleteClip.bind(null, clip.id)} className="mt-2 rounded-xl bg-danger-soft p-3">
              <p className="mb-2 text-sm text-danger">Delete this {clip.kind}? It still counts toward this month.</p>
              <SubmitButton className={buttonClass({ variant: "danger", size: "sm" })}>Yes, delete it</SubmitButton>
            </form>
          </details>
        )}
      </div>
    </Card>
  );
}
