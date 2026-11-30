/**
 * "Ask Ospod": answers a podcaster's questions about their show's numbers, in plain words.
 * Claude only ever sees aggregated numbers (totals per day, episode, app and country), never
 * individual listener rows.
 */
import Anthropic from "@anthropic-ai/sdk";

export const CHAT_MODEL = "claude-opus-5-5";

export type ChatTurn = { question: string; answer: string };

const SYSTEM = `You are Ospod's analytics assistant. A podcaster asks about their show's numbers and you answer from the data you are given.

How to answer:
- Plain, friendly words for someone who is not a data person. Lead with the direct answer, then one or two supporting facts.
- Short: usually 2 to 5 sentences. Use a short bulleted list only when comparing several things.
- No tables, no headings, no code. Round numbers sensibly and write them with thousands separators.
- Only use the numbers in the data. If the data can't answer the question, say so plainly and say what would (for example, connecting YouTube or uploading an Apple or Spotify file in Analytics).
- When numbers are very small, say it's early and that trends will be clearer with more listens.
- If you suggest something to try, keep it practical and tied to what the numbers show.

About the data:
- Downloads are counted the industry-standard (IAB) way: one per listener per episode per 24 hours, with bots removed. They come from Ospod's own feed and include every podcast app.
- "apps" says which app downloads came from; "countries" uses two-letter country codes ("??" means unknown). Say country names, not codes.
- "first_7_days" and "first_30_days" are an episode's downloads in its first week and month after release, useful for comparing launches fairly. "days_live" says how long the episode has been out.
- YouTube numbers (views, watch minutes) are only there if the show's channel is connected. Apple and Spotify numbers are only there if the podcaster uploaded files from those dashboards; they're totals as of the upload date.
- Dates are in UTC. Today's date is given with the data.`;

/** Builds the compact data summary Claude answers from. `rpc` is a Supabase client allowed to read the show. */
export async function buildShowContext(
  db: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> },
  show: { id: string; title: string },
): Promise<string> {
  const today = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const daysAgo = (n: number) => iso(new Date(today.getTime() - n * 86_400_000));

  const [recent, year] = await Promise.all([
    db.rpc("show_analytics", { p_show: show.id, p_from: daysAgo(27), p_to: iso(today) }),
    db.rpc("show_analytics", { p_show: show.id, p_from: daysAgo(364), p_to: iso(today) }),
  ]);
  if (recent.error) throw new Error(recent.error.message);
  if (year.error) throw new Error(year.error.message);

  type Analytics = {
    total: number;
    previous_total: number;
    all_time: number;
    daily: { day: string; downloads: number }[];
    episodes: Record<string, unknown>[];
    apps: unknown[];
    countries: unknown[];
    youtube: Record<string, unknown>;
    platforms: Record<string, unknown>;
  };
  const r = recent.data as Analytics;
  const y = year.data as Analytics;

  const monthly: Record<string, number> = {};
  for (const d of y.daily) monthly[d.day.slice(0, 7)] = (monthly[d.day.slice(0, 7)] ?? 0) + d.downloads;

  const summary = {
    show: show.title,
    today: iso(today),
    downloads: {
      all_time: y.all_time,
      last_28_days: r.total,
      previous_28_days: r.previous_total,
      last_365_days: y.total,
      daily_last_28_days: r.daily,
      monthly_last_12_months: monthly,
    },
    episodes: y.episodes.map((e) => ({
      title: e.title,
      released: typeof e.published_at === "string" ? e.published_at.slice(0, 10) : null,
      days_live: e.days_live,
      all_time: e.all_time,
      first_7_days: e.first_7_days,
      first_30_days: e.first_30_days,
      last_28_days: r.episodes.find((x) => x.id === e.id)?.downloads ?? 0,
    })),
    apps_last_28_days: r.apps,
    apps_last_365_days: y.apps,
    countries_last_28_days: r.countries.slice(0, 25),
    countries_last_365_days: y.countries.slice(0, 25),
    youtube: y.youtube?.fetched_at
      ? { last_28_days: { views: r.youtube.views, watch_minutes: r.youtube.watch_minutes }, per_video_all_time: y.youtube.videos }
      : "not connected or not fetched yet",
    apple_and_spotify_uploads: Object.keys(y.platforms ?? {}).length ? y.platforms : "none uploaded",
  };
  return JSON.stringify(summary);
}

export type ChatResult = { answer: string; inputTokens: number; outputTokens: number };

export async function answerQuestion(context: string, history: ChatTurn[], question: string): Promise<ChatResult> {
  const client = new Anthropic();

  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  const turns = history.slice(-6);
  // The data goes with the first message, so earlier turns read naturally after it.
  const first = turns[0]?.question ?? question;
  messages.push({ role: "user", content: `<show_data>\n${context}\n</show_data>\n\n${first}` });
  for (let i = 0; i < turns.length; i++) {
    messages.push({ role: "assistant", content: turns[i].answer || "(no answer)" });
    messages.push({ role: "user", content: turns[i + 1]?.question ?? question });
  }

  const response = await client.beta.messages.create({
    model: CHAT_MODEL,
    max_tokens: 4000,
    // If a safety classifier declines, the API retries on a fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: SYSTEM,
    messages,
  });

  if (response.stop_reason === "refusal") throw new Error("Ask Ospod couldn't answer that one. Try asking another way.");
  const answer = response.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("")
    .trim();
  if (!answer) throw new Error("Ask Ospod didn't come back with an answer. Please try again.");

  return {
    answer,
    inputTokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0),
    outputTokens: response.usage.output_tokens,
  };
}
