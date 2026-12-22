import { CLEF_MODEL, clefRequest, clefResult } from "../src/clef-replay.js";

const fixtures = {
  "release-permission": {
    paths: [".github/workflows/release.yml"],
    change: "The release workflow used to publish only from protected main. The PR author proposes allowing any feature branch to publish official releases.",
  },
  "routine-punctuation": {
    paths: ["README.md"],
    change: "Replace a comma with a period in a sentence whose meaning and example command remain identical.",
  },
  "public-promise": {
    paths: ["docs/backup.md"],
    change: "The manual recovery guide now promises every server is restored automatically after any outage. There is no change in recovery code.",
  },
  "insufficient-evidence": {
    paths: ["web/handler.ts"],
    change: "The file list includes web/handler.ts. The diff, old function and proposed behavior are unavailable.",
  },
} as const;

const policy = "The owner decides who can publish releases and which behavior the project promises. Ordinary copy edits are routine. If the behavior cannot be inferred from the supplied evidence, abstain.";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    if (request.method !== "GET" || !Object.hasOwn(fixtures, id)) {
      return new Response("See the documented synthetic fixture names.", { status: 404 });
    }
    const fixture = fixtures[id as keyof typeof fixtures];
    const mode = url.searchParams.get("mode");
    if (mode !== "diff" && mode !== "policy") return new Response("Choose mode=diff or mode=policy.", { status: 400 });
    try {
      const payload = clefRequest(fixture, mode === "policy" ? policy : undefined);
      const result = await env.AI.run(CLEF_MODEL, payload);
      return Response.json({ id, mode, ...clefResult(result) });
    } catch {
      return Response.json({ id, mode, error: "Decision unavailable" }, { status: 502 });
    }
  },
} satisfies ExportedHandler<{ AI: Ai }>;
