import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { evaluate, selfPolicy } from "../dist/policy.js";
import { parseRepositoryPolicies } from "../dist/scope.js";

const fixtureUrl = new URL("./fixtures/desktop-policy.json", import.meta.url);
const rawDesktopPolicy = readFileSync(fixtureUrl, "utf8");
const desktopDocument = JSON.parse(rawDesktopPolicy);

function loadDesktopRules() {
  const shadowDocument = {
    ...desktopDocument,
    repositories: desktopDocument.repositories.map(repo => ({ ...repo, mode: "shadow" })),
  };
  const scopes = parseRepositoryPolicies(JSON.stringify(shadowDocument));
  assert.equal(scopes.length, 1);
  return scopes[0];
}

test("desktop policy fixture stays disabled, bounded, and free of Panel-only globs", () => {
  assert.ok(Buffer.byteLength(rawDesktopPolicy, "utf8") <= 5000);
  assert.deepEqual(parseRepositoryPolicies(rawDesktopPolicy), []);

  const scope = loadDesktopRules();
  assert.equal(scope.repositoryId, 1472651070);
  assert.equal(scope.fullName, "carbon-mine/carbon-desktop");
  assert.equal(scope.installationId, 904000);
  assert.equal(scope.policyRevision, "c7956b3644db2d8a30ef3295bd22fb5848c1dbe4");
  assert.doesNotMatch(rawDesktopPolicy, /docker|compose|\.go\b/i);
});

test("desktop policy flags real Rust workspace paths and stays quiet on routine or Panel paths", () => {
  const { rules } = loadDesktopRules();

  const positiveCases = [
    ["crates/account/src/vault.rs", "account-launch", "critical"],
    ["crates/isolation-probe/src/lib.rs", "instance-isolation", "critical"],
    ["crates/migrate/src/lib.rs", "desktop-migration", "high"],
    [".github/workflows/desktop-ci.yml", "desktop-release", "high"],
    ["PRIVACY.md", "desktop-public-terms", "medium"],
  ];

  for (const [path, id, sensitivity] of positiveCases) {
    const findings = evaluate([{ path }], rules);
    assert.deepEqual(
      findings.map(f => [f.id, f.sensitivity, f.paths]),
      [[id, sensitivity, [path]]],
      path,
    );
  }

  for (const quietPath of [
    "crates/catalog/src/search.rs",
    "crates/gpui-launcher/src/theme.rs",
    "docker-compose.yml",
    "internal/docker/foo.go",
  ]) {
    assert.deepEqual(evaluate([{ path: quietPath }], rules), [], quietPath);
  }
});

test("desktop policy tracks renames out of sensitive paths and deletions", () => {
  const { rules } = loadDesktopRules();

  const renamed = evaluate(
    [{ previousPath: "crates/account/src/vault.rs", path: "notes/old.rs" }],
    rules,
  );
  assert.deepEqual(
    renamed.map(f => [f.id, f.sensitivity, f.paths, f.previousPaths]),
    [["account-launch", "critical", ["crates/account/src/vault.rs"], ["crates/account/src/vault.rs"]]],
  );

  const deleted = evaluate(
    [{ status: "removed", path: "crates/session/src/lib.rs" }],
    rules,
  );
  assert.deepEqual(
    deleted.map(f => [f.id, f.sensitivity, f.paths, f.previousPaths]),
    [["account-launch", "critical", ["crates/session/src/lib.rs"], ["crates/session/src/lib.rs"]]],
  );
});

test("selfPolicy flags webhook, context, and policy/workflow changes while staying silent on README typos", () => {
  assert.deepEqual(
    evaluate([{ path: "src/webhook.ts" }], selfPolicy).map(f => [f.id, f.sensitivity]),
    [["github-access", "critical"]],
  );

  assert.deepEqual(
    evaluate([{ path: "src/context.ts" }], selfPolicy).map(f => [f.id, f.sensitivity]),
    [["context", "high"]],
  );

  const candidatePolicy = selfPolicy.map(rule =>
    rule.id === "release"
      ? { ...rule, paths: rule.paths.filter(pattern => pattern !== ".github/workflows/**") }
      : rule,
  );
  assert.deepEqual(
    evaluate([{ path: ".github/workflows/ci.yml" }], candidatePolicy),
    [],
  );
  assert.deepEqual(
    evaluate([{ path: "src/policy.ts" }], selfPolicy).map(f => [f.id, f.sensitivity]),
    [["review-policy", "high"]],
  );
  assert.deepEqual(
    evaluate([{ status: "removed", path: ".github/workflows/ci.yml" }], selfPolicy).map(f => [f.id, f.sensitivity]),
    [["release", "high"]],
  );

  assert.deepEqual(evaluate([{ path: "README.md" }], selfPolicy), []);
});
