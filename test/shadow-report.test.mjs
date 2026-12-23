import assert from "node:assert/strict";
import test from "node:test";
import { assessmentCapture, shadowReport } from "../scripts/shadow-report.mjs";

const repository = "carbon-mine/example-panel";
const policy = "d".repeat(40);
const head = "a".repeat(40);
const base = "b".repeat(40);
const entry = { event: "assessment", repository, policyRevision: policy, pr: 12, head, base,
  mode: "shadow", draft: false, observedAt: 2000, complete: true, filesRead: 3, filesExpected: 3,
  elapsedMs: 12, rules: ["workflow"] };
const pull = { state: "open", draft: false, number: 12, head: { sha: head }, base: { sha: base } };

test("shadow report only uses current complete or partial evidence from the selected policy", async () => {
  const entries = [
    entry,
    { ...entry, observedAt: 1000, rules: [] },
    { ...entry, pr: 13 },
    { ...entry, pr: 14 },
    { ...entry, pr: 15, head: "c".repeat(40) },
    { ...entry, repository: "carbon-mine/canary", observedAt: 3000, rules: [] },
    { ...entry, policyRevision: "e".repeat(40), observedAt: 3000, rules: [] },
    { ...entry, mode: "comments", observedAt: 3000, rules: [] },
    { ...entry, base: "f".repeat(40), observedAt: 3000, rules: [] },
    { ...entry, pr: 16, complete: false, filesRead: 2, elapsedMs: 120_000 },
    { ...entry, pr: 17, elapsedMs: 150_000 },
    { event: "assessment_stale", repository },
    { event: "assessment_retry", repository },
  ];
  const report = await shadowReport(entries.map(item => JSON.stringify(item)), { repository, policy,
    pulls: [pull, { ...pull, number: 13, state: "closed" }, { ...pull, number: 14, draft: true },
      { ...pull, number: 15 }, { ...pull, number: 16 }, { ...pull, number: 17 }] });
  assert.equal(report.openNonDraft, 4);
  assert.equal(report.currentAssessments, 3);
  assert.equal(report.superseded, 1);
  assert.equal(report.retries, 1);
  assert.deepEqual(report.withinTwoMinutes, { count: 2, total: 3, fraction: 2 / 3 });
  assert.deepEqual(report.assessments.map(item => [item.number, item.complete, item.rules]),
    [[12, true, ["workflow"]], [16, false, ["workflow"]], [17, true, ["workflow"]]]);
  assert.equal(report.assessments[0].observedAt, 2000);
});

test("shadow report reports null fraction when there are no matching assessments", async () => {
  const report = await shadowReport([], { repository, policy, pulls: [] });
  assert.deepEqual(report.withinTwoMinutes, { count: 0, total: 0, fraction: null });
});

test("malformed local captures fail with a line number", async () => {
  await assert.rejects(shadowReport(["", "not JSON"], { repository, policy, pulls: [] }), /line 2/);
});

test("capture keeps assessment metadata from concatenated Wrangler JSON objects", async () => {
  const invocation = { eventTimestamp: 42, event: { request: { headers: { private: "fixture" } } }, logs: [
    { message: ["log without evidence"] }, { message: [JSON.stringify({ ...entry, patch: "fixture" })] },
  ] };
  const lines = ["Wrangler banner", ...JSON.stringify(invocation, null, 2).split("\n"), JSON.stringify(invocation)];
  const records = [];
  for await (const line of assessmentCapture(lines)) records.push(JSON.parse(line));
  assert.equal(records.length, 2);
  for (const record of records) assert.deepEqual(record, { ...entry, observedAt: 42 });
});
