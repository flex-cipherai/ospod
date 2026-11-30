"use server";

import { tasks } from "@trigger.dev/sdk";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { refreshYouTubeStats } from "@/lib/youtube-analytics";
import type { askOspod } from "@/trigger/ask-ospod";

const uuid = z.string().uuid();

/** Problems from the database are written for people (plan limits, rate limits); anything else gets a general message. */
function friendly(message: string | undefined, fallback: string): string {
  if (!message || message === "not allowed" || /violates|syntax|relation|column|function/i.test(message)) return fallback;
  return message;
}

export async function askQuestion(
  showId: string,
  question: string,
  history: { question: string; answer: string }[],
): Promise<{ id?: string; error?: string }> {
  await requireWorkspace("viewer");
  const parsed = z
    .object({
      showId: uuid,
      question: z.string().trim().min(1).max(2000),
      history: z.array(z.object({ question: z.string().max(2000), answer: z.string().max(8000) })).max(6),
    })
    .safeParse({ showId, question, history });
  if (!parsed.success) return { error: "Type a question first (up to 2,000 characters)." };

  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("ask_ospod", {
    p_show: parsed.data.showId,
    p_question: parsed.data.question,
    p_history: parsed.data.history,
  });
  if (error || !id) return { error: friendly(error?.message, "We couldn't send your question. Please try again.") };

  try {
    await tasks.trigger<typeof askOspod>("ask-ospod", { requestId: id as string }, { idempotencyKey: `ask-${id}` });
  } catch (e) {
    console.error("askQuestion", e);
    return { error: "Ask Ospod is unavailable right now. Please try again in a minute." };
  }
  return { id: id as string };
}

export async function getAnswer(id: string): Promise<{ status: "pending" | "done" | "failed"; answer?: string; error?: string }> {
  await requireWorkspace("viewer");
  if (!uuid.safeParse(id).success) return { status: "failed", error: "Question not found." };
  const supabase = await createClient();
  const { data } = await supabase.from("ask_requests").select("status, answer, error").eq("id", id).maybeSingle();
  if (!data) return { status: "failed", error: "Question not found." };
  return { status: data.status, answer: data.answer ?? undefined, error: data.error ?? undefined };
}

export async function refreshYouTube(showId: string): Promise<{ ok: boolean; message?: string }> {
  const workspace = await requireWorkspace("editor");
  if (!uuid.safeParse(showId).success) return { ok: false, message: "Show not found." };
  const supabase = await createClient();
  const { data: show } = await supabase.from("shows").select("id").eq("id", showId).eq("workspace_id", workspace.id).maybeSingle();
  if (!show) return { ok: false, message: "Show not found." };
  return refreshYouTubeStats(supabase, showId);
}

const rowSchema = z.object({
  title: z.string().max(500).nullable(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  metrics: z.record(z.string().max(60), z.number().finite()),
});

export async function importPlatformFile(
  showId: string,
  platform: "apple" | "spotify",
  rows: unknown,
): Promise<{ ok: boolean; message: string }> {
  await requireWorkspace("editor");
  const parsed = z
    .object({ showId: uuid, platform: z.enum(["apple", "spotify"]), rows: z.array(rowSchema).min(1).max(8000) })
    .safeParse({ showId, platform, rows });
  if (!parsed.success) return { ok: false, message: "We couldn't read the numbers in that file." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("import_platform_stats", {
    p_show: parsed.data.showId,
    p_platform: parsed.data.platform,
    p_rows: parsed.data.rows,
  });
  if (error) return { ok: false, message: friendly(error.message, "We couldn't save those numbers. Please try again.") };
  const result = data as { rows: number; matched: number };
  const name = platform === "apple" ? "Apple Podcasts" : "Spotify";
  const matchedNote = result.matched > 0 ? ` ${result.matched} matched an episode on Ospod.` : "";
  return { ok: true, message: `Saved ${result.rows.toLocaleString("en-US")} rows from ${name}.${matchedNote}` };
}

export async function clearPlatformFile(showId: string, platform: "apple" | "spotify"): Promise<{ ok: boolean }> {
  await requireWorkspace("editor");
  if (!uuid.safeParse(showId).success || !["apple", "spotify"].includes(platform)) return { ok: false };
  const supabase = await createClient();
  const { error } = await supabase.rpc("clear_platform_stats", { p_show: showId, p_platform: platform });
  return { ok: !error };
}
