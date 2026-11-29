"use server";

import { createHash, randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { tasks } from "@trigger.dev/sdk";
import { createClient } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/auth";
import { fetchPublicText, feedRedirectsTo, FeedFetchError } from "@/lib/feeds/safe-fetch";
import { parseFeed, FeedParseError } from "@/lib/feeds/parse";
import { feedUrl } from "@/lib/feeds/urls";
import { codeEmail, sendEmail, EmailError } from "@/lib/email";
import type { copyShowMedia } from "@/trigger/copy-show-media";

const UUID = /^[0-9a-f-]{36}$/i;
const hashCode = (showId: string, code: string) => createHash("sha256").update(`${showId}:${code}`).digest("hex");

/** "hello@example.com" → "h••••@example.com" */
const mask = (email: string) => {
  const [user, domain] = email.split("@");
  return `${user.charAt(0)}${"•".repeat(Math.max(3, user.length - 1))}@${domain}`;
};

async function importedShow(showId: string) {
  const workspace = await requireWorkspace("editor");
  if (!UUID.test(showId)) return null;
  const supabase = await createClient();
  const { data } = await supabase
    .from("shows")
    .select("id, title, feed_slug, imported_from_feed, owner_verified_at, media_copy_status")
    .eq("id", showId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  return data?.imported_from_feed ? { supabase, show: data } : null;
}

export type SendCodeResult = { ok: true; sentTo: string } | { ok: false; message: string };

/**
 * Emails a code to the owner address listed in the show's current feed at the old host.
 * We read the feed fresh, so only someone who controls that feed's email can verify.
 */
export async function sendOwnershipCode(showId: string): Promise<SendCodeResult> {
  const found = await importedShow(showId);
  if (!found) return { ok: false, message: "We couldn't find that show." };
  const { supabase, show } = found;
  if (show.owner_verified_at) return { ok: false, message: "This show is already verified." };

  let ownerEmail: string | null = null;
  try {
    const { text } = await fetchPublicText(show.imported_from_feed!);
    ownerEmail = parseFeed(text).ownerEmail;
  } catch (e) {
    if (e instanceof FeedFetchError || e instanceof FeedParseError) {
      return { ok: false, message: `We couldn't read your show's feed at your old host: ${e.message}` };
    }
    throw e;
  }
  if (!ownerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    return {
      ok: false,
      message:
        "Your feed at your old host doesn't list an owner email. Add one in your host's show settings (often called 'Owner email' or 'iTunes email'), wait a few minutes, then try again.",
    };
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { error } = await supabase.rpc("start_show_verification", { p_show: showId, p_code_hash: hashCode(showId, code), p_email: ownerEmail });
  if (error) return { ok: false, message: error.hint === "too_soon" ? error.message : "We couldn't start the check. Please try again." };

  try {
    const { html, text } = codeEmail({
      heading: `Confirm you own ${show.title}`,
      intro: `Someone asked to move ${show.title} to Ospod. If that was you, enter this code in Ospod. It works for 30 minutes.`,
      code,
      footer: "If you didn't ask for this, you can ignore this email. Nothing changes unless the code is entered.",
    });
    await sendEmail({ to: ownerEmail, subject: `Your Ospod code: ${code}`, html, text });
  } catch (e) {
    return { ok: false, message: e instanceof EmailError ? e.message : "The email couldn't be sent. Please try again." };
  }
  return { ok: true, sentTo: mask(ownerEmail) };
}

export type ConfirmResult = { ok: true } | { ok: false; message: string };

export async function confirmOwnershipCode(showId: string, code: string): Promise<ConfirmResult> {
  const found = await importedShow(showId);
  if (!found) return { ok: false, message: "We couldn't find that show." };
  const clean = code.replace(/\D/g, "");
  if (clean.length !== 6) return { ok: false, message: "Enter the 6-digit code from the email." };

  const { data, error } = await found.supabase.rpc("confirm_show_verification", { p_show: showId, p_code_hash: hashCode(showId, clean) });
  if (error) return { ok: false, message: "We couldn't check the code. Please try again." };
  const messages: Record<string, string> = {
    no_code: "Ask for a code first.",
    expired: "That code has expired. Ask for a new one.",
    too_many: "Too many wrong tries. Ask for a new code.",
    wrong: "That code isn't right. Check the email and try again.",
  };
  if (data !== "ok") return { ok: false, message: messages[data as string] ?? "That didn't work. Please try again." };

  await startMediaCopy(showId);
  revalidatePath(`/app/shows/${showId}`, "layout");
  return { ok: true };
}

/** Copies the show's episodes from the old host into Ospod storage, in the background. */
export async function startMediaCopy(showId: string): Promise<void> {
  const found = await importedShow(showId);
  if (!found || !found.show.owner_verified_at) return;
  try {
    await tasks.trigger<typeof copyShowMedia>("copy-show-media", { showId }, { idempotencyKey: `copy-${showId}-${Date.now()}` });
  } catch (e) {
    console.error("startMediaCopy", e);
  }
  revalidatePath(`/app/shows/${showId}/move`);
}

export type RedirectResult = { redirected: boolean; message: string };

/** Checks whether the old host now sends listeners and apps to the Ospod feed. */
export async function checkRedirect(showId: string): Promise<RedirectResult> {
  const found = await importedShow(showId);
  if (!found) return { redirected: false, message: "We couldn't find that show." };
  const { supabase, show } = found;
  if (!show.owner_verified_at) return { redirected: false, message: "Confirm you own the show first." };

  let result: { redirected: boolean; how?: string };
  try {
    result = await feedRedirectsTo(show.imported_from_feed!, feedUrl(show.feed_slug));
  } catch {
    return { redirected: false, message: "We couldn't reach your old feed just now. Try again in a minute." };
  }
  await supabase.rpc("mark_show_migrated", { p_show: showId, p_redirected: result.redirected });
  revalidatePath(`/app/shows/${showId}`, "layout");
  return result.redirected
    ? { redirected: true, message: "Your old feed now points to Ospod. Apps will follow it over the next few days." }
    : {
        redirected: false,
        message: "Your old feed doesn't point to Ospod yet. Some hosts take a few minutes to apply the redirect; check again shortly.",
      };
}
