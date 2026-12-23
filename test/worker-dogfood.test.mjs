import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const fixtureKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const secret = 'fixture-only';
const number = 17;
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
let pull = { number, state: 'open', draft: false, changed_files: 1, head: {sha:head}, base:{sha:base,ref:'main'} };
let paths = [{ filename: 'src/policy.ts' }];
let comment;
const writes = [];
let pullReads = 0;
let scopedReads = 0;
let shadowListings = 0;
const bundle = process.env.CANARY_WORKER_BUNDLE;
const modulesRoot = bundle ? dirname(resolve(bundle)) : resolve('dist');
const modules = bundle ? [basename(bundle)] :
  ['worker.js', ...readdirSync(modulesRoot).filter(file => file !== 'worker.js' && file.endsWith('.js'))];
const testWorker = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'canary-fixture',
  modulesRoot,
  modules: modules.map(file => ({type:'ESModule',path:resolve(modulesRoot,file)})),
  compatibilityDate: '2026-12-22',
  durableObjects: { REPOSITORY:{ className:'RepositoryReview', useSQLite:true } },
  bindings: {
    APP_ID: '1', APP_SLUG: 'canary', APP_KEY: fixtureKey.export({format:'pem',type:'pkcs8'}),
    REPO_ID: '7', INSTALLATION_ID: '8', WEBHOOK_SECRET: secret, REVIEW_MODE: 'comments',
    DOGFOOD_PR: String(number),
    REPOSITORY_POLICIES: JSON.stringify({ version: 1, repositories: [{
      fullName: "carbon-mine/example-panel", repositoryId: 19, installationId: 8,
      policyRevision: "d".repeat(40), mode: "shadow",
      rules: [{ id: "documentation", paths: ["docs/**"], question: "Does this change published instructions?" }],
    }] }),
  },
  async outboundService(req) {
    const { pathname, hostname } = new URL(req.url);
    assert.equal(hostname, 'api.github.com');
    if (pathname.endsWith('/access_tokens')) {
      assert.equal(req.headers.get('authorization')?.split('.').length,3);
      const body = await req.json();
      if (body.repository_ids[0] === 19) {
        assert.deepEqual(body, {repository_ids:[19],permissions:{pull_requests:"read",metadata:"read"}});
        return Response.json({ token: "test-shadow-token" });
      }
      assert.deepEqual(body, {repository_ids:[7],permissions:{pull_requests:"write",metadata:"read"}});
      return Response.json({token:'test-installation-token'});
    }
    if (pathname.endsWith('/collaborators') && req.method === 'GET') return Response.json([]);
    if (pathname.startsWith("/repos/carbon-mine/example-panel/")) {
      assert.equal(req.headers.get("authorization"), "Bearer test-shadow-token");
      assert.equal(req.method, "GET");
      if (pathname.endsWith("/pulls/" + number)) {
        scopedReads++;
        return Response.json({ ...pull, head: { sha: "e".repeat(40) } });
      }
      if (pathname.endsWith("/files")) return Response.json([{ filename: "docs/example.md" }]);
      if (pathname.endsWith("/pulls")) {
        shadowListings++;
        return Response.json([{ number, draft: false, head: { sha: "e".repeat(40) }, base: { sha: base, ref: "main" } }]);
      }
      throw new Error("Unexpected shadow call " + pathname);
    }
    assert.equal(req.headers.get('authorization'), 'Bearer test-installation-token');
    if (pathname.endsWith('/pulls/' + number)) { pullReads++; return Response.json(pull); }
    if (pathname.endsWith('/files')) return Response.json(paths);
    if (pathname.endsWith('/issues/comments/99') && req.method === 'GET') return Response.json(comment);
    if (pathname.endsWith('/issues/' + number + '/comments') && req.method === 'GET') return Response.json(comment ? [comment] : []);
    if (req.method === 'POST' && pathname.endsWith('/issues/' + number + '/comments') ||
        req.method === 'PATCH' && pathname.endsWith('/issues/comments/99')) {
      writes.push(req.method);
      comment = { id:99, issue_url:'https://api.github.com/repos/carbon-mine/canary/issues/' + number, user:{login:'canary[bot]',type:'Bot'}, body:(await req.json()).body };
      return Response.json(comment);
    }
    throw new Error('Unexpected mock call: ' + req.method + ' ' + pathname);
  },
}] }));

const delivery = {
  installation:{id:8}, repository:{id:7, full_name:'carbon-mine/canary'}, action:'opened', number,
};

function send(id, payload = delivery, correctSignature = true, event = "pull_request") {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', secret).update(correctSignature ? body : body + ' ').digest('hex');
  return testWorker.dispatchFetch('http://canary.invalid/github/webhook', {
    method:'POST', body, headers:{'x-hub-signature-256':'sha256='+signature,'x-github-event':event,
      'x-github-delivery':'00000000-0000-0000-0000-'+String(id).padStart(12,'0')},
  });
}
async function until(predicate, message) {
  const deadline = Date.now()+12_000;
  while (!predicate() && Date.now()<deadline) await delay(250);
  assert.ok(predicate(), message);
}
test('the Worker authenticates, deduplicates and updates one advisory', { timeout: 45000 }, async () => {
  try {
    assert.equal((await send(1,delivery,false)).status,401);
    const health = await testWorker.dispatchFetch('http://canary.invalid/health');
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.service, 'canary');
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.mode, 'comments');
    const birdRes = await testWorker.dispatchFetch('http://canary.invalid/art/canary/flagged.svg?sensitivity=high');
    assert.equal(birdRes.status, 200);
    assert.match(birdRes.headers.get('content-type') ?? '', /image\/svg\+xml/);
    assert.match(await birdRes.text(), /<svg/);
    const statusRes = await testWorker.dispatchFetch('http://canary.invalid/art/status.svg?sensitivity=high&readiness=needs-review&findings=1');
    assert.equal(statusRes.status, 200);
    assert.match(await statusRes.text(), /NEEDS REVIEW/);
    const bannerRes = await testWorker.dispatchFetch('http://canary.invalid/art/banner.svg?state=flagged&sensitivity=high&readiness=needs-review&findings=1');
    assert.equal(bannerRes.status, 200);
    assert.match(await bannerRes.text(), /Needs maintainer review/);
    const cardRes = await testWorker.dispatchFetch('http://canary.invalid/art/card.svg?state=flagged&sensitivity=high&readiness=needs-review&findings=2&risk=7');
    assert.equal(cardRes.status, 200);
    const cardSvg = await cardRes.text();
    assert.match(cardSvg, />7</);
    assert.match(cardSvg, /\/10/);
    assert.match(cardSvg, /stroke-dasharray=/);
    const perchRes = await testWorker.dispatchFetch('http://canary.invalid/art/perch.svg?state=flagged&sensitivity=high');
    assert.equal(perchRes.status, 200);
    assert.match(await perchRes.text(), /p-branch/);
    assert.equal((await testWorker.dispatchFetch('http://canary.invalid/art/canary/unknown.svg')).status, 404);
    assert.equal((await send(2,{...delivery,installation:{id:42}})).status,204);
    const differentRepository = { ...delivery, repository: { id: 19, full_name: "carbon-mine/example-panel" } };
    // An identical delivery/PR number in a different repository must not share the first object's state.
    const [selfDelivery, shadowDelivery] = await Promise.all([send(3), send(3, differentRepository)]);
    assert.equal(selfDelivery.status, 202);
    assert.equal(shadowDelivery.status, 202);
    await until(() => writes.length === 1 && scopedReads === 2,
      'The alarms should create one canary comment and assess the other repository in shadow');
    assert.match(comment.body,/Needs maintainer review/);
    const afterFirst = pullReads;
    assert.equal((await send(3)).status,202);
    await delay(4500);
    assert.equal(pullReads,afterFirst,'Duplicate accepted delivery should not repeat work');
    paths = [{ filename: 'README.md' }];
    pull = {...pull,head:{sha:'c'.repeat(40)}};
    assert.equal((await send(4,{...delivery,action:'synchronize'})).status,202);
    await until(() => writes.length === 2, 'The next alarm should update the existing comment');
    assert.deepEqual(writes,['POST','PATCH']);
    assert.match(comment.body,/Cleared/);
    assert.equal(comment.id,99);

    const removal = { action: "removed", installation: delivery.installation,
      repositories_removed: [differentRepository.repository] };
    assert.equal((await send(5, removal, true, "installation_repositories")).status, 204);
    assert.equal((await send(6, differentRepository)).status, 204);
    const afterRemoval = scopedReads;
    const selfBefore = pullReads;
    assert.equal((await send(7)).status, 202);
    await until(() => pullReads >= selfBefore + 2, "canary should continue after Panel removal");
    assert.equal(scopedReads, afterRemoval);
    const addition = { action: "added", installation: delivery.installation,
      repositories_added: [differentRepository.repository] };
    assert.equal((await send(8, addition, true, "installation_repositories")).status, 204);
    await until(() => scopedReads >= afterRemoval + 2, "Only the restored repository should reconcile");
    const afterRestore = scopedReads;
    const listingsBefore = shadowListings;
    assert.equal((await send(8, addition, true, "installation_repositories")).status, 204);
    await until(() => shadowListings >= listingsBefore + 1, "A signed resume redelivery may reconcile active access");
    await delay(1000);
    assert.equal(scopedReads, afterRestore, "Reconcile skips re-reading unchanged PR revisions");
    assert.equal((await send(9, removal, true, "installation_repositories")).status, 204);
    const afterSecondRemoval = scopedReads;
    assert.equal((await send(8, addition, true, "installation_repositories")).status, 204);
    assert.equal((await send(10, differentRepository)).status, 204);
    await delay(4500);
    assert.equal(scopedReads, afterSecondRemoval, "An old resume cannot restore removed access");
    assert.deepEqual(writes, ["POST", "PATCH"]);
  } finally {
    await testWorker.dispose();
  }
});
