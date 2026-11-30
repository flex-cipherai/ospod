/**
 * Building blocks for rendering clips and trailers with FFmpeg: word timings for captions,
 * the caption/title file (ASS subtitles), and the FFmpeg arguments for each shape.
 * Shared with the Trigger.dev jobs, so nothing Next.js-specific here.
 */
import type { TranscriptSegment } from "@/lib/media/transcribe";

export type Shape = "vertical" | "square" | "wide";
/** [start seconds, end seconds, word] */
export type Word = [number, number, string];

export const SHAPES: Record<Shape, { width: number; height: number; label: string; hint: string }> = {
  vertical: { width: 1080, height: 1920, label: "Vertical 9:16", hint: "TikTok, Reels, Shorts" },
  square: { width: 1080, height: 1080, label: "Square 1:1", hint: "Instagram and LinkedIn feeds" },
  wide: { width: 1920, height: 1080, label: "Wide 16:9", hint: "YouTube, X, websites" },
};

export const FPS = 25;

/**
 * Word timings. New transcripts store real ones; for older ones each segment's time is shared
 * out across its words by length, which is close enough for captions.
 */
export function wordsFor(stored: unknown, segments: TranscriptSegment[]): Word[] {
  if (Array.isArray(stored) && stored.length > 0) {
    return (stored as Word[]).filter((w) => Array.isArray(w) && typeof w[0] === "number" && typeof w[2] === "string");
  }
  const out: Word[] = [];
  for (const s of segments) {
    const parts = s.text.split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const total = parts.reduce((n, p) => n + p.length + 1, 0);
    const span = Math.max(0.1, s.end - s.start);
    let t = s.start;
    for (const p of parts) {
      const d = (span * (p.length + 1)) / total;
      out.push([round(t), round(t + d), p]);
      t += d;
    }
  }
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** The words between start and end, re-timed to start at `offset`. */
export function wordsBetween(words: Word[], start: number, end: number, offset = 0): Word[] {
  return words
    .filter((w) => w[1] > start && w[0] < end)
    .map(([s, e, t]) => [round(Math.max(0, s - start) + offset), round(Math.min(end, e) - start + offset), t] as Word);
}

/** Moves a start/end out to the nearest word edges, so clips don't cut a word in half. */
export function snapToWords(words: Word[], start: number, end: number): { start: number; end: number } {
  const first = words.find((w) => w[1] > start);
  const startAt = first && first[0] <= start + 1 ? Math.min(start, first[0]) : start;
  const inside = words.filter((w) => w[0] < end);
  const last = inside[inside.length - 1];
  const endAt = last && last[1] >= end - 1 ? Math.max(end, last[1]) : end;
  return { start: Math.max(0, round(startAt - 0.05)), end: round(endAt + 0.15) };
}

/** "[1:23] Sentence." lines, finer than segments, so the AI can pick precise moments. */
export function sentenceLines(words: Word[]): string {
  const lines: string[] = [];
  let current: Word[] = [];
  const flush = () => {
    if (current.length === 0) return;
    const t = current[0][0];
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    lines.push(`[${m}:${String(s).padStart(2, "0")}] ${current.map((w) => w[2]).join(" ")}`);
    current = [];
  };
  for (const w of words) {
    current.push(w);
    if (/[.!?]["')\]]?$/.test(w[2]) || current.length >= 40) flush();
  }
  flush();
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Captions and titles (ASS subtitles, burned in by FFmpeg's subtitles filter)
// ---------------------------------------------------------------------------

const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
};
const assText = (t: string) => t.replace(/\\/g, "").replace(/[{}]/g, "").replace(/\r?\n/g, " ");

// ASS colours are &HAABBGGRR.
const WHITE = "&H00FFFFFF";
const BLACK = "&H00000000";
const GOLD = "&H003DC2FF";
const SHADE = "&H66000000";

type Layout = {
  caption: { size: number; align: number; marginV: number; marginL: number; marginR: number };
  hook?: { size: number; align: number; marginV: number; marginL: number; marginR: number };
  show?: { size: number; align: number; marginV: number; marginL: number; marginR: number };
  art?: { x: number; y: number; size: number };
  wave?: { x: number; y: number; width: number; height: number };
};

/** Where everything goes. Audio episodes get cover art and a waveform; video episodes are just cropped. */
export function layoutFor(shape: Shape, mode: "audio" | "video"): Layout {
  if (mode === "video") {
    return shape === "vertical"
      ? {
          caption: { size: 76, align: 2, marginV: 420, marginL: 80, marginR: 80 },
          hook: { size: 58, align: 8, marginV: 180, marginL: 90, marginR: 90 },
        }
      : { caption: { size: shape === "wide" ? 64 : 58, align: 2, marginV: 70, marginL: 80, marginR: 80 } };
  }
  if (shape === "vertical") {
    return {
      show: { size: 40, align: 8, marginV: 110, marginL: 80, marginR: 80 },
      hook: { size: 62, align: 8, marginV: 180, marginL: 80, marginR: 80 },
      art: { x: 170, y: 520, size: 740 },
      wave: { x: 0, y: 1300, width: 1080, height: 200 },
      caption: { size: 84, align: 2, marginV: 190, marginL: 70, marginR: 70 },
    };
  }
  if (shape === "square") {
    return {
      show: { size: 30, align: 8, marginV: 40, marginL: 60, marginR: 60 },
      hook: { size: 44, align: 8, marginV: 86, marginL: 60, marginR: 60 },
      art: { x: 340, y: 250, size: 400 },
      wave: { x: 0, y: 680, width: 1080, height: 130 },
      caption: { size: 56, align: 2, marginV: 70, marginL: 60, marginR: 60 },
    };
  }
  return {
    show: { size: 38, align: 7, marginV: 200, marginL: 840, marginR: 120 },
    hook: { size: 56, align: 7, marginV: 260, marginL: 840, marginR: 120 },
    art: { x: 160, y: 240, size: 600 },
    wave: { x: 840, y: 600, width: 960, height: 160 },
    caption: { size: 56, align: 1, marginV: 110, marginL: 840, marginR: 120 },
  };
}

/** Groups words into short caption lines (up to 3 words or ~18 characters, never across a long pause). */
function captionGroups(words: Word[]): Word[][] {
  const groups: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    const len = cur.reduce((n, x) => n + x[2].length + 1, 0);
    const gap = cur.length ? w[0] - cur[cur.length - 1][1] : 0;
    if (cur.length && (cur.length >= 3 || len + w[2].length > 18 || gap > 0.8 || /[.!?,]$/.test(cur[cur.length - 1][2]))) {
      groups.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

export function buildAss(opts: {
  shape: Shape;
  mode: "audio" | "video";
  duration: number;
  words: Word[];
  captions: boolean;
  hook: string | null;
  showTitle: string | null;
  font?: string;
}): string {
  const { width, height } = SHAPES[opts.shape];
  const L = layoutFor(opts.shape, opts.mode);
  const font = opts.font ?? "Geist";
  const style = (name: string, s: Layout["caption"], colour: string, boxed = false) =>
    `Style: ${name},${font},${s.size},${colour},${colour},${BLACK},${boxed ? SHADE : BLACK},-1,0,0,0,100,100,0,0,${boxed ? 3 : 1},${boxed ? 12 : Math.round(s.size / 14)},0,${s.align},${s.marginL},${s.marginR},${s.marginV},1`;

  const lines = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style("Caption", L.caption, WHITE),
    style("Hook", L.hook ?? L.caption, WHITE, opts.mode === "video"),
    style("Show", L.show ?? L.caption, GOLD),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const end = assTime(opts.duration + 1);
  if (opts.showTitle && L.show) lines.push(`Dialogue: 0,${assTime(0)},${end},Show,,0,0,0,,${assText(opts.showTitle.toUpperCase())}`);
  if (opts.hook && L.hook) lines.push(`Dialogue: 0,${assTime(0)},${end},Hook,,0,0,0,,${assText(opts.hook)}`);

  if (opts.captions) {
    for (const g of captionGroups(opts.words)) {
      // One event per word, with the word being spoken in gold.
      g.forEach((w, i) => {
        const from = i === 0 ? g[0][0] : w[0];
        const to = i === g.length - 1 ? Math.max(w[1], from + 0.2) : g[i + 1][0];
        if (to <= from) return;
        const text = g.map((x, j) => (j === i ? `{\\c${GOLD}}${assText(x[2])}{\\c${WHITE}}` : assText(x[2]))).join(" ");
        lines.push(`Dialogue: 1,${assTime(from)},${assTime(Math.min(to, opts.duration))},Caption,,0,0,0,,${text}`);
      });
    }
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// FFmpeg arguments
// ---------------------------------------------------------------------------

/**
 * Renders one clip. `media` is a file or URL; for audio clips `art` is an optional image file.
 * Run with the working directory set to the folder holding `assFile` and `fontsDir`.
 */
export function clipArgs(opts: {
  mode: "audio" | "video";
  shape: Shape;
  media: string;
  start: number;
  duration: number;
  art: string | null;
  assFile: string;
  fontsDir: string | null;
  output: string;
}): string[] {
  const { width: W, height: H } = SHAPES[opts.shape];
  const L = layoutFor(opts.shape, opts.mode);
  const D = opts.duration.toFixed(2);
  const fadeOut = Math.max(0, opts.duration - 0.4).toFixed(2);
  const subs = `subtitles=${opts.assFile}${opts.fontsDir ? `:fontsdir=${opts.fontsDir}` : ""}`;
  const audio = `[0:a]aresample=44100,afade=t=in:d=0.25,afade=t=out:st=${fadeOut}:d=0.4`;
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-ss", opts.start.toFixed(2), "-t", D, "-i", opts.media];

  let graph: string;
  if (opts.mode === "video") {
    graph = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1,${subs},format=yuv420p[v];${audio}[a]`;
  } else {
    let inputs = 1;
    if (opts.art) {
      args.push("-loop", "1", "-framerate", String(FPS), "-i", opts.art);
      inputs++;
    }
    args.push("-f", "lavfi", "-i", `color=c=0x18213A:s=${W}x${H}:r=${FPS}`);
    const bg = inputs;
    const wave = L.wave!;
    const art = L.art!;
    const parts = [
      `${audio},asplit=2[a][aw]`,
      `[aw]showwaves=s=${wave.width}x${wave.height}:mode=cline:draw=full:rate=${FPS}:colors=0xFFC23D:scale=cbrt,format=rgba[wave]`,
    ];
    let base = `[${bg}:v]`;
    if (opts.art) {
      parts.push(`[1:v]scale=${art.size}:${art.size}:force_original_aspect_ratio=increase,crop=${art.size}:${art.size},setsar=1[art]`);
      parts.push(`${base}[art]overlay=${art.x}:${art.y}[bg1]`);
      base = "[bg1]";
    }
    parts.push(`${base}[wave]overlay=${wave.x}:${wave.y}:shortest=1,${subs},format=yuv420p[v]`);
    graph = parts.join(";");
  }

  args.push(
    "-filter_complex", graph,
    "-map", "[v]", "-map", "[a]",
    "-t", D,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-r", String(FPS),
    "-c:a", "aac", "-b:a", "160k", "-ac", "2",
    "-movflags", "+faststart",
    opts.output,
  );
  return args;
}

/** Joins trailer moments (each from its own file or URL) into one MP3, with short fades between them. */
export function trailerAudioArgs(parts: { media: string; start: number; duration: number }[], output: string): string[] {
  const args = ["-y", "-hide_banner", "-loglevel", "error"];
  parts.forEach((p) => args.push("-ss", p.start.toFixed(2), "-t", p.duration.toFixed(2), "-i", p.media));
  const chains = parts.map(
    (p, i) =>
      `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, p.duration - 0.5).toFixed(2)}:d=0.5[s${i}]`,
  );
  const graph = `${chains.join(";")};${parts.map((_, i) => `[s${i}]`).join("")}concat=n=${parts.length}:v=0:a=1[a]`;
  args.push("-filter_complex", graph, "-map", "[a]", "-c:a", "libmp3lame", "-b:a", "128k", output);
  return args;
}
