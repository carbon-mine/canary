import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_ADVISORY_MODEL,
  FALLBACK_ADVISORY_MODEL,
  buildDeterministicAdvisory,
  generateVerboseAdvisory,
  parseAdvisoryResponse,
  shouldGenerateAdvisory,
} from "../dist/advisory.js";
import { BudgetTracker } from "../dist/context.js";

function makeHeuristics(overrides = {}) {
  return {
    version: "4",
    riskScore: 7,
    tier: "high",
    signals: [
      {
        id: "workflow-write-all",
        category: "ci-release",
        severity: "high",
        weight: 32,
        title: "Broad write-all workflow permission added",
        action: "Scope workflow permissions to the minimum required read/write keys.",
        paths: [".github/workflows/ci.yml"],
        matchCount: 1,
      },
    ],
    blastRadius: {
      filesChanged: 1,
      filesWithPatch: 1,
      patchCoverage: "complete",
      subsystems: [".github"],
      layers: ["ci"],
      codeAdditions: 4,
      codeDeletions: 1,
      churn: 5,
      renamedCount: 0,
      deletedCount: 0,
      testsChanged: 0,
      testDelta: "missing",
      commentOnlyFiles: 0,
      docsOnly: false,
      testsOnly: false,
      commentsOnly: false,
    },
    dampening: [],
    shouldEscalateToModel: false,
    escalationReasons: [],
    suppressedFindingsCount: 0,
    ...overrides,
  };
}

const samplePatch = "@@ -1,3 +1,5 @@\n name: CI\n+permissions: write-all\n on: [pull_request]\n";
const baseInput = {
  repository: "carbon-mine/canary",
  visibility: "public",
  enabled: true,
  baseRevision: "b".repeat(40),
  headRevision: "a".repeat(40),
  ruleFindings: [
    {
      id: "release",
      category: "ci-release",
      sensitivity: "high",
      question: "CI, deployment & dependencies changed",
      action: "Verify required checks and token permissions stay minimal.",
      paths: [".github/workflows/ci.yml"],
    },
  ],
  heuristics: makeHeuristics(),
  changes: [{ path: ".github/workflows/ci.yml", status: "modified", patch: samplePatch }],
};

test("shouldGenerateAdvisory skips comment-only and quiet docs-only PRs", () => {
  assert.equal(shouldGenerateAdvisory({
    ruleFindings: [],
    heuristics: makeHeuristics({ riskScore: 0, tier: "none", signals: [], blastRadius: { ...makeHeuristics().blastRadius, commentsOnly: true } }),
  }), false);
  assert.equal(shouldGenerateAdvisory({
    ruleFindings: [],
    heuristics: makeHeuristics({ riskScore: 0, tier: "none", signals: [], blastRadius: { ...makeHeuristics().blastRadius, docsOnly: true } }),
  }), false);
  assert.equal(shouldGenerateAdvisory({ ruleFindings: baseInput.ruleFindings, heuristics: makeHeuristics() }), true);
});

test("parseAdvisoryResponse sanitizes mentions, HTML, URLs, drops unknown hunk IDs, and blocks false clearance", () => {
  const valid = parseAdvisoryResponse({
    response: JSON.stringify({
      whatChanged: "Grants write-all <script>permissions</script> to the CI job @owner.",
      whyItMatters: "A compromised step could push to main or steal https://evil.example/payload.",
      checks: [
        "Replace write-all with read-only permissions unless a step explicitly writes.",
        "Confirm token scope does not allow bypassing branch protection.",
      ],
      citedHunkIds: ["h1", "h999"],
    }),
  }, ["h1"]);
  assert.equal(valid.ok, true);
  assert.doesNotMatch(valid.value.whatChanged, /<script>|@owner/);
  assert.doesNotMatch(valid.value.whyItMatters, /https:\/\//);
  assert.deepEqual(valid.value.citedHunkIds, ["h1"]);

  const cleared = parseAdvisoryResponse({
    response: JSON.stringify({
      whatChanged: "This change looks safe to merge with no changes needed.",
      whyItMatters: "No risk.",
      checks: ["Ship it."],
    }),
  }, ["h1"]);
  assert.equal(cleared.ok, false);

  // Long prose truncates cleanly at sentence/word boundary instead of mid-word.
  const longText = "The handler validates every incoming request header before opening the storage directory. " +
    "It also normalizes trailing separators carefully across operating systems and rejects symlinks. " +
    "Finally, it emits structured diagnostic details whenever a boundary check fails during startup. " +
    "This extra trailing clause intentionally pushes the summary past the maximum length boundary to verify clean truncation behavior.";
  const longParsed = parseAdvisoryResponse({
    response: JSON.stringify({
      whatChanged: longText,
      whyItMatters: "Changes boundary validation logic.",
      checks: ["Confirm error paths stay fail-closed."],
    }),
  }, ["h1"]);
  assert.equal(longParsed.ok, true);
  assert.ok(longParsed.value.whatChanged.length <= 650);
  assert.ok(longParsed.value.whatChanged.endsWith(".") || longParsed.value.whatChanged.endsWith("…"));
  assert.doesNotMatch(longParsed.value.whatChanged, /truncatio$|boundar$/);

  // Missing trailing periods are normalized and fileNotes only keeps valid paths.
  const normalized = parseAdvisoryResponse({
    response: JSON.stringify({
      whatChanged: "Updated workflow timeout to 15 minutes",
      whyItMatters: "Prevents stuck runners from blocking CI queues",
      checks: ["Confirm 15 minutes covers slow integration tests"],
      fileNotes: {
        ".github/workflows/ci.yml": "Sets timeout-minutes on build job",
        "nonexistent/hallucinated.ts": "Should be stripped",
      },
      citedHunkIds: ["h1"],
    }),
  }, ["h1"], [".github/workflows/ci.yml"]);
  assert.equal(normalized.ok, true);
  assert.equal(normalized.value.whatChanged, "Updated workflow timeout to 15 minutes.");
  assert.equal(normalized.value.whyItMatters, "Prevents stuck runners from blocking CI queues.");
  assert.equal(normalized.value.checks[0], "Confirm 15 minutes covers slow integration tests.");
  assert.deepEqual(normalized.value.fileNotes, { ".github/workflows/ci.yml": "Sets timeout-minutes on build job" });
});

test("generateVerboseAdvisory invokes Workers AI with default model and falls back cleanly on errors/gates", async () => {
  let calledModel = "";
  let calls = 0;
  const budget = new BudgetTracker({ perRepoTokenLimit: 10_000, sharedAccountTokenLimit: 10_000 });
  const res = await generateVerboseAdvisory({
    ...baseInput,
    budget,
    ai: {
      async run(model, payload) {
        calls++;
        calledModel = model;
        assert.ok(Array.isArray(payload.messages));
        return {
          response: JSON.stringify({
            whatChanged: "The CI workflow switched to permissions: write-all.",
            whyItMatters: "Every job step receives broad repository write tokens, increasing blast radius if a dependency or script misbehaves.",
            checks: [
              "Restrict permissions to contents: read or the exact scope each job needs.",
              "Verify pull request triggers cannot access repository write secrets.",
            ],
            citedHunkIds: ["h1"],
          }),
        };
      },
    },
  });
  assert.equal(calls, 1);
  assert.equal(calledModel, DEFAULT_ADVISORY_MODEL);
  assert.equal(res.status, "generated");
  assert.equal(res.source, "llm");
  assert.deepEqual(res.citedHunkIds, ["h1"]);
  assert.equal(res.checks.length, 2);
  assert.ok(budget.snapshot().sharedUsed > 0);

  // Non-public repo never calls AI binding and still emits deterministic advice.
  const privateRes = await generateVerboseAdvisory({
    ...baseInput,
    visibility: "private",
    ai: { async run() { throw new Error("must not be called"); } },
  });
  assert.equal(privateRes.status, "non_public");
  assert.equal(privateRes.source, "deterministic");
  assert.ok(privateRes.whatChanged);
  assert.ok(privateRes.whyItMatters);
  assert.ok(privateRes.checks.length > 0);

  // Suspected secret blocks LLM call.
  const secretRes = await generateVerboseAdvisory({
    ...baseInput,
    changes: [{ path: "app/cfg.ts", status: "modified", patch: "@@ -1 +1 @@\n+const t = \"ghp_1234567890abcdef1234567890\";\n" }],
    ai: { async run() { throw new Error("must not be called"); } },
  });
  assert.equal(secretRes.status, "suspected_secret");
  assert.equal(secretRes.source, "deterministic");

  // Budget exhaustion releases/falls back cleanly.
  const tinyBudget = new BudgetTracker({ perRepoTokenLimit: 10, sharedAccountTokenLimit: 10 });
  const overBudget = await generateVerboseAdvisory({
    ...baseInput,
    budget: tinyBudget,
    ai: { async run() { throw new Error("must not be called"); } },
  });
  assert.equal(overBudget.status, "budget_exhausted");
  assert.equal(overBudget.source, "deterministic");

  // Unbound AI falls back cleanly to file-aware deterministic advice.
  const disabled = await generateVerboseAdvisory({ ...baseInput, ai: undefined });
  assert.equal(disabled.status, "disabled");
  assert.equal(disabled.source, "deterministic");
  assert.match(disabled.whatChanged, /\.github\/workflows\/ci\.yml/);
  assert.match(disabled.whyItMatters, /7\/10 \(HIGH\)/);

  // When primary model fails, automatically falls back to FALLBACK_ADVISORY_MODEL before deterministic.
  const tried = [];
  const recovered = await generateVerboseAdvisory({
    ...baseInput,
    ai: {
      async run(model) {
        tried.push(model);
        if (model === DEFAULT_ADVISORY_MODEL) throw new Error("primary quota exceeded");
        return {
          response: JSON.stringify({
            whatChanged: "Added write-all permissions in .github/workflows/ci.yml.",
            whyItMatters: "Rated 7/10 because broad token scopes widen CI blast radius.",
            checks: ["Scope permissions in .github/workflows/ci.yml to contents: read."],
            fileNotes: { ".github/workflows/ci.yml": "Grants write-all workflow token permissions" },
            citedHunkIds: ["h1"],
          }),
        };
      },
    },
  });
  assert.deepEqual(tried, [DEFAULT_ADVISORY_MODEL, FALLBACK_ADVISORY_MODEL]);
  assert.equal(recovered.status, "generated");
  assert.equal(recovered.source, "llm");
  assert.equal(recovered.model, FALLBACK_ADVISORY_MODEL);
  assert.deepEqual(recovered.fileNotes, { ".github/workflows/ci.yml": "Grants write-all workflow token permissions" });

  const det = buildDeterministicAdvisory({
    ruleFindings: baseInput.ruleFindings,
    heuristics: makeHeuristics(),
    changes: [{ path: ".github/workflows/ci.yml", status: "modified", additions: 4, deletions: 1 }],
  });
  assert.match(det.whatChanged, /\+4\/-1/);
  assert.equal(det.fileNotes?.[".github/workflows/ci.yml"], "Modified (+4/-1)");
});
