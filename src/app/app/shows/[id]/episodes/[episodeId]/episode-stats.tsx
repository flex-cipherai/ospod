import Link from "next/link";
import { BarChart3 } from "lucide-react";
import { DailyChart } from "@/components/daily-chart";
import { createClient } from "@/lib/supabase/server";
import { countryName, hoursMinutes, type EpisodeAnalytics } from "@/lib/analytics";

const num = (n: number) => new Intl.NumberFormat("en-US").format(n);

/** Downloads (and YouTube views, on plans that have them) for one published episode. */
export async function EpisodeStats({
  episodeId,
  showId,
  publishedAt,
  showYouTube,
}: {
  episodeId: string;
  showId: string;
  publishedAt: string;
  showYouTube: boolean;
}) {
  const supabase = await createClient();
  const { data } = await supabase.rpc("episode_analytics", { p_episode: episodeId });
  if (!data) return null;
  const s = data as EpisodeAnalytics;

  // Daily bars from release (up to 60 days), filling quiet days with zero.
  const start = new Date(publishedAt.slice(0, 10) + "T00:00:00Z").getTime();
  const daysLive = Math.max(1, Math.min(60, Math.floor((new Date().getTime() - start) / 86_400_000) + 1));
  const byDay = new Map(s.daily.map((d) => [d.day, d.downloads]));
  const chart = Array.from({ length: daysLive }, (_, i) => {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    return { day, value: byDay.get(day) ?? 0 };
  });

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-[17px] font-bold">
          <BarChart3 size={18} aria-hidden="true" /> Listens
        </h3>
        <Link href={`/app/analytics?show=${showId}`} className="text-sm font-semibold text-slate hover:text-ink">
          All analytics
        </Link>
      </div>
      <dl className="mb-4 grid grid-cols-3 gap-3">
        <Figure label="All time" value={num(s.total)} />
        <Figure label="First 7 days" value={num(s.first_7_days)} />
        <Figure label="Last 30 days" value={num(s.last_30_days)} />
      </dl>
      {s.total > 0 ? (
        <>
          <DailyChart data={chart} unit="download" height="h-28" />
          <p className="mt-4 text-sm text-slate">
            Mostly on <strong className="text-ink">{s.apps[0]?.name}</strong>
            {s.countries[0] && (
              <>
                , most listeners in <strong className="text-ink">{countryName(s.countries[0].code)}</strong>
              </>
            )}
            .
          </p>
        </>
      ) : (
        <p className="text-sm text-muted">No downloads counted yet. They appear within an hour of someone listening.</p>
      )}
      {showYouTube && s.youtube && (
        <p className="mt-3 border-t border-line pt-3 text-sm text-slate">
          YouTube: <strong className="text-ink">{num(s.youtube.views)}</strong> views, {hoursMinutes(s.youtube.watch_minutes)} watched
        </p>
      )}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-canvas p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-[20px] font-bold tabular-nums">{value}</dd>
    </div>
  );
}
