import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const DAY = 24 * 60 * 60_000;
const REPO_KEY = "7";
const fixtureKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
  format: "pem",
  type: "pkcs8",
});

function createTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createHarnessModulesDir() {
  const dir = createTempDir("canary-mig-mod-");
  const distDir = resolve("dist");
  for (const file of readdirSync(distDir)) {
    if (file.endsWith(".js")) {
      copyFileSync(join(distDir, file), join(dir, file));
    }
  }
  const harnessPath = join(dir, "harness.mjs");
  writeFileSync(
    harnessPath,
    `
import { RepositoryReview as BaseRepositoryReview, CURRENT_SCHEMA_VERSION } from "./repository.js";
export class RepositoryReview extends BaseRepositoryReview {
  async runAlarm() {
    return this.alarm();
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const id = env.REPOSITORY.idFromName(${JSON.stringify(REPO_KEY)});
    const stub = env.REPOSITORY.get(id);
    try {
      if (url.pathname === "/version") {
        return Response.json({ currentSchemaVersion: CURRENT_SCHEMA_VERSION });
      }
      if (url.pathname === "/metrics") {
        return Response.json(await stub.metrics());
      }
      if (url.pathname === "/schedule" && req.method === "POST") {
        const body = await req.json();
        return Response.json({ ok: await stub.schedule(body.delivery ?? null, body.pr, Boolean(body.immediate)) });
      }
      if (url.pathname === "/access" && req.method === "POST") {
        const body = await req.json();
        await stub.updateAccess(body.delivery, body.access);
        return Response.json({ ok: true });
      }
      if (url.pathname === "/alarm" && req.method === "POST") {
        await stub.runAlarm();
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : String(error) },
        { status: 500 },
      );
    }
  },
};
`,
  );
  return { dir, files: ["harness.mjs", ...readdirSync(distDir).filter((f) => f.endsWith(".js"))] };
}

function createSqlToolModulesDir() {
  const dir = createTempDir("canary-sql-mod-");
  writeFileSync(
    join(dir, "sql-tool.mjs"),
    `
import { DurableObject } from "cloudflare:workers";

export class RepositoryReview extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }
  async alarm() {}
  async exec(sql, params = []) {
    return this.ctx.storage.sql.exec(sql, ...params).toArray();
  }
  async runBatch(statements) {
    this.ctx.storage.transactionSync(() => {
      for (const stmt of statements) {
        this.ctx.storage.sql.exec(stmt.sql, ...(stmt.params ?? []));
      }
    });
    return true;
  }
}

export default {
  async fetch(req, env) {
    const id = env.REPOSITORY.idFromName(${JSON.stringify(REPO_KEY)});
    const stub = env.REPOSITORY.get(id);
    const body = await req.json();
    if (body.batch) {
      await stub.runBatch(body.batch);
      return Response.json({ ok: true });
    }
    const rows = await stub.exec(body.sql, body.params ?? []);
    return Response.json({ rows });
  },
};
`,
  );
  return dir;
}

const WORKER_NAME = "canary-migrations-worker";

function openSqlTool(persistDir, modulesDir) {
  const options = convertV4MiniflareOptions({
    workers: [
      {
        name: WORKER_NAME,
        modulesRoot: modulesDir,
        modules: [{ type: "ESModule", path: join(modulesDir, "sql-tool.mjs") }],
        compatibilityDate: "2026-12-22",
        durableObjects: { REPOSITORY: { className: "RepositoryReview", useSQLite: true } },
      },
    ],
  });
  options.resourcePersistencePath = persistDir;
  return new Miniflare(options);
}

function openRealWorker(persistDir, harness, outboundService) {
  const options = convertV4MiniflareOptions({
    workers: [
      {
        name: WORKER_NAME,
        modulesRoot: harness.dir,
        modules: harness.files.map((file) => ({ type: "ESModule", path: join(harness.dir, file) })),
        compatibilityDate: "2026-12-22",
        durableObjects: { REPOSITORY: { className: "RepositoryReview", useSQLite: true } },
        bindings: {
          APP_ID: "1",
          APP_SLUG: "canary",
          APP_KEY: fixtureKey,
          REPO_ID: REPO_KEY,
          INSTALLATION_ID: "8",
          WEBHOOK_SECRET: "fixture-only",
          REVIEW_MODE: "shadow",
        },
        outboundService:
          outboundService ??
          (async (req) => {
            const { pathname } = new URL(req.url);
            if (pathname.endsWith("/access_tokens")) {
              return Response.json({ token: "test-token" });
            }
            if (pathname.endsWith("/pulls")) {
              return Response.json([]);
            }
            throw new Error("Unexpected outbound call: " + pathname);
          }),
      },
    ],
  });
  options.resourcePersistencePath = persistDir;
  return new Miniflare(options);
}

async function sqlExec(mf, sql, params = []) {
  const res = await mf.dispatchFetch("http://sql.invalid/", {
    method: "POST",
    body: JSON.stringify({ sql, params }),
  });
  assert.equal(res.status, 200);
  return (await res.json()).rows;
}

async function sqlBatch(mf, batch) {
  const res = await mf.dispatchFetch("http://sql.invalid/", {
    method: "POST",
    body: JSON.stringify({ batch }),
  });
  assert.equal(res.status, 200);
}

function withDirs(fn) {
  return async () => {
    const persistDir = createTempDir("canary-mig-persist-");
    const harness = createHarnessModulesDir();
    const sqlDir = createSqlToolModulesDir();
    try {
      await fn({ persistDir, harness, sqlDir });
    } finally {
      rmSync(persistDir, { recursive: true, force: true });
      rmSync(harness.dir, { recursive: true, force: true });
      rmSync(sqlDir, { recursive: true, force: true });
    }
  };
}

test(
  "fresh DO initializes schema_meta to version 1 and returns clean aggregate metrics",
  { timeout: 30000 },
  withDirs(async ({ persistDir, harness, sqlDir }) => {
    const real = openRealWorker(persistDir, harness);
    try {
      const versionRes = await real.dispatchFetch("http://canary.invalid/version");
      assert.deepEqual(await versionRes.json(), { currentSchemaVersion: 2 });

      const metricsRes = await real.dispatchFetch("http://canary.invalid/metrics");
      assert.equal(metricsRes.status, 200);
      const metrics = await metricsRes.json();
      assert.deepEqual(metrics, {
        schemaVersion: 2,
        paused: false,
        accessEpoch: 0,
        pendingJobs: 0,
        oldestDueMs: null,
        activeComments: 0,
        trackedDeliveries: 0,
      });
      assert.deepEqual(
        Object.keys(metrics).sort(),
        ["accessEpoch", "activeComments", "oldestDueMs", "paused", "pendingJobs", "schemaVersion", "trackedDeliveries"],
      );
    } finally {
      await real.dispose();
    }

    const sqlTool = openSqlTool(persistDir, sqlDir);
    try {
      const metaRows = await sqlExec(sqlTool, "SELECT id, version, updated_at FROM schema_meta");
      assert.equal(metaRows.length, 1);
      assert.equal(metaRows[0].id, 1);
      assert.equal(metaRows[0].version, 2);
      assert.equal(typeof metaRows[0].updated_at, "number");
    } finally {
      await sqlTool.dispose();
    }
  }),
);

test(
  "unversioned pre-existing v1 tables upgrade cleanly preserving comment=777 and generation=4, and re-instantiation is idempotent",
  { timeout: 30000 },
  withDirs(async ({ persistDir, harness, sqlDir }) => {
    const now = Date.now();
    const seeder = openSqlTool(persistDir, sqlDir);
    try {
      await sqlBatch(seeder, [
        { sql: "CREATE TABLE repository_access (id INTEGER PRIMARY KEY, paused INTEGER NOT NULL, epoch INTEGER NOT NULL)" },
        { sql: "CREATE TABLE access_deliveries (id TEXT PRIMARY KEY, time INTEGER NOT NULL)" },
        { sql: "CREATE TABLE deliveries (id TEXT PRIMARY KEY, time INTEGER NOT NULL)" },
        { sql: "CREATE TABLE jobs (pr INTEGER PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL, comment INTEGER, reviewed INTEGER)" },
        { sql: "INSERT INTO repository_access VALUES (1, 0, 3)" },
        { sql: "INSERT INTO deliveries VALUES ('d-keep', ?)", params: [now - 1000] },
        { sql: "INSERT INTO access_deliveries VALUES ('a-keep', ?)", params: [now - 2000] },
        { sql: "INSERT INTO jobs (pr, generation, due, attempts, comment, reviewed) VALUES (42, 4, NULL, 0, 777, ?)", params: [now - 5000] },
      ]);
    } finally {
      await seeder.dispose();
    }

    let firstUpdatedAt;
    const real1 = openRealWorker(persistDir, harness);
    try {
      const metricsRes = await real1.dispatchFetch("http://canary.invalid/metrics");
      assert.equal(metricsRes.status, 200);
      assert.deepEqual(await metricsRes.json(), {
        schemaVersion: 2,
        paused: false,
        accessEpoch: 3,
        pendingJobs: 0,
        oldestDueMs: null,
        activeComments: 1,
        trackedDeliveries: 2,
      });
    } finally {
      await real1.dispose();
    }

    const inspect1 = openSqlTool(persistDir, sqlDir);
    try {
      const meta = await sqlExec(inspect1, "SELECT version, updated_at FROM schema_meta WHERE id = 1");
      assert.equal(meta.length, 1);
      assert.equal(meta[0].version, 2);
      firstUpdatedAt = meta[0].updated_at;

      const jobs = await sqlExec(inspect1, "SELECT pr, generation, due, comment FROM jobs WHERE pr = 42");
      assert.deepEqual(jobs, [{ pr: 42, generation: 4, due: null, comment: 777 }]);
    } finally {
      await inspect1.dispose();
    }

    // Re-instantiate real worker against already-migrated DB: idempotent.
    const real2 = openRealWorker(persistDir, harness);
    try {
      const metricsRes = await real2.dispatchFetch("http://canary.invalid/metrics");
      assert.equal(metricsRes.status, 200);
      assert.deepEqual(await metricsRes.json(), {
        schemaVersion: 2,
        paused: false,
        accessEpoch: 3,
        pendingJobs: 0,
        oldestDueMs: null,
        activeComments: 1,
        trackedDeliveries: 2,
      });
    } finally {
      await real2.dispose();
    }

    const inspect2 = openSqlTool(persistDir, sqlDir);
    try {
      const meta = await sqlExec(inspect2, "SELECT version, updated_at FROM schema_meta WHERE id = 1");
      assert.deepEqual(meta, [{ version: 2, updated_at: firstUpdatedAt }]);

      const jobs = await sqlExec(inspect2, "SELECT pr, generation, due, comment FROM jobs WHERE pr = 42");
      assert.deepEqual(jobs, [{ pr: 42, generation: 4, due: null, comment: 777 }]);
    } finally {
      await inspect2.dispose();
    }
  }),
);

test(
  "incompatible future schema_meta.version=99 throws and refuses unsafe downgrade",
  { timeout: 30000 },
  withDirs(async ({ persistDir, harness, sqlDir }) => {
    const seeder = openSqlTool(persistDir, sqlDir);
    try {
      await sqlBatch(seeder, [
        { sql: "CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL)" },
        { sql: "INSERT INTO schema_meta (id, version, updated_at) VALUES (1, 99, ?)", params: [Date.now()] },
      ]);
    } finally {
      await seeder.dispose();
    }

    const real = openRealWorker(persistDir, harness);
    try {
      const res = await real.dispatchFetch("http://canary.invalid/metrics");
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.match(body.error, /Incompatible repository schema version 99/);
    } finally {
      await real.dispose();
    }

    const inspect = openSqlTool(persistDir, sqlDir);
    try {
      const meta = await sqlExec(inspect, "SELECT version FROM schema_meta WHERE id = 1");
      assert.deepEqual(meta, [{ version: 99 }]);
    } finally {
      await inspect.dispose();
    }
  }),
);

test(
  "retention boundaries prune deliveries >7d and closed jobs >30d on reconcile while keeping recent/active rows",
  { timeout: 30000 },
  withDirs(async ({ persistDir, harness, sqlDir }) => {
    const now = Date.now();
    const seeder = openSqlTool(persistDir, sqlDir);
    try {
      await sqlBatch(seeder, [
        { sql: "CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL)" },
        { sql: "INSERT INTO schema_meta (id, version, updated_at) VALUES (1, 1, ?)", params: [now - 40 * DAY] },
        { sql: "CREATE TABLE repository_access (id INTEGER PRIMARY KEY, paused INTEGER NOT NULL, epoch INTEGER NOT NULL)" },
        { sql: "CREATE TABLE access_deliveries (id TEXT PRIMARY KEY, time INTEGER NOT NULL)" },
        { sql: "CREATE TABLE deliveries (id TEXT PRIMARY KEY, time INTEGER NOT NULL)" },
        { sql: "CREATE TABLE jobs (pr INTEGER PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL, comment INTEGER, reviewed INTEGER)" },
        { sql: "INSERT INTO deliveries VALUES ('d-old', ?)", params: [now - 7 * DAY - 10_000] },
        { sql: "INSERT INTO deliveries VALUES ('d-recent', ?)", params: [now - 6 * DAY] },
        { sql: "INSERT INTO access_deliveries VALUES ('a-old', ?)", params: [now - 7 * DAY - 10_000] },
        { sql: "INSERT INTO access_deliveries VALUES ('a-recent', ?)", params: [now - 6 * DAY] },
        // Closed job older than 30 days (no comment) -> pruned on reconcile
        { sql: "INSERT INTO jobs VALUES (10, 2, NULL, 0, NULL, ?)", params: [now - 30 * DAY - 10_000] },
        // Closed job younger than 30 days -> kept on reconcile
        { sql: "INSERT INTO jobs VALUES (11, 2, NULL, 0, NULL, ?)", params: [now - 29 * DAY] },
        // Active pending job -> kept and reported in metrics
        { sql: "INSERT INTO jobs VALUES (12, 1, ?, 0, NULL, NULL)", params: [now + 60_000] },
        // Closed job older than 30 days WITH active comment -> re-queued by reconcile and kept
        { sql: "INSERT INTO jobs VALUES (13, 3, NULL, 0, 555, ?)", params: [now - 31 * DAY] },
        // Reconciliation job (pr = 0) due immediately
        { sql: "INSERT INTO jobs VALUES (0, 1, ?, 0, NULL, NULL)", params: [now - 1000] },
      ]);
    } finally {
      await seeder.dispose();
    }

    const real = openRealWorker(persistDir, harness);
    try {
      // Trigger delivery retention pruning via schedule (immediate=true keeps due <= now)
      const schedRes = await real.dispatchFetch("http://canary.invalid/schedule", {
        method: "POST",
        body: JSON.stringify({ delivery: "d-new", pr: 12, immediate: true }),
      });
      assert.deepEqual(await schedRes.json(), { ok: true });

      // Trigger access_deliveries retention pruning via updateAccess (resume)
      const accessRes = await real.dispatchFetch("http://canary.invalid/access", {
        method: "POST",
        body: JSON.stringify({ delivery: "a-new", access: "resume" }),
      });
      assert.deepEqual(await accessRes.json(), { ok: true });

      // Make pr=0 due now (updateAccess set it to now + DEBOUNCE_MS) and invoke alarm() to run reconcile
      const preAlarmMetrics = await (await real.dispatchFetch("http://canary.invalid/metrics")).json();
      assert.equal(preAlarmMetrics.trackedDeliveries, 4, "d-old and a-old pruned; d-recent, d-new, a-recent, a-new remain");
      assert.equal(preAlarmMetrics.activeComments, 1);
      assert.equal(preAlarmMetrics.pendingJobs, 2, "pr=0 and pr=12 pending");
      assert.equal(typeof preAlarmMetrics.oldestDueMs, "number");
    } finally {
      await real.dispose();
    }

    // Set pr=0 due to past and push pr=12 due far out so alarm() executes only reconcile without fetching pr=12
    const bump = openSqlTool(persistDir, sqlDir);
    try {
      await sqlBatch(bump, [
        { sql: "UPDATE jobs SET due = ? WHERE pr = 0", params: [Date.now() - 1000] },
        { sql: "UPDATE jobs SET due = ? WHERE pr = 12", params: [Date.now() + 60_000] },
      ]);
    } finally {
      await bump.dispose();
    }

    const realReconcile = openRealWorker(persistDir, harness);
    try {
      const alarmRes = await realReconcile.dispatchFetch("http://canary.invalid/alarm", { method: "POST" });
      assert.deepEqual(await alarmRes.json(), { ok: true });
    } finally {
      await realReconcile.dispose();
    }

    const inspect = openSqlTool(persistDir, sqlDir);
    try {
      const deliveries = (await sqlExec(inspect, "SELECT id FROM deliveries ORDER BY id")).map((r) => r.id);
      assert.deepEqual(deliveries, ["d-new", "d-recent"]);

      const accessDeliveries = (await sqlExec(inspect, "SELECT id FROM access_deliveries ORDER BY id")).map((r) => r.id);
      assert.deepEqual(accessDeliveries, ["a-new", "a-recent"]);

      const jobRows = await sqlExec(inspect, "SELECT pr, due, comment FROM jobs ORDER BY pr");
      const jobPrs = jobRows.map((r) => r.pr);
      assert.deepEqual(jobPrs, [11, 12, 13], "pr=0 cleared, pr=10 (>30d closed) pruned, pr=11/12/13 kept");
      const pr13 = jobRows.find((r) => r.pr === 13);
      assert.equal(pr13.comment, 555);
      assert.equal(typeof pr13.due, "number", "commented PR is re-queued by reconcile");
    } finally {
      await inspect.dispose();
    }
  }),
);
