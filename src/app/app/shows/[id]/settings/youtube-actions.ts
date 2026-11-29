"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/auth";

export async function updateYouTubeSettings(showId: string, form: FormData): Promise<void> {
  const workspace = await requireWorkspace("editor");
  const parsed = z
    .object({ privacy: z.enum(["public", "unlisted", "private"]), auto: z.enum(["on", "off"]) })
    .safeParse({ privacy: form.get("privacy"), auto: form.get("auto") ?? "off" });
  if (!parsed.success) return;
  const supabase = await createClient();
  await supabase
    .from("shows")
    .update({ youtube_privacy: parsed.data.privacy, youtube_auto: parsed.data.auto === "on" })
    .eq("id", showId)
    .eq("workspace_id", workspace.id);
  revalidatePath(`/app/shows/${showId}/settings`);
  redirect(`/app/shows/${showId}/settings?youtube=saved#youtube`);
}

export async function disconnectYouTube(showId: string, connectionId: string): Promise<void> {
  await requireWorkspace("admin");
  const supabase = await createClient();
  await supabase.rpc("disconnect_youtube", { p_connection: connectionId });
  revalidatePath(`/app/shows/${showId}`, "layout");
}
