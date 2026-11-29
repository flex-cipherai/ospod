/** How to point a feed at a new address on the hosts podcasters usually come from. */

type HostGuide = { name: string; steps: string };

const GUIDES: { match: RegExp; guide: HostGuide }[] = [
  {
    match: /anchor\.fm|spotify\.com|podcasters\.spotify|creators\.spotify/,
    guide: {
      name: "Spotify for Creators (Anchor)",
      steps: "In Spotify for Creators, open Settings → Availability, choose \"Redirect your RSS feed\", paste your Ospod feed address and confirm.",
    },
  },
  { match: /buzzsprout\.com/, guide: { name: "Buzzsprout", steps: "In Buzzsprout, open Podcast Settings → Directories, scroll to \"Leaving Buzzsprout?\" and enter your Ospod feed address." } },
  { match: /libsyn\.com/, guide: { name: "Libsyn", steps: "In Libsyn, open Destinations → Libsyn Classic Feed → Edit, then enter your Ospod feed address under \"Redirect this feed to new URL\"." } },
  { match: /podbean\.com/, guide: { name: "Podbean", steps: "In Podbean, open Settings → Feed → \"Redirect feed\" (or ask Podbean support) and enter your Ospod feed address." } },
  { match: /transistor\.fm/, guide: { name: "Transistor", steps: "In Transistor, open your show's Settings → Advanced → \"Redirect RSS feed\" and enter your Ospod feed address." } },
  { match: /captivate\.fm/, guide: { name: "Captivate", steps: "In Captivate, open Show Settings → Migration → \"Migrate away\" and enter your Ospod feed address." } },
  { match: /simplecast\.com/, guide: { name: "Simplecast", steps: "In Simplecast, open Show Settings → Advanced → \"Redirect Feed\" and enter your Ospod feed address." } },
  { match: /megaphone\.fm/, guide: { name: "Megaphone", steps: "Ask Megaphone support (or your network) to add a 301 redirect from your feed to your Ospod feed address." } },
  { match: /acast\.com/, guide: { name: "Acast", steps: "In Acast, open Settings → Advanced → \"Move to another host\" and enter your Ospod feed address." } },
  { match: /spreaker\.com/, guide: { name: "Spreaker", steps: "In Spreaker, open the show's Settings → Distribution → \"Redirect feed\" and enter your Ospod feed address." } },
  { match: /redcircle\.com/, guide: { name: "RedCircle", steps: "In RedCircle, open Show Settings → \"Leave RedCircle\" (or Distribution → Redirect) and enter your Ospod feed address." } },
  { match: /soundcloud\.com/, guide: { name: "SoundCloud", steps: "In SoundCloud, open Settings → Content → \"RSS feed\" and set the new feed URL to your Ospod feed address." } },
  { match: /riverside\.fm|rss\.com/, guide: { name: "your host", steps: "In your host's show settings, find the option to redirect or move your feed and enter your Ospod feed address." } },
];

export function hostGuide(feedUrl: string): HostGuide {
  let host = "";
  try {
    host = new URL(feedUrl).hostname.toLowerCase();
  } catch {
    /* ignore */
  }
  return (
    GUIDES.find((g) => g.match.test(host))?.guide ?? {
      name: "your current host",
      steps:
        "In your current host's show settings, look for \"Redirect feed\", \"Move podcast\" or \"301 redirect\", and enter your Ospod feed address. If you can't find it, ask their support to add a 301 redirect.",
    }
  );
}
