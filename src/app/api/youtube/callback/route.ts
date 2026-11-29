import { NextResponse, type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { exchangeCode, myChannel, verifyState, YouTubeError } from "@/lib/youtube";
import { siteUrl } from "@/lib/env";

/** Google sends people back here after they approve (or cancel) the YouTube connection. */
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const state = verifyState(params.get("state") ?? "");
  if (!state) return NextResponse.redirect(new URL("/app/shows", origin));
  const back = (q: string) => NextResponse.redirect(new URL(`/app/shows/${state.showId}/settings?youtube=${q}#youtube`, origin));

  const profile = await getProfile();
  if (!profile || profile.id !== state.userId) return NextResponse.redirect(new URL("/login", origin));
  if (params.get("error")) return back("cancelled");
  const code = params.get("code");
  if (!code) return back("failed");

  try {
    const tokens = await exchangeCode(code, `${siteUrl()}/api/youtube/callback`);
    if (!tokens.refresh_token) return back("no_refresh");
    const channel = await myChannel(tokens.access_token);

    const supabase = await createClient();
    const { data: connectionId, error } = await supabase.rpc("save_youtube_connection", {
      p_workspace: state.workspaceId,
      p_channel_id: channel.id,
      p_title: channel.title,
      p_thumbnail: channel.thumbnail,
      p_refresh_token: tokens.refresh_token,
    });
    if (error || !connectionId) {
      console.error("youtube callback: save", error);
      return back("failed");
    }
    await supabase
      .from("shows")
      .update({ youtube_connection_id: connectionId })
      .eq("id", state.showId)
      .eq("workspace_id", state.workspaceId);
    return back("connected");
  } catch (e) {
    console.error("youtube callback", e);
    return back(e instanceof YouTubeError && e.message.includes("channel") ? "no_channel" : "failed");
  }
}
