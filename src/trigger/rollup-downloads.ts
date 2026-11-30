/**
 * Every hour, recounts recent downloads (IAB-style: one per listener and episode per 24 hours,
 * bots excluded) into the daily table the dashboards read. The counting itself is in SQL:
 * public.refresh_download_counts.
 */
import { logger, schedules } from "@trigger.dev/sdk";
import { createServiceClient } from "@/lib/supabase/service";

export const rollupDownloads = schedules.task({
  id: "rollup-downloads",
  cron: "5 * * * *",
  maxDuration: 300,
  run: async () => {
    const db = createServiceClient();
    // The last three days, so late-arriving rows and the 24-hour window are always covered.
    const since = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const { data, error } = await db.rpc("refresh_download_counts", { p_since: since });
    if (error) {
      logger.error("Download rollup failed", { error: error.message });
      throw new Error(error.message);
    }
    return { since, rows: data };
  },
});
