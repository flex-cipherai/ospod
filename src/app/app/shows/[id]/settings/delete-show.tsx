"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";
import { Label, Notice, buttonClass, inputClass } from "@/components/ui";
import { deleteShow } from "../../actions";

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function DeleteShow({ showId, title }: { showId: string; title: string }) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const matches = norm(typed) === norm(title);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!matches) return;
        start(async () => {
          setError(null);
          const res = await deleteShow(showId, typed);
          if (res.ok) router.push("/app/shows?deleted=1");
          else setError(res.message);
        });
      }}
    >
      <div className="max-w-md">
        <Label htmlFor="confirm-delete">
          Type <span className="font-bold">{title}</span> to confirm
        </Label>
        <input
          id="confirm-delete"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          disabled={pending}
          className={inputClass}
          aria-describedby="confirm-delete-hint"
        />
        <p id="confirm-delete-hint" className="mt-1.5 text-sm text-muted">
          {typed && !matches ? "Keep typing: it must match the show's name." : "Capitals and extra spaces don't matter."}
        </p>
      </div>
      <button type="submit" disabled={!matches || pending} className={buttonClass({ variant: "danger" })}>
        {pending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Trash2 size={18} aria-hidden="true" />}
        {pending ? "Deleting…" : "Delete show"}
      </button>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}
