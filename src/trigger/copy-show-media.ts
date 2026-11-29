/**
 * Copies an imported show's audio from its old host into Ospod storage, so the show keeps
 * working after the old host is closed. Works through the back catalogue in batches and
 * re-queues itself until every episode is copied.
 */
import { createWriteStream, createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { logger, task, tasks } from "@trigger.dev/sdk";
import { createServiceClient } from "@/lib/supabase/service";
import { fetchPublicResponse } from "@/lib/feeds/safe-fetch";
import { putObject } from "@/lib/media/r2";

const BATCH = 20;
const CONCURRENCY = 3;
const MAX_BYTES = 2 * 1024 ** 3;

const EXT: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/x-m4a": "m4a",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};

type Episode = { id: string; source_media_url: string; audio_mime: string | null };

export const copyShowMedia = task({
  id: "copy-show-media",
  machine: "small-2x",
  maxDuration: 60 * 60,
  queue: { concurrencyLimit: 5 },
  retry: { maxAttempts: 2 },
  run: async ({ showId, skip = [] }: { showId: string; skip?: string[] }) => {
    const db = createServiceClient();
    const { data: show } = await db.from("shows").select("id, workspace_id, owner_verified_at").eq("id", showId).single();
    if (!show?.owner_verified_at) throw new Error("Show isn't verified");

    await db.from("shows").update({ media_copy_status: "copying", media_copy_error: null }).eq("id", showId);

    // Episodes that failed in earlier batches are skipped (a placeholder id keeps the filter valid when there are none).
    const skipList = `(${(skip.length ? skip : ["00000000-0000-0000-0000-000000000000"]).join(",")})`;
    const { data: batch } = await db
      .from("episodes")
      .select("id, source_media_url, audio_mime")
      .eq("show_id", showId)
      .not("source_media_url", "is", null)
      .is("audio_key", null)
      .not("id", "in", skipList)
      .order("published_at", { ascending: false })
      .limit(BATCH)
      .returns<Episode[]>();

    const failures: string[] = [];
    const dir = await mkdtemp(path.join(tmpdir(), "ospod-copy-"));

    const copyOne = async (ep: Episode) => {
      const file = path.join(dir, ep.id);
      try {
        const res = await fetchPublicResponse(ep.source_media_url, { timeoutMs: 20 * 60 * 1000 });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const declared = Number(res.headers.get("content-length") ?? 0);
        if (declared > MAX_BYTES) throw new Error("file too large");
        await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(file));
        const { size } = await stat(file);
        if (size === 0) throw new Error("empty file");

        const mime = (res.headers.get("content-type")?.split(";")[0].trim() || ep.audio_mime || "audio/mpeg").toLowerCase();
        const ext = EXT[mime] ?? path.extname(new URL(ep.source_media_url).pathname).slice(1).toLowerCase().replace(/[^a-z0-9]/g, "") ?? "mp3";
        const key = `${show.workspace_id}/${showId}/${ep.id}/audio.${ext || "mp3"}`;
        await putObject(key, createReadStream(file), mime.startsWith("audio/") || mime.startsWith("video/") ? mime : "audio/mpeg", size);
        await db.from("episodes").update({ audio_key: key, audio_bytes: size, audio_mime: mime }).eq("id", ep.id);
      } catch (e) {
        logger.warn("Couldn't copy episode", { episodeId: ep.id, error: String(e) });
        // Skipped in later batches; the episode keeps playing from the old host's file meanwhile.
        failures.push(ep.id);
      } finally {
        await rm(file, { force: true });
      }
    };

    try {
      const queue = [...(batch ?? [])];
      await Promise.all(
        Array.from({ length: CONCURRENCY }, async () => {
          while (queue.length) await copyOne(queue.shift()!);
        }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    const copied = (batch?.length ?? 0) - failures.length;
    const allSkipped = [...skip, ...failures];
    const { count: remaining } = await db
      .from("episodes")
      .select("id", { count: "exact", head: true })
      .eq("show_id", showId)
      .not("source_media_url", "is", null)
      .is("audio_key", null);

    // Episodes not yet tried: keep going in a fresh run, skipping the ones that failed.
    if ((remaining ?? 0) > allSkipped.length && (batch?.length ?? 0) > 0) {
      await tasks.trigger<typeof copyShowMedia>("copy-show-media", { showId, skip: allSkipped });
      return { copied, failed: failures.length, remaining };
    }

    await db
      .from("shows")
      .update(
        (remaining ?? 0) > 0
          ? {
              media_copy_status: "failed",
              media_copy_error: `${remaining} episode${remaining === 1 ? "" : "s"} couldn't be copied from your old host. They still play from there. Try again later, or contact us.`,
            }
          : { media_copy_status: "done", media_copy_error: null },
      )
      .eq("id", showId);
    return { copied, failed: failures.length, remaining };
  },

  onFailure: async ({ payload }) => {
    await createServiceClient()
      .from("shows")
      .update({ media_copy_status: "failed", media_copy_error: "Copying stopped unexpectedly. Try again." })
      .eq("id", payload.showId);
  },
});
