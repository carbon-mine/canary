import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { evaluate, selfPolicy } from "../dist/policy.js";
import { marker, renderComment } from "../dist/comment.js";
import { deliveryTarget, validSignature } from "../dist/webhook.js";
import { assessPull } from "../dist/github.js";

const commentArgs = {
  repository: "carbon-mine/canary", pr: 1, head: "a".repeat(40),
  base: "b".repeat(40), draft: false, complete: true,
};

test("policy matches either path of a rename and deduplicates paths", () => {
  const findings = evaluate([
    { path: "notes/ci.yml", previousPath: ".github/workflows/ci.yml" },
    { path: ".github/workflows/ci.yml" },
    { path: ".github/workflows-archive/ci.yml" },
  ]);
  assert.deepEqual(findings.map(f => [f.id, f.paths]), [["release", [".github/workflows/ci.yml"]]]);
  assert.deepEqual(evaluate([{ path: "README.md" }]), []);
});

test("comment states and filenames cannot inject a mention or HTML", () => {
  assert.equal(renderComment({ ...commentArgs, findings: [] }, false), undefined);
  assert.match(renderComment({ ...commentArgs, findings: [] }, true), /Cleared/);
  assert.match(renderComment({ ...commentArgs, findings: [] }, true), /All clear/);
  assert.match(renderComment({ ...commentArgs, findings: [], complete: false, filesRead: 1, filesExpected: 2 }, true), /Incomplete check/);
  assert.match(renderComment({ ...commentArgs, findings: [], complete: false, filesRead: 1, filesExpected: 2 }, true), /1 of 2 files/);
  assert.match(renderComment({ ...commentArgs, findings: [], draft: true }, true), /Paused \(draft\)/);
  const body = renderComment({ ...commentArgs, findings:
    evaluate([{ path: ".github/workflows/<a>@team.yml" }]) }, false);
  assert.ok(body.startsWith(marker));
  assert.match(body, /\/art\/card\.svg\?state=flagged&sensitivity=medium&readiness=needs-review&findings=1&risk=4/);
  assert.match(body, /\/art\/perch\.svg\?state=flagged&sensitivity=medium/);
  assert.doesNotMatch(body, /<a>|@team/);
  assert.doesNotMatch(body, /panel-canary|canary-panel|carbon-canary/i);
  const plain = renderComment({ ...commentArgs, plain: true, findings:
    evaluate([{ path: ".github/workflows/ci.yml" }]) }, false);
  assert.match(plain, /\[####\.\.\.\.\.\.\] 4\/10 MEDIUM/);
  assert.match(plain, /REVIEW/);
  assert.match(plain, /```text/);
  assert.doesNotMatch(plain, /<img /);
});

test("comment folds overflow files beyond 5 into a details disclosure", () => {
  const paths = Array.from({ length: 7 }, (_, i) => ({ path: `.github/workflows/w${i}.yml` }));
  const body = renderComment({ ...commentArgs, findings: evaluate(paths) }, false);
  assert.match(body, /<details><summary>Show 2 more matching files<\/summary>/);
  assert.match(body, /w6\.yml/);
});

test("Panel guidance requires a complete first assessment with a grounded match", () => {
  const panel = { ...commentArgs, repository: "carbon-mine/carbonpanel",
    findings: evaluate([{ path: ".github/workflows/ci.yml" }]) };
  assert.equal(renderComment({ ...panel, complete: false }, false), undefined);
  assert.equal(renderComment({ ...panel, findings: [] }, false), undefined);
  assert.match(renderComment(panel, false), /GitHub checks and branch rules govern merging/);
  assert.match(renderComment({ ...panel, findings: [] }, true), /Cleared/);
  assert.doesNotMatch(renderComment(panel, false), /panel-canary|canary-panel|carbon-canary/i);
});

test("legacy rhetorical Panel prompts normalize to clear declarative copy", () => {
  const mapped = renderComment({
    ...commentArgs,
    repository: "carbon-mine/carbonpanel",
    findings: [
      { id: "ci", sensitivity: "high", paths: [".github/workflows/ci.yml"],
        question: "Does this change who can review, merge, build or publish a release?" },
      { id: "auth", sensitivity: "critical", paths: ["internal/auth/oidc.go"],
        question: "Does this change who can sign in or perform an operation?" },
      { id: "custom", sensitivity: "medium", paths: ["docs/readme.md"],
        question: "Custom rule heading", action: "Check this specific detail." },
    ],
  }, false);
  assert.match(mapped, /#### CI & release workflows changed/);
  assert.match(mapped, /> Verify required checks, token permissions/);
  assert.match(mapped, /#### Authentication & access control changed/);
  assert.match(mapped, /#### Custom rule heading/);
  assert.match(mapped, /> Check this specific detail\./);
  assert.doesNotMatch(mapped, /#### `(?:HIGH|CRITICAL|MEDIUM|LOW)` · /);
  assert.doesNotMatch(mapped, /Does this change who can review/);
});

test("alwaysComment posts honest Checked notice on quiet PRs and Paused notice on drafts", () => {
  const quiet = renderComment({ ...commentArgs, findings: [], alwaysComment: true }, false);
  assert.match(quiet, /Checked — no flagged paths/);
  assert.match(quiet, /Rules only check listed paths/);
  assert.match(quiet, /firstQuiet=1/);
  assert.match(quiet, /\/art\/card\.svg\?state=cleared/);
  assert.match(quiet, /\/art\/perch\.svg\?state=cleared&sensitivity=low/);
  assert.doesNotMatch(quiet, /no sensitivity issues/i);

  const draft = renderComment({ ...commentArgs, findings: [], draft: true, alwaysComment: true }, false);
  assert.match(draft, /Paused \(draft\)/);
  assert.match(draft, /readiness=draft/);
  assert.match(draft, /\/art\/card\.svg\?state=draft/);
  assert.match(draft, /\/art\/perch\.svg\?state=draft&sensitivity=none/);
});

test("compact hunk IDs and decision model confidence render cleanly", () => {
  const body = renderComment({
    ...commentArgs,
    findings: evaluate([{ path: ".github/workflows/ci.yml" }]),
    advisory: {
      status: "generated",
      source: "llm",
      whatChanged: "Updated workflow timeout.",
      whyItMatters: "Prevents hung CI jobs from holding runners.",
      checks: ["Confirm timeout covers worst-case test runs."],
      citedHunkIds: ["h1", "h2", "h3", "h4", "h5", "h6", "h7"],
    },
    decision: {
      escalated: true,
      effectiveRiskScore: 7,
      effectiveSensitivity: "high",
      combined: { action: "flag_rules", reasons: ["explicit_rule_match"], unresolvedPriorSemantic: false },
      model: { status: "completed", choice: "owner", probability: 0.91, confidence: 0.88 },
    },
  }, false);
  assert.match(body, /evidence `h1`, `h2`, `h3`, `h4` \+3 more/);
  assert.match(body, /Flagged for maintainer review \(88% confidence\)/);
  assert.doesNotMatch(body, /`h7`/);

  const lowConf = renderComment({
    ...commentArgs,
    findings: [],
    decision: {
      escalated: true,
      effectiveRiskScore: 4,
      effectiveSensitivity: "medium",
      combined: { action: "flag_semantic", reasons: ["model_owner_review"], unresolvedPriorSemantic: false },
      model: { status: "completed", choice: "owner", probability: 0.42, confidence: 0.21 },
    },
  }, false);
  assert.match(lowConf, /Low-confidence signal — leans maintainer review \(21% confidence\)/);

  const medConf = renderComment({
    ...commentArgs,
    findings: [],
    decision: {
      escalated: true,
      effectiveRiskScore: 5,
      effectiveSensitivity: "medium",
      combined: { action: "flag_semantic", reasons: ["model_owner_review"], unresolvedPriorSemantic: false },
      model: { status: "completed", choice: "owner", probability: 0.68, confidence: 0.64 },
    },
  }, false);
  assert.match(medConf, /Leans maintainer review \(64% confidence\)/);

  // Unavailable decision model must not render noisy 'Unavailable (unavailable)' callouts.
  const unavailableDm = renderComment({
    ...commentArgs,
    findings: evaluate([{ path: ".github/workflows/ci.yml" }]),
    decision: {
      escalated: true,
      effectiveRiskScore: 4,
      effectiveSensitivity: "medium",
      combined: { action: "flag_rules", reasons: ["explicit_rule_match"], unresolvedPriorSemantic: false },
      model: { status: "unavailable" },
    },
  }, false);
  assert.doesNotMatch(unavailableDm, /Unavailable \(unavailable\)/i);

  // Per-file delta, notes, and Other changed files fold render cleanly.
  const withFiles = renderComment({
    ...commentArgs,
    findings: evaluate([{ path: ".github/workflows/ci.yml" }]),
    changes: [
      { path: ".github/workflows/ci.yml", status: "modified", additions: 12, deletions: 3 },
      { path: "src/helper.ts", status: "added", additions: 40, deletions: 0 },
    ],
    advisory: {
      status: "generated",
      source: "llm",
      whatChanged: "Adjusted CI workflow and added helper module.",
      whyItMatters: "Touches CI workflow automation.",
      checks: ["Verify CI steps still run."],
      fileNotes: {
        ".github/workflows/ci.yml": "Updated test runner step",
        "src/helper.ts": "Added formatting helper",
      },
    },
  }, false);
  assert.match(withFiles, /\| File \| Changes \| Summary \| Inspect \|/);
  assert.match(withFiles, /\+12\/-3/);
  assert.match(withFiles, /Updated test runner step/);
  assert.match(withFiles, /<details><summary>Other changed files \(1\)<\/summary>/);
  assert.match(withFiles, /src\/helper\.ts/);
  assert.match(withFiles, /`new`/);

  const ordered = renderComment({
    ...commentArgs,
    findings: [{
      id: "api",
      sensitivity: "high",
      question: "Public API changed",
      paths: [
        "internal/rpc/a_test.go",
        "internal/rpc/b_test.go",
        "internal/rpc/c_test.go",
        "internal/rpc/d_test.go",
        "internal/rpc/e_test.go",
        "internal/rpc/server.go",
      ],
    }],
  }, false);
  const serverIdx = ordered.indexOf("internal/rpc/server.go");
  const detailsIdx = ordered.indexOf("<details>");
  assert.ok(serverIdx > 0 && detailsIdx > 0 && serverIdx < detailsIdx, "production file must appear above collapsed test fold");
});

test("webhook verification fails on a changed payload and unknown scope", async () => {
  const text = '{"example":true}';
  const secret = "test fixture";
  const sig = "sha256=" + createHmac("sha256", secret).update(text).digest("hex");
  assert.equal(await validSignature(new TextEncoder().encode(text), secret, sig), true);
  assert.equal(await validSignature(new TextEncoder().encode(text + " "), secret, sig), false);
  const payload = { installation: { id: 12 }, repository: { id: 34, full_name: "carbon-mine/canary" },
    action: "synchronize", number: 42 };
  const scope = { repositoryId: 34, installationId: 12, fullName: "carbon-mine/canary" };
  assert.deepEqual(deliveryTarget("pull_request", payload, scope), { pr: 42, immediate: false });
  assert.deepEqual(deliveryTarget("pull_request", { ...payload, action: "opened" }, scope), { pr: 42, immediate: true });
  assert.equal(deliveryTarget("pull_request", payload, { ...scope, installationId: 13 }), undefined);
  assert.equal(deliveryTarget("issue_comment", payload, scope), undefined);
  assert.equal(deliveryTarget("pull_request", null, scope), undefined);
});

test("GitHub assessment suppresses stale writes and updates one app-owned comment", async (t) => {
  const pr = { number: 42, state: "open", draft: false, changed_files: 1,
    head: { sha: "a".repeat(40) }, base: { ref: "main", sha: "b".repeat(40) } };
  let pullReads = 0;
  let advanced = true;
  let appComment;
  let writes = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (url, request) => {
    const u = new URL(url);
    if (request.method === "POST" || request.method === "PATCH") {
      writes++;
      appComment = { id: 4, issue_url: "https://api.github.com/repos/carbon-mine/canary/issues/42", user: { login: "canary[bot]", type: "Bot" },
        body: JSON.parse(request.body).body };
      return Response.json(appComment);
    }
    if (u.pathname.endsWith("/pulls/42")) {
      pullReads++;
      return Response.json(advanced && pullReads === 2 ? { ...pr, draft: true } : pr);
    }
    if (u.pathname.endsWith("/files")) return Response.json([{ filename: ".github/workflows/ci.yml" }]);
    if (u.pathname.endsWith("/collaborators")) return Response.json([]);
    if (u.pathname.endsWith("/issues/42/comments")) return Response.json([
      { id: 5, user: { login: "contributor", type: "User" }, body: marker },
      ...(appComment ? [appComment] : []),
    ]);
    throw new Error("Unexpected call to " + u.pathname);
  });
  const input = { repository: "carbon-mine/canary", policy: selfPolicy, token: "fixture", number: 42, mode: "comments", slug: "canary", current: () => true };
  assert.deepEqual(await assessPull(input), { retry: true });
  assert.equal(writes, 0);
  advanced = false;
  assert.equal((await assessPull(input)).commentId, 4);
  assert.equal((await assessPull(input)).commentId, 4);
  assert.equal(writes, 1);
  assert.ok(fetch.mock.callCount() > 0);
});

test("shadow file pagination stops when the work is superseded", async (t) => {
  const pr = { number: 42, state: "open", draft: false, changed_files: 2,
    head: { sha: "a".repeat(40) }, base: { ref: "main", sha: "b".repeat(40) } };
  const routes = [];
  let current = true;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    const path = new URL(url).pathname;
    routes.push(path);
    assert.equal(request.method, "GET");
    if (path.endsWith("/pulls/42")) return Response.json(pr);
    current = false;
    return Response.json([{ filename: "example.md" }], { headers: { Link: '<https://example.com>; rel="next"' } });
  });

  const result = await assessPull({ repository: "carbon-mine/canary", policy: selfPolicy, token: "fixture",
    number: 42, mode: "shadow", current: () => current });
  assert.deepEqual(result, { retry: true });
  assert.deepEqual(routes, ["/repos/carbon-mine/canary/pulls/42", "/repos/carbon-mine/canary/pulls/42/files"]);
});
