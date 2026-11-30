/**
 * Answers one "Ask Ospod" question. The website saves the question (public.ask_ospod checks the
 * person's access and plan), starts this job, and shows the answer once it's saved.
 */
import { logger, task } from "@trigger.dev/sdk";
import { createServiceClient } from "@/lib/supabase/service";
import { answerQuestion, buildShowContext, CHAT_MODEL, type ChatTurn } from "@/lib/ai/analytics-chat";

export const askOspod = task({
  id: "ask-ospod",
  maxDuration: 180,
  retry: { maxAttempts: 1 },
  run: async ({ requestId }: { requestId: string }) => {
    const db = createServiceClient();
    const { data: req } = await db
      .from("ask_requests")
      .select("id, workspace_id, show_id, question, history, status, shows!inner(id, title)")
      .eq("id", requestId)
      .maybeSingle();
    if (!req || req.status !== "pending") return { skipped: true };

    const show = req.shows as unknown as { id: string; title: string };
    try {
      const context = await buildShowContext(db, show);
      const history = (Array.isArray(req.history) ? req.history : []) as ChatTurn[];
      const result = await answerQuestion(context, history, req.question);

      await db
        .from("ask_requests")
        .update({ status: "done", answer: result.answer, answered_at: new Date().toISOString() })
        .eq("id", requestId);
      await db.from("usage_events").insert([
        { workspace_id: req.workspace_id, kind: "ai_input_tokens", quantity: result.inputTokens, detail: `ask-ospod ${CHAT_MODEL}` },
        { workspace_id: req.workspace_id, kind: "ai_output_tokens", quantity: result.outputTokens, detail: `ask-ospod ${CHAT_MODEL}` },
      ]);
      return { ok: true };
    } catch (e) {
      logger.error("Ask Ospod failed", { requestId, error: String(e) });
      const message = e instanceof Error && e.message.startsWith("Ask Ospod") ? e.message : "Something went wrong answering that. Please try again.";
      await db.from("ask_requests").update({ status: "failed", error: message, answered_at: new Date().toISOString() }).eq("id", requestId);
      return { ok: false };
    }
  },
});
