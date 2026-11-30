import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/app-shell";
import { Badge, Card, Notice, Skeleton } from "@/components/ui";
import { r2Config } from "@/lib/media/r2";
import { requireSuperAdmin } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PLANS, formatNumber, formatUsd, monthlyRevenue, type PlanId } from "@/lib/plans";
import { SignupsChart } from "./signups-chart";
import { DailyChart } from "@/components/daily-chart";
import { estimateCosts } from "@/lib/costs";

const formatUsdCents = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

export const metadata: Metadata = { title: "Overview" };

type Overview = {
  users_total: number;
  users_new_7d: number;
  users_new_30d: number;
  users_active_7d: number;
  workspaces_total: number;
  shows_total: number;
  episodes_total: number;
  episodes_published_30d: number;
  subscriptions: { plan: PlanId; status: "trialing" | "active" | "past_due" | "canceled"; interval: "month" | "year"; founding: boolean; count: number }[];
  signups_by_day: { day: string; count: number }[];
};

export default function AdminOverviewPage() {
  return (
    <>
      <PageHeader title="Platform overview" description="How Ospod is doing, across every workspace." />
      <Suspense fallback={<OverviewSkeleton />}>
        <OverviewContent />
      </Suspense>
    </>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="p-6">
      <p className="text-sm font-medium text-muted">{label}</p>
      <p className="mt-2 text-[32px] leading-none font-bold tracking-[-0.02em] tabular-nums">{value}</p>
      {sub && <p className="mt-2 text-sm text-slate">{sub}</p>}
    </Card>
  );
}

async function OverviewContent() {
  await requireSuperAdmin();
  const supabase = await createClient();
  const [{ data, error }, { data: usageRows }, { data: processingRows }] = await Promise.all([
    supabase.rpc("admin_overview"),
    supabase.rpc("admin_usage", { days: 30 }),
    supabase.rpc("admin_processing_summary"),
  ]);
  const usage: Record<string, number> = {};
  let episodesProcessed = 0;
  for (const r of (usageRows ?? []) as { kind: string; quantity: number | string; episodes: number }[]) {
    usage[r.kind] = Number(r.quantity);
    if (r.kind === "processing_seconds") episodesProcessed = Number(r.episodes);
  }
  const stages: Record<string, number> = {};
  for (const r of (processingRows ?? []) as { stage: string; episodes: number }[]) stages[r.stage] = Number(r.episodes);
  const inFlight = ["uploading", "queued", "preparing", "transcribing", "writing"].reduce((n, s) => n + (stages[s] ?? 0), 0);
  const costs = estimateCosts(usage);
  if (error || !data) {
    return <Notice tone="error">We couldn't load the platform numbers. {error?.message}</Notice>;
  }
  const o = data as Overview;

  const paying = o.subscriptions.filter((s) => s.status === "active" || s.status === "past_due");
  const payingCount = paying.reduce((n, s) => n + s.count, 0);
  const trialCount = o.subscriptions.filter((s) => s.status === "trialing").reduce((n, s) => n + s.count, 0);
  const mrr = paying.reduce((sum, s) => sum + s.count * monthlyRevenue(s.plan, s.interval, s.founding), 0);

  const byPlan = PLANS.map((plan) => {
    const rows = o.subscriptions.filter((s) => s.plan === plan.id);
    const count = (status: Overview["subscriptions"][number]["status"]) =>
      rows.filter((r) => r.status === status).reduce((n, r) => n + r.count, 0);
    const planMrr = rows
      .filter((r) => r.status === "active" || r.status === "past_due")
      .reduce((sum, r) => sum + r.count * monthlyRevenue(r.plan, r.interval, r.founding), 0);
    return { plan, trialing: count("trialing"), active: count("active"), pastDue: count("past_due"), canceled: count("canceled"), mrr: planMrr };
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat label="Monthly recurring revenue" value={formatUsd(mrr)} sub={`${formatNumber(payingCount)} paying workspaces`} />
        <Stat label="Users" value={formatNumber(o.users_total)} sub={`+${formatNumber(o.users_new_7d)} this week`} />
        <Stat label="Active in the last 7 days" value={formatNumber(o.users_active_7d)} sub="Signed in at least once" />
        <Stat label="On a free trial" value={formatNumber(trialCount)} sub={`of ${formatNumber(o.workspaces_total)} workspaces`} />
        <Stat label="Shows" value={formatNumber(o.shows_total)} />
        <Stat label="Episodes" value={formatNumber(o.episodes_total)} sub={`${formatNumber(o.episodes_published_30d)} published in 30 days`} />
        <Stat label="New users, 30 days" value={formatNumber(o.users_new_30d)} />
      </div>

      <Card className="p-8 pl-12">
        <h2 className="mb-1 text-[20px] font-bold tracking-[-0.015em]">Sign-ups per day</h2>
        <p className="mb-6 text-sm text-muted">Last 30 days · {formatNumber(o.users_new_30d)} total</p>
        <SignupsChart data={o.signups_by_day} />
      </Card>

      <Card className="overflow-hidden">
        <div className="px-8 pt-7 pb-4">
          <h2 className="text-[20px] font-bold tracking-[-0.015em]">Workspaces by plan</h2>
          <p className="mt-1 text-sm text-muted">Revenue counts active and payment-due workspaces, after yearly and founding-member discounts.</p>
        </div>
        <table className="w-full text-left text-[15px]">
          <thead className="border-y border-line bg-canvas/60 text-sm text-muted">
            <tr>
              <th scope="col" className="px-8 py-3 font-semibold">Plan</th>
              <th scope="col" className="px-4 py-3 text-right font-semibold">Trial</th>
              <th scope="col" className="px-4 py-3 text-right font-semibold">Active</th>
              <th scope="col" className="px-4 py-3 text-right font-semibold">Payment due</th>
              <th scope="col" className="px-4 py-3 text-right font-semibold">Cancelled</th>
              <th scope="col" className="px-8 py-3 text-right font-semibold">MRR</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {byPlan.map((r) => (
              <tr key={r.plan.id} className="border-b border-line last:border-0">
                <th scope="row" className="px-8 py-3.5 font-semibold">{r.plan.name}</th>
                <td className="px-4 py-3.5 text-right">{r.trialing}</td>
                <td className="px-4 py-3.5 text-right">{r.active}</td>
                <td className="px-4 py-3.5 text-right">{r.pastDue}</td>
                <td className="px-4 py-3.5 text-right">{r.canceled}</td>
                <td className="px-8 py-3.5 text-right font-semibold">{formatUsd(r.mrr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <SetupChecks />

      <div>
        <h2 className="mb-1 text-[20px] font-bold tracking-[-0.015em]">Processing and AI</h2>
        <p className="mb-4 text-sm text-muted">Last 30 days. Costs are estimates from the unit prices in src/lib/costs.ts.</p>
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <Stat label="Episodes processed" value={formatNumber(episodesProcessed)} sub={`${formatNumber(inFlight)} in progress now`} />
          <Stat
            label="Hours transcribed"
            value={((usage.transcription_seconds ?? 0) / 3600).toFixed(1)}
            sub={`≈ ${formatUsdCents(costs.transcription)} transcription`}
          />
          <Stat
            label="AI tokens"
            value={formatNumber((usage.ai_input_tokens ?? 0) + (usage.ai_output_tokens ?? 0))}
            sub={`≈ ${formatUsdCents(costs.ai)} AI`}
          />
          <Stat
            label="Failed (7 days)"
            value={formatNumber(stages.failed ?? 0)}
            sub={`${formatNumber(stages.ready ?? 0)} finished in 7 days`}
          />
        </div>
      </div>

      <Suspense fallback={<Skeleton className="h-32 rounded-[20px]" />}>
        <PlatformClips renderCost={costs.render} />
      </Suspense>

      <Suspense fallback={<Skeleton className="h-80 rounded-[20px]" />}>
        <PlatformDownloads />
      </Suspense>
    </div>
  );
}

type AdminClips = { clips: number; trailers: number; failed: number; in_progress: number; render_seconds: number; clip_seconds: number; workspaces: number };

/** Clips and trailers rendered across the platform. */
async function PlatformClips({ renderCost }: { renderCost: number }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_clips", { days: 30 });
  if (error || !data) return <Notice tone="error">We couldn&apos;t load clips. {error?.message}</Notice>;
  const c = data as AdminClips;
  return (
    <div>
      <h2 className="mb-1 text-[20px] font-bold tracking-[-0.015em]">Clips and trailers</h2>
      <p className="mb-4 text-sm text-muted">Last 30 days. Rendering cost is an estimate from Trigger.dev machine time.</p>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat label="Clips made" value={formatNumber(c.clips)} sub={`by ${formatNumber(c.workspaces)} workspaces`} />
        <Stat label="Trailers made" value={formatNumber(c.trailers)} sub={`${formatNumber(c.in_progress)} rendering now`} />
        <Stat
          label="Render minutes"
          value={(Number(c.render_seconds) / 60).toFixed(1)}
          sub={`≈ ${formatUsdCents(renderCost)} · ${(Number(c.clip_seconds) / 60).toFixed(1)} min of video`}
        />
        <Stat label="Failed" value={formatNumber(c.failed)} />
      </div>
    </div>
  );
}

type AdminDownloads = {
  total: number;
  all_time: number;
  raw_requests: number;
  daily: { day: string; downloads: number }[];
  top_shows: { id: string; title: string; workspace: string; downloads: number }[];
  apps: { name: string; downloads: number }[];
  rolled_at: string | null;
};

/** Downloads across every show, counted the same way as podcasters' dashboards. */
async function PlatformDownloads() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_downloads", { days: 30 });
  if (error || !data) return <Notice tone="error">We couldn&apos;t load downloads. {error?.message}</Notice>;
  const d = data as AdminDownloads;
  return (
    <div>
      <h2 className="mb-1 text-[20px] font-bold tracking-[-0.015em]">Downloads</h2>
      <p className="mb-4 text-sm text-muted">
        Last 30 days, across every show. IAB-style: one per listener per episode per day, bots removed.
        {d.rolled_at && ` Counted ${new Date(d.rolled_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" })} (Nairobi time).`}
      </p>
      <div className="mb-4 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat label="Downloads, 30 days" value={formatNumber(d.total)} />
        <Stat label="Downloads, all time" value={formatNumber(d.all_time)} />
        <Stat label="Raw audio requests, 30 days" value={formatNumber(d.raw_requests)} sub="Before removing repeats and bots" />
        <Stat label="Top app" value={d.apps[0]?.name ?? "—"} sub={d.apps[0] ? `${formatNumber(d.apps[0].downloads)} downloads` : undefined} />
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="p-6">
          <h3 className="mb-4 text-[17px] font-bold">Downloads per day</h3>
          <DailyChart data={d.daily.map((x) => ({ day: x.day, value: x.downloads }))} unit="download" />
        </Card>
        <Card className="p-6">
          <h3 className="mb-4 text-[17px] font-bold">Top shows</h3>
          {d.top_shows.length === 0 ? (
            <p className="text-[15px] text-muted">No downloads in the last 30 days.</p>
          ) : (
            <ol className="space-y-2 text-[15px]">
              {d.top_shows.map((s) => (
                <li key={s.id} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{s.title}</span>
                    <span className="block truncate text-sm text-muted">{s.workspace}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">{formatNumber(s.downloads)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </div>
  );
}

/** Settings the live site needs, checked on the server. Shows only whether each is right, never the values. */
function SetupChecks() {
  const triggerKey = process.env.TRIGGER_SECRET_KEY ?? "";
  const checks: { label: string; ok: boolean; detail: string }[] = [
    {
      label: "Media storage (Cloudflare R2)",
      ok: r2Config() !== null,
      detail: r2Config() ? "Connected" : "R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY or R2_BUCKET is missing in Netlify",
    },
    {
      label: "Processing jobs (Trigger.dev)",
      ok: triggerKey.startsWith("tr_prod_"),
      detail: !triggerKey
        ? "TRIGGER_SECRET_KEY is missing in Netlify"
        : triggerKey.startsWith("tr_dev_")
          ? "TRIGGER_SECRET_KEY is the Development key, so jobs wait forever. Use the Production key (tr_prod_…) and redeploy."
          : triggerKey.startsWith("tr_prod_")
            ? "Connected to Production"
            : "TRIGGER_SECRET_KEY doesn't look like a Trigger.dev secret key",
    },
  ];
  const allOk = checks.every((c) => c.ok);
  return (
    <Card className={allOk ? "p-6" : "border-l-[6px] border-l-danger p-6"}>
      <h2 className="mb-3 text-[17px] font-bold">Setup</h2>
      <ul className="space-y-2">
        {checks.map((c) => (
          <li key={c.label} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[15px]">
            <Badge tone={c.ok ? "success" : "danger"}>{c.ok ? "OK" : "Needs fixing"}</Badge>
            <span className="font-semibold">{c.label}</span>
            <span className="text-slate">{c.detail}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading platform numbers">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton key={i} className="h-[120px] rounded-[20px]" />
        ))}
      </div>
      <Skeleton className="h-[320px] rounded-[20px]" />
    </div>
  );
}
