import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { BudgetTracker } from "../dist/context.js";
import { GitHubError, assessPull, github } from "../dist/github.js";
import { selfPolicy } from "../dist/policy.js";
import { parseRepositoryPolicies } from "../dist/scope.js";
import { deliveryTarget, installationAccess, validSignature } from "../dist/webhook.js";

const HEAD_SHA = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const ALT_BASE_SHA = "c".repeat(40);

function makePull(overrides = {}) {
  return {
    number: 42,
    state: "open",
    draft: false,
    changed_files: 1,
    head: { sha: HEAD_SHA },
    base: { sha: BASE_SHA, ref: "main" },
    ...overrides,
  };
}

test("CAN-32: assessPull paginates up to 30 pages and marks 3,001-file PR incomplete", async (t) => {
  const pr = makePull({ changed_files: 3001 });
  const pages = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(request.method, "GET");
    const u = new URL(url);
    if (u.pathname.endsWith("/pulls/42")) return Response.json(pr);
    if (u.pathname.endsWith("/collaborators")) return Response.json([]);
    if (u.pathname.endsWith("/pulls/42/files")) {
      const page = Number(u.searchParams.get("page"));
      pages.push(page);
      const files = Array.from({ length: 100 }, (_, i) => ({
        filename: `src/file-${page}-${i}.ts`,
        status: "modified",
      }));
      if (page === 30) {
        files[99] = { filename: "src/github.ts", status: "modified" };
      }
      return Response.json(files, {
        headers: { Link: `<https://api.github.com/next?page=${page + 1}>; rel="next"` },
      });
    }
    throw new Error("Unexpected URL: " + u.pathname);
  });

  const result = await assessPull({
    repository: "carbon-mine/canary",
    policy: selfPolicy,
    token: "fixture",
    number: 42,
    mode: "shadow",
    current: () => true,
  });

  assert.equal(pages.length, 30);
  assert.deepEqual(pages, Array.from({ length: 30 }, (_, i) => i + 1));
  assert.equal(result.filesRead, 3000);
  assert.equal(result.filesExpected, 3001);
  assert.equal(result.complete, false);
  assert.deepEqual(result.findings.map(f => f.id), ["github-access"]);
});

test("CAN-32: assessPull completes multi-page listing when last page has no rel=next", async (t) => {
  const pr = makePull({ changed_files: 150 });
  const pages = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(request.method, "GET");
    const u = new URL(url);
    if (u.pathname.endsWith("/pulls/42")) return Response.json(pr);
    if (u.pathname.endsWith("/collaborators")) return Response.json([]);
    if (u.pathname.endsWith("/pulls/42/files")) {
      const page = Number(u.searchParams.get("page"));
      pages.push(page);
      const count = page === 1 ? 100 : 50;
      const files = Array.from({ length: count }, (_, i) => ({
        filename: `docs/page-${page}-${i}.md`,
        status: "modified",
      }));
      const headers = page === 1
        ? { Link: '<https://api.github.com/next?page=2>; rel="next"' }
        : undefined;
      return Response.json(files, headers ? { headers } : undefined);
    }
    throw new Error("Unexpected URL: " + u.pathname);
  });

  const result = await assessPull({
    repository: "carbon-mine/canary",
    policy: selfPolicy,
    token: "fixture",
    number: 42,
    mode: "shadow",
    current: () => true,
  });

  assert.deepEqual(pages, [1, 2]);
  assert.equal(result.filesRead, 150);
  assert.equal(result.filesExpected, 150);
  assert.equal(result.complete, true);
  assert.deepEqual(result.findings, []);
});

test("CAN-32: binary file entry without patch still triggers its matching path rule", async (t) => {
  const binaryRule = {
    id: "assets-binary",
    category: "assets",
    sensitivity: "medium",
    paths: ["assets/**"],
    question: "Does this change shipped binary assets?",
  };
  const pr = makePull({ changed_files: 1 });
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(request.method, "GET");
    const u = new URL(url);
    if (u.pathname.endsWith("/pulls/42")) return Response.json(pr);
    if (u.pathname.endsWith("/collaborators")) return Response.json([]);
    if (u.pathname.endsWith("/pulls/42/files")) {
      // Intentionally omit `patch` to simulate a binary GitHub file entry.
      return Response.json([{ filename: "assets/icon.png", status: "added" }]);
    }
    throw new Error("Unexpected URL: " + u.pathname);
  });

  const result = await assessPull({
    repository: "carbon-mine/canary",
    policy: [binaryRule],
    token: "fixture",
    number: 42,
    mode: "shadow",
    current: () => true,
  });

  assert.equal(result.complete, true);
  assert.equal(result.filesRead, 1);
  assert.deepEqual(result.findings.map(f => [f.id, f.paths]), [["assets-binary", ["assets/icon.png"]]]);
});

for (const [label, mutatedBase] of [
  ["base.sha", { sha: ALT_BASE_SHA, ref: "main" }],
  ["base.ref", { sha: BASE_SHA, ref: "release/v2" }],
]) {
  test(`CAN-32: unchanged head with changed ${label} returns retry and performs zero writes`, async (t) => {
    const initial = makePull();
    const changed = makePull({ base: mutatedBase });
    let pullReads = 0;
    const writes = [];
    t.mock.method(globalThis, "fetch", async (url, request) => {
      if (request.method !== "GET") {
        writes.push(`${request.method} ${url}`);
        throw new Error("Unexpected write in stale revision test");
      }
      const u = new URL(url);
      if (u.pathname.endsWith("/pulls/42")) {
        pullReads++;
        return Response.json(pullReads === 1 ? initial : changed);
      }
      if (u.pathname.endsWith("/collaborators")) return Response.json([]);
      if (u.pathname.endsWith("/pulls/42/files")) {
        return Response.json([{ filename: ".github/workflows/ci.yml", status: "modified" }]);
      }
      if (u.pathname.endsWith("/issues/42/comments")) {
        return Response.json([]);
      }
      throw new Error("Unexpected URL: " + u.pathname);
    });

    const result = await assessPull({
      repository: "carbon-mine/canary",
      policy: selfPolicy,
      token: "fixture",
      number: 42,
      mode: "comments",
      slug: "canary",
      current: () => true,
    });

    assert.deepEqual(result, { retry: true });
    assert.equal(pullReads, 2);
    assert.equal(writes.length, 0);
  });
}

test("CAN-28: shadow mode issues only GET requests and access gates reject invalid inputs", async (t) => {
  const methods = [];
  const pr = makePull({ changed_files: 1 });
  t.mock.method(globalThis, "fetch", async (url, request) => {
    methods.push(request.method);
    const u = new URL(url);
    if (u.pathname.endsWith("/pulls/42")) return Response.json(pr);
    if (u.pathname.endsWith("/collaborators")) return Response.json([]);
    if (u.pathname.endsWith("/pulls/42/files")) {
      return Response.json([{ filename: ".github/workflows/ci.yml", status: "modified" }]);
    }
    throw new Error("Unexpected URL: " + u.pathname);
  });

  const result = await assessPull({
    repository: "carbon-mine/canary",
    policy: selfPolicy,
    token: "fixture",
    number: 42,
    mode: "shadow",
    slug: "canary",
    current: () => true,
  });

  assert.equal(result.complete, true);
  assert.ok(methods.length >= 3);
  assert.ok(methods.every(method => method === "GET"));

  // Signature verification access gate.
  const bodyText = '{"action":"opened","number":42}';
  const body = new TextEncoder().encode(bodyText);
  const secret = "webhook-secret-fixture";
  const goodSig = "sha256=" + createHmac("sha256", secret).update(bodyText).digest("hex");
  const badSig = "sha256=" + "0".repeat(64);
  assert.equal(await validSignature(body, secret, goodSig), true);
  assert.equal(await validSignature(body, secret, badSig), false);
  assert.equal(await validSignature(body, secret, "invalid"), false);
  assert.equal(await validSignature(body, secret, null), false);

  // Unknown installation and disabled repository gates.
  const activeScopes = parseRepositoryPolicies(JSON.stringify({
    version: 1,
    repositories: [
      {
        fullName: "carbon-mine/carbonpanel",
        repositoryId: 101,
        installationId: 501,
        policyRevision: "d".repeat(40),
        mode: "shadow",
        rules: [{ id: "panel-ci", paths: [".github/workflows/**"], question: "CI change?" }],
      },
      {
        fullName: "carbon-mine/disabled-repo",
        repositoryId: 102,
        installationId: 501,
        policyRevision: "e".repeat(40),
        mode: "disabled",
        rules: [{ id: "disabled-ci", paths: [".github/workflows/**"], question: "CI change?" }],
      },
    ],
  }));
  assert.equal(activeScopes.length, 1);

  const panelScope = activeScopes[0];
  const unknownInstallPayload = {
    action: "opened",
    number: 42,
    installation: { id: 999 },
    repository: { id: 101, full_name: "carbon-mine/carbonpanel" },
  };
  assert.equal(deliveryTarget("pull_request", unknownInstallPayload, panelScope), undefined);

  const disabledRepoPayload = {
    action: "opened",
    number: 42,
    installation: { id: 501 },
    repository: { id: 102, full_name: "carbon-mine/disabled-repo" },
  };
  assert.equal(deliveryTarget("pull_request", disabledRepoPayload, panelScope), undefined);
  assert.equal(activeScopes.find(scope => deliveryTarget("pull_request", disabledRepoPayload, scope)), undefined);
});

test("CAN-26 / CAN-31: github() parses retry-after and x-ratelimit-reset into GitHubError.retryAfterSeconds", async (t) => {
  let responseFactory;
  t.mock.method(globalThis, "fetch", async () => responseFactory());

  // Explicit retry-after header.
  responseFactory = () => new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
    status: 429,
    headers: { "retry-after": "42" },
  });
  await assert.rejects(
    () => github("/repos/carbon-mine/canary/pulls/1", "fixture"),
    error => {
      assert.ok(error instanceof GitHubError);
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterSeconds, 42);
      assert.equal(error.category, "rate_limit");
      return true;
    },
  );

  // x-ratelimit-remaining: 0 with future x-ratelimit-reset timestamp.
  const resetAt = Math.floor(Date.now() / 1000) + 120;
  responseFactory = () => new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
    status: 403,
    headers: {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(resetAt),
    },
  });
  await assert.rejects(
    () => github("/repos/carbon-mine/canary/pulls/1", "fixture"),
    error => {
      assert.ok(error instanceof GitHubError);
      assert.equal(error.status, 403);
      assert.ok(typeof error.retryAfterSeconds === "number");
      assert.ok(error.retryAfterSeconds >= 115 && error.retryAfterSeconds <= 125);
      return true;
    },
  );

  // x-ratelimit-remaining > 0 does not set retryAfterSeconds.
  responseFactory = () => new Response(JSON.stringify({ message: "Forbidden" }), {
    status: 403,
    headers: {
      "x-ratelimit-remaining": "5",
      "x-ratelimit-reset": String(resetAt),
    },
  });
  await assert.rejects(
    () => github("/repos/carbon-mine/canary/pulls/1", "fixture"),
    error => {
      assert.ok(error instanceof GitHubError);
      assert.equal(error.retryAfterSeconds, undefined);
      return true;
    },
  );

  // retry-after takes precedence over x-ratelimit-reset.
  responseFactory = () => new Response(JSON.stringify({ message: "rate limit" }), {
    status: 429,
    headers: {
      "retry-after": "15",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(resetAt),
    },
  });
  await assert.rejects(
    () => github("/repos/carbon-mine/canary/pulls/1", "fixture"),
    error => {
      assert.ok(error instanceof GitHubError);
      assert.equal(error.retryAfterSeconds, 15);
      return true;
    },
  );
});

test("CAN-52: Panel and Desktop stay isolated across stateKeys, routing, removal, and shared budget", async () => {
  const sharedInstallationId = 700;
  const [panel, desktop] = parseRepositoryPolicies(JSON.stringify({
    version: 1,
    repositories: [
      {
        fullName: "carbon-mine/carbonpanel",
        repositoryId: 201,
        installationId: sharedInstallationId,
        policyRevision: "d".repeat(40),
        mode: "shadow",
        rules: [{ id: "panel-rule", paths: ["src/**"], question: "Panel change?" }],
      },
      {
        fullName: "carbon-mine/carbon-desktop",
        repositoryId: 202,
        installationId: sharedInstallationId,
        policyRevision: "e".repeat(40),
        mode: "shadow",
        rules: [{ id: "desktop-rule", paths: ["src/**"], question: "Desktop change?" }],
      },
    ],
  }));

  assert.equal(panel.stateKey, "700:201");
  assert.equal(desktop.stateKey, "700:202");
  assert.notEqual(panel.stateKey, desktop.stateKey);

  // Identical PR number 42 never cross-routes.
  const panelPr42 = {
    action: "synchronize",
    number: 42,
    installation: { id: sharedInstallationId },
    repository: { id: 201, full_name: "carbon-mine/carbonpanel" },
  };
  const desktopPr42 = {
    action: "synchronize",
    number: 42,
    installation: { id: sharedInstallationId },
    repository: { id: 202, full_name: "carbon-mine/carbon-desktop" },
  };
  assert.deepEqual(deliveryTarget("pull_request", panelPr42, panel), { pr: 42, immediate: false });
  assert.equal(deliveryTarget("pull_request", panelPr42, desktop), undefined);
  assert.deepEqual(deliveryTarget("pull_request", desktopPr42, desktop), { pr: 42, immediate: false });
  assert.equal(deliveryTarget("pull_request", desktopPr42, panel), undefined);

  // Removing Desktop from the shared installation affects Desktop only.
  const removeDesktop = {
    action: "removed",
    installation: { id: sharedInstallationId },
    repositories_removed: [{ id: 202, full_name: "carbon-mine/carbon-desktop" }],
  };
  assert.equal(installationAccess("installation_repositories", removeDesktop, desktop), "remove");
  assert.equal(installationAccess("installation_repositories", removeDesktop, panel), undefined);

  // Concurrent BudgetTracker reservations never exceed sharedAccountTokenLimit.
  const sharedAccountTokenLimit = 1000;
  const tracker = new BudgetTracker({
    perRepoTokenLimit: 800,
    sharedAccountTokenLimit,
  });

  const repos = ["carbon-mine/carbonpanel", "carbon-mine/carbon-desktop"];
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      Promise.resolve().then(() => {
        const repo = repos[index % 2];
        const reservation = tracker.reserve(repo, 200);
        const snap = tracker.snapshot();
        assert.ok(snap.sharedUsed + snap.sharedReserved <= sharedAccountTokenLimit);
        return { repo, reservation };
      }),
    ),
  );

  const succeeded = results.filter(item => item.reservation.ok);
  const rejected = results.filter(item => !item.reservation.ok);
  assert.equal(succeeded.length, 5);
  assert.equal(rejected.length, 15);
  assert.ok(rejected.every(item => item.reservation.reason === "shared_budget_exhausted"));

  const finalSnap = tracker.snapshot();
  assert.equal(finalSnap.sharedReserved, 1000);
  assert.equal(finalSnap.sharedUsed, 0);
  assert.ok(finalSnap.sharedUsed + finalSnap.sharedReserved <= sharedAccountTokenLimit);

  // Commit one reservation and verify the invariant still holds.
  tracker.commit(succeeded[0].reservation.reservationId, 180);
  const afterCommit = tracker.snapshot();
  assert.equal(afterCommit.sharedUsed, 180);
  assert.equal(afterCommit.sharedReserved, 800);
  assert.ok(afterCommit.sharedUsed + afterCommit.sharedReserved <= sharedAccountTokenLimit);
});
