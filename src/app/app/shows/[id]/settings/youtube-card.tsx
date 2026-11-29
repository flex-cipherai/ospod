import { MonitorPlay } from "lucide-react";
import { Card, Notice, buttonClass } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { youtubeConfigured } from "@/lib/youtube";
import { disconnectYouTube, updateYouTubeSettings } from "./youtube-actions";

const messages: Record<string, { tone: "success" | "error" | "gold"; text: string }> = {
  connected: { tone: "success", text: "YouTube channel connected." },
  cancelled: { tone: "gold", text: "YouTube wasn't connected: the Google sign-in was cancelled." },
  failed: { tone: "error", text: "YouTube couldn't be connected. Please try again." },
  no_channel: { tone: "error", text: "That Google account doesn't have a YouTube channel. Create one on YouTube first." },
  no_refresh: { tone: "error", text: "Google didn't give Ospod ongoing access. Try connecting again." },
  not_admin: { tone: "error", text: "Only workspace owners and admins can connect YouTube." },
  not_configured: { tone: "error", text: "YouTube isn't set up on Ospod yet." },
};

export async function YouTubeCard({
  showId,
  connectionId,
  privacy,
  auto,
  canAdmin,
  message,
}: {
  showId: string;
  connectionId: string | null;
  privacy: "public" | "unlisted" | "private";
  auto: boolean;
  canAdmin: boolean;
  message?: string;
}) {
  const supabase = await createClient();
  const { data: channel } = connectionId
    ? await supabase.from("youtube_connections").select("id, channel_title, channel_thumbnail").eq("id", connectionId).maybeSingle()
    : { data: null };
  const note = message ? messages[message] : undefined;

  return (
    <Card className="p-8">
      <div className="mb-1 flex items-center gap-2">
        <MonitorPlay size={20} className="text-[#FF0000]" aria-hidden="true" />
        <h2 className="text-[20px] font-bold tracking-[-0.015em]">YouTube</h2>
      </div>
      <p className="mb-5 text-[15px] text-slate">
        Publish episodes to your YouTube channel too. Video episodes upload as they are; audio episodes become a video of your
        cover art. Chapters become clickable on YouTube.
      </p>
      {note && <Notice tone={note.tone} className="mb-5">{note.text}</Notice>}

      {channel ? (
        <div className="space-y-5">
          <div className="flex items-center gap-3 rounded-xl border border-line p-3">
            {channel.channel_thumbnail ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={channel.channel_thumbnail} alt="" width={40} height={40} className="size-10 rounded-full" referrerPolicy="no-referrer" />
            ) : (
              <span className="size-10 rounded-full bg-canvas" />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{channel.channel_title}</p>
              <p className="text-sm text-muted">Connected</p>
            </div>
            {canAdmin && (
              <form action={disconnectYouTube.bind(null, showId, channel.id)}>
                <button type="submit" className={buttonClass({ variant: "ghost", size: "sm", className: "text-danger" })}>
                  Disconnect
                </button>
              </form>
            )}
          </div>
          <form action={updateYouTubeSettings.bind(null, showId)} className="space-y-4">
            <div>
              <label htmlFor="yt-privacy" className="mb-2 block text-[15px] font-semibold">
                New videos are
              </label>
              <select id="yt-privacy" name="privacy" defaultValue={privacy} className="h-11 rounded-xl border-[1.5px] border-line-strong bg-white px-3">
                <option value="public">Public</option>
                <option value="unlisted">Unlisted (only people with the link)</option>
                <option value="private">Private (only you)</option>
              </select>
            </div>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" name="auto" value="on" defaultChecked={auto} className="mt-1 size-4 accent-ink" />
              <span>
                <span className="block font-semibold">Upload automatically when I publish</span>
                <span className="block text-sm text-muted">Scheduled episodes go live on YouTube at the same time.</span>
              </span>
            </label>
            <button type="submit" className={buttonClass({ variant: "secondary", size: "sm" })}>
              Save YouTube settings
            </button>
          </form>
        </div>
      ) : !youtubeConfigured() ? (
        <Notice tone="gold">YouTube isn't switched on for Ospod yet.</Notice>
      ) : canAdmin ? (
        // A plain link: the browser goes to Google's sign-in and comes back here.
        <a href={`/api/youtube/connect?show=${showId}`} className={buttonClass()}>
          Connect YouTube channel
        </a>
      ) : (
        <p className="text-sm text-muted">Ask a workspace owner or admin to connect your YouTube channel.</p>
      )}
    </Card>
  );
}
