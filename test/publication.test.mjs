import assert from "node:assert/strict";
import { test } from "node:test";
import { selfPolicy } from "../dist/policy.js";
import { assessPull } from "../dist/github.js";

const issue = "https://api.github.com/repos/carbon-mine/canary/issues/42";
const snapshot = {
  number: 42, state: "open", draft: false, changed_files: 1,
  head: { sha: "a".repeat(40) }, base: { sha: "b".repeat(40), ref: "main" },
};
const input = { repository: "carbon-mine/canary", policy: selfPolicy, token: "fixture", number: 42, mode: "comments", slug: "canary", current: () => true };

function simulate(t, scenario) {
  let pr = snapshot;
  let storedComment;
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname } = new URL(url);
    if (init.method === "POST" || init.method === "PATCH") {
      writes.push(init.method);
      storedComment = {
        id: 123, issue_url: issue, body: JSON.parse(init.body).body,
        user: { type: "Bot", login: "canary[bot]" },
      };
      if (writes.length === 1 && scenario === "ambiguous") throw new Error("The response was lost after the write");
      if (writes.length === 1 && scenario === "advance") pr = { ...pr, draft: true, head: { sha: "c".repeat(40) } };
      return Response.json(storedComment);
    }
    if (pathname.endsWith("/pulls/42")) return Response.json(pr);
    if (pathname.endsWith("/files")) return Response.json([{ filename: "src/policy.ts" }]);
    if (pathname.endsWith("/collaborators")) return Response.json([]);
    if (pathname.endsWith("/issues/42/comments")) return Response.json(storedComment ? [storedComment] : []);
    if (pathname.endsWith("/issues/comments/123")) return Response.json(
      scenario === "wrong-parent" ? {
        id: 123, issue_url: issue.replace("/42", "/43"),
        user: { type: "Bot", login: "canary[bot]" },
        body: "<!-- carbon-mine-canary:review:v1 -->",
      } : storedComment);
    throw new Error("Unexpected mock call to " + pathname);
  });
  return { writes, comment: () => storedComment };
}

test("a lost response after comment creation recovers the existing comment", async t => {
  const { writes } = simulate(t, "ambiguous");
  await assert.rejects(assessPull(input), /response was lost/);
  assert.equal((await assessPull(input)).commentId, 123);
  assert.deepEqual(writes, ["POST"]);
});

test("a PR moving during publication schedules a refresh that edits the same comment", async t => {
  const { writes, comment } = simulate(t, "advance");
  assert.deepEqual(await assessPull(input), { retry: true, commentId: 123 });
  assert.equal((await assessPull({ ...input, commentId: 123 })).commentId, 123);
  assert.deepEqual(writes, ["POST", "PATCH"]);
  assert.match(comment().body, /Paused \(draft\)/);
  assert.match(comment().body, /cccccccc/);
});

test("a stored comment ID from a different PR cannot be edited", async t => {
  const { writes } = simulate(t, "wrong-parent");
  await assessPull({ ...input, commentId: 123 });
  assert.deepEqual(writes, []);
});

test("a renamed publisher retains its existing sticky comment through the GitHub App ID", async t => {
  const { writes, comment } = simulate(t, "rename");
  await assessPull(input);
  comment().user.login = "canary-pr[bot]";
  comment().performed_via_github_app = { id: 42 };
  assert.equal((await assessPull({ ...input, appId: "42" })).commentId, 123);
  assert.deepEqual(writes, ["POST"]);
  const wrongApp = await assessPull({ ...input, slug: "canary-pr", appId: "43", commentId: 123 });
  assert.equal(wrongApp.commentId, 123);
  assert.deepEqual(writes, ["POST"]);
});
