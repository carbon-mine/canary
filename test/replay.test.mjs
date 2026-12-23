import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const denyFetch = "data:text/javascript," + encodeURIComponent(
  "globalThis.fetch = () => { throw new Error('replay must run offline'); };",
);
const common = ["--import", denyFetch, "dist/replay.js"];
const read = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n");

test("both replay fixtures produce reviewed JSON without credentials", () => {
  for (const name of ["flagged", "quiet"]) {
    const path = "test/fixtures/" + name + ".json";
    const result = execFileSync(process.execPath, [...common, path], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(result), JSON.parse(read("test/fixtures/" + name + ".expected.json")));
  }
});

test("Markdown replay emits the same advisory as the Worker or stays silent", () => {
  const options = ["--format", "markdown"];
  const flagged = execFileSync(process.execPath, [...common, "test/fixtures/flagged.json", ...options], { encoding: "utf8" });
  assert.equal(flagged.replaceAll("\r\n", "\n"), read("test/fixtures/flagged.expected.md"));
  const quiet = execFileSync(process.execPath, [...common, "test/fixtures/quiet.json", ...options], { encoding: "utf8" });
  assert.equal(quiet, "");
  const plain = execFileSync(process.execPath, [...common, "test/fixtures/flagged.json", ...options, "--plain"], { encoding: "utf8" });
  assert.match(plain, /\[####\.\.\.\.\.\.\] 4\/10 MEDIUM/);
  assert.match(plain, /```text/);
  assert.doesNotMatch(plain, /<img /);
});

test("malformed evidence reports the specific field and exits nonzero", () => {
  const result = spawnSync(process.execPath, [...common, "test/fixtures/invalid.json"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /changes\[0\]\.path/);
  assert.equal(result.stdout, "");
});
