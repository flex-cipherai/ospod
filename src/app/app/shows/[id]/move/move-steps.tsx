"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Mail, RefreshCw } from "lucide-react";
import { clsx } from "clsx";
import { Card, Label, Notice, buttonClass, inputClass } from "@/components/ui";
import { checkRedirect, confirmOwnershipCode, sendOwnershipCode, startMediaCopy } from "./actions";
import { CopyButton } from "../distribution/copy-button";

function StepHeader({ n, title, done, active }: { n: number; title: string; done: boolean; active: boolean }) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <span
        className={clsx(
          "inline-flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold",
          done ? "bg-success text-white" : active ? "bg-gold text-ink" : "bg-canvas text-subtle",
        )}
        aria-hidden="true"
      >
        {done ? <Check size={18} strokeWidth={3} /> : n}
      </span>
      <h2 className={clsx("text-[20px] font-bold tracking-[-0.015em]", !done && !active && "text-subtle")}>
        {title}
        {done && <span className="sr-only"> (done)</span>}
      </h2>
    </div>
  );
}

export function MoveSteps({
  showId,
  verified,
  copyStatus,
  copyError,
  toCopy,
  totalEpisodes,
  migrated,
  newFeed,
  hostName,
  hostSteps,
  oldFeed,
  ask,
  importedCount,
  initialSentTo,
  initialError,
}: {
  showId: string;
  verified: boolean;
  copyStatus: "copying" | "done" | "failed" | null;
  copyError: string | null;
  toCopy: number;
  totalEpisodes: number;
  migrated: boolean;
  newFeed: string;
  hostName: string;
  hostSteps: string;
  oldFeed: string;
  ask: boolean;
  importedCount: number | null;
  initialSentTo: string | null;
  initialError: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [sentTo, setSentTo] = useState<string | null>(initialSentTo);
  const [asking, setAsking] = useState(ask && !verified);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(initialError);
  const [redirectMsg, setRedirectMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Keep the copy progress fresh while it runs.
  useEffect(() => {
    if (copyStatus !== "copying") return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [copyStatus, router]);

  const copied = totalEpisodes - toCopy;
  const pct = totalEpisodes ? Math.round((copied / totalEpisodes) * 100) : 100;

  const sendCode = () =>
    start(async () => {
      setError(null);
      const res = await sendOwnershipCode(showId);
      if (res.ok) setSentTo(res.sentTo);
      else setError(res.message);
    });

  // Straight after "Import it first": ask before doing anything that affects listeners.
  if (asking) {
    return (
      <div className="max-w-3xl">
        <Card className="p-8">
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-success">
            <Check size={16} aria-hidden="true" />
            {importedCount ? `Imported ${importedCount.toLocaleString("en-US")} episodes` : "Your show is in Ospod"}
          </p>
          <h2 className="mb-3 text-[28px] leading-tight font-bold tracking-[-0.02em]">Ready to make Ospod your show's home?</h2>
          <p className="mb-5 text-[16px] text-slate">
            Right now your listeners still get the show from {hostName}. Bringing it to Ospod takes about ten minutes, right here:
          </p>
          <ol className="mb-6 space-y-2 text-[15px]">
            <li><strong>1. Confirm you own it</strong> with a code we email to the show's owner address.</li>
            <li><strong>2. We copy your episodes</strong> over, automatically.</li>
            <li><strong>3. You point your old feed at Ospod</strong>, and apps, listeners, reviews and rankings follow.</li>
          </ol>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setAsking(false);
                sendCode();
              }}
              className={buttonClass({ size: "lg" })}
            >
              Yes, bring it to Ospod
            </button>
            <a href={`/app/shows/${showId}`} className={buttonClass({ variant: "secondary", size: "lg" })}>
              Not yet, let me look around
            </a>
          </div>
          <p className="mt-4 text-sm text-muted">You can pick this up any time from your show's page.</p>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      {/* 1. Ownership */}
      <Card className="p-8">
        <StepHeader n={1} title="Confirm you own the show" done={verified} active={!verified} />
        {verified ? (
          <p className="text-[15px] text-slate">Confirmed. Your show's feed is now live on Ospod.</p>
        ) : (
          <div className="space-y-4">
            <p className="text-[15px] text-slate">
              We email a code to the owner address listed in your show's feed at {hostName}. This is how we make sure only the
              show's owner can bring it to Ospod.
            </p>
            {!sentTo ? (
              <button
                type="button"
                disabled={pending}
                onClick={sendCode}
                className={buttonClass()}
              >
                {pending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Mail size={18} aria-hidden="true" />}
                Email me a code
              </button>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  start(async () => {
                    setError(null);
                    const res = await confirmOwnershipCode(showId, code);
                    if (res.ok) router.refresh();
                    else setError(res.message);
                  });
                }}
              >
                <Notice tone="success">We sent a 6-digit code to {sentTo}. It works for 30 minutes.</Notice>
                <div className="max-w-xs">
                  <Label htmlFor="code">Code</Label>
                  <input
                    id="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={7}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className={clsx(inputClass, "text-center text-2xl tracking-[0.4em] tabular-nums")}
                    autoFocus
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={pending || code.replace(/\D/g, "").length !== 6} className={buttonClass()}>
                    {pending && <Loader2 size={18} className="animate-spin" aria-hidden="true" />} Confirm
                  </button>
                  <button type="button" onClick={() => setSentTo(null)} className={buttonClass({ variant: "ghost" })}>
                    Send a new code
                  </button>
                </div>
              </form>
            )}
            {error && <Notice tone="error">{error}</Notice>}
          </div>
        )}
      </Card>

      {/* 2. Copy episodes */}
      <Card className="p-8">
        <StepHeader n={2} title="Copy your episodes to Ospod" done={verified && copyStatus === "done"} active={verified && copyStatus !== "done"} />
        {!verified ? (
          <p className="text-[15px] text-subtle">Starts automatically once you've confirmed you own the show.</p>
        ) : copyStatus === "done" || toCopy === 0 ? (
          <p className="text-[15px] text-slate">All {totalEpisodes.toLocaleString("en-US")} episodes are stored on Ospod.</p>
        ) : (
          <div className="space-y-3">
            <p className="text-[15px] text-slate">
              {copied.toLocaleString("en-US")} of {totalEpisodes.toLocaleString("en-US")} episodes copied. Episodes keep playing from{" "}
              {hostName} until they're copied, so nothing breaks in the meantime.
            </p>
            <div className="h-3 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Copy progress">
              <div className="h-full rounded-full bg-ink transition-[width]" style={{ width: `${pct}%` }} />
            </div>
            {copyStatus === "failed" && copyError && <Notice tone="error">{copyError}</Notice>}
            {copyStatus === "failed" ? (
              <button type="button" disabled={pending} onClick={() => start(async () => { await startMediaCopy(showId); router.refresh(); })} className={buttonClass({ variant: "secondary", size: "sm" })}>
                <RefreshCw size={16} aria-hidden="true" /> Try again
              </button>
            ) : (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Copying automatically. You can leave this page.
              </p>
            )}
          </div>
        )}
      </Card>

      {/* 3. Redirect */}
      <Card className="p-8">
        <StepHeader n={3} title={`Point your old feed at Ospod`} done={migrated} active={verified && !migrated} />
        {migrated ? (
          <p className="text-[15px] text-slate">
            Done. Your old feed sends apps to Ospod. Apple, Spotify and the rest follow it over the next few days, and your listeners,
            reviews and rankings come with you. You can close your old account after a week or two.
          </p>
        ) : (
          <div className={clsx("space-y-4", !verified && "opacity-60")}>
            <div>
              <p className="mb-1.5 text-sm font-semibold text-muted">Your Ospod feed address</p>
              <div className="flex flex-wrap gap-2">
                <code className="min-w-0 flex-1 truncate rounded-xl bg-canvas px-4 py-3 text-[15px]">{newFeed}</code>
                <CopyButton text={newFeed} />
              </div>
            </div>
            <div className="rounded-xl border border-line p-4">
              <p className="mb-1 font-semibold">On {hostName}</p>
              <p className="text-[15px] text-slate">{hostSteps}</p>
              <p className="mt-2 text-sm text-muted">Your old feed: {oldFeed}</p>
            </div>
            <p className="text-sm text-muted">
              Don't delete your show at {hostName}: the redirect only works while your account there is open. Keep it for a couple of
              weeks after the move.
            </p>
            <button
              type="button"
              disabled={!verified || pending}
              onClick={() =>
                start(async () => {
                  const res = await checkRedirect(showId);
                  setRedirectMsg({ ok: res.redirected, text: res.message });
                  if (res.redirected) router.refresh();
                })
              }
              className={buttonClass()}
            >
              {pending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={18} aria-hidden="true" />}
              I've done it, check now
            </button>
            {redirectMsg && <Notice tone={redirectMsg.ok ? "success" : "gold"}>{redirectMsg.text}</Notice>}
          </div>
        )}
      </Card>
    </div>
  );
}
