"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { Clapperboard, Loader2 } from "lucide-react";
import { buttonClass, inputClass } from "@/components/ui";
import { createTrailer } from "./actions";

const SHAPES = [
  { id: "wide", label: "Wide 16:9" },
  { id: "vertical", label: "Vertical 9:16" },
  { id: "square", label: "Square 1:1" },
] as const;

/** Asks Ospod's AI to cut a 30–90 second trailer from the show's recent episodes. */
export function TrailerMaker({
  shows,
  canEdit,
  allowance,
}: {
  shows: { id: string; title: string }[];
  canEdit: boolean;
  allowance: { left: number | null; text: string };
}) {
  const router = useRouter();
  const [show, setShow] = useState(shows[0]?.id ?? "");
  const [shape, setShape] = useState<string>("wide");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const make = () =>
    start(async () => {
      setMessage(null);
      const res = await createTrailer(show, shape);
      if (!res.ok) return setMessage(res.message);
      router.push(`/app/clips?new=${res.clipId}`);
    });

  return (
    <div>
      <div className="mb-1 flex items-center gap-2">
        <Clapperboard size={18} className="text-gold-ink" aria-hidden="true" />
        <h2 className="text-[17px] font-bold">AI trailer</h2>
      </div>
      <p className="mb-4 text-sm text-slate">
        Ospod picks 3 to 5 strong moments from your recent episodes and joins them into a 30–90 second trailer. You can save it as your
        show&apos;s trailer episode.
      </p>
      {!canEdit ? (
        <p className="text-sm text-muted">Editors can make trailers.</p>
      ) : shows.length === 0 ? (
        <p className="text-sm text-muted">Add a show first.</p>
      ) : allowance.left === 0 ? (
        <p className="rounded-xl bg-gold-soft p-3 text-sm text-gold-ink">{allowance.text}</p>
      ) : (
        <div className="space-y-4">
          {shows.length > 1 && (
            <div>
              <label htmlFor="trailer-show" className="mb-1.5 block text-sm font-semibold">
                Show
              </label>
              <select id="trailer-show" value={show} onChange={(e) => setShow(e.target.value)} className={inputClass}>
                {shows.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Shape</legend>
            <div className="flex flex-wrap gap-2">
              {SHAPES.map((s) => (
                <label
                  key={s.id}
                  className={clsx(
                    "cursor-pointer rounded-full border px-3 py-1.5 text-sm font-semibold has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-focus",
                    shape === s.id ? "border-ink bg-ink text-white" : "border-line hover:border-ink",
                  )}
                >
                  <input type="radio" name="trailer-shape" value={s.id} checked={shape === s.id} onChange={() => setShape(s.id)} className="sr-only" />
                  {s.label}
                </label>
              ))}
            </div>
          </fieldset>
          <button type="button" onClick={make} disabled={pending || !show} className={buttonClass({ variant: "gold", full: true })}>
            {pending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Clapperboard size={18} aria-hidden="true" />}
            {pending ? "Starting…" : "Make a trailer"}
          </button>
          <p className="text-xs text-muted">{allowance.text}</p>
          {message && (
            <p role="alert" className="text-sm text-danger">
              {message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
