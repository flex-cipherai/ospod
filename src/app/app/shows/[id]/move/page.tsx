import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { Skeleton } from "@/components/ui";
import { requireWorkspace } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { feedUrl } from "@/lib/feeds/urls";
import { hostGuide } from "@/lib/hosts";
import { MoveSteps } from "./move-steps";

export const metadata: Metadata = { title: "Move your show to Ospod" };

type Show = {
  id: string;
  title: string;
  feed_slug: string;
  imported_from_feed: string | null;
  owner_verified_at: string | null;
  migrated_at: string | null;
  media_copy_status: "copying" | "done" | "failed" | null;
  media_copy_error: string | null;
};

export default function MoveShowPage({ params }: PageProps<"/app/shows/[id]/move">) {
  return (
    <Suspense fallback={<Skeleton className="h-[700px] max-w-3xl rounded-[20px]" />}>
      <Move params={params} />
    </Suspense>
  );
}

async function Move({ params }: { params: PageProps<"/app/shows/[id]/move">["params"] }) {
  const [{ id }, workspace] = await Promise.all([params, requireWorkspace("editor")]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: show } = await supabase
    .from("shows")
    .select("id, title, feed_slug, imported_from_feed, owner_verified_at, migrated_at, media_copy_status, media_copy_error")
    .eq("id", id)
    .eq("workspace_id", workspace.id)
    .maybeSingle<Show>();
  if (!show) notFound();
  if (!show.imported_from_feed) redirect(`/app/shows/${show.id}`);

  const [{ count: total }, { count: toCopy }] = await Promise.all([
    supabase.from("episodes").select("id", { count: "exact", head: true }).eq("show_id", id).not("source_media_url", "is", null),
    supabase.from("episodes").select("id", { count: "exact", head: true }).eq("show_id", id).not("source_media_url", "is", null).is("audio_key", null),
  ]);
  const guide = hostGuide(show.imported_from_feed);

  return (
    <>
      <Link href={`/app/shows/${show.id}`} className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-slate hover:text-ink">
        <ArrowLeft size={16} aria-hidden="true" /> {show.title}
      </Link>
      <PageHeader
        title="Move your show to Ospod"
        description={`Three steps, about ten minutes. Your listeners, reviews and rankings move with you, and nothing goes offline.`}
      />
      <MoveSteps
        showId={show.id}
        verified={!!show.owner_verified_at}
        copyStatus={show.media_copy_status}
        copyError={show.media_copy_error}
        toCopy={toCopy ?? 0}
        totalEpisodes={total ?? 0}
        migrated={!!show.migrated_at}
        newFeed={feedUrl(show.feed_slug)}
        hostName={guide.name}
        hostSteps={guide.steps}
        oldFeed={show.imported_from_feed}
      />
    </>
  );
}
