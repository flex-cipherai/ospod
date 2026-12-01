/**
 * Renders a clip or an AI trailer with FFmpeg and stores it in R2.
 *   Clip:    one stretch of an episode. Audio episodes get cover art, a moving waveform, the show
 *            name and the hook line; video episodes are cropped to the shape. Captions are burned in.
 *   Trailer: Claude picks 3-5 moments from recent episodes; they're joined with short fades into
 *            an MP3 (for a trailer episode) and a video like an audio clip.
 * The website creates the row (public.create_clip / create_trailer check access and allowance).
 */
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { logger, task } from "@trigger.dev/sdk";
import { createServiceClient } from "@/lib/supabase/service";
import { putObject, signedDownloadUrl } from "@/lib/media/r2";
import { fetchPublicResponse } from "@/lib/feeds/safe-fetch";
import type { TranscriptSegment } from "@/lib/media/transcribe";
import { buildAss, clipArgs, sentenceLines, snapToWords, trailerAudioArgs, wordsBetween, wordsFor, type Shape, type Word } from "@/lib/media/clip-render";
import { pickTrailerMoments } from "@/lib/ai/trailer-picker";

/** Shown to the podcaster when a render fails. Technical detail goes to the logs. */
class FriendlyError extends Error {}

const FFMPEG = () => process.env.FFMPEG_PATH || "ffmpeg";
const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|webm)$/i;

/** Runs FFmpeg, reporting how far through `duration` seconds it is. */
function ffmpeg(args: string[], cwd: string, duration: number, onProgress?: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG(), args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m && onProgress && duration > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
      }
    });
    child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err}`))));
  });
}

/** The bundled caption font, if this build has it (see trigger.config.ts). */
function fontsDir(): string | null {
  for (const dir of [path.resolve(process.cwd(), "assets/fonts"), "/app/assets/fonts"]) {
    if (existsSync(path.join(dir, "Geist-Regular.ttf"))) return dir;
  }
  return null;
}

async function downloadArt(url: string | null, dir: string): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetchPublicResponse(url, { timeoutMs: 30_000 });
    if (!res.ok || !res.body) return null;
    const file = path.join(dir, "cover");
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(file));
    return file;
  } catch (e) {
    logger.warn("Couldn't fetch cover art", { error: String(e) });
    return null;
  }
}

type ShowRow = { id: string; workspace_id: string; title: string; description: string | null; language: string | null; artwork_url: string | null };

export const renderClip = task({
  id: "render-clip",
  machine: "medium-2x",
  maxDuration: 30 * 60,
  retry: { maxAttempts: 2, minTimeoutInMs: 10_000 },
  run: async ({ clipId }: { clipId: string }) => {
    const db = createServiceClient();
    const startedAt = Date.now();
    const { data: clip } = await db
      .from("clips")
      .select("id, kind, title, hook, episode_id, start_seconds, end_seconds, shape, captions, status, deleted_at, shows!inner(id, workspace_id, title, description, language, artwork_url)")
      .eq("id", clipId)
      .maybeSingle();
    if (!clip || clip.deleted_at) return { skipped: true };
    const show = clip.shows as unknown as ShowRow;
    const shape = clip.shape as Shape;

    let lastWrite = 0;
    const setProgress = async (pct: number, force = false) => {
      if (!force && Date.now() - lastWrite < 1500) return;
      lastWrite = Date.now();
      await db.from("clips").update({ progress: Math.max(1, Math.min(99, Math.round(pct))) }).eq("id", clipId);
    };
    // Which step we're on, shown on the Clips page while the clip is made.
    const setStage = (stage: "reading" | "picking" | "rendering" | "saving", pct: number) => {
      lastWrite = Date.now();
      return db.from("clips").update({ stage, progress: pct }).eq("id", clipId);
    };
    await db
      .from("clips")
      .update({ status: "rendering", stage: "reading", progress: 3, error: null, started_at: new Date().toISOString() })
      .eq("id", clipId);

    const dir = await mkdtemp(path.join(tmpdir(), "ospod-clip-"));
    const fonts = fontsDir();
    if (!fonts) logger.warn("Caption font not bundled; using the system font");
    const base = `${show.workspace_id}/${show.id}/clips/${clipId}`;
    const usage = (kind: string, quantity: number, detail: string) =>
      db.from("usage_events").insert({ workspace_id: show.workspace_id, episode_id: clip.episode_id, kind, quantity, detail });

    try {
      let mode: "audio" | "video" = "audio";
      let media: string;
      let start = 0;
      let duration: number;
      let words: Word[] = [];
      let hook: string | null = clip.hook;
      let title = clip.title;
      const extra: Record<string, unknown> = {};

      if (clip.kind === "clip") {
        const [{ data: ep }, { data: tr }] = await Promise.all([
          db.from("episodes").select("media_kind, original_key, audio_key, duration_seconds").eq("id", clip.episode_id!).single(),
          db.from("episode_transcripts").select("segments, words").eq("episode_id", clip.episode_id!).maybeSingle(),
        ]);
        if (!ep?.audio_key) throw new FriendlyError("This episode's audio is missing, so the clip can't be made.");
        const isVideo = ep.media_kind === "video" && !!ep.original_key && VIDEO_EXT.test(ep.original_key);
        mode = isVideo ? "video" : "audio";
        // FFmpeg reads just the part it needs straight from storage.
        media = await signedDownloadUrl(isVideo ? ep.original_key! : ep.audio_key, 60 * 60 * 2);
        const all = tr ? wordsFor(tr.words, (tr.segments ?? []) as TranscriptSegment[]) : [];
        const snapped = all.length ? snapToWords(all, Number(clip.start_seconds), Number(clip.end_seconds)) : { start: Number(clip.start_seconds), end: Number(clip.end_seconds) };
        start = snapped.start;
        const end = ep.duration_seconds ? Math.min(snapped.end, Number(ep.duration_seconds)) : snapped.end;
        duration = Math.max(1, end - start);
        words = wordsBetween(all, start, end);
      } else {
        // Trailer: pick the moments --------------------------------------------
        const { data: eps } = await db
          .from("episodes")
          .select("id, title, audio_key, duration_seconds, episode_type, episode_transcripts!inner(segments, words)")
          .eq("show_id", show.id)
          .not("audio_key", "is", null)
          .neq("episode_type", "trailer")
          .order("published_at", { ascending: false, nullsFirst: false })
          .order("created_at", { ascending: false })
          .limit(5);
        const episodes = (eps ?? []).map((e) => {
          const t = (Array.isArray(e.episode_transcripts) ? e.episode_transcripts[0] : e.episode_transcripts) as { segments: TranscriptSegment[]; words: unknown };
          return { id: e.id as string, title: e.title as string, audioKey: e.audio_key as string, duration: Number(e.duration_seconds ?? 0) || null, words: wordsFor(t?.words, t?.segments ?? []) };
        }).filter((e) => e.words.length > 0);
        if (episodes.length === 0) throw new FriendlyError("Trailers are made from your episodes' transcripts, and none are ready yet.");

        await setStage("picking", 5);
        const picked = await pickTrailerMoments(
          { title: show.title, description: show.description, language: show.language },
          episodes.map((e) => ({ title: e.title, duration: e.duration, lines: sentenceLines(e.words).slice(0, 40_000) })),
        );
        await usage("ai_input_tokens", picked.inputTokens, `trailer ${picked.model}`);
        await usage("ai_output_tokens", picked.outputTokens, `trailer ${picked.model}`);

        const moments: { episode_id: string; title: string; start: number; end: number; line: string; audioKey: string; words: Word[] }[] = [];
        let total = 0;
        for (const m of picked.plan.moments) {
          const ep = episodes[Math.round(m.episode) - 1];
          if (!ep) continue;
          const snapped = snapToWords(ep.words, Math.max(0, m.start), Math.min(m.end, m.start + 30));
          const end = ep.duration ? Math.min(snapped.end, ep.duration) : snapped.end;
          const len = end - snapped.start;
          if (len < 3 || total + len > 95) continue;
          moments.push({ episode_id: ep.id, title: ep.title, start: snapped.start, end, line: m.line, audioKey: ep.audioKey, words: ep.words });
          total += len;
        }
        if (moments.length < 2 || total < 15) throw new FriendlyError("Ospod couldn't find enough strong moments for a trailer yet. Try again after your next episode.");

        // Join them into one MP3 (the trailer episode's audio).
        await setProgress(15, true);
        const parts = await Promise.all(
          moments.map(async (m) => ({ media: await signedDownloadUrl(m.audioKey, 60 * 60), start: m.start, duration: m.end - m.start })),
        );
        await ffmpeg(trailerAudioArgs(parts, "trailer.mp3"), dir, 0);
        const mp3 = path.join(dir, "trailer.mp3");
        const { size: mp3Size } = await stat(mp3);
        await putObject(`${base}.mp3`, createReadStream(mp3), "audio/mpeg", mp3Size);

        let offset = 0;
        for (const m of moments) {
          words.push(...wordsBetween(m.words, m.start, m.end, offset));
          offset += m.end - m.start;
        }
        media = "trailer.mp3";
        duration = offset;
        hook = picked.plan.hook.slice(0, 300) || null;
        title = picked.plan.title.slice(0, 200) || "Show trailer";
        Object.assign(extra, {
          audio_key: `${base}.mp3`,
          description: picked.plan.description.slice(0, 2000),
          segments: moments.map((m) => ({ episode_id: m.episode_id, title: m.title, start: m.start, end: m.end, line: m.line })),
        });
        await db.from("clips").update({ title, hook, ...extra }).eq("id", clipId);
      }

      // Render the video ---------------------------------------------------------
      const art = mode === "audio" ? await downloadArt(show.artwork_url, dir) : null;
      await writeFile(
        path.join(dir, "captions.ass"),
        buildAss({ shape, mode, duration, words, captions: clip.captions, hook, showTitle: mode === "audio" ? show.title : null }),
      );
      const from = clip.kind === "trailer" ? 20 : 8;
      await setStage("rendering", from);
      await ffmpeg(
        clipArgs({ mode, shape, media, start, duration, art, assFile: "captions.ass", fontsDir: fonts, output: "clip.mp4" }),
        dir,
        duration,
        (f) => void setProgress(from + f * (95 - from)),
      );

      await setStage("saving", 96);
      const output = path.join(dir, "clip.mp4");
      const { size } = await stat(output);
      await putObject(`${base}.mp4`, createReadStream(output), "video/mp4", size);
      const renderSeconds = Math.round((Date.now() - startedAt) / 1000);
      await db
        .from("clips")
        .update({
          status: "ready",
          stage: null,
          progress: 100,
          video_key: `${base}.mp4`,
          video_bytes: size,
          duration_seconds: Math.round(duration * 100) / 100,
          render_seconds: renderSeconds,
          finished_at: new Date().toISOString(),
        })
        .eq("id", clipId);
      await usage("render_seconds", renderSeconds, clip.kind);
      logger.info("Clip ready", { clipId, duration, size, renderSeconds, mode, shape });
      return { duration, size };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },

  onFailure: async ({ payload, error }) => {
    logger.error("Clip render failed", { clipId: payload.clipId, error: String(error) });
    const message =
      error instanceof FriendlyError ? error.message : "Something went wrong making this clip. Try again, and contact us if it keeps happening.";
    await createServiceClient()
      .from("clips")
      .update({ status: "failed", stage: null, error: message, finished_at: new Date().toISOString() })
      .eq("id", payload.clipId);
  },
});
