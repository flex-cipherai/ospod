/** Analytics shapes, plan features and formatting shared by the dashboard, episode page and admin console. */
import type { Workspace } from "@/lib/auth";

export type AnalyticsFeature = "downloads" | "youtube" | "imports" | "ask";

/**
 * Mirrors public.workspace_has_feature (the database enforces it too): downloads on every plan,
 * YouTube, Apple/Spotify files and Ask Ospod from Creator up. Trials get everything.
 */
export function hasFeature(ws: Pick<Workspace, "plan" | "plan_status" | "trial_ends_at">, feature: AnalyticsFeature, now = Date.now()): boolean {
  if (ws.plan_status === "canceled") return false;
  if (ws.plan_status === "trialing" && (!ws.trial_ends_at || new Date(ws.trial_ends_at).getTime() > now)) return true;
  if (feature === "downloads") return true;
  return ws.plan !== "starter";
}

export type DayCount = { day: string; downloads: number };
export type NameCount = { name: string; downloads: number };
export type CountryCount = { code: string; downloads: number };

export type EpisodeRow = {
  id: string;
  title: string;
  published_at: string;
  downloads: number;
  all_time: number;
  first_7_days: number;
  first_30_days: number;
  days_live: number;
};

export type YouTubeVideo = {
  episode_id: string;
  title: string;
  video_id: string;
  views: number;
  watch_minutes: number;
  avg_view_seconds: number;
  likes: number;
  comments: number;
};

export type PlatformInfo = {
  imported_at: string;
  rows: number;
  totals: Record<string, number> | null;
  episodes: { title: string; episode_id: string | null; metrics: Record<string, number | string> }[];
};

export type ShowAnalytics = {
  from: string;
  to: string;
  total: number;
  previous_total: number;
  all_time: number;
  daily: DayCount[];
  episodes: EpisodeRow[];
  apps: NameCount[];
  countries: CountryCount[];
  youtube: {
    fetched_at: string | null;
    views: number;
    watch_minutes: number;
    daily: { day: string; views: number }[];
    videos: YouTubeVideo[];
  };
  platforms: Partial<Record<"apple" | "spotify", PlatformInfo>>;
  rolled_at: string | null;
};

export type EpisodeAnalytics = {
  total: number;
  first_7_days: number;
  first_30_days: number;
  last_30_days: number;
  daily: DayCount[];
  apps: NameCount[];
  countries: CountryCount[];
  youtube: { video_id: string; views: number; watch_minutes: number; avg_view_seconds: number; likes: number; comments: number; fetched_at: string } | null;
};

export const RANGES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "12 months" },
] as const;

/** Metrics from Apple and Spotify files, in the order and words we show them. Keys starting avg_ are averages: never add them up. */
export const PLATFORM_METRICS: { key: string; label: string }[] = [
  { key: "plays", label: "Plays" },
  { key: "starts", label: "Starts" },
  { key: "listeners", label: "Listeners" },
  { key: "engaged", label: "Engaged listeners" },
  { key: "followers", label: "Followers" },
  { key: "hours", label: "Hours listened" },
];

const countryNames = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();

export function countryName(code: string): string {
  if (!code || code === "??") return "Unknown";
  try {
    return countryNames?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Percent change, or null when there's nothing to compare with. */
export function change(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export const compact = (n: number) =>
  new Intl.NumberFormat("en-US", { notation: n >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n);

export function hoursMinutes(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = Math.floor(minutes / 60);
  return `${new Intl.NumberFormat("en-US").format(h)} h ${Math.round(minutes % 60)} min`;
}
