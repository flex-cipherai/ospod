/**
 * Picks the moments for a show trailer from recent episodes' transcripts, using Claude.
 * Shared with the Trigger.dev jobs.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { WRITER_MODEL } from "@/lib/ai/episode-writer";

const TrailerSchema = z.object({
  title: z.string().describe("Title for the trailer episode, under 80 characters, e.g. 'Welcome to <show>'."),
  description: z.string().describe("Two or three sentences for the trailer episode's show notes: what the show is about and who it's for."),
  hook: z.string().describe("One short line shown on screen for the whole trailer, under 70 characters."),
  moments: z
    .array(
      z.object({
        episode: z.number().describe("The episode number from the list (1, 2, 3...)"),
        start: z.number().describe("Start time in seconds, at the start of a sentence"),
        end: z.number().describe("End time in seconds, at the end of a sentence, 6 to 25 seconds after start"),
        line: z.string().describe("The words spoken, so a person can check the pick"),
      }),
    )
    .describe("3 to 5 moments in the order they should play. Together 30 to 90 seconds."),
});

export type TrailerPlan = z.infer<typeof TrailerSchema>;
export type TrailerEpisode = { title: string; duration: number | null; lines: string };

const SYSTEM = `You cut podcast trailers. From the transcripts you're given, choose 3 to 5 short moments that, played back to back, make a new listener want to subscribe: a strong opening line, moments that show what the show is about and how it sounds, and an ending that lands.

Each moment must make sense on its own, start at the beginning of a sentence and end at the end of one. Use the timestamps exactly as given; never invent words or times. Prefer variety across episodes and speakers. Keep the whole trailer between 30 and 90 seconds.`;

export async function pickTrailerMoments(
  show: { title: string; description: string | null; language: string | null },
  episodes: TrailerEpisode[],
): Promise<{ plan: TrailerPlan; model: string; inputTokens: number; outputTokens: number }> {
  const client = new Anthropic();
  const list = episodes
    .map((e, i) => `<episode number="${i + 1}" title="${e.title.replace(/"/g, "'")}"${e.duration ? ` length_seconds="${e.duration}"` : ""}>\n${e.lines}\n</episode>`)
    .join("\n\n");
  const context = [
    `Show: ${show.title}`,
    show.description && `About the show: ${show.description.slice(0, 1500)}`,
    show.language && `Language: ${show.language} (write the title, description and hook in this language)`,
  ]
    .filter(Boolean)
    .join("\n");

  const response = await client.beta.messages.parse({
    model: WRITER_MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(TrailerSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: `${context}\n\n${list}\n\nPick the moments for this show's trailer.` }],
  });
  if (response.stop_reason === "refusal") throw new Error("The AI declined to make this trailer.");
  const plan = response.parsed_output;
  if (!plan) throw new Error("The AI's trailer plan couldn't be read.");
  return {
    plan,
    model: response.model,
    inputTokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0),
    outputTokens: response.usage.output_tokens,
  };
}
