"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Scissors, X } from "lucide-react";
import { Card, buttonClass, inputClass } from "@/components/ui";
import { ClipMaker } from "./clip-maker";
import { clipSource, type ClipSource } from "./actions";

export type EpisodeOption = { id: string; title: string; showTitle: string };

/** "Make a clip" on the Clips page: pick an episode, then a moment and a shape. */
export function NewClip({
  episodes,
  initialEpisode,
  allowance,
}: {
  episodes: EpisodeOption[];
  /** Opens the panel with this episode chosen (from an episode page's "Make a clip"). */
  initialEpisode: string | null;
  allowance: { left: number | null; text: string };
}) {
  const router = useRouter();
  const [open, setOpen] = useState(!!initialEpisode);
  const [episodeId, setEpisodeId] = useState(initialEpisode && episodes.some((e) => e.id === initialEpisode) ? initialEpisode : "");
  const [source, setSource] = useState<ClipSource | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();

  useEffect(() => {
    if (!episodeId) return;
    let cancelled = false;
    startLoading(async () => {
      setProblem(null);
      setSource(null);
      const res = await clipSource(episodeId);
      if (cancelled) return;
      if (!res) setProblem("This episode's audio isn't ready for clips yet.");
      else setSource(res);
    });
    return () => {
      cancelled = true;
    };
  }, [episodeId]);

  const shows = [...new Set(episodes.map((e) => e.showTitle))];

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} disabled={allowance.left === 0} className={buttonClass({ variant: "gold" })}>
        <Scissors size={18} aria-hidden="true" /> Make a clip
      </button>
    );
  }

  return (
    <Card className="p-6">
      <div className="mb-1 flex items-start justify-between gap-3">
        <h2 className="flex items-center gap-2 text-[19px] font-bold">
          <Scissors size={18} className="text-gold-ink" aria-hidden="true" /> Make a clip
        </h2>
        <button type="button" onClick={() => setOpen(false)} className={buttonClass({ variant: "ghost", size: "sm" })} aria-label="Close">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <p className="mb-5 text-sm text-muted">A short captioned video for social media. {allowance.text}</p>

      {episodes.length === 0 ? (
        <p className="text-[15px] text-slate">
          Clips are made from episodes that have finished processing on Ospod. Upload an episode first, then come back here.
        </p>
      ) : (
        <>
          <label htmlFor="clip-episode" className="mb-1.5 block text-[15px] font-semibold">
            Episode
          </label>
          <select id="clip-episode" value={episodeId} onChange={(e) => setEpisodeId(e.target.value)} className={inputClass}>
            <option value="">Choose an episode…</option>
            {shows.map((show) => (
              <optgroup key={show} label={show}>
                {episodes
                  .filter((e) => e.showTitle === show)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>

          <div className="mt-5">
            {loading && (
              <p className="flex items-center gap-2 text-[15px] text-slate">
                <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Loading the episode&apos;s best moments…
              </p>
            )}
            {problem && <p className="text-[15px] text-danger">{problem}</p>}
            {source && !loading && (
              <ClipMaker
                key={source.episodeId}
                episodeId={source.episodeId}
                ideas={source.ideas}
                audioUrl={source.audioUrl}
                duration={source.duration}
                allowance={allowance}
                canEdit
                onCreated={(id) => {
                  setOpen(false);
                  setEpisodeId("");
                  setSource(null);
                  router.push(`/app/clips?new=${id}`);
                }}
              />
            )}
          </div>
        </>
      )}
    </Card>
  );
}
