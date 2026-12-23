import assert from "node:assert/strict";
import { test } from "node:test";
import { activeRepositories, panelAdvisory, parseRepositoryPolicies } from "../dist/scope.js";
import { deliveryTarget, installationAccess } from "../dist/webhook.js";

const entry = {
  fullName: "carbon-mine/example-panel", repositoryId: 19, installationId: 8,
  policyRevision: "b".repeat(40), mode: "shadow",
  rules: [{ id: "public-claims", paths: ["docs/**"], question: "Does this change a public promise?" }],
};
const registry = (...repositories) => JSON.stringify({ version: 1, repositories });

test("a consistent roster preserves canary state and sends other repositories to shadow only", () => {
  const env = { REPO_ID: "7", INSTALLATION_ID: "8", REVIEW_MODE: "comments", DOGFOOD_PR: "17",
    REPOSITORY_POLICIES: registry(entry, { ...entry, fullName: "carbon-mine/disabled", repositoryId: 29, mode: undefined }) };
  const [canary, added] = activeRepositories(env);
  assert.deepEqual([canary.stateKey, canary.commentPr], ["7", 17]);
  assert.deepEqual([added.stateKey, added.commentPr, added.rules], ["8:19", undefined, entry.rules]);
  assert.equal(activeRepositories({ ...env, REVIEW_MODE: "disabled" }).length, 0);
});

test("the registry rejects scope changes outside its schema", () => {
  for (const [bad, field] of [
    [{ fullName: "other/example-panel" }, "fullName"],
    [{ fullName: "carbon-mine/canary" }, "fullName"],
    [{ repositoryId: 7 }, "repositoryId"],
    [{ policyRevision: "main" }, "policyRevision"],
    [{ mode: "comments" }, "mode"],
    [{ rules: [{ ...entry.rules[0], paths: ["../outside"] }] }, "paths"],
    [{ rules: [entry.rules[0], entry.rules[0]] }, ".id"],
  ]) {
    assert.throws(() => parseRepositoryPolicies(registry({ ...entry, ...bad }), 7),
      error => error.message.includes(field));
  }
  assert.throws(() => parseRepositoryPolicies(registry(entry, entry)), /repositoryId/);
});

test("delivery routing requires the enrolled installation, repository id and name", () => {
  const [scope] = parseRepositoryPolicies(registry(entry));
  const envelope = {
    action: "opened", number: 17, repository: { id: 19, full_name: entry.fullName },
    installation: { id: 8 },
  };
  assert.deepEqual(deliveryTarget("pull_request", envelope, scope), { pr: 17, immediate: true });
  assert.equal(deliveryTarget("pull_request", { ...envelope, installation: { id: 9 } }, scope), undefined);
  assert.equal(deliveryTarget("pull_request", { ...envelope, repository: { id: 7, full_name: entry.fullName } }, scope), undefined);
  assert.equal(deliveryTarget("pull_request", { ...envelope, repository: { id: 19, full_name: "carbon-mine/canary" } }, scope), undefined);
});

test("installation events affect only the named installation or matching repository", () => {
  const [scope] = parseRepositoryPolicies(registry(entry));
  const installation = { id: entry.installationId };
  const repo = { id: entry.repositoryId, full_name: entry.fullName };
  assert.equal(installationAccess("installation", { installation, action: "deleted" }, scope), "remove");
  assert.equal(installationAccess("installation", { installation, action: "suspend" }, scope), "suspend");
  assert.equal(installationAccess("installation", { installation, action: "unsuspend" }, scope), "resume");
  assert.equal(installationAccess("installation", { installation: { id: 42 }, action: "deleted" }, scope), undefined);
  assert.equal(installationAccess("installation_repositories",
    { installation, action: "removed", repositories_removed: [repo] }, scope), "remove");
  assert.equal(installationAccess("installation_repositories",
    { installation, action: "added", repositories_added: [repo] }, scope), "resume");
  assert.equal(installationAccess("installation_repositories",
    { installation, action: "removed", repositories_removed: [{ ...repo, full_name: "carbon-mine/other" }] }, scope), undefined);
});

test("a separately installed publisher is usable only on the single approved Panel PR", () => {
  const scope = { ...entry, fullName: "carbon-mine/carbonpanel" };
  const config = { repositoryId: 19, installationId: 20, appId: "21",
    appKey: "-----BEGIN PRIVATE KEY-----\nfixture", appSlug: "carbon-canary-panel", pullRequest: 42 };
  const raw = JSON.stringify(config);
  assert.equal(panelAdvisory(raw, scope, 42)?.installationId, 20);
  assert.equal(panelAdvisory(JSON.stringify({ ...config, appSlug: "canary-panel" }), scope, 42)?.APP_SLUG, "canary-panel");
  assert.equal(panelAdvisory(JSON.stringify({ ...config, appSlug: "mine-canary" }), scope, 42)?.APP_SLUG, "mine-canary");
  assert.equal(panelAdvisory(JSON.stringify({ ...config, appSlug: "canary" }), scope, 42)?.APP_SLUG, "canary");
  assert.equal(panelAdvisory(JSON.stringify({ ...config, appSlug: "other-app" }), scope, 42), undefined);
  assert.equal(panelAdvisory(raw, scope, 43), undefined);
  assert.equal(panelAdvisory(raw, scope, 43, "repository")?.installationId, 20);
  assert.equal(panelAdvisory(raw, scope, 42, "shadow"), undefined);
  assert.equal(panelAdvisory(raw, { ...scope, fullName: "carbon-mine/carbon-desktop" }, 42, "repository"), undefined);
  assert.equal(panelAdvisory(raw, { ...scope, fullName: "carbon-mine/carbon-desktop" }, 42), undefined);
  assert.equal(panelAdvisory(raw, { ...scope, repositoryId: 20 }, 42), undefined);
  assert.equal(panelAdvisory(JSON.stringify({ ...config, installationId: 8 }), scope, 42), undefined);
  assert.equal(panelAdvisory(undefined, scope, 42), undefined);
});
