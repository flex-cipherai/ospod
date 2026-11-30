import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { clsx } from "clsx";
import { ArrowDownRight, ArrowUpRight, Lock, Mic2, PlaySquare } from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { Artwork } from "@/components/artwork";
import { DailyChart, RankedBars } from "@/components/daily-chart";
import { Card, Notice, Skeleton, buttonClass } from "@/components/ui";
import { requireWorkspace, roleAtLeast } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/podcast-meta";
import {
  PLATFORM_METRICS,
  RANGES,
  change,
  compact,
  countryName,
  hasFeature,
  hoursMinutes,
  type PlatformInfo,
  type ShowAnalytics,
} from "@/lib/analytics";
import { AskOspod } from "./ask-ospod";
import { PlatformUpload } from "./platform-upload";
import { YouTubeRefresh } from "./youtube-refresh";

export const metadata: Metadata = { title: "Analytics" };

const num = (n: number) => new Intl.NumberFormat("en-US").format(Math.round(n));

export default function AnalyticsPage({ searchParams }: PageProps<"/app/analytics">) {
  return (
    <>
      <PageHeader title="Analytics" description="How many people listen and watch, and where." />
      <Suspense fallback={<AnalyticsSkeleton />}>
        <AnalyticsContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

type ShowRow = { id: string; title: string; artwork_url: string | null; youtube_connection_id: string | null };

async function AnalyticsContent({ searchParams }: { searchParams: PageProps<"/app/analytics">["searchParams"] }) {
  const [query, workspace] = await Promise.all([searchParams, requireWorkspace()]);
  const supabase = await createClient();
  const { data: shows } = await supabase
    .from("shows")
    .select("id, title, artwork_url, youtube_connection_id")
    .eq("workspace_id", workspace.id)
    .neq("status", "archived")
    .order("created_at", { ascending: true })
    .returns<ShowRow[]>();

  if (!shows || shows.length === 0) {
    return (
      <Card className="max-w-2xl p-8">
        <h2 className="text-[22px] font-bold">No shows yet</h2>
        <p className="mt-2 text-[15px] text-slate">Add a show and publish an episode. Its numbers will show up here.</p>
        <Link href="/app/shows/new" className={buttonClass({ className: "mt-5" })}>
          <Mic2 size={18} aria-hidden="true" /> Add a show
        </Link>
      </Card>
    );
  }

  const show = shows.find((s) => s.id === query.show) ?? shows[0];
  const days = RANGES.find((r) => String(r.days) === query.days)?.days ?? 30;
  const today = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const from = iso(new Date(today.getTime() - (days - 1) * 86_400_000));

  const { data, error } = await supabase.rpc("show_analytics", { p_show: show.id, p_from: from, p_to: iso(today) });
  if (error || !data) return <Notice tone="error">We couldn&apos;t load the numbers just now. Refresh the page to try again.</Notice>;
  const a = data as ShowAnalytics;

  const canEdit = roleAtLeast(workspace.role, "editor");
  const can = {
    youtube: hasFeature(workspace, "youtube"),
    imports: hasFeature(workspace, "imports"),
    ask: hasFeature(workspace, "ask"),
  };
  const rangeLabel = RANGES.find((r) => r.days === days)!.label;
  const href = (p: { show?: string; days?: number }) => `/app/analytics?show=${p.show ?? show.id}&days=${p.days ?? days}`;
  const delta = change(a.total, a.previous_total);
  const youtubeStale = !a.youtube.fetched_at || today.getTime() - new Date(a.youtube.fetched_at).getTime() > 6 * 3_600_000;

  // Over 90 days, bars per week read better than 365 thin bars.
  const chart =
    days > 90
      ? a.daily.reduce<{ day: string; value: number }[]>((weeks, d, i) => {
          if (i % 7 === 0) weeks.push({ day: d.day, value: 0 });
          weeks[weeks.length - 1].value += d.downloads;
          return weeks;
        }, [])
      : a.daily.map((d) => ({ day: d.day, value: d.downloads }));

  // Launch comparison: the newest episode's first week against the show's usual first week.
  const settled = a.episodes.filter((e) => e.days_live >= 7);
  const newest = a.episodes[0];
  const others = settled.filter((e) => e.id !== newest?.id);
  const usualWeek = others.length ? others.reduce((s, e) => s + e.first_7_days, 0) / others.length : null;

  return (
    <div className="space-y-6">
      {/* Show and date range */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {shows.length > 1 ? (
          <nav aria-label="Show" className="flex flex-wrap gap-2">
            {shows.map((s) => (
              <Pill key={s.id} href={href({ show: s.id })} active={s.id === show.id}>
                {s.title}
              </Pill>
            ))}
          </nav>
        ) : (
          <div className="flex items-center gap-3">
            <Artwork src={show.artwork_url} alt="" size={40} />
            <p className="text-[17px] font-semibold">{show.title}</p>
          </div>
        )}
        <nav aria-label="Date range" className="flex gap-1 rounded-xl bg-canvas p-1">
          {RANGES.map((r) => (
            <Link
              key={r.days}
              href={href({ days: r.days })}
              aria-current={r.days === days ? "page" : undefined}
              className={clsx(
                "rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors active:scale-[0.98]",
                r.days === days ? "bg-white text-ink shadow-sm" : "text-slate hover:text-ink",
              )}
            >
              {r.label}
            </Link>
          ))}
        </nav>
      </div>

      {a.all_time === 0 && (
        <Notice tone="info">
          <strong>No downloads counted yet.</strong> Once someone plays an episode in a podcast app (Apple Podcasts, Spotify, Overcast…), it shows up
          here within an hour. Ospod&apos;s own checks and bots are never counted.
        </Notice>
      )}

      {/* Headline numbers */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={`Downloads, last ${rangeLabel}`} value={num(a.total)}>
          {delta !== null ? (
            <span className={clsx("inline-flex items-center gap-1 font-semibold", delta >= 0 ? "text-success" : "text-danger")}>
              {delta >= 0 ? <ArrowUpRight size={14} aria-hidden="true" /> : <ArrowDownRight size={14} aria-hidden="true" />}
              {Math.abs(delta)}% vs the {rangeLabel} before
            </span>
          ) : (
            <span>Nothing to compare with yet</span>
          )}
        </Stat>
        <Stat label="Downloads, all time" value={num(a.all_time)}>
          {a.episodes.length} published episode{a.episodes.length === 1 ? "" : "s"}
        </Stat>
        <Stat label="Top app" value={a.apps[0]?.name ?? "—"}>
          {a.apps[0] ? `${Math.round((a.apps[0].downloads / Math.max(1, a.total)) * 100)}% of downloads` : "No downloads in this period"}
        </Stat>
        <Stat label={`YouTube views, last ${rangeLabel}`} value={can.youtube && show.youtube_connection_id && a.youtube.fetched_at ? num(a.youtube.views) : "—"}>
          {!can.youtube ? "On Creator and up" : !show.youtube_connection_id ? "YouTube not connected" : `${hoursMinutes(a.youtube.watch_minutes)} watched`}
        </Stat>
      </div>

      <Card className="p-6">
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[19px] font-bold tracking-[-0.01em]">Downloads {days > 90 ? "per week" : "per day"}</h2>
          <p className="text-sm text-muted">
            One per listener per episode per day, bots removed{a.rolled_at ? `. Updated ${timeAgo(a.rolled_at, today)}` : ""}.
          </p>
        </div>
        <DailyChart data={chart} unit="download" />
      </Card>

      <Card className="p-6">{can.ask ? <AskOspod key={show.id} showId={show.id} showTitle={show.title} /> : <Locked title="Ask Ospod" text="Ask questions about your numbers and get answers in plain words." />}</Card>

      {/* Episodes */}
      <Card className="p-6">
        <h2 className="text-[19px] font-bold tracking-[-0.01em]">Episodes</h2>
        {newest && newest.days_live >= 1 && usualWeek !== null && (
          <p className="mt-2 text-[15px] text-slate">
            <strong className="text-ink">{newest.title}</strong>{" "}
            {newest.days_live >= 7 ? "got" : "has"} {num(newest.first_7_days)} download{newest.first_7_days === 1 ? "" : "s"}{" "}
            {newest.days_live >= 7 ? "in its first week" : `in ${newest.days_live} day${newest.days_live === 1 ? "" : "s"}`}. Your episodes usually get{" "}
            {num(usualWeek)} in their first week.
          </p>
        )}
        {a.episodes.length === 0 ? (
          <p className="mt-3 text-[15px] text-muted">No published episodes yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[15px]">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="py-2 pr-3 font-medium">Episode</th>
                  <th className="px-3 py-2 text-right font-medium">Last {rangeLabel}</th>
                  <th className="px-3 py-2 text-right font-medium">First 7 days</th>
                  <th className="px-3 py-2 text-right font-medium">First 30 days</th>
                  <th className="py-2 pl-3 text-right font-medium">All time</th>
                </tr>
              </thead>
              <tbody>
                {[...a.episodes]
                  .sort((x, y) => y.downloads - x.downloads || +new Date(y.published_at) - +new Date(x.published_at))
                  .slice(0, 50)
                  .map((e) => (
                    <tr key={e.id} className="border-b border-line last:border-0">
                      <td className="py-3 pr-3">
                        <Link href={`/app/shows/${show.id}/episodes/${e.id}`} className="font-semibold hover:underline">
                          {e.title}
                        </Link>
                        <p className="text-sm text-muted">Released {formatDate(e.published_at)}</p>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">{num(e.downloads)}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{e.days_live >= 7 ? num(e.first_7_days) : <Pending n={e.first_7_days} />}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{e.days_live >= 30 ? num(e.first_30_days) : <Pending n={e.first_30_days} />}</td>
                      <td className="py-3 pl-3 text-right font-semibold tabular-nums">{num(e.all_time)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-6">
          <h2 className="mb-4 text-[19px] font-bold tracking-[-0.01em]">Apps</h2>
          <RankedBars rows={a.apps.slice(0, 10).map((r) => ({ label: r.name, value: r.downloads }))} empty="No downloads in this period." />
        </Card>
        <Card className="p-6">
          <h2 className="mb-4 text-[19px] font-bold tracking-[-0.01em]">Countries</h2>
          <RankedBars rows={a.countries.slice(0, 10).map((r) => ({ label: countryName(r.code), value: r.downloads }))} empty="No downloads in this period." />
        </Card>
      </div>

      {/* YouTube */}
      <Card className="p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-[19px] font-bold tracking-[-0.01em]">
            <PlaySquare size={20} className="text-danger" aria-hidden="true" /> YouTube
          </h2>
          {can.youtube && show.youtube_connection_id && canEdit && <YouTubeRefresh showId={show.id} stale={youtubeStale} />}
        </div>
        {!can.youtube ? (
          <Locked title="YouTube analytics" text="See views and watch time for your episodes on YouTube, next to your downloads." inline />
        ) : !show.youtube_connection_id ? (
          <p className="text-[15px] text-slate">
            Connect your YouTube channel to see views and watch time here.{" "}
            <Link href={`/app/shows/${show.id}/settings#youtube`} className="font-semibold text-ink underline">
              Connect YouTube
            </Link>
          </p>
        ) : !a.youtube.fetched_at ? (
          <p className="text-[15px] text-slate">{canEdit ? "Fetching your YouTube numbers…" : "YouTube numbers appear once an editor opens this page."}</p>
        ) : a.youtube.videos.length === 0 ? (
          <p className="text-[15px] text-slate">No episodes uploaded to YouTube from Ospod yet. Upload one from its episode page.</p>
        ) : (
          <>
            <div className="mb-5 grid gap-4 sm:grid-cols-3">
              <MiniStat label={`Views, last ${rangeLabel}`} value={num(a.youtube.views)} />
              <MiniStat label={`Watch time, last ${rangeLabel}`} value={hoursMinutes(a.youtube.watch_minutes)} />
              <MiniStat label="Views, all time" value={num(a.youtube.videos.reduce((s, v) => s + v.views, 0))} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-[15px]">
                <thead>
                  <tr className="border-b border-line text-sm text-muted">
                    <th className="py-2 pr-3 font-medium">Video</th>
                    <th className="px-3 py-2 text-right font-medium">Views</th>
                    <th className="px-3 py-2 text-right font-medium">Watch time</th>
                    <th className="px-3 py-2 text-right font-medium">Average view</th>
                    <th className="py-2 pl-3 text-right font-medium">Likes</th>
                  </tr>
                </thead>
                <tbody>
                  {a.youtube.videos.map((v) => (
                    <tr key={v.video_id} className="border-b border-line last:border-0">
                      <td className="py-3 pr-3">
                        <a href={`https://www.youtube.com/watch?v=${v.video_id}`} target="_blank" rel="noreferrer" className="font-semibold hover:underline">
                          {v.title}
                        </a>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">{num(v.views)}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{hoursMinutes(v.watch_minutes)}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{Math.floor(v.avg_view_seconds / 60)}:{String(v.avg_view_seconds % 60).padStart(2, "0")}</td>
                      <td className="py-3 pl-3 text-right tabular-nums">{num(v.likes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-sm text-muted">
              Views are live. YouTube adds watch time two to three days late. Last fetched {timeAgo(a.youtube.fetched_at, today)}.
            </p>
          </>
        )}
      </Card>

      {/* Apple and Spotify */}
      <Card className="p-6">
        <h2 className="text-[19px] font-bold tracking-[-0.01em]">Apple Podcasts and Spotify</h2>
        <p className="mt-1 mb-5 text-[15px] text-slate">
          Your downloads above already include every app. Apple and Spotify keep a few extra numbers (followers, how long people listened) in
          their own dashboards, and they don&apos;t let other apps fetch them. Download the file from each dashboard and add it here.
        </p>
        {!can.imports ? (
          <Locked title="Apple and Spotify numbers" text="Bring your Apple Podcasts and Spotify numbers into Ospod." inline />
        ) : (
          <div className="grid gap-6 lg:grid-cols-2">
            {(["apple", "spotify"] as const).map((p) => (
              <PlatformCard key={p} platform={p} info={a.platforms[p]} showId={show.id} canEdit={canEdit} />
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function PlatformCard({ platform, info, showId, canEdit }: { platform: "apple" | "spotify"; info?: PlatformInfo; showId: string; canEdit: boolean }) {
  const name = platform === "apple" ? "Apple Podcasts" : "Spotify";
  const totals = PLATFORM_METRICS.filter((m) => info?.totals?.[m.key] !== undefined);
  const hasEpisodeRows = (info?.episodes.length ?? 0) > 0;
  // Episode files hold totals per episode; daily files hold one row per day, where only plays/hours add up meaningfully.
  return (
    <div className="rounded-xl border border-line p-5">
      <h3 className="text-[17px] font-bold">{name}</h3>
      {info ? (
        <>
          <p className="mb-3 text-sm text-muted">From the file added {formatDate(info.imported_at)}</p>
          {totals.length > 0 && (
            <dl className="mb-4 grid grid-cols-2 gap-3">
              {totals.slice(0, 4).map((m) => (
                <div key={m.key}>
                  <dt className="text-sm text-muted">{m.label}</dt>
                  <dd className="text-[22px] font-bold tabular-nums">{compact(info.totals![m.key])}</dd>
                </div>
              ))}
            </dl>
          )}
          {hasEpisodeRows && (
            <ul className="mb-4 space-y-1.5 text-[15px]">
              {[...info.episodes]
                .sort((x, y) => Number(y.metrics.plays ?? y.metrics.listeners ?? 0) - Number(x.metrics.plays ?? x.metrics.listeners ?? 0))
                .slice(0, 5)
                .map((e, i) => (
                  <li key={i} className="flex justify-between gap-3">
                    <span className="truncate">{e.title}</span>
                    <span className="shrink-0 text-slate tabular-nums">
                      {e.metrics.plays !== undefined ? `${num(Number(e.metrics.plays))} plays` : e.metrics.listeners !== undefined ? `${num(Number(e.metrics.listeners))} listeners` : ""}
                    </span>
                  </li>
                ))}
            </ul>
          )}
        </>
      ) : (
        <p className="mb-3 text-sm text-muted">No file added yet.</p>
      )}
      {canEdit ? <PlatformUpload showId={showId} platform={platform} importedAt={info?.imported_at ?? null} /> : <p className="text-sm text-muted">An editor can add the file.</p>}
    </div>
  );
}

function Pending({ n }: { n: number }) {
  return (
    <span className="text-muted" title="Still counting: this episode is newer than this period">
      {num(n)}…
    </span>
  );
}

function Pill({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={clsx(
        "rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors active:scale-[0.98]",
        active ? "border-ink bg-ink text-white" : "border-line-strong bg-white text-slate hover:border-ink hover:text-ink",
      )}
    >
      {children}
    </Link>
  );
}

function Stat({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <Card className="p-5">
      <p className="text-sm font-medium text-muted">{label}</p>
      <p className="mt-2 truncate text-[30px] leading-none font-bold tracking-[-0.02em] tabular-nums">{value}</p>
      {children && <p className="mt-2 text-sm text-slate">{children}</p>}
    </Card>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-canvas p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-1 text-[22px] font-bold tabular-nums">{value}</p>
    </div>
  );
}

function Locked({ title, text, inline = false }: { title: string; text: string; inline?: boolean }) {
  return (
    <div className={clsx("flex flex-wrap items-center gap-4", !inline && "py-2")}>
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-gold-soft text-gold-ink" aria-hidden="true">
        <Lock size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{title} is on the Creator plan and up</p>
        <p className="text-sm text-slate">{text}</p>
      </div>
      <Link href="/pricing" className={buttonClass({ variant: "gold", size: "sm" })}>
        See plans
      </Link>
    </div>
  );
}

function timeAgo(isoTime: string, now: Date): string {
  const mins = Math.max(0, Math.round((now.getTime() - new Date(isoTime).getTime()) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const daysAgo = Math.round(hours / 24);
  return `${daysAgo} day${daysAgo === 1 ? "" : "s"} ago`;
}

function AnalyticsSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-10 w-80" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-32 rounded-[20px]" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-[20px]" />
      <Skeleton className="h-48 rounded-[20px]" />
    </div>
  );
}
