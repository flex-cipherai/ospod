"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { Check, Loader2 } from "lucide-react";

type Stage = "starting" | "reading" | "picking" | "rendering" | "saving";

const STEPS: { id: Stage; label: string; trailerOnly?: boolean }[] = [
  { id: "starting", label: "Starting the video studio" },
  { id: "reading", label: "Getting the episode and captions" },
  { id: "picking", label: "Choosing the best moments", trailerOnly: true },
  { id: "rendering", label: "Making the video" },
  { id: "saving", label: "Saving your clip" },
];

/** What's happening while a clip is made: the steps, a bar that always moves, and the time so far. */
export function ClipProgress({
  kind,
  status,
  stage,
  progress,
  createdAt,
}: {
  kind: "clip" | "trailer";
  status: "queued" | "rendering";
  stage: Stage | null;
  progress: number;
  createdAt: string;
}) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date().getTime());
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);

  const steps = STEPS.filter((s) => !s.trailerOnly || kind === "trailer");
  const current: Stage = status === "queued" || !stage ? "starting" : stage;
  const currentIndex = steps.findIndex((s) => s.id === current);
  const seconds = now === null ? 0 : Math.max(0, Math.round((now - new Date(createdAt).getTime()) / 1000));

  // While the machine starts up there's no real progress yet: creep forward so it never looks stuck.
  const shown = current === "starting" ? Math.min(6, 1 + seconds / 8) : Math.max(progress, 3);
  const elapsed = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;

  return (
    <div className="w-full max-w-[280px] text-left">
      <div className="mb-1.5 flex items-baseline justify-between text-sm">
        <span className="font-semibold text-white">{current === "rendering" ? `${Math.round(shown)}%` : "Working…"}</span>
        <span className="text-mist tabular-nums" aria-label={`${elapsed} so far`}>
          {elapsed}
        </span>
      </div>
      <div
        className="relative h-2 overflow-hidden rounded-full bg-white/15"
        role="progressbar"
        aria-valuenow={Math.round(shown)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Progress"
      >
        <div className="h-full rounded-full bg-gold transition-[width] duration-700 ease-out" style={{ width: `${shown}%` }} />
        {/* A soft sweep across the bar shows it's alive even between updates. */}
        <div className="absolute inset-y-0 w-1/3 animate-[clip-sweep_1.6s_ease-in-out_infinite] bg-gradient-to-r from-transparent via-white/30 to-transparent motion-reduce:hidden" />
      </div>

      <ol className="mt-4 space-y-2">
        {steps.map((s, i) => {
          const done = i < currentIndex;
          const active = i === currentIndex;
          return (
            <li key={s.id} className={clsx("flex items-center gap-2.5 text-sm", done ? "text-mist" : active ? "font-semibold text-white" : "text-white/40")}>
              <span
                className={clsx(
                  "grid size-5 shrink-0 place-items-center rounded-full",
                  done ? "bg-success text-white" : active ? "bg-gold text-ink" : "border border-white/25",
                )}
                aria-hidden="true"
              >
                {done ? <Check size={12} strokeWidth={3} /> : active ? <Loader2 size={12} className="animate-spin" /> : null}
              </span>
              <span>
                {s.label}
                {active && s.id === "rendering" ? ` (${Math.round(shown)}%)` : ""}
                <span className="sr-only">{done ? " (done)" : active ? " (in progress)" : ""}</span>
              </span>
            </li>
          );
        })}
      </ol>

      <p className="mt-4 text-xs text-mist">
        {seconds > 180
          ? "This is taking longer than usual. It's still going; you can leave this page."
          : `Usually about ${kind === "trailer" ? "two minutes" : "a minute"}. You can leave this page; it keeps going.`}
      </p>
    </div>
  );
}
