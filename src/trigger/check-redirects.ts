/**
 * Every 30 minutes, checks shows that are being brought to Ospod: once the old host's feed
 * redirects here, the show is marked as moved, without the podcaster having to check.
 */
import { logger, schedules } from "@trigger.dev/sdk";
import { createServiceClient } from "@/lib/supabase/service";
import { feedRedirectsTo } from "@/lib/feeds/safe-fetch";

const FEEDS = process.env.FEEDS_BASE_URL || "https://feeds.ospod.io";

export const checkRedirects = schedules.task({
  id: "check-redirects",
  cron: "*/30 * * * *",
  maxDuration: 600,
  run: async () => {
    const db = createServiceClient();
    const { data: shows } = await db
      .from("shows")
      .select("id, feed_slug, imported_from_feed")
      .not("imported_from_feed", "is", null)
      .not("owner_verified_at", "is", null)
      .is("migrated_at", null)
      .order("redirect_checked_at", { ascending: true, nullsFirst: true })
      .limit(100);

    let moved = 0;
    for (const show of shows ?? []) {
      try {
        const { redirected } = await feedRedirectsTo(show.imported_from_feed!, `${FEEDS}/${show.feed_slug}`);
        const now = new Date().toISOString();
        await db
          .from("shows")
          .update(redirected ? { redirect_checked_at: now, migrated_at: now, status: "active" } : { redirect_checked_at: now })
          .eq("id", show.id);
        if (redirected) moved++;
      } catch (e) {
        logger.warn("Redirect check failed", { showId: show.id, error: String(e) });
      }
    }
    return { checked: shows?.length ?? 0, moved };
  },
});
