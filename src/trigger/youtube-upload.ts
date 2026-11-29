/**
 * Sends an episode to YouTube. Video episodes upload their original file; audio episodes
 * become a video of the cover art over the audio. The upload address comes from the web app
 * (a resumable upload session), so this job never handles Google credentials.
 */
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AbortTaskRunError, logger, task } from "@trigger.dev/sdk";
import { createServiceClient } from "@/lib/supabase/service";
import { getObjectStream } from "@/lib/media/r2";
import { fetchPublicResponse } from "@/lib/feeds/safe-fetch";

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err = (err + d).slice(-3000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${err}`))));
  });
}

function probeDuration(file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFPROBE_PATH || "ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => {
      const seconds = Number(out.trim());
      if (code === 0 && seconds > 0) resolve(seconds);
      else reject(new Error("Couldn't read the audio length"));
    });
  });
}

export const uploadToYouTube = task({
  id: "youtube-upload",
  machine: "medium-1x",
  maxDuration: 60 * 60,
  retry: { maxAttempts: 2, minTimeoutInMs: 15_000 },
  run: async ({ episodeId, sessionUrl }: { episodeId: string; sessionUrl: string }) => {
    const db = createServiceClient();
    const { data: ep } = await db
      .from("episodes")
      .select("id, media_kind, original_key, audio_key, shows!inner(artwork_url)")
      .eq("id", episodeId)
      .single();
    if (!ep) throw new AbortTaskRunError("Episode not found");
    const artwork = (ep.shows as unknown as { artwork_url: string | null }).artwork_url;
    const setProgress = async (pct: number) => {
      await db.from("episodes").update({ youtube_progress: pct }).eq("id", episodeId);
    };
    await setProgress(2);

    const dir = await mkdtemp(path.join(tmpdir(), "ospod-yt-"));
    try {
      let videoFile: string;
      if (ep.media_kind === "video" && ep.original_key) {
        videoFile = path.join(dir, `original${path.extname(ep.original_key)}`);
        await pipeline(await getObjectStream(ep.original_key), createWriteStream(videoFile));
      } else {
        if (!ep.audio_key) throw new AbortTaskRunError("No audio to upload");
        const audio = path.join(dir, "audio.mp3");
        await pipeline(await getObjectStream(ep.audio_key), createWriteStream(audio));

        // Cover art, centred on a 1920x1080 frame in Ospod navy; plain navy if there's no art.
        const image = path.join(dir, "cover");
        let hasImage = false;
        if (artwork) {
          try {
            const res = await fetchPublicResponse(artwork, { timeoutMs: 30_000 });
            if (res.ok && res.body) {
              await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(image));
              hasImage = true;
            }
          } catch (e) {
            logger.warn("Couldn't fetch cover art", { error: String(e) });
          }
        }
        videoFile = path.join(dir, "episode.mp4");
        const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
        // Exact audio length: a looped image never ends on its own, so cap the video at the audio's duration.
        const duration = await probeDuration(audio);
        const common = ["-c:v", "libx264", "-tune", "stillimage", "-preset", "veryfast", "-r", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-t", String(duration), "-movflags", "+faststart", videoFile];
        await run(
          ffmpeg,
          hasImage
            ? // Reading the image at 2 frames a second keeps rendering fast (about 2 minutes for an hour of audio).
              ["-y", "-framerate", "2", "-loop", "1", "-i", image, "-i", audio, "-filter_complex", "[0:v]scale=1000:1000:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x18213A[v]", "-map", "[v]", "-map", "1:a", ...common]
            : ["-y", "-f", "lavfi", "-i", "color=c=0x18213A:s=1920x1080:r=2", "-i", audio, "-map", "0:v", "-map", "1:a", ...common],
        );
      }

      const { size } = await stat(videoFile);
      logger.info("Uploading to YouTube", { size });
      await setProgress(10);

      // Count bytes as they go out and report progress (10% for preparing, 10-99% for sending).
      let sent = 0;
      let reported = 10;
      let lastWrite = Date.now();
      const counter = new Transform({
        transform(chunk: Buffer, _enc, done) {
          sent += chunk.length;
          const pct = Math.min(99, 10 + Math.floor((sent / size) * 89));
          if (pct >= reported + 5 && Date.now() - lastWrite > 2000) {
            reported = pct;
            lastWrite = Date.now();
            void setProgress(pct);
          }
          done(null, chunk);
        },
      });
      const stream = createReadStream(videoFile).pipe(counter);

      const res = await fetch(sessionUrl, {
        method: "PUT",
        headers: { "Content-Length": String(size), "Content-Type": "video/*" },
        body: Readable.toWeb(stream) as unknown as BodyInit,
        // Node needs this to stream a request body.
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      const body = await res.text();
      if (!res.ok) throw new Error(`YouTube upload failed (${res.status}): ${body.slice(0, 300)}`);
      const videoId = (JSON.parse(body) as { id?: string }).id;
      if (!videoId) throw new Error("YouTube didn't return a video id");

      await db
        .from("episodes")
        .update({ youtube_status: "live", youtube_video_id: videoId, youtube_error: null, youtube_progress: 100, youtube_uploaded_at: new Date().toISOString() })
        .eq("id", episodeId);
      return { videoId };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },

  onFailure: async ({ payload, error }) => {
    logger.error("YouTube upload failed", { error: String(error) });
    await createServiceClient()
      .from("episodes")
      .update({ youtube_status: "failed", youtube_error: "The upload to YouTube didn't finish. Try again from the episode page." })
      .eq("id", payload.episodeId);
  },
});
