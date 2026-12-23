import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compareVariants, parseJsonl } from "../scripts/eval-compare.mjs";

const dataset = [
  // policy-aware on calibration: 1 routine TN, 1 missed-by-rules owner TP, 1 false positive,
  // 1 abstention on owner case, 1 false negative, 1 missing call, 1 error call
  {
    id: "case-routine-tn",
    partition: "calibration",
    category: "docs",
    expectedOwner: false,
    rulesFlagged: false,
    variant: "policy-aware",
    status: "ok",
    predictedOwner: false,
    latencyMs: 100,
    inputTokens: 400,
    costUsd: 0.01,
  },
  {
    id: "case-owner-added",
    partition: "calibration",
    category: "authz",
    expectedOwner: true,
    rulesFlagged: false,
    variant: "policy-aware",
    status: "ok",
    predictedOwner: true,
    unsupportedReferences: 2,
    latencyMs: 200,
    inputTokens: 600,
    costUsd: 0.02,
  },
  {
    id: "case-routine-fp",
    partition: "calibration",
    category: "docs",
    expectedOwner: false,
    rulesFlagged: false,
    variant: "policy-aware",
    status: "ok",
    predictedOwner: true,
    latencyMs: 300,
    inputTokens: 500,
    costUsd: 0.015,
  },
  {
    id: "case-owner-abstain",
    partition: "calibration",
    category: "contract",
    expectedOwner: true,
    rulesFlagged: false,
    variant: "policy-aware",
    status: "ok",
    abstained: true,
    latencyMs: 150,
    inputTokens: 450,
    costUsd: 0.01,
  },
  {
    id: "case-owner-fn",
    partition: "calibration",
    category: "release-gate",
    expectedOwner: true,
    rulesFlagged: false,
    variant: "policy-aware",
    status: "ok",
    predictedOwner: false,
    latencyMs: 250,
    inputTokens: 550,
    costUsd: 0.015,
  },
  {
    id: "case-routine-missing",
    partition: "calibration",
    category: "docs",
    expectedOwner: false,
    rulesFlagged: false,
    variant: "policy-aware",
    status: "missing",
  },
  {
    id: "case-owner-error",
    partition: "calibration",
    category: "authz",
    expectedOwner: true,
    rulesFlagged: false,
    variant: "policy-aware",
    status: "error",
  },
  // rules baseline on blind partition
  {
    id: "blind-owner-missed",
    partition: "blind",
    category: "authz",
    expectedOwner: true,
    rulesFlagged: false,
    variant: "rules",
    status: "ok",
    predictedOwner: false,
  },
  {
    id: "blind-owner-caught",
    partition: "blind",
    category: "ci-release",
    expectedOwner: true,
    rulesFlagged: true,
    variant: "rules",
    status: "ok",
    predictedOwner: true,
  },
  // diff-only on blind partition (no routine cases -> falseAlarmsPer100Routine is null)
  {
    id: "blind-owner-missed",
    partition: "blind",
    category: "authz",
    expectedOwner: true,
    rulesFlagged: false,
    variant: "diff-only",
    status: "ok",
    predictedOwner: true,
    unsupportedReferences: 1,
    latencyMs: 400,
    inputTokens: 700,
    costUsd: 0.03,
  },
];

test("compareVariants computes exact counts, denominators, and separates missing/error and abstentions", () => {
  const summary = compareVariants(dataset);

  assert.equal(summary.totalRecords, 10);
  assert.equal(summary.partitions.calibration.totalRecords, 7);
  assert.equal(summary.partitions.blind.totalRecords, 3);

  const policyAware = summary.variants["policy-aware"];
  assert.equal(policyAware.totalCases, 7);
  assert.equal(policyAware.evaluated, 5);
  assert.equal(policyAware.missingOrError, 2);
  assert.equal(policyAware.abstained, 1);
  assert.equal(policyAware.ownerTotal, 3);
  assert.equal(policyAware.routineTotal, 2);
  assert.equal(policyAware.truePositives, 1);
  assert.equal(policyAware.falsePositives, 1);
  assert.equal(policyAware.trueNegatives, 1);
  assert.equal(policyAware.falseNegatives, 1);
  assert.equal(policyAware.addedTrueOwnerOverRules, 1);
  assert.equal(policyAware.falseAlarmsPer100Routine, 50);
  assert.deepEqual(policyAware.missedCategories, { "release-gate": 1 });
  assert.equal(policyAware.unsupportedReferences, 2);
  assert.equal(policyAware.avgLatencyMs, 200);
  assert.equal(policyAware.totalInputTokens, 2500);
  assert.equal(policyAware.totalCostUsd, 0.07);

  // Confirm missing/error calls were NOT counted in TN/FN or missedCategories
  assert.equal(policyAware.trueNegatives + policyAware.falsePositives + policyAware.truePositives + policyAware.falseNegatives + policyAware.abstained, policyAware.evaluated);
  assert.equal(policyAware.evaluated + policyAware.missingOrError, policyAware.totalCases);

  // Confirm blind partition isolates metrics and handles zero routine denominator
  const blindDiffOnly = summary.partitions.blind.variants["diff-only"];
  assert.equal(blindDiffOnly.totalCases, 1);
  assert.equal(blindDiffOnly.routineTotal, 0);
  assert.equal(blindDiffOnly.falseAlarmsPer100Routine, null);
  assert.equal(blindDiffOnly.addedTrueOwnerOverRules, 1);
  assert.equal(blindDiffOnly.unsupportedReferences, 1);
  assert.equal(blindDiffOnly.avgLatencyMs, 400);
  assert.equal(blindDiffOnly.totalInputTokens, 700);
  assert.equal(blindDiffOnly.totalCostUsd, 0.03);

  const blindRules = summary.partitions.blind.variants.rules;
  assert.equal(blindRules.truePositives, 1);
  assert.equal(blindRules.falseNegatives, 1);
  assert.equal(blindRules.addedTrueOwnerOverRules, 0);
  assert.deepEqual(blindRules.missedCategories, { authz: 1 });
  assert.equal(blindRules.avgLatencyMs, null);
});

test("parseJsonl rejects malformed JSONL and invalid enums with exact line numbers", () => {
  const validLine = JSON.stringify(dataset[0]);

  assert.throws(
    () => parseJsonl(`${validLine}\n\n{not json}`),
    /line 3/,
  );
  assert.throws(
    () => parseJsonl(`${validLine}\n${JSON.stringify({ ...dataset[1], variant: "unknown-variant" })}`),
    /variant.*line 2/,
  );
  assert.throws(
    () => parseJsonl(`${validLine}\n${JSON.stringify({ ...dataset[1], status: "timeout" })}`),
    /status.*line 2/,
  );
  assert.throws(
    () => parseJsonl(`${validLine}\n${JSON.stringify({ ...dataset[1], partition: "validation" })}`),
    /partition.*line 2/,
  );
  assert.throws(
    () => parseJsonl(JSON.stringify({ ...dataset[0], predictedOwner: undefined })),
    /predictedOwner.*line 1/,
  );
});

test("compareVariants rejects duplicate evaluations for the same partition, id, and variant", () => {
  assert.throws(
    () => compareVariants([dataset[0], dataset[0]]),
    /Duplicate evaluation/,
  );
});

test("CLI outputs structured JSON summary and fails on malformed JSONL", () => {
  const dir = mkdtempSync(join(tmpdir(), "canary-eval-compare-"));
  try {
    const validFile = join(dir, "results.jsonl");
    writeFileSync(validFile, dataset.map(r => JSON.stringify(r)).join("\n") + "\n", "utf8");
    const ok = spawnSync(process.execPath, ["scripts/eval-compare.mjs", validFile], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    const parsed = JSON.parse(ok.stdout);
    assert.equal(parsed.totalRecords, 10);
    assert.equal(parsed.variants["policy-aware"].addedTrueOwnerOverRules, 1);

    const badFile = join(dir, "bad.jsonl");
    writeFileSync(badFile, `${JSON.stringify(dataset[0])}\nnot-json\n`, "utf8");
    const bad = spawnSync(process.execPath, ["scripts/eval-compare.mjs", badFile], { encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /line 2/);
    assert.equal(bad.stdout, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
