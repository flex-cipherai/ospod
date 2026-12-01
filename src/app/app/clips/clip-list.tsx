"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ClipCard, type ClipView } from "./clip-card";
import { clipStatuses, type ClipStatus } from "./actions";

const working = (c: Pick<ClipView, "status" | "youtube_status">) => c.status === "queued" || c.status === "rendering" || c.youtube_status === "uploading";

/**
 * The clips grid. Clips still being made (or sent to YouTube) are checked every 1.5 seconds,
 * so their steps and progress update live; when one finishes, the page reloads its video.
 */
export function ClipList({ clips, canEdit, highlight }: { clips: ClipView[]; canEdit: boolean; highlight: string | null }) {
  const router = useRouter();
  const [live, setLive] = useState<Record<string, ClipStatus>>({});
  const highlighted = useRef<HTMLLIElement>(null);

  const merged = clips.map((c) => {
    const s = live[c.id];
    // Only take a live update while the server's copy still says it's working.
    return s && working(c) ? { ...c, ...s } : c;
  });
  const busyIds = merged.filter(working).map((c) => c.id);
  const busyKey = busyIds.join(",");

  useEffect(() => {
    highlighted.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [highlight]);

  useEffect(() => {
    if (!busyKey) return;
    let stop = false;
    const ids = busyKey.split(",");
    const check = async () => {
      try {
        const rows = await clipStatuses(ids);
        if (stop) return;
        setLive((prev) => ({ ...prev, ...Object.fromEntries(rows.map((r) => [r.id, r])) }));
        // Something finished: reload the page so its video and buttons appear.
        if (rows.some((r) => !working(r))) router.refresh();
      } catch {
        // A missed check is fine; the next one will catch up.
      }
    };
    void check();
    const t = setInterval(check, 1500);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [busyKey, router]);

  return (
    <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
      {merged.map((c) => (
        <li key={c.id} ref={c.id === highlight ? highlighted : undefined}>
          <ClipCard clip={c} canEdit={canEdit} highlight={c.id === highlight} />
        </li>
      ))}
    </ul>
  );
}
