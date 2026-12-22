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
  },
  async outboundService(req) {
    const { pathname, hostname } = new URL(req.url);
    assert.equal(hostname, 'api.github.com');
    if (pathname.endsWith('/access_tokens')) {
      assert.equal(req.headers.get('authorization')?.split('.').length,3);
      assert.deepEqual(await req.json(), {repository_ids:[7]});
      return Response.json({token:'test-installation-token'});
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

function send(id, payload = delivery, correctSignature = true) {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', secret).update(correctSignature ? body : body + ' ').digest('hex');
  return testWorker.dispatchFetch('http://canary.invalid/github/webhook', {
    method:'POST', body, headers:{'x-hub-signature-256':'sha256='+signature,'x-github-event':'pull_request',
      'x-github-delivery':'00000000-0000-0000-0000-00000000000'+id},
  });
}
async function until(predicate, message) {
  const deadline = Date.now()+12_000;
  while (!predicate() && Date.now()<deadline) await delay(250);
  assert.ok(predicate(), message);
}
test('the Worker authenticates, deduplicates and updates one advisory', { timeout: 35000 }, async () => {
  try {
    assert.equal((await send(1,delivery,false)).status,401);
    assert.equal((await send(2,{...delivery,installation:{id:42}})).status,204);
    assert.equal((await send(3)).status,202);
    await until(() => writes.length === 1, 'The alarm should create one canary comment');
    assert.match(comment.body,/Owner review suggested/);
    const afterFirst = pullReads;
    assert.equal((await send(3)).status,202);
    await delay(4500);
    assert.equal(pullReads,afterFirst,'Duplicate accepted delivery should not repeat work');
    paths = [{ filename: 'README.md' }];
    pull = {...pull,head:{sha:'c'.repeat(40)}};
    assert.equal((await send(4,{...delivery,action:'synchronize'})).status,202);
    await until(() => writes.length === 2, 'The next alarm should update the existing comment');
    assert.deepEqual(writes,['POST','PATCH']);
    assert.match(comment.body,/Earlier flag cleared/);
    assert.equal(comment.id,99);
  } finally {
    await testWorker.dispose();
  }
});
