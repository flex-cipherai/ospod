import { NextResponse, type NextRequest } from "next/server";
import { getProfile, getWorkspace, roleAtLeast } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { authUrl, signState, youtubeConfigured } from "@/lib/youtube";
import { siteUrl } from "@/lib/env";

/** Starts connecting a YouTube channel to a show: sends the person to Google's sign-in. */
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const showId = request.nextUrl.searchParams.get("show") ?? "";
  const back = (q: string) => NextResponse.redirect(new URL(`/app/shows/${showId}/settings?youtube=${q}#youtube`, origin));

  const [profile, workspace] = await Promise.all([getProfile(), getWorkspace()]);
  if (!profile || !workspace) return NextResponse.redirect(new URL("/login", origin));
  if (!/^[0-9a-f-]{36}$/i.test(showId)) return NextResponse.redirect(new URL("/app/shows", origin));
  if (!roleAtLeast(workspace.role, "admin")) return back("not_admin");
  if (!youtubeConfigured()) return back("not_configured");

  const supabase = await createClient();
  const { data: show } = await supabase.from("shows").select("id").eq("id", showId).eq("workspace_id", workspace.id).maybeSingle();
  if (!show) return NextResponse.redirect(new URL("/app/shows", origin));

  const state = signState({ workspaceId: workspace.id, showId, userId: profile.id });
  return NextResponse.redirect(authUrl(`${siteUrl()}/api/youtube/callback`, state));
}
