import { DurableObject } from "cloudflare:workers";
import { assessPull, github, GitHubError, installationToken } from "./github.js";
import { activeRepositories, panelAdvisory } from "./scope.js";
import type { Env } from "./worker.js";
import type { InstallationAccess } from "./webhook.js";

type Job = { pr: number; generation: number; due: number; attempts: number; comment: number | null };
export const CURRENT_SCHEMA_VERSION = 1;
export type RepositoryMetrics = {
  schemaVersion: number;
  paused: boolean;
  accessEpoch: number;
  pendingJobs: number;
  oldestDueMs: number | null;
  activeComments: number;
  trackedDeliveries: number;
};
const DEBOUNCE_MS = 4000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export class RepositoryReview extends DurableObject<Env> {
  private get sql() { return this.ctx.storage.sql; }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.migrate();
  }

  private migrate() {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
      );
      const row = this.sql.exec<{ version: number }>(
        "SELECT version FROM schema_meta WHERE id = 1",
      ).toArray()[0];
      const storedVersion = row?.version ?? 0;
      if (storedVersion > CURRENT_SCHEMA_VERSION) {
        throw new Error(
          `Incompatible repository schema version ${storedVersion}; supported maximum is ${CURRENT_SCHEMA_VERSION}`,
        );
      }
      if (storedVersion < 1) {
        this.sql.exec("CREATE TABLE IF NOT EXISTS repository_access (id INTEGER PRIMARY KEY, paused INTEGER NOT NULL, epoch INTEGER NOT NULL)");
        this.sql.exec("CREATE TABLE IF NOT EXISTS access_deliveries (id TEXT PRIMARY KEY, time INTEGER NOT NULL)");
        this.sql.exec("CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, time INTEGER NOT NULL)");
        this.sql.exec("CREATE TABLE IF NOT EXISTS jobs (pr INTEGER PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL, comment INTEGER, reviewed INTEGER)");
      }
      if (storedVersion < CURRENT_SCHEMA_VERSION) {
        this.sql.exec(
          `INSERT INTO schema_meta (id, version, updated_at) VALUES (1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
          CURRENT_SCHEMA_VERSION,
          Date.now(),
        );
      }
    });
  }

  metrics(): RepositoryMetrics {
    const schemaVersion = this.sql.exec<{ version: number }>(
      "SELECT version FROM schema_meta WHERE id = 1",
    ).toArray()[0]?.version ?? 0;
    const access = this.accessState();
    const pending = this.sql.exec<{ count: number; oldest: number | null }>(
      "SELECT COUNT(*) AS count, MIN(due) AS oldest FROM jobs WHERE due IS NOT NULL",
    ).one();
    const activeComments = this.sql.exec<{ count: number }>(
      "SELECT COUNT(*) AS count FROM jobs WHERE pr <> 0 AND comment IS NOT NULL",
    ).one().count;
    const trackedDeliveries = this.sql.exec<{ count: number }>(
      "SELECT (SELECT COUNT(*) FROM deliveries) + (SELECT COUNT(*) FROM access_deliveries) AS count",
    ).one().count;
    return {
      schemaVersion,
      paused: access.paused === 1,
      accessEpoch: access.epoch,
      pendingJobs: pending.count,
      oldestDueMs: pending.oldest,
      activeComments,
      trackedDeliveries,
    };
  }

  private enqueue(pr: number, due: number) {
    this.sql.exec(`INSERT INTO jobs (pr,generation,due,attempts) VALUES (?,1,?,0)
      ON CONFLICT(pr) DO UPDATE SET generation=generation+1,due=excluded.due,attempts=0`, pr, due);
  }

  private accessState() {
    return this.sql.exec<{ paused: number; epoch: number }>(
      "SELECT paused,epoch FROM repository_access WHERE id=1").toArray()[0] ?? { paused: 0, epoch: 0 };
  }

  private setPaused(paused: boolean) {
    this.sql.exec(`INSERT INTO repository_access VALUES (1,?,1)
      ON CONFLICT(id) DO UPDATE SET paused=excluded.paused,epoch=epoch+1`, paused ? 1 : 0);
  }

  async updateAccess(delivery: string, access: InstallationAccess) {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM access_deliveries WHERE time < ?", now - 7 * DAY);
      if (this.sql.exec("SELECT id FROM access_deliveries WHERE id=?", delivery).toArray().length) {
        // A signed redelivery can reconcile an active scope without replaying a permission change.
        if (access === "resume" && !this.accessState().paused) {
          this.sql.exec("INSERT OR IGNORE INTO jobs (pr,generation,due,attempts) VALUES (0,1,?,0)",
            now + DEBOUNCE_MS);
        }
        return;
      }
      this.sql.exec("INSERT INTO access_deliveries VALUES (?,?)", delivery, now);
      this.setPaused(access !== "resume");
      if (access === "remove") {
        this.sql.exec("DELETE FROM jobs");
        this.sql.exec("DELETE FROM deliveries");
      } else if (access === "resume") {
        this.enqueue(0, now + DEBOUNCE_MS);
      }
    });
    // A previously armed alarm can wake, observe the pause, and return.
    await this.arm();
  }

  async schedule(delivery: string | null, pr: number, immediate = false) {
    if (this.accessState().paused) return false;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM deliveries WHERE time < ?", now - 7 * DAY);
      if (delivery && this.sql.exec("SELECT id FROM deliveries WHERE id = ?", delivery).toArray().length) return;
      if (delivery) this.sql.exec("INSERT INTO deliveries VALUES (?,?)", delivery, now);
      this.enqueue(pr, immediate ? now : now + DEBOUNCE_MS);
    });
    await this.arm();
    return true;
  }

  private async arm() {
    if (this.accessState().paused) return;
    const next = this.sql.exec<{ due: number | null }>("SELECT MIN(due) AS due FROM jobs").one().due;
    if (next === null) return;
    const armed = await this.ctx.storage.getAlarm();
    if (armed === null || armed > next) await this.ctx.storage.setAlarm(Math.max(Date.now() + 100, next));
  }

  private async reconcile(repository: string, token: string, current: () => boolean) {
    const repoPath = "/repos/" + repository;
    const open = new Set<number>();
    for (let page = 1; page <= 10; page++) {
      const result = await github<{ number: number }[]>(repoPath + "/pulls?state=open&per_page=100&page=" + page, token);
      if (!current()) return;
      for (const pr of result.data) open.add(pr.number);
      if (!result.next) break;
      if (page === 10) throw new Error("Open pull request inventory incomplete");
    }
    for (const job of this.sql.exec<{ pr: number }>("SELECT pr FROM jobs WHERE pr <> 0 AND comment IS NOT NULL")) open.add(job.pr);
    for (const number of open) {
      this.sql.exec(`INSERT INTO jobs (pr,generation,due,attempts) VALUES (?,1,?,0)
        ON CONFLICT(pr) DO UPDATE SET generation=generation+1,due=excluded.due
        WHERE jobs.due IS NULL`, number, Date.now());
    }
    this.sql.exec("DELETE FROM jobs WHERE due IS NULL AND reviewed < ?", Date.now() - 30 * DAY);
  }

  async alarm() {
    const scope = activeRepositories(this.env).find(candidate =>
      this.ctx.id.equals(this.env.REPOSITORY.idFromName(candidate.stateKey)));
    const accessEpoch = this.accessState().epoch;
    if (!scope || this.accessState().paused) return;
    const sameAccess = () => this.accessState().epoch === accessEpoch;
    const batch = this.sql.exec<Job>("SELECT * FROM jobs WHERE due <= ? ORDER BY due LIMIT 3", Date.now()).toArray();
    const tokens: Partial<Record<"read" | "write", string>> = {};
    for (const job of batch) {
      const current = () => sameAccess() && this.sql.exec<{ generation: number }>(
        "SELECT generation FROM jobs WHERE pr = ?", job.pr).toArray()[0]?.generation === job.generation;
      if (!current()) continue;
      const publisher = panelAdvisory(this.env.PANEL_ADVISORY, scope, job.pr, this.env.PANEL_ADVISORY_SCOPE);
      try {
        const mode = publisher || job.pr === scope.commentPr ? "comments" : "shadow";
        const access = mode === "comments" ? "write" : "read";
        const token = tokens[access] ??= await installationToken(publisher ?? this.env,
          publisher?.installationId ?? scope.installationId, scope.repositoryId, access);
        if (!current()) continue;
        if (job.pr === 0) {
          await this.reconcile(scope.fullName, token, current);
          if (!current()) continue;
          this.sql.exec("DELETE FROM jobs WHERE pr=0 AND generation=?", job.generation);
        } else {
          const started = Date.now();
          const result = await assessPull({
            token, repository: scope.fullName, policy: scope.rules, number: job.pr, mode,
            slug: publisher?.APP_SLUG ?? this.env.APP_SLUG, appId: publisher?.APP_ID ?? this.env.APP_ID,
            commentId: job.comment ?? undefined, current,
            artBaseUrl: this.env.CANARY_ART_BASE_URL,
            plain: this.env.CANARY_PLAIN_COMMENTS === "1",
            configuredMaintainers: scope.maintainers,
            tagMaintainers: scope.tagMaintainers,
          });
          if (!sameAccess()) return;
          if (result.commentId) this.sql.exec("UPDATE jobs SET comment=? WHERE pr=?", result.commentId, job.pr);
          if (result.retry) {
            this.sql.exec("UPDATE jobs SET due=? WHERE pr=? AND generation=?", Date.now() + DEBOUNCE_MS, job.pr, job.generation);
            console.log(JSON.stringify({ event: "assessment_stale", repository: scope.fullName, pr: job.pr, mode }));
          } else if (result.closed) {
            this.sql.exec("DELETE FROM jobs WHERE pr=? AND generation=?", job.pr, job.generation);
          } else {
            this.sql.exec("UPDATE jobs SET due=NULL,reviewed=?,attempts=0 WHERE pr=? AND generation=?",
              Date.now(), job.pr, job.generation);
            console.log(JSON.stringify({
              event: "assessment", repository: scope.fullName, policyRevision: scope.policyRevision,
              pr: job.pr, head: result.head, base: result.base, mode, draft: result.draft,
              filesRead: result.filesRead, filesExpected: result.filesExpected, elapsedMs: Date.now() - started,
              rules: result.findings?.map(finding => finding.id), complete: result.complete,
              authorTrusted: result.authorTrusted, maintainersCount: result.maintainersCount,
            }));
          }
        }
      } catch (error) {
        if (!current()) continue;
        if (!publisher && error instanceof GitHubError && error.status === 404 &&
            error.endpoint === "POST /app/installations/{id}/access_tokens") {
          this.setPaused(true);
          console.error(JSON.stringify({ event: "assessment_access_paused", repository: scope.fullName,
            reason: "installation_token_unavailable" }));
          return;
        }
        const delay = Math.max(Math.min(2 ** job.attempts, 60) * MINUTE,
          error instanceof GitHubError ? (error.retryAfterSeconds ?? 0) * 1000 : 0);
        this.sql.exec("UPDATE jobs SET due=?,attempts=attempts+1 WHERE pr=? AND generation=?",
          Date.now() + delay, job.pr, job.generation);
        console.error(JSON.stringify({ event: "assessment_retry", repository: scope.fullName, pr: job.pr,
          status: error instanceof GitHubError ? error.status : undefined,
          endpoint: error instanceof GitHubError ? error.endpoint : undefined,
          category: error instanceof GitHubError ? error.category : undefined,
          acceptedPermissions: error instanceof GitHubError ? error.acceptedPermissions : undefined,
          seconds: delay / 1000 }));
      }
    }
    await this.arm();
  }
}
