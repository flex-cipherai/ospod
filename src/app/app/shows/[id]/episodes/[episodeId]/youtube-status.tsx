"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, ExternalLink, Loader2, MonitorPlay, Upload } from "lucide-react";
import { clsx } from "clsx";
import { Badge, buttonClass } from "@/components/ui";
import { sendToYouTube } from "../actions";

type Privacy = "public" | "unlisted" | "private";
const privacyLabel: Record<Privacy, string> = { public: "Public", unlisted: "Unlisted", private: "Private" };
const privacyHint: Record<Privacy, string> = {
  public: "Anyone can find it on YouTube.",
  unlisted: "Anyone with the link can watch; it isn't in search or on your channel.",
  private: "Only you can watch it.",
};

function Step({ label, state }: { label: string; state: "done" | "active" | "todo" }) {
  return (
    <li className="flex items-center gap-2.5 text-[15px]">
      <span
        className={clsx(
          "inline-flex size-6 shrink-0 items-center justify-center rounded-full",
          state === "done" ? "bg-success text-white" : state === "active" ? "bg-gold text-ink" : "bg-canvas text-subtle",
        )}
        aria-hidden="true"
      >
        {state === "done" ? <Check size={14} strokeWidth={3} /> : state === "active" ? <Loader2 size={14} className="animate-spin" /> : null}
      </span>
      <span className={clsx(state === "todo" && "text-subtle", state === "active" && "font-semibold")}>
        {label}
        <span className="sr-only">{state === "done" ? " (done)" : state === "active" ? " (in progress)" : ""}</span>
      </span>
    </li>
  );
}

export function YouTubeStatus({
  episodeId,
  showId,
  connected,
  channelTitle,
  status,
  progress,
  videoId,
  error,
  showPrivacy,
  live,
  canEdit,
  canUpload,
}: {
  episodeId: string;
  showId: string;
  connected: boolean;
  channelTitle: string | null;
  status: "uploading" | "live" | "failed" | null;
  progress: number | null;
  videoId: string | null;
  error: string | null;
  showPrivacy: Privacy;
  /** What YouTube says right now (null if it couldn't be checked). */
  live: { privacy: Privacy; upload: string; scheduledFor: string | null } | null;
  canEdit: boolean;
  canUpload: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const processing = status === "live" && live?.upload === "uploaded";

  // Refresh while something is still happening, so progress and processing update on their own.
  useEffect(() => {
    if (status !== "uploading" && !processing) return;
    const t = setInterval(() => router.refresh(), status === "uploading" ? 3000 : 10000);
    return () => clearInterval(t);
  }, [status, processing, router]);

  const upload = () =>
    start(async () => {
      setMessage(null);
      const res = await sendToYouTube(episodeId);
      if (!res.ok) setMessage(res.message ?? "That didn't work.");
      router.refresh();
    });

  const pct = progress ?? 0;

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        <MonitorPlay size={20} className="text-[#FF0000]" aria-hidden="true" />
        <h3 className="text-[17px] font-bold">YouTube</h3>
        {status === "live" && live && <Badge tone={live.privacy === "public" ? "success" : "neutral"}>{privacyLabel[live.privacy]}</Badge>}
      </div>

      {!connected ? (
        <div className="space-y-3">
          <p className="text-[15px] text-slate">Put this episode on your YouTube channel too.</p>
          {canEdit && (
            <Link href={`/app/shows/${showId}/settings#youtube`} className={buttonClass({ variant: "secondary", size: "sm" })}>
              Connect YouTube
            </Link>
          )}
        </div>
      ) : status === "uploading" ? (
        <div className="space-y-4">
          <ol className="space-y-2">
            <Step label="Preparing the video" state={pct < 10 ? "active" : "done"} />
            <Step label={pct >= 10 ? `Sending to YouTube (${pct}%)` : "Sending to YouTube"} state={pct < 10 ? "todo" : "active"} />
            <Step label="YouTube processes it" state="todo" />
          </ol>
          <div className="h-2 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="YouTube upload progress">
            <div className="h-full rounded-full bg-[#FF0000] transition-[width] duration-500" style={{ width: `${Math.max(3, pct)}%` }} />
          </div>
          <p className="text-sm text-muted">You can leave this page; the upload carries on.</p>
        </div>
      ) : status === "live" && videoId ? (
        <div className="space-y-3">
          <ol className="space-y-2">
            <Step label="Preparing the video" state="done" />
            <Step label="Sent to YouTube" state="done" />
            <Step label={processing ? "YouTube is processing it (usually a few minutes)" : "Ready to watch"} state={processing ? "active" : "done"} />
          </ol>
          {live && (
            <p className="text-sm text-slate">
              <strong>{privacyLabel[live.privacy]}:</strong> {privacyHint[live.privacy]}
              {live.scheduledFor && ` Goes public ${new Date(live.scheduledFor).toLocaleString()}.`}
              {live.privacy !== showPrivacy && " (This differs from your show's YouTube setting, which applies to new uploads. Change this video's visibility in YouTube Studio.)"}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <a href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noreferrer" className={buttonClass({ variant: "secondary", size: "sm" })}>
              Watch on YouTube <ExternalLink size={14} aria-hidden="true" />
            </a>
            <a href={`https://studio.youtube.com/video/${videoId}/edit`} target="_blank" rel="noreferrer" className={buttonClass({ variant: "ghost", size: "sm" })}>
              Edit in YouTube Studio <ExternalLink size={14} aria-hidden="true" />
            </a>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {status === "failed" && error && <p className="rounded-xl bg-danger-soft p-3 text-sm text-danger">{error}</p>}
          <p className="text-[15px] text-slate">
            {channelTitle ? <>Uploads to <strong>{channelTitle}</strong> as </> : "Uploads as "}
            <strong>{privacyLabel[showPrivacy]}</strong>.{" "}
            <Link href={`/app/shows/${showId}/settings#youtube`} className="text-sm font-semibold text-ink underline underline-offset-2">
              Change
            </Link>
          </p>
          {canEdit && canUpload ? (
            <button type="button" disabled={pending} onClick={upload} className={buttonClass({ variant: "primary" })}>
              {pending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Upload size={18} aria-hidden="true" />}
              {status === "failed" ? "Try uploading again" : "Upload to YouTube"}
            </button>
          ) : (
            !canUpload && <p className="text-sm text-muted">Publish or schedule the episode first.</p>
          )}
        </div>
      )}
      {message && <p className="mt-3 text-sm text-danger">{message}</p>}
    </div>
  );
}
