/** Clip allowance wording, shared by the clips page and the episode page. Limits live in public.clip_allowance. */
export type ClipAllowance = {
  clips_limit: number | null;
  clips_used: number;
  trailers_limit: number | null;
  trailers_used: number;
  trial: boolean;
};

export function allowanceFor(a: ClipAllowance | null, kind: "clip" | "trailer"): { left: number | null; text: string } {
  if (!a) return { left: null, text: "" };
  const limit = kind === "clip" ? a.clips_limit : a.trailers_limit;
  const used = kind === "clip" ? a.clips_used : a.trailers_used;
  const noun = kind === "clip" ? "clip" : "trailer";
  if (limit === null) return { left: null, text: `Unlimited ${noun}s on your plan.` };
  if (limit === 0) {
    return { left: 0, text: kind === "clip" ? "Clips are on the Creator plan and up." : "AI trailers are on the Pro plan and up." };
  }
  const left = Math.max(0, limit - used);
  return {
    left,
    text: `${left} of ${limit} ${noun}${limit === 1 ? "" : "s"} left this month${a.trial ? " (free trial)" : ""}.`,
  };
}
