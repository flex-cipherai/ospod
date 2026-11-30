import { defineConfig } from "@trigger.dev/sdk";
import { additionalFiles, ffmpeg } from "@trigger.dev/build/extensions/core";

/**
 * Background jobs (episode processing) run on Trigger.dev, not Netlify.
 * Deploy with:  npx trigger.dev@latest deploy
 */
export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_aiktoallioetgjsjnoql",
  runtime: "node",
  dirs: ["./src/trigger"],
  maxDuration: 3600,
  retries: {
    enabledInDev: false,
    default: { maxAttempts: 2, minTimeoutInMs: 10_000, maxTimeoutInMs: 60_000, factor: 2 },
  },
  build: {
    // The caption font for clips (Geist, SIL Open Font License).
    extensions: [ffmpeg(), additionalFiles({ files: ["./assets/fonts/*.ttf"] })],
  },
});
