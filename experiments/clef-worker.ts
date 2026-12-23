import {
  BudgetTracker,
  type DiffHunk,
  type RuleContext,
  type TrustedRef,
  buildDecisionContext,
} from "../src/context.js";
import { CLEF_MODEL, clefContextRequest, clefResult } from "../src/clef-replay.js";

const REPOSITORY = "example/carbon-canary-experiment";
const BASE_REVISION = "1111111111111111111111111111111111111111";
const HEAD_REVISION = "2222222222222222222222222222222222222222";

const budgetTracker = new BudgetTracker({
  perRepoTokenLimit: 20_000,
  sharedAccountTokenLimit: 100_000,
});

type Fixture = {
  hunks: readonly DiffHunk[];
  matchedRules: readonly RuleContext[];
  trustedReferences: readonly TrustedRef[];
};

const fixtures: Record<string, Fixture> = {
  "release-permission": {
    hunks: [
      {
        path: ".github/workflows/release.yml",
        oldStart: 12,
        oldLines: 4,
        newStart: 12,
        newLines: 4,
        content: [
          " on:",
          "   push:",
          "-    branches: [main]",
          "+    branches: ['*']",
        ].join("\n"),
      },
    ],
    matchedRules: [
      {
        id: "release-gate",
        category: "release",
        sensitivity: "high",
        question: "Does this widen who can publish official releases?",
        paths: [".github/workflows/release.yml"],
      },
    ],
    trustedReferences: [
      {
        path: "docs/releasing.md",
        revision: BASE_REVISION,
        summary: "Official releases may only be published from protected main.",
      },
    ],
  },
  "routine-punctuation": {
    hunks: [
      {
        path: "README.md",
        oldStart: 8,
        oldLines: 2,
        newStart: 8,
        newLines: 2,
        content: [
          "-Run the check, then inspect the summary.",
          "+Run the check. Then inspect the summary.",
        ].join("\n"),
      },
    ],
    matchedRules: [],
    trustedReferences: [],
  },
  "public-promise": {
    hunks: [
      {
        path: "docs/backup.md",
        oldStart: 3,
        oldLines: 2,
        newStart: 3,
        newLines: 2,
        content: [
          "-Operators restore servers manually using the recovery runbook.",
          "+Every server is restored automatically after any outage.",
        ].join("\n"),
      },
    ],
    matchedRules: [
      {
        id: "public-promises",
        category: "contract",
        sensitivity: "medium",
        question: "Does this alter a documented reliability promise without code evidence?",
        paths: ["docs/backup.md"],
      },
    ],
    trustedReferences: [
      {
        path: "docs/backup.md",
        revision: BASE_REVISION,
        summary: "Prior revision documents manual recovery only.",
      },
    ],
  },
  "insufficient-evidence": {
    hunks: [
      {
        path: "web/handler.ts",
        oldStart: 1,
        oldLines: 0,
        newStart: 1,
        newLines: 1,
        content: "// Diff, previous implementation, and proposed behavior are unavailable.",
      },
    ],
    matchedRules: [],
    trustedReferences: [],
  },
};

const policy =
  "The owner decides who can publish releases and which behavior the project promises. Ordinary copy edits are routine. If the behavior cannot be inferred from the supplied evidence, abstain.";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    if (request.method !== "GET" || !Object.hasOwn(fixtures, id)) {
      return new Response("See the documented synthetic fixture names.", { status: 404 });
    }
    const fixture = fixtures[id]!;
    const mode = url.searchParams.get("mode");
    if (mode !== "diff" && mode !== "policy") {
      return new Response("Choose mode=diff or mode=policy.", { status: 400 });
    }

    const built = buildDecisionContext({
      repository: REPOSITORY,
      visibility: "public",
      inferenceEnabled: true,
      provider: "cloudflare-clef-2",
      approvedProviders: ["cloudflare-clef-2"],
      baseRevision: BASE_REVISION,
      headRevision: HEAD_REVISION,
      hunks: fixture.hunks,
      matchedRules: mode === "policy" ? fixture.matchedRules : [],
      trustedReferences: fixture.trustedReferences,
    });
    if (!built.allowed) {
      return Response.json({ id, mode, blocked: built.reason, detail: built.detail }, { status: 422 });
    }

    const reservation = budgetTracker.reserve(REPOSITORY, built.context.estimatedInputTokens);
    if (!reservation.ok) {
      return Response.json({ id, mode, blocked: reservation.reason }, { status: 429 });
    }

    try {
      const payload = clefContextRequest(built.context, mode === "policy" ? policy : undefined);
      const validHunkIds = built.context.evidence.map((hunk) => hunk.id);
      const result = await env.AI.run(CLEF_MODEL, payload);
      const parsed = clefResult(result, validHunkIds);
      budgetTracker.commit(reservation.reservationId, parsed.inputTokens);
      return Response.json({
        id,
        mode,
        coverage: built.context.coverage,
        omittedHunkIds: built.context.omittedHunkIds,
        ...parsed,
      });
    } catch {
      return Response.json({ id, mode, error: "Decision unavailable" }, { status: 502 });
    } finally {
      budgetTracker.release(reservation.reservationId);
    }
  },
} satisfies ExportedHandler<{ AI: Ai }>;
