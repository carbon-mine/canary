import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isTrustedAuthor, isValidLogin, maintainersToTag, normalizeMaintainers, resolveTrustedMaintainers,
} from "../dist/maintainers.js";
import { renderComment } from "../dist/comment.js";
import { assessPull } from "../dist/github.js";
import { evaluate, selfPolicy } from "../dist/policy.js";
import { parseRepositoryPolicies } from "../dist/scope.js";

test("resolveTrustedMaintainers selects only human admin/maintain collaborators plus valid configured entries", () => {
  const collaborators = [
    { login: "alice", type: "User", role_name: "admin", permissions: { admin: true, maintain: true } },
    { login: "bob", type: "User", role_name: "maintain", permissions: { maintain: true } },
    { login: "reader", type: "User", role_name: "read", permissions: { pull: true } },
    { login: "writer", type: "User", role_name: "write", permissions: { push: true } },
    { login: "canary-bot[bot]", type: "Bot", role_name: "admin", permissions: { admin: true } },
    { login: "fakebot[bot]", type: "User", role_name: "admin", permissions: { admin: true } },
    { login: "bad handle\n@evil", type: "User", role_name: "admin", permissions: { admin: true } },
  ];
  const resolved = resolveTrustedMaintainers({
    collaborators,
    configured: ["Charlie", "ALICE", "invalid@login", "-bad"],
  });
  assert.deepEqual(resolved, ["alice", "bob", "Charlie"]);
  assert.equal(isValidLogin("good-user-1"), true);
  assert.equal(isValidLogin("-leading-dash"), false);
  assert.equal(isValidLogin("a@b"), false);
  assert.deepEqual(normalizeMaintainers(["Zoe", "amy", "AMY"]), ["amy", "Zoe"]);
});

test("isTrustedAuthor and maintainersToTag exclude the author, respect opt-out, and cap tags", () => {
  const trusted = ["alice", "bob", "charlie"];
  assert.equal(isTrustedAuthor("ALICE", trusted), true);
  assert.equal(isTrustedAuthor("stranger", trusted), false);
  assert.equal(isTrustedAuthor("canary[bot]", trusted), false);
  assert.deepEqual(maintainersToTag({ trustedMaintainers: trusted, authorLogin: "Bob" }), ["alice", "charlie"]);
  assert.deepEqual(maintainersToTag({ trustedMaintainers: trusted, authorLogin: "alice", enabled: false }), []);
  assert.deepEqual(maintainersToTag({ trustedMaintainers: trusted, maxTags: 1 }), ["alice"]);
});

test("renderComment displays trusted maintainer PR status and tags other maintainers only on flagged PRs", () => {
  const baseArgs = {
    repository: "carbon-mine/carbonpanel",
    pr: 42,
    head: "a".repeat(40),
    base: "b".repeat(40),
    draft: false,
    complete: true,
    plain: true,
  };
  const flagged = renderComment({
    ...baseArgs,
    findings: evaluate([{ path: ".github/workflows/ci.yml" }]),
    maintainers: ["bob", "charlie", "not valid@x"],
    authorTrusted: true,
    authorLogin: "alice",
  }, false);
  assert.match(flagged, /Trusted maintainer PR \(`alice`\)/);
  assert.match(flagged, /\*\*Maintainers:\*\* @bob, @charlie/);
  assert.doesNotMatch(flagged, /@not|@x/);

  const cleared = renderComment({
    ...baseArgs,
    findings: [],
    maintainers: ["bob", "charlie"],
    authorTrusted: true,
    authorLogin: "alice",
  }, true);
  assert.doesNotMatch(cleared, /@bob|@charlie/);
});

test("assessPull fetches collaborators dynamically, falls back cleanly on 403, and avoids pinging PR author", async t => {
  const pr = {
    number: 99, state: "open", draft: false, changed_files: 1,
    head: { sha: "a".repeat(40) }, base: { sha: "b".repeat(40), ref: "main" },
    user: { login: "alice", type: "User" },
  };
  let postedBody = "";
  let collabStatus = 200;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname } = new URL(url);
    if (init?.method === "POST") {
      postedBody = JSON.parse(init.body).body;
      return Response.json({ id: 55, issue_url: "https://api.github.com/repos/carbon-mine/canary/issues/99", body: postedBody });
    }
    if (pathname.endsWith("/pulls/99")) return Response.json(pr);
    if (pathname.endsWith("/files")) return Response.json([{ filename: ".github/workflows/ci.yml" }]);
    if (pathname.endsWith("/collaborators")) {
      if (collabStatus === 403) return Response.json({ message: "Forbidden" }, { status: 403 });
      return Response.json([
        { login: "alice", type: "User", role_name: "admin", permissions: { admin: true } },
        { login: "bob", type: "User", role_name: "maintain", permissions: { maintain: true } },
        { login: "carol", type: "User", role_name: "read", permissions: { pull: true } },
      ]);
    }
    if (pathname.endsWith("/issues/99/comments")) return Response.json([]);
    throw new Error("Unexpected call " + pathname);
  });

  const result = await assessPull({
    repository: "carbon-mine/canary", policy: selfPolicy, token: "fixture",
    number: 99, mode: "comments", slug: "canary", current: () => true,
  });
  assert.equal(result.authorTrusted, true);
  assert.equal(result.maintainersCount, 2);
  assert.match(postedBody, /Trusted maintainer PR \(`alice`\)/);
  assert.match(postedBody, /\*\*Maintainers:\*\* @bob/);
  assert.doesNotMatch(postedBody, /@alice|@carol/);

  collabStatus = 403;
  const fallback = await assessPull({
    repository: "carbon-mine/canary", policy: selfPolicy, token: "fixture",
    number: 99, mode: "shadow", configuredMaintainers: ["dave"], current: () => true,
  });
  assert.equal(fallback.authorTrusted, false);
  assert.equal(fallback.maintainersCount, 1);
});

test("parseRepositoryPolicies validates optional maintainers and tagMaintainers fields", () => {
  const base = {
    fullName: "carbon-mine/example-panel", repositoryId: 19, installationId: 8,
    policyRevision: "b".repeat(40), mode: "shadow",
    rules: [{ id: "docs", paths: ["docs/**"], question: "Docs changed" }],
  };
  const [scope] = parseRepositoryPolicies(JSON.stringify({
    version: 1,
    repositories: [{ ...base, maintainers: ["Bob", "alice", "ALICE"], tagMaintainers: false }],
  }));
  assert.deepEqual(scope.maintainers, ["alice", "Bob"]);
  assert.equal(scope.tagMaintainers, false);
  assert.throws(() => parseRepositoryPolicies(JSON.stringify({
    version: 1, repositories: [{ ...base, maintainers: ["@bad"] }],
  })), /maintainers/);
  assert.throws(() => parseRepositoryPolicies(JSON.stringify({
    version: 1, repositories: [{ ...base, tagMaintainers: "yes" }],
  })), /tagMaintainers/);
});
