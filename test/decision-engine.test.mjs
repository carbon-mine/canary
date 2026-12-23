import assert from "node:assert/strict";
import { test } from "node:test";
import { CLEF_MODEL } from "../dist/clef-replay.js";
import { BudgetTracker } from "../dist/context.js";
import {
  createClefAiAdapter,
  DEFAULT_APPROVED_PROVIDERS,
  runHybridAssessment,
} from "../dist/decision-engine.js";

const BASE_REV = "1".repeat(40);
const HEAD_REV = "2".repeat(40);

const SAMPLE_PATCH = "@@ -1,3 +1,3 @@\n export function allow(role) {\n-  return role === 'admin';\n+  return role === 'admin' || role === 'editor';\n }";

function makeHeuristics(overrides = {}) {
  const blastRadius = {
    filesChanged: 1,
    filesWithPatch: 1,
    patchCoverage: "complete",
    subsystems: ["auth"],
    layers: ["src"],
    codeAdditions: 1,
    codeDeletions: 1,
    churn: 2,
    renamedCount: 0,
    deletedCount: 0,
    testsChanged: 0,
    testDelta: "missing",
    commentOnlyFiles: 0,
    docsOnly: false,
    testsOnly: false,
    commentsOnly: false,
    ...(overrides.blastRadius ?? {}),
  };
  return {
    version: "4",
    riskScore: 5,
    tier: "medium",
    signals: [
      {
        id: "auth-guard",
        category: "permissions",
        severity: "medium",
        weight: 24,
        title: "Authorization condition modified",
        action: "Verify role checks remain minimal.",
        paths: ["src/auth.ts"],
        matchCount: 1,
      },
    ],
    dampening: [],
    shouldEscalateToModel: true,
    escalationReasons: ["ambiguous_risk_band"],
    suppressedFindingsCount: 0,
    ...overrides,
    blastRadius,
  };
}

function makeChange(overrides = {}) {
  return {
    path: "src/auth.ts",
    status: "modified",
    patch: SAMPLE_PATCH,
    additions: 1,
    deletions: 1,
    ...overrides,
  };
}

function makeClefResponse({
  choice = "owner",
  probability = 0.91,
  evidenceIds = ["h1"],
  inputTokens = 180,
} = {}) {
  return {
    model: "clef-2",
    answers: {
      owner_review: {
        type: "choice",
        choice,
        probabilities: { [choice]: probability },
        ...(evidenceIds !== undefined ? { evidence_ids: evidenceIds } : {}),
      },
    },
    usage: { input_tokens: inputTokens },
  };
}

function makeAdapter(fn) {
  let calls = 0;
  let lastRequest = undefined;
  return {
    adapter: {
      provider: "cloudflare-clef-2",
      model: "clef-2",
      async run(request) {
        calls += 1;
        lastRequest = request;
        return fn(request);
      },
    },
    get calls() {
      return calls;
    },
    get lastRequest() {
      return lastRequest;
    },
  };
}

function baseInput(overrides = {}) {
  return {
    repository: "org/repo",
    visibility: "public",
    inferenceEnabled: true,
    provider: "cloudflare-clef-2",
    baseRevision: BASE_REV,
    headRevision: HEAD_REV,
    fresh: true,
    ruleFindings: [],
    heuristics: makeHeuristics(),
    changes: [makeChange()],
    ...overrides,
  };
}

test("skips adapter when shouldEscalateToModel is false", async () => {
  const spy = makeAdapter(() => makeClefResponse());
  const result = await runHybridAssessment(
    baseInput({
      heuristics: makeHeuristics({
        riskScore: 2,
        tier: "low",
        signals: [],
        shouldEscalateToModel: false,
        escalationReasons: [],
      }),
      adapter: spy.adapter,
    }),
  );

  assert.equal(spy.calls, 0);
  assert.equal(result.escalated, false);
  assert.equal(result.model.status, "not_escalated");
  assert.equal(result.combined.action, "silent");
  assert.equal(result.effectiveRiskScore, 2);
  assert.equal(result.effectiveSensitivity, "low");
});

test("skips adapter when inference is disabled, repo is non-public, provider is unapproved, or adapter missing", async () => {
  const spy = makeAdapter(() => makeClefResponse());

  const disabled = await runHybridAssessment(
    baseInput({ inferenceEnabled: false, adapter: spy.adapter }),
  );
  assert.equal(disabled.model.status, "disabled");
  assert.equal(disabled.escalated, false);

  for (const visibility of ["private", "unknown"]) {
    const nonPublic = await runHybridAssessment(
      baseInput({ visibility, adapter: spy.adapter }),
    );
    assert.equal(nonPublic.model.status, "non_public");
    assert.equal(nonPublic.escalated, false);
  }

  const unapproved = await runHybridAssessment(
    baseInput({
      provider: "gemini-decision-2",
      approvedProviders: DEFAULT_APPROVED_PROVIDERS,
      adapter: spy.adapter,
    }),
  );
  assert.equal(unapproved.model.status, "unapproved_provider");
  assert.equal(unapproved.escalated, false);
  assert.equal(unapproved.combined.action, "incomplete");

  const unapprovedAdapter = await runHybridAssessment(
    baseInput({
      provider: "cloudflare-clef-2",
      approvedProviders: ["cloudflare-clef-2"],
      adapter: {
        provider: "gemini-decision-2",
        model: "gemini-decision-2",
        async run() {
          throw new Error("should not be called");
        },
      },
    }),
  );
  assert.equal(unapprovedAdapter.model.status, "unapproved_provider");
  assert.equal(unapprovedAdapter.escalated, false);

  const noAdapter = await runHybridAssessment(baseInput({ adapter: undefined }));
  assert.equal(noAdapter.model.status, "disabled");
  assert.equal(noAdapter.escalated, false);

  assert.equal(spy.calls, 0);
});

test("blocks suspected secrets in diff hunks before calling adapter", async () => {
  const spy = makeAdapter(() => makeClefResponse());
  const secretPatch =
    "@@ -1,2 +1,2 @@\n-const token = '';\n+const token = 'ghp_1234567890abcdefghij';";

  const result = await runHybridAssessment(
    baseInput({
      changes: [makeChange({ path: "src/config.ts", patch: secretPatch })],
      adapter: spy.adapter,
    }),
  );

  assert.equal(spy.calls, 0);
  assert.equal(result.escalated, false);
  assert.equal(result.model.status, "suspected_secret");
  assert.equal(result.combined.action, "incomplete");
});

test("handles budget exhaustion, releases on throw or malformed output, and commits actual tokens on success", async () => {
  const tinyBudget = new BudgetTracker({
    perRepoTokenLimit: 10,
    sharedAccountTokenLimit: 10,
  });
  const spyBlocked = makeAdapter(() => makeClefResponse());
  const exhausted = await runHybridAssessment(
    baseInput({ budget: tinyBudget, adapter: spyBlocked.adapter }),
  );
  assert.equal(spyBlocked.calls, 0);
  assert.equal(exhausted.escalated, false);
  assert.equal(exhausted.model.status, "budget_exhausted");
  assert.equal(exhausted.combined.action, "incomplete");
  assert.deepEqual(tinyBudget.snapshot(), {
    sharedUsed: 0,
    sharedReserved: 0,
    repos: {},
  });

  const throwBudget = new BudgetTracker({
    perRepoTokenLimit: 2000,
    sharedAccountTokenLimit: 2000,
  });
  const spyThrow = makeAdapter(() => {
    throw new Error("worker AI timeout");
  });
  const unavailable = await runHybridAssessment(
    baseInput({ budget: throwBudget, adapter: spyThrow.adapter }),
  );
  assert.equal(spyThrow.calls, 1);
  assert.equal(unavailable.escalated, true);
  assert.equal(unavailable.model.status, "unavailable");
  assert.equal(unavailable.combined.action, "incomplete");
  assert.equal(throwBudget.snapshot().sharedUsed, 0);
  assert.equal(throwBudget.snapshot().sharedReserved, 0);

  const malformedBudget = new BudgetTracker({
    perRepoTokenLimit: 2000,
    sharedAccountTokenLimit: 2000,
  });
  const spyMalformed = makeAdapter(() => ({ model: "clef-2", answers: {} }));
  const malformed = await runHybridAssessment(
    baseInput({ budget: malformedBudget, adapter: spyMalformed.adapter }),
  );
  assert.equal(spyMalformed.calls, 1);
  assert.equal(malformed.escalated, true);
  assert.equal(malformed.model.status, "malformed");
  assert.equal(malformed.combined.action, "incomplete");
  assert.equal(malformedBudget.snapshot().sharedUsed, 0);
  assert.equal(malformedBudget.snapshot().sharedReserved, 0);

  const okBudget = new BudgetTracker({
    perRepoTokenLimit: 2000,
    sharedAccountTokenLimit: 2000,
  });
  const spyOk = makeAdapter(() =>
    makeClefResponse({ choice: "owner", probability: 0.87, evidenceIds: ["h1"], inputTokens: 123 }),
  );
  const completed = await runHybridAssessment(
    baseInput({ budget: okBudget, adapter: spyOk.adapter }),
  );
  assert.equal(spyOk.calls, 1);
  assert.equal(completed.escalated, true);
  assert.equal(completed.model.status, "completed");
  assert.equal(completed.model.choice, "owner");
  assert.equal(completed.model.probability, 0.87);
  assert.deepEqual(completed.model.evidenceIds, ["h1"]);
  assert.equal(completed.model.inputTokens, 123);
  assert.equal(completed.combined.action, "flag_semantic");
  assert.equal(okBudget.snapshot().sharedUsed, 123);
  assert.equal(okBudget.snapshot().sharedReserved, 0);
  assert.equal(okBudget.snapshot().repos["org/repo"].used, 123);
  assert.ok(spyOk.lastRequest.state.policy);
  assert.doesNotMatch(spyOk.lastRequest.state.policy, /role === 'editor'/);
});

test("rejects foreign or fabricated hunk IDs as malformed and releases budget", async () => {
  const budget = new BudgetTracker({
    perRepoTokenLimit: 2000,
    sharedAccountTokenLimit: 2000,
  });
  const spy = makeAdapter(() =>
    makeClefResponse({
      choice: "owner",
      probability: 0.95,
      evidenceIds: ["h99"],
      inputTokens: 200,
    }),
  );

  const result = await runHybridAssessment(
    baseInput({ budget, adapter: spy.adapter }),
  );

  assert.equal(result.escalated, true);
  assert.equal(result.model.status, "malformed");
  assert.match(result.model.detail, /Unknown Clef evidence ID/);
  assert.equal(result.combined.action, "incomplete");
  assert.equal(budget.snapshot().sharedUsed, 0);
  assert.equal(budget.snapshot().sharedReserved, 0);
});

test("never lets routine, unknown, or unavailable model lower explicit rule findings or high/critical heuristics", async () => {
  const ruleFinding = {
    id: "github-access",
    category: "permissions",
    sensitivity: "critical",
    question: "GitHub access changed",
    paths: ["src/github.ts"],
  };

  for (const response of [
    makeClefResponse({ choice: "routine", probability: 0.99, evidenceIds: ["h1"] }),
    makeClefResponse({ choice: "unknown", probability: 0.6, evidenceIds: [] }),
  ]) {
    const spy = makeAdapter(() => response);
    const ruled = await runHybridAssessment(
      baseInput({
        ruleFindings: [ruleFinding],
        heuristics: makeHeuristics({ tier: "medium", riskScore: 5 }),
        adapter: spy.adapter,
      }),
    );
    assert.equal(ruled.combined.action, "flag_rules");
    assert.equal(ruled.effectiveRiskScore, 5);
    assert.equal(ruled.effectiveSensitivity, "medium");
  }

  for (const tier of ["high", "critical"]) {
    const score = tier === "critical" ? 9 : 7;
    const routineSpy = makeAdapter(() =>
      makeClefResponse({ choice: "routine", probability: 0.98, evidenceIds: ["h1"] }),
    );
    const routineResult = await runHybridAssessment(
      baseInput({
        ruleFindings: [],
        heuristics: makeHeuristics({ tier, riskScore: score }),
        adapter: routineSpy.adapter,
      }),
    );
    assert.notEqual(routineResult.combined.action, "silent");
    assert.notEqual(routineResult.combined.action, "cleared");
    assert.ok(routineResult.combined.reasons.includes("heuristic_high_risk"));
    assert.equal(routineResult.effectiveRiskScore, score);
    assert.equal(routineResult.effectiveSensitivity, tier);

    const priorCleared = await runHybridAssessment(
      baseInput({
        ruleFindings: [],
        priorSemanticFlag: true,
        heuristics: makeHeuristics({ tier, riskScore: score }),
        adapter: routineSpy.adapter,
      }),
    );
    assert.notEqual(priorCleared.combined.action, "silent");
    assert.notEqual(priorCleared.combined.action, "cleared");
    assert.equal(priorCleared.combined.action, "flag_semantic");
    assert.ok(priorCleared.combined.reasons.includes("heuristic_high_risk"));
    assert.equal(priorCleared.effectiveSensitivity, tier);

    const failSpy = makeAdapter(() => {
      throw new Error("boom");
    });
    const failedResult = await runHybridAssessment(
      baseInput({
        ruleFindings: [],
        heuristics: makeHeuristics({ tier, riskScore: score }),
        adapter: failSpy.adapter,
      }),
    );
    assert.equal(failedResult.combined.action, "incomplete");
    assert.ok(failedResult.combined.reasons.includes("heuristic_high_risk"));
    assert.equal(failedResult.effectiveSensitivity, tier);

    const skippedHigh = await runHybridAssessment(
      baseInput({
        ruleFindings: [],
        heuristics: makeHeuristics({ tier, riskScore: score, shouldEscalateToModel: false }),
      }),
    );
    assert.equal(skippedHigh.combined.action, "flag_semantic");
    assert.ok(skippedHigh.combined.reasons.includes("heuristic_high_risk"));
    assert.equal(skippedHigh.effectiveSensitivity, tier);
  }
});

test("createClefAiAdapter passes CLEF_MODEL and request payload cleanly", async () => {
  const seen = [];
  const adapter = createClefAiAdapter({
    async run(model, input) {
      seen.push({ model, input });
      return makeClefResponse({ choice: "routine", probability: 0.9, evidenceIds: ["h1"], inputTokens: 88 });
    },
  });

  assert.equal(adapter.provider, "cloudflare-clef-2");
  assert.equal(adapter.model, "clef-2");

  const result = await runHybridAssessment(baseInput({ adapter }));
  assert.equal(result.model.status, "completed");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].model, CLEF_MODEL);
  assert.equal(seen[0].input.model, "clef-2");
  assert.equal(seen[0].input.state.evidence[0].id, "h1");
  assert.equal(seen[0].input.state.coverage, "complete");
});

test("marks coverage partial when heuristic blastRadius coverage is partial or context truncates hunks", async () => {
  const spy = makeAdapter(() =>
    makeClefResponse({ choice: "routine", probability: 0.9, evidenceIds: ["h1"], inputTokens: 50 }),
  );
  const partialPatch = await runHybridAssessment(
    baseInput({
      heuristics: makeHeuristics({
        blastRadius: { patchCoverage: "partial" },
      }),
      adapter: spy.adapter,
    }),
  );
  assert.equal(partialPatch.model.coverage, "partial");
  assert.equal(partialPatch.combined.action, "incomplete");

  const longPatch =
    "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n@@ -20,2 +20,2 @@\n-const b = '" +
    "x".repeat(400) +
    "';\n+const b = '" +
    "y".repeat(400) +
    "';";
  const truncated = await runHybridAssessment(
    baseInput({
      changes: [makeChange({ patch: longPatch })],
      maxInputTokens: 200,
      adapter: spy.adapter,
    }),
  );
  assert.equal(truncated.model.status, "completed");
  assert.equal(truncated.model.coverage, "partial");
  assert.ok(Array.isArray(truncated.model.omittedHunkIds));
  assert.ok(truncated.model.omittedHunkIds.length > 0);
  assert.equal(truncated.combined.action, "incomplete");
});

test("discards and refreshes stale snapshots without calling adapter", async () => {
  const spy = makeAdapter(() => makeClefResponse());
  const stale = await runHybridAssessment(
    baseInput({ fresh: false, adapter: spy.adapter }),
  );
  assert.equal(spy.calls, 0);
  assert.equal(stale.escalated, false);
  assert.equal(stale.combined.action, "discard_and_refresh");
});
