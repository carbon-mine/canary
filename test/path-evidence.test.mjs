import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "../dist/policy.js";
import { renderComment } from "../dist/comment.js";

test("star and globstar keep case, directory and literal boundaries", () => {
  const rules = [{
    id: "paths", question: "Should this change?", paths: ["root-*.ts", "docs/**/policy.yml", "data/[v3]?/literal\\*.txt"],
  }];
  const accepted = ["root-config.ts", "docs/policy.yml", "docs/å/b/policy.yml", "data/[v3]?/literal*.txt"];
  const rejected = ["Root-config.ts", "nested/root-config.ts", "root-dir/config.ts", "docs/a/POLICY.yml",
    "DOCS/policy.yml", "docs/policy.yml\n", "data/[v3]?/literalX.txt"];
  for (const path of accepted) assert.equal(evaluate([{ path }], rules).length, 1, path);
  for (const path of rejected) assert.equal(evaluate([{ path }], rules).length, 0, path);
});

test("renames and deleted binary files keep sorted evidence on the affected side", () => {
  const changes = [
    { path: "docs/old-action.yml", previousPath: ".github/workflows/old.yml" },
    { path: ".github/workflows/new.yml", previousPath: "docs/new-action.yml" },
    { path: ".github/workflows/blob", status: "removed" },
    { path: ".github/workflows/new.yml" },
  ];
  const rules = [{ id: "flow", question: "Review workflow?", paths: [".github/workflows/**"] },
    { id: "other", question: "Review this file?", paths: ["**/new.yml"] }];
  const findings = evaluate(changes, rules);
  assert.deepEqual(findings, evaluate([...changes].reverse(), rules));
  assert.deepEqual(findings.map(f => f.id), ["flow", "other"]);
  assert.deepEqual(findings[0].paths, [".github/workflows/blob", ".github/workflows/new.yml", ".github/workflows/old.yml"]);
  assert.deepEqual(findings[0].previousPaths, [".github/workflows/blob", ".github/workflows/old.yml"]);
  const head = "a".repeat(40);
  const base = "b".repeat(40);
  const body = renderComment({
    repository: "example/canary", pr: 17, head, base, draft: false, complete: true, findings,
  }, false);
  assert.ok(body.includes("/blob/" + base + "/.github/workflows/old.yml"));
  assert.ok(body.includes("/blob/" + head + "/.github/workflows/new.yml"));
  assert.ok(!body.includes("/blob/" + head + "/.github/workflows/blob"));
});
