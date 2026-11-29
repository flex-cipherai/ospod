import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** YouTube via Google sign-in. Tokens never reach the browser. */

export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

export class YouTubeError extends Error {}

export function youtubeConfigured(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

const secret = () => process.env.GOOGLE_CLIENT_SECRET ?? "";

/** Signed, expiring state so the callback can trust which show and person started the sign-in. */
export function signState(data: { workspaceId: string; showId: string; userId: string }): string {
  const payload = Buffer.from(JSON.stringify({ ...data, n: randomBytes(8).toString("hex"), exp: Date.now() + 15 * 60_000 })).toString("base64url");
  const sig = createHmac("sha256", secret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyState(state: string): { workspaceId: string; showId: string; userId: string } | null {
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", secret()).update(payload).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { workspaceId: string; showId: string; userId: string; exp: number };
  return data.exp > Date.now() ? data : null;
}

export function authUrl(redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    access_type: "offline",
    // Always ask, so Google returns a refresh token even if the person connected before.
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(body: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, ...body }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json()) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string };
  if (!res.ok || !json.access_token) {
    if (json.error === "invalid_grant") throw new YouTubeError("YouTube access was removed or expired. Reconnect your channel in Show settings.");
    throw new YouTubeError(`Google sign-in failed (${json.error ?? res.status}).`);
  }
  return json as { access_token: string; refresh_token?: string };
}

export const exchangeCode = (code: string, redirectUri: string) =>
  tokenRequest({ code, redirect_uri: redirectUri, grant_type: "authorization_code" });

export const accessTokenFrom = async (refreshToken: string) =>
  (await tokenRequest({ refresh_token: refreshToken, grant_type: "refresh_token" })).access_token;

export async function myChannel(accessToken: string): Promise<{ id: string; title: string; thumbnail: string | null }> {
  const res = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json()) as { items?: { id: string; snippet: { title: string; thumbnails?: { default?: { url: string } } } }[] };
  const ch = json.items?.[0];
  if (!ch) throw new YouTubeError("That Google account doesn't have a YouTube channel yet. Create one on YouTube, then connect again.");
  return { id: ch.id, title: ch.snippet.title, thumbnail: ch.snippet.thumbnails?.default?.url ?? null };
}

/**
 * Starts a resumable upload and returns its upload address. The background job sends the
 * file there, so the job never needs Google credentials.
 */
export async function createUploadSession(
  accessToken: string,
  video: { title: string; description: string; tags: string[]; privacy: "public" | "unlisted" | "private"; publishAt: string | null },
): Promise<string> {
  const status: Record<string, unknown> = { selfDeclaredMadeForKids: false, privacyStatus: video.privacy };
  // YouTube publishes scheduled videos itself, as Public: they must be private until then. Only used for
  // Public shows, since YouTube would otherwise make an Unlisted or Private video public at release time.
  if (video.privacy === "public" && video.publishAt && new Date(video.publishAt).getTime() > Date.now() + 60_000) {
    status.privacyStatus = "private";
    status.publishAt = new Date(video.publishAt).toISOString();
  }
  const res = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": "video/*",
    },
    body: JSON.stringify({
      snippet: { title: video.title, description: video.description, tags: video.tags, categoryId: "22" },
      status,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const location = res.headers.get("location");
  if (!res.ok || !location) {
    const text = (await res.text()).slice(0, 300);
    if (text.includes("quotaExceeded")) throw new YouTubeError("YouTube's daily upload limit for Ospod has been reached. It resets at midnight Pacific time.");
    if (text.includes("youtubeSignupRequired")) throw new YouTubeError("This Google account needs a YouTube channel first.");
    throw new YouTubeError(`YouTube didn't accept the upload (${res.status}).`);
  }
  return location;
}

export type VideoState = {
  privacy: "public" | "unlisted" | "private";
  /** "uploaded" while YouTube processes it, "processed" when it's watchable. */
  upload: string;
  scheduledFor: string | null;
};

/** What YouTube currently says about a video: who can watch it, and whether it's finished processing. */
export async function videoState(accessToken: string, videoId: string): Promise<VideoState | null> {
  const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(videoId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const item = ((await res.json()) as { items?: { status: { privacyStatus: VideoState["privacy"]; uploadStatus: string; publishAt?: string } }[] }).items?.[0];
  if (!item) return null;
  return { privacy: item.status.privacyStatus, upload: item.status.uploadStatus, scheduledFor: item.status.publishAt ?? null };
}

/** YouTube titles: up to 100 characters, no angle brackets. */
export const youtubeTitle = (t: string) => t.replace(/[<>]/g, "").slice(0, 100);
