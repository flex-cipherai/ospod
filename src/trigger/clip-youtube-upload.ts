/**
 * Sends a finished clip to YouTube (vertical and square clips under 3 minutes show as Shorts).
 * The upload address comes from the web app, so this job never handles Google credentials.
 */
import { Readable, Transform } from "node:stream";
import { AbortTaskRunError, logger, task } from "@trigger.dev/sdk";
import { createServiceClient } from "@/lib/supabase/service";
import { getObjectStream } from "@/lib/media/r2";

export const uploadClipToYouTube = task({
  id: "clip-youtube-upload",
  maxDuration: 30 * 60,
  retry: { maxAttempts: 2, minTimeoutInMs: 15_000 },
  run: async ({ clipId, sessionUrl }: { clipId: string; sessionUrl: string }) => {
    const db = createServiceClient();
    const { data: clip } = await db.from("clips").select("id, video_key, video_bytes").eq("id", clipId).maybeSingle();
    if (!clip?.video_key || !clip.video_bytes) throw new AbortTaskRunError("Clip file not found");
    const size = Number(clip.video_bytes);

    let sent = 0;
    let reported = 0;
    let lastWrite = Date.now();
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        sent += chunk.length;
        const pct = Math.min(99, Math.floor((sent / size) * 100));
        if (pct >= reported + 5 && Date.now() - lastWrite > 2000) {
          reported = pct;
          lastWrite = Date.now();
          void db.from("clips").update({ youtube_progress: pct }).eq("id", clipId);
        }
        done(null, chunk);
      },
    });
    const stream = (await getObjectStream(clip.video_key)).pipe(counter);

    const res = await fetch(sessionUrl, {
      method: "PUT",
      headers: { "Content-Length": String(size), "Content-Type": "video/mp4" },
      body: Readable.toWeb(stream) as unknown as BodyInit,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const body = await res.text();
    if (!res.ok) throw new Error(`YouTube upload failed (${res.status}): ${body.slice(0, 300)}`);
    const videoId = (JSON.parse(body) as { id?: string }).id;
    if (!videoId) throw new Error("YouTube didn't return a video id");

    await db.from("clips").update({ youtube_status: "live", youtube_video_id: videoId, youtube_error: null, youtube_progress: 100 }).eq("id", clipId);
    return { videoId };
  },

  onFailure: async ({ payload, error }) => {
    logger.error("Clip YouTube upload failed", { error: String(error) });
    await createServiceClient()
      .from("clips")
      .update({ youtube_status: "failed", youtube_error: "The upload to YouTube didn't finish. Try again." })
      .eq("id", payload.clipId);
  },
});
