"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { buttonClass } from "@/components/ui";
import { askQuestion, getAnswer } from "./actions";

type Turn = { question: string; answer: string | null; error?: string };

const SUGGESTIONS = [
  "How is my show doing this month?",
  "Which episode did best in its first week?",
  "Where are my listeners?",
  "Which apps do people listen in?",
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The answer is written by a background job: check every couple of seconds, for up to three minutes. */
async function waitForAnswer(id: string): Promise<{ status: "done" | "failed"; answer?: string; error?: string }> {
  for (let i = 0; i < 70; i++) {
    await sleep(i < 6 ? 1500 : 3000);
    const res = await getAnswer(id);
    if (res.status !== "pending") return { ...res, status: res.status };
  }
  return { status: "failed", error: "That's taking longer than it should. Please try again." };
}

/** Answers come back as plain text; drop the odd Markdown mark the model might still add. */
const tidy = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#+\s*/gm, "");

export function AskOspod({ showId, showTitle }: { showId: string; showTitle: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [turns]);

  async function ask(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    const history = turns.filter((t) => t.answer).slice(-6).map((t) => ({ question: t.question, answer: t.answer! }));
    setBusy(true);
    setQuestion("");
    setTurns((t) => [...t, { question: q, answer: null }]);
    const finish = (patch: Partial<Turn>) => setTurns((t) => t.map((turn, i) => (i === t.length - 1 ? { ...turn, ...patch } : turn)));

    try {
      const sent = await askQuestion(showId, q, history);
      if (!sent.id) {
        finish({ error: sent.error ?? "We couldn't send your question." });
        return;
      }
      const res = await waitForAnswer(sent.id);
      if (res.status === "done") finish({ answer: res.answer ?? "" });
      else finish({ error: res.error ?? "Something went wrong. Please try again." });
    } catch {
      finish({ error: "We lost the connection. Check your internet and try again." });
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        <span className="grid size-8 place-items-center rounded-full bg-gold-soft text-gold-ink" aria-hidden="true">
          <Sparkles size={16} />
        </span>
        <div>
          <h2 className="text-[19px] font-bold tracking-[-0.01em]">Ask Ospod</h2>
          <p className="text-sm text-muted">Ask anything about {showTitle}&apos;s numbers. Answers in plain words.</p>
        </div>
      </div>

      {turns.length > 0 && (
        <div ref={listRef} className="mb-4 max-h-[420px] space-y-4 overflow-y-auto pr-1" aria-live="polite">
          {turns.map((t, i) => (
            <div key={i} className="space-y-2">
              <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-[15px] text-white">{t.question}</p>
              {t.answer !== null && !t.error && (
                <p className="max-w-[92%] rounded-2xl rounded-bl-md bg-canvas px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap">{tidy(t.answer)}</p>
              )}
              {t.answer === null && !t.error && (
                <p className="flex w-fit items-center gap-2 rounded-2xl rounded-bl-md bg-canvas px-4 py-3 text-[15px] text-muted">
                  <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Looking at your numbers…
                </p>
              )}
              {t.error && (
                <div className="flex max-w-[92%] flex-wrap items-center gap-3 rounded-2xl rounded-bl-md bg-danger-soft px-4 py-3 text-[15px] text-danger">
                  {t.error}
                  {!busy && i === turns.length - 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setTurns((all) => all.slice(0, -1));
                        void ask(t.question);
                      }}
                      className={buttonClass({ variant: "secondary", size: "sm" })}
                    >
                      <RotateCcw size={14} aria-hidden="true" /> Ask again
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {turns.length === 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              disabled={busy}
              onClick={() => void ask(s)}
              className="rounded-full border border-line-strong bg-white px-3.5 py-1.5 text-sm font-medium text-slate transition-colors hover:border-ink hover:text-ink active:scale-[0.98] disabled:opacity-55"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
        className="flex items-end gap-2"
      >
        <label htmlFor="ask-ospod" className="sr-only">
          Your question
        </label>
        <textarea
          id="ask-ospod"
          ref={inputRef}
          rows={1}
          maxLength={2000}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void ask(question);
            }
          }}
          placeholder="e.g. Why did downloads drop last week?"
          className="max-h-40 min-h-12 flex-1 resize-y rounded-xl border-[1.5px] border-line-strong bg-white px-4 py-3 text-base text-ink placeholder:text-subtle hover:border-muted focus:border-ink focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy || !question.trim()}
          aria-busy={busy || undefined}
          className={buttonClass({ variant: "primary", className: "size-12 shrink-0 px-0" })}
          aria-label="Ask"
        >
          {busy ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}
        </button>
      </form>
      {turns.length > 0 && !busy && (
        <button type="button" onClick={() => setTurns([])} className="mt-3 text-sm font-semibold text-slate hover:text-ink">
          Start a new chat
        </button>
      )}
    </div>
  );
}
