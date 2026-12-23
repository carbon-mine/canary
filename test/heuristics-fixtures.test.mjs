import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { evaluate } from "../dist/policy.js";
import { analyzeDiff } from "../dist/heuristics.js";
import { buildDeterministicAdvisory, shouldGenerateAdvisory } from "../dist/advisory.js";
import { renderComment } from "../dist/comment.js";
import { renderBannerSvg } from "../dist/art.js";

const load = (name) => JSON.parse(readFileSync(`test/fixtures/heuristics/${name}.json`, "utf8"));

test("multi-signal heuristic fixtures match expected dampening, severity, and escalation behavior", () => {
  const commentOnly = load("comment-only");
  const commentRes = analyzeDiff(commentOnly.changes, { ruleFindings: evaluate(commentOnly.changes) });
  assert.equal(commentRes.blastRadius.commentsOnly, true);
  assert.equal(commentRes.riskScore, 1);
  assert.equal(commentRes.tier, "low");
  assert.equal(commentRes.shouldEscalateToModel, false);
  assert.ok(commentRes.dampening.includes("comments_only_dampened"));

  const testOnly = load("test-only");
  const testRes = analyzeDiff(testOnly.changes, { ruleFindings: evaluate(testOnly.changes) });
  assert.equal(testRes.blastRadius.testsOnly, true);
  assert.ok(testRes.riskScore <= 3, `expected low score (1-3) for test-only fixture, got ${testRes.riskScore}`);
  assert.equal(testRes.signals.length, 0);

  const workflow = load("workflow-escalation");
  const wfFindings = evaluate(workflow.changes);
  const wfRes = analyzeDiff(workflow.changes, { ruleFindings: wfFindings });
  assert.ok(wfFindings.some(f => f.id === "release"));
  assert.equal(wfRes.tier, "critical");
  assert.ok(wfRes.riskScore >= 9 && wfRes.riskScore <= 10);
  const wfIds = new Set(wfRes.signals.map(s => s.id));
  assert.ok(wfIds.has("workflow-pull-request-target"));
  assert.ok(wfIds.has("workflow-write-all"));
  assert.ok(wfIds.has("workflow-unpinned-action"));
  assert.ok(wfIds.has("workflow-expression-injection"));
  const wfAdvice = buildDeterministicAdvisory({ ruleFindings: wfFindings, heuristics: wfRes });
  const wfComment = renderComment({
    repository: workflow.repository,
    pr: workflow.pr,
    head: workflow.head,
    base: workflow.base,
    draft: false,
    complete: true,
    findings: wfFindings,
    heuristics: wfRes,
    advisory: wfAdvice,
  }, false);
  assert.match(wfComment, /risk=/);
  assert.match(wfComment, /#### Review advice/);
  assert.match(wfComment, /\*\*What changed:\*\*/);
  assert.match(wfComment, /\*\*Why it matters:\*\*/);
  assert.match(wfComment, /\*\*What to check:\*\*/);
  assert.match(wfComment, /#### Heuristic signals/);
  assert.match(wfComment, /Workflow uses pull_request_target trigger/);
  assert.doesNotMatch(wfComment, /panel-canary|canary-panel|carbon-canary/i);

  const sqli = load("sql-injection-unruled");
  const sqliFindings = evaluate(sqli.changes);
  assert.equal(sqliFindings.length, 0, "app/search.ts is outside selfPolicy path rules");
  const sqliRes = analyzeDiff(sqli.changes, { ruleFindings: sqliFindings });
  assert.equal(sqliRes.tier, "critical");
  assert.ok(sqliRes.signals.some(s => s.id === "sql-injection"));
  assert.equal(shouldGenerateAdvisory({ ruleFindings: sqliFindings, heuristics: sqliRes }), true);

  const refactor = load("ambiguous-refactor");
  const refFindings = evaluate(refactor.changes);
  const refRes = analyzeDiff(refactor.changes, { ruleFindings: refFindings });
  assert.equal(refRes.blastRadius.testDelta, "missing");
  assert.equal(refRes.shouldEscalateToModel, true);
  assert.ok(refRes.escalationReasons.includes("cross_layer_missing_tests"));
});

test("renderBannerSvg renders optional 1-10 risk score chip without breaking XML structure", () => {
  const svg = renderBannerSvg({
    state: "flagged",
    sensitivity: "critical",
    readiness: "needs-review",
    findingsCount: 2,
    riskScore: 9,
  });
  assert.match(svg, /RISK 9\/10/);
  assert.match(svg, /risk 9 of 10/);
  assert.doesNotMatch(svg, /<script|<foreignObject/i);
});
