"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ExternalLink, Loader2, MonitorPlay } from "lucide-react";
import { buttonClass } from "@/components/ui";
import { sendToYouTube } from "../actions";

export function YouTubeStatus({
  episodeId,
  showId,
  connected,
  status,
  videoId,
  error,
  canEdit,
  canUpload,
}: {
  episodeId: string;
  showId: string;
  connected: boolean;
  status: "uploading" | "live" | "failed" | null;
  videoId: string | null;
  error: string | null;
  canEdit: boolean;
  canUpload: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (status !== "uploading") return;
    const t = setInterval(() => router.refresh(), 6000);
    return () => clearInterval(t);
  }, [status, router]);

  const upload = () =>
    start(async () => {
      setMessage(null);
      const res = await sendToYouTube(episodeId);
      if (!res.ok) setMessage(res.message ?? "That didn't work.");
      router.refresh();
    });

  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-muted">
        <MonitorPlay size={16} className="text-[#FF0000]" aria-hidden="true" /> YouTube
      </p>
      {!connected ? (
        <p className="text-sm text-slate">
          Not connected.{" "}
          {canEdit && (
            <Link href={`/app/shows/${showId}/settings`} className="font-semibold text-ink underline underline-offset-2">
              Connect your channel
            </Link>
          )}
        </p>
      ) : status === "uploading" ? (
        <p className="flex items-center gap-2 text-sm text-slate">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Uploading to YouTube…
        </p>
      ) : status === "live" && videoId ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <a href={`https://studio.youtube.com/video/${videoId}/edit`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-ink underline underline-offset-2">
            On YouTube <ExternalLink size={14} aria-hidden="true" />
          </a>
          <span className="text-muted">YouTube may take a few minutes to finish processing it.</span>
        </div>
      ) : (
        <div className="space-y-2">
          {status === "failed" && error && <p className="text-sm text-danger">{error}</p>}
          {canEdit && canUpload && (
            <button type="button" disabled={pending} onClick={upload} className={buttonClass({ variant: "secondary", size: "sm" })}>
              {pending && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
              {status === "failed" ? "Try YouTube again" : "Upload to YouTube"}
            </button>
          )}
          {!canUpload && <p className="text-sm text-muted">Publish or schedule the episode first.</p>}
        </div>
      )}
      {message && <p className="mt-2 text-sm text-danger">{message}</p>}
    </div>
  );
}
