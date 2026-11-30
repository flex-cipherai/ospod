"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import { buttonClass } from "@/components/ui";
import { refreshYouTube } from "./actions";

/** Fetches fresh YouTube numbers. Runs by itself when the saved numbers are old. */
export function YouTubeRefresh({ showId, stale }: { showId: string; stale: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const ran = useRef(false);

  const run = () =>
    startTransition(async () => {
      setMessage(null);
      const res = await refreshYouTube(showId);
      if (!res.ok) setMessage(res.message ?? "We couldn't fetch the YouTube numbers.");
      router.refresh();
    });

  useEffect(() => {
    if (stale && !ran.current) {
      ran.current = true;
      run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale]);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={run} disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: "secondary", size: "sm" })}>
        {pending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
        {pending ? "Fetching from YouTube…" : "Refresh"}
      </button>
      {message && <p className="text-sm text-danger">{message}</p>}
    </div>
  );
}
