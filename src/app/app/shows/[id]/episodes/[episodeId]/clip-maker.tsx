"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { clsx } from "clsx";
import { Loader2, Pause, Play, Scissors } from "lucide-react";
import { buttonClass, inputClass } from "@/components/ui";
import { clock } from "@/lib/podcast-meta";
import { createClip } from "@/app/app/clips/actions";

type Idea = { start: number; end: number; hook: string; why: string };
type Shape = "vertical" | "square" | "wide";

const SHAPES: { id: Shape; label: string; hint: string; box: string }[] = [
  { id: "vertical", label: "Vertical", hint: "TikTok, Reels, Shorts", box: "h-7 w-4" },
  { id: "square", label: "Square", hint: "Instagram, LinkedIn", box: "size-6" },
  { id: "wide", label: "Wide", hint: "YouTube, X", box: "h-4 w-7" },
];

/** "1:23" or "83" → 83 seconds. null if it can't be read. */
function parseTime(text: string): number | null {
  const parts = text.trim().split(":").map((p) => p.trim());
  if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  return parts.reduce((total, p) => total * 60 + Number(p), 0);
}

/** Make a clip from one of the AI's "moments worth clipping" or from any start and end. */
export function ClipMaker({
  episodeId,
  ideas,
  audioUrl,
  duration,
  allowance,
  canEdit,
}: {
  episodeId: string;
  ideas: Idea[];
  audioUrl: string | null;
  duration: number | null;
  /** e.g. "3 of 10 clips left this month"; null = unlimited */
  allowance: { left: number | null; text: string };
  canEdit: boolean;
}) {
  const router = useRouter();
  const audio = useRef<HTMLAudioElement>(null);
  const [selected, setSelected] = useState<number | null>(ideas.length ? 0 : null);
  const [start, setStart] = useState(ideas[0] ? clock(ideas[0].start) : "0:00");
  const [end, setEnd] = useState(ideas[0] ? clock(ideas[0].end) : "0:30");
  const [title, setTitle] = useState(ideas[0]?.hook ?? "");
  const [hook, setHook] = useState(ideas[0]?.hook ?? "");
  const [shape, setShape] = useState<Shape>("vertical");
  const [captions, setCaptions] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start_] = useTransition();

  const s = parseTime(start);
  const e = parseTime(end);
  const length = s !== null && e !== null ? e - s : null;
  const problem =
    s === null || e === null
      ? "Use minutes:seconds, like 12:30."
      : length! <= 0
        ? "The end has to be after the start."
        : length! < 5
          ? "Clips need to be at least 5 seconds."
          : length! > 180
            ? "Clips can be up to 3 minutes."
            : duration && s >= duration
              ? "That start is after the end of the episode."
              : null;

  const choose = (i: number) => {
    const idea = ideas[i];
    setSelected(i);
    setStart(clock(idea.start));
    setEnd(clock(idea.end));
    setTitle(idea.hook);
    setHook(idea.hook);
    setMessage(null);
  };

  const preview = () => {
    const el = audio.current;
    if (!el || s === null || e === null) return;
    if (playing) {
      el.pause();
      return;
    }
    el.currentTime = s;
    void el.play();
  };

  const make = () =>
    start_(async () => {
      setMessage(null);
      if (problem || s === null || e === null) return setMessage(problem);
      const res = await createClip({ episodeId, start: s, end: e, shape, title: title || hook || "Clip", hook, captions });
      if (!res.ok) return setMessage(res.message);
      router.push(`/app/clips?new=${res.clipId}`);
    });

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <Scissors size={18} className="text-gold-ink" aria-hidden="true" />
        <h3 className="text-[17px] font-bold">Make a clip</h3>
      </div>
      <p className="mb-4 text-sm text-muted">
        A short captioned video for social media. {allowance.text}{" "}
        <Link href="/app/clips" className="font-semibold text-ink underline underline-offset-2">
          See your clips
        </Link>
      </p>

      {ideas.length > 0 && (
        <fieldset className="mb-5">
          <legend className="mb-2 text-[15px] font-semibold">Moments worth clipping</legend>
          <ul className="space-y-2">
            {ideas.map((c, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => choose(i)}
                  aria-pressed={selected === i}
                  className={clsx(
                    "w-full rounded-xl border p-3 text-left transition-colors",
                    selected === i ? "border-ink bg-gold-soft/60" : "border-line hover:border-ink",
                  )}
                >
                  <span className="block text-sm text-muted tabular-nums">
                    {clock(c.start)}–{clock(c.end)} · {Math.max(0, c.end - c.start)} s
                  </span>
                  <span className="block font-semibold">{c.hook}</span>
                  <span className="block text-sm text-slate">{c.why}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-muted">Or set your own start and end below.</p>
        </fieldset>
      )}

      {canEdit ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="clip-start" className="mb-1.5 block text-sm font-semibold">
                Start
              </label>
              <input id="clip-start" value={start} onChange={(ev) => (setStart(ev.target.value), setSelected(null))} inputMode="decimal" className={inputClass} />
            </div>
            <div>
              <label htmlFor="clip-end" className="mb-1.5 block text-sm font-semibold">
                End
              </label>
              <input id="clip-end" value={end} onChange={(ev) => (setEnd(ev.target.value), setSelected(null))} inputMode="decimal" className={inputClass} />
            </div>
          </div>
          <p className={clsx("text-sm", problem ? "text-danger" : "text-muted")}>{problem ?? `${Math.round(length!)} seconds`}</p>

          {audioUrl && (
            <div>
              <audio
                ref={audio}
                src={audioUrl}
                preload="none"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onTimeUpdate={(ev) => {
                  if (e !== null && ev.currentTarget.currentTime >= e) ev.currentTarget.pause();
                }}
              />
              <button type="button" onClick={preview} disabled={!!problem} className={buttonClass({ variant: "secondary", size: "sm" })}>
                {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
                {playing ? "Stop" : "Listen to this part"}
              </button>
            </div>
          )}

          <div>
            <label htmlFor="clip-hook" className="mb-1.5 block text-sm font-semibold">
              Line on screen
            </label>
            <input id="clip-hook" value={hook} maxLength={120} onChange={(ev) => setHook(ev.target.value)} className={inputClass} placeholder="The line that makes people stop scrolling" />
          </div>
          <div>
            <label htmlFor="clip-title" className="mb-1.5 block text-sm font-semibold">
              Clip name
            </label>
            <input id="clip-title" value={title} maxLength={100} onChange={(ev) => setTitle(ev.target.value)} className={inputClass} placeholder="Used as the title when you post it" />
          </div>

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Shape</legend>
            <div className="grid grid-cols-3 gap-2">
              {SHAPES.map((sh) => (
                <label
                  key={sh.id}
                  className={clsx(
                    "flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border p-3 text-center has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-focus",
                    shape === sh.id ? "border-ink bg-gold-soft/60" : "border-line hover:border-ink",
                  )}
                >
                  <input type="radio" name="clip-shape" value={sh.id} checked={shape === sh.id} onChange={() => setShape(sh.id)} className="sr-only" />
                  <span className={clsx("rounded-[3px] border-2 border-ink", sh.box)} aria-hidden="true" />
                  <span className="text-sm font-semibold">{sh.label}</span>
                  <span className="text-xs text-muted">{sh.hint}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <label className="flex items-center gap-2.5 text-[15px]">
            <input type="checkbox" checked={captions} onChange={(ev) => setCaptions(ev.target.checked)} className="size-5 accent-ink" />
            Burn in captions
          </label>

          <button type="button" onClick={make} disabled={pending || !!problem || allowance.left === 0} className={buttonClass({ variant: "gold", full: true })}>
            {pending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Scissors size={18} aria-hidden="true" />}
            {pending ? "Starting…" : "Make clip"}
          </button>
          {message && (
            <p role="alert" className="text-sm text-danger">
              {message}
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">Editors can make clips.</p>
      )}
    </div>
  );
}
