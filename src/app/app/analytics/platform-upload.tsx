"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FileUp, Loader2, Trash2 } from "lucide-react";
import { buttonClass, Notice } from "@/components/ui";
import { readPlatformFile } from "@/lib/platform-csv";
import { clearPlatformFile, importPlatformFile } from "./actions";

const HELP = {
  apple: {
    name: "Apple Podcasts",
    steps: "In Apple Podcasts Connect, open your show, choose Analytics, pick the date range, then Export (the arrow button) to download a CSV.",
  },
  spotify: {
    name: "Spotify",
    steps: "In Spotify for Creators, open Analytics for your show (or the Episodes tab), pick the date range, then Export to download a CSV.",
  },
} as const;

export function PlatformUpload({ showId, platform, importedAt }: { showId: string; platform: "apple" | "spotify"; importedAt: string | null }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const help = HELP[platform];

  function onFile(file: File | undefined) {
    if (!file) return;
    startTransition(async () => {
      setResult(null);
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error("That file is over 20 MB. Export a shorter date range.");
        const parsed = readPlatformFile(await file.text());
        const res = await importPlatformFile(showId, platform, parsed.rows);
        setResult(res);
        if (res.ok) router.refresh();
      } catch (e) {
        setResult({ ok: false, message: e instanceof Error ? e.message : "We couldn't read that file." });
      } finally {
        if (fileRef.current) fileRef.current.value = "";
      }
    });
  }

  return (
    <div>
      <p className="text-sm text-slate">{help.steps}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept=".csv,text/csv,.tsv,.txt" className="sr-only" id={`file-${platform}`} onChange={(e) => onFile(e.target.files?.[0])} />
        <button
          type="button"
          disabled={pending}
          aria-busy={pending || undefined}
          onClick={() => fileRef.current?.click()}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {pending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <FileUp size={14} aria-hidden="true" />}
          {pending ? "Reading file…" : importedAt ? `Upload a newer ${help.name} file` : `Upload ${help.name} file`}
        </button>
        {importedAt && (
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                if (!window.confirm(`Remove the ${help.name} numbers you uploaded?`)) return;
                await clearPlatformFile(showId, platform);
                setResult(null);
                router.refresh();
              })
            }
            className={buttonClass({ variant: "ghost", size: "sm" })}
          >
            <Trash2 size={14} aria-hidden="true" /> Remove
          </button>
        )}
      </div>
      {result && (
        <Notice tone={result.ok ? "success" : "error"} className="mt-3">
          {result.message}
        </Notice>
      )}
    </div>
  );
}
