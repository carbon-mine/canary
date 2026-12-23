import { DurableObject } from "cloudflare:workers";
import { assessPull, github, GitHubError, installationTokenDetails } from "./github.js";
import { HEURISTICS_VERSION } from "./heuristics.js";
import { BudgetTracker } from "./context.js";
import { activeRepositories, panelAdvisory } from "./scope.js";
import type { Env } from "./worker.js";
import type { InstallationAccess } from "./webhook.js";

type Job = {
  pr: number;
  generation: number;
  due: number;
  attempts: number;
  comment: number | null;
  last_head: string | null;
  last_base: string | null;
  last_base_ref: string | null;
  last_draft: number | null;
  last_policy: string | null;
};

type OpenPullSummary = {
  number: number;
  draft: boolean;
  head: { sha: string };
  base: { sha: string; ref: string };
};

export const CURRENT_SCHEMA_VERSION = 2;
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
const BATCH_LIMIT = 10;
const TOKEN_SAFETY_BUFFER_MS = 2 * MINUTE;
const MAINTAINERS_TTL_MS = 5 * MINUTE;
const DAILY_REPO_TOKEN_LIMIT = 200_000;
const DAILY_SHARED_TOKEN_LIMIT = 200_000;

export class RepositoryReview extends DurableObject<Env> {
  private get sql() { return this.ctx.storage.sql; }
  private tokenCache = new Map<string, { token: string; expiresAt: number }>();
  private maintainersCache: { list: string[]; fetchedAt: number } | undefined;
  private budgetDay = "";
  private budgetTracker: BudgetTracker | undefined;

  private dailyBudget(): BudgetTracker {
    const today = new Date().toISOString().slice(0, 10);
    if (!this.budgetTracker || this.budgetDay !== today) {
      this.budgetDay = today;
      this.budgetTracker = new BudgetTracker({
        perRepoTokenLimit: DAILY_REPO_TOKEN_LIMIT,
        sharedAccountTokenLimit: DAILY_SHARED_TOKEN_LIMIT,
      });
    }
    return this.budgetTracker;
  }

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
      if (storedVersion < 2) {
        const columns = new Set(
          this.sql.exec<{ name: string }>("PRAGMA table_info(jobs)").toArray().map(col => col.name),
        );
        const additions: readonly [string, string][] = [
          ["last_head", "TEXT"],
          ["last_base", "TEXT"],
          ["last_base_ref", "TEXT"],
          ["last_draft", "INTEGER"],
          ["last_policy", "TEXT"],
        ];
        for (const [name, sqlType] of additions) {
          if (!columns.has(name)) {
            this.sql.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${sqlType}`);
          }
        }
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
    if (paused) {
      this.tokenCache.clear();
      this.maintainersCache = undefined;
    }
  }

  private async cachedToken(
    env: { APP_ID?: string; APP_KEY?: string },
    installationId: number,
    repositoryId: number,
    access: "read" | "write",
  ): Promise<string> {
    const key = `${installationId}:${repositoryId}:${access}`;
    const now = Date.now();
    const cached = this.tokenCache.get(key);
    if (cached && cached.expiresAt - TOKEN_SAFETY_BUFFER_MS > now) {
      return cached.token;
    }
    const fresh = await installationTokenDetails(env, installationId, repositoryId, access);
    this.tokenCache.set(key, fresh);
    return fresh.token;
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
        this.tokenCache.clear();
        this.maintainersCache = undefined;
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

  private async reconcile(
    repository: string,
    token: string,
    policyRevision: string,
    alwaysComment: boolean,
    current: () => boolean,
  ) {
    const repoPath = "/repos/" + repository;
    const openPulls = new Map<number, OpenPullSummary>();
    for (let page = 1; page <= 10; page++) {
      const result = await github<OpenPullSummary[]>(repoPath + "/pulls?state=open&per_page=100&page=" + page, token);
      if (!current()) return;
      for (const pr of result.data) openPulls.set(pr.number, pr);
      if (!result.next) break;
      if (page === 10) throw new Error("Open pull request inventory incomplete");
    }

    const existingJobs = new Map(
      this.sql.exec<{
        pr: number;
        due: number | null;
        comment: number | null;
        last_head: string | null;
        last_base: string | null;
        last_base_ref: string | null;
        last_draft: number | null;
        last_policy: string | null;
      }>("SELECT pr,due,comment,last_head,last_base,last_base_ref,last_draft,last_policy FROM jobs WHERE pr <> 0")
        .toArray()
        .map(row => [row.pr, row]),
    );

    const now = Date.now();
    let skippedUnchanged = 0;
    let enqueued = 0;

    for (const [number, pr] of openPulls) {
      const row = existingJobs.get(number);
      const draftFlag = pr.draft ? 1 : 0;
      // Skip unchanged open PRs when already assessed for this exact revision & policy.
      if (
        row &&
        row.due === null &&
        row.last_head === pr.head.sha &&
        row.last_base === pr.base.sha &&
        row.last_base_ref === pr.base.ref &&
        row.last_draft === draftFlag &&
        row.last_policy === policyRevision &&
        (!alwaysComment || row.comment !== null)
      ) {
        skippedUnchanged++;
        continue;
      }
      this.sql.exec(`INSERT INTO jobs (pr,generation,due,attempts) VALUES (?,1,?,0)
        ON CONFLICT(pr) DO UPDATE SET generation=generation+1,due=excluded.due
        WHERE jobs.due IS NULL`, number, now);
      enqueued++;
    }

    // Check previously commented PRs that disappeared from open inventory (e.g. closed/merged).
    for (const [prNumber, row] of existingJobs) {
      if (row.comment !== null && !openPulls.has(prNumber)) {
        this.sql.exec(`UPDATE jobs SET generation=generation+1,due=? WHERE pr=? AND due IS NULL`, now, prNumber);
        enqueued++;
      }
    }

    this.sql.exec("DELETE FROM jobs WHERE due IS NULL AND reviewed < ?", now - 30 * DAY);
    console.log(JSON.stringify({
      event: "assessment_reconcile",
      repository,
      openCount: openPulls.size,
      enqueued,
      skippedUnchanged,
      alwaysComment,
    }));
  }

  async alarm() {
    const scope = activeRepositories(this.env).find(candidate =>
      this.ctx.id.equals(this.env.REPOSITORY.idFromName(candidate.stateKey)));
    const accessEpoch = this.accessState().epoch;
    if (!scope || this.accessState().paused) return;
    const sameAccess = () => this.accessState().epoch === accessEpoch;
    const alwaysComment = this.env.ALWAYS_COMMENT === "1";
    const batch = this.sql.exec<Job>(
      "SELECT * FROM jobs WHERE due <= ? ORDER BY due LIMIT ?",
      Date.now(),
      BATCH_LIMIT,
    ).toArray();

    for (let idx = 0; idx < batch.length; idx++) {
      const job = batch[idx]!;
      const current = () => sameAccess() && this.sql.exec<{ generation: number }>(
        "SELECT generation FROM jobs WHERE pr = ?", job.pr).toArray()[0]?.generation === job.generation;
      if (!current()) continue;
      const publisher = panelAdvisory(this.env.PANEL_ADVISORY, scope, job.pr, this.env.PANEL_ADVISORY_SCOPE);
      const mode = publisher || job.pr === scope.commentPr ? "comments" : "shadow";
      const access = mode === "comments" ? "write" : "read";
      const instId = publisher?.installationId ?? scope.installationId;
      const policyKey = `${scope.policyRevision}:h${HEURISTICS_VERSION}`;
      try {
        const token = await this.cachedToken(publisher ?? this.env, instId, scope.repositoryId, access);
        if (!current()) continue;
        if (job.pr === 0) {
          await this.reconcile(scope.fullName, token, policyKey, alwaysComment, current);
          if (!current()) continue;
          this.sql.exec("DELETE FROM jobs WHERE pr=0 AND generation=?", job.generation);
        } else {
          const started = Date.now();
          const cachedMaintainers = this.maintainersCache && (Date.now() - this.maintainersCache.fetchedAt < MAINTAINERS_TTL_MS)
            ? this.maintainersCache.list
            : undefined;
          const result = await assessPull({
            token, repository: scope.fullName, policy: scope.rules, number: job.pr, mode,
            slug: publisher?.APP_SLUG ?? this.env.APP_SLUG, appId: publisher?.APP_ID ?? this.env.APP_ID,
            commentId: job.comment ?? undefined, current,
            artBaseUrl: this.env.CANARY_ART_BASE_URL,
            plain: this.env.CANARY_PLAIN_COMMENTS === "1",
            configuredMaintainers: scope.maintainers,
            cachedMaintainers,
            tagMaintainers: scope.tagMaintainers,
            alwaysComment,
            ai: this.env.AI,
            advisoryLlm: this.env.ADVISORY_LLM === "1",
            advisoryModel: this.env.ADVISORY_MODEL,
            hybridModel: this.env.HYBRID_MODEL === "1",
            budget: this.dailyBudget(),
          });
          if (!sameAccess()) return;
          if ("fetchedMaintainers" in result && result.fetchedMaintainers !== undefined) {
            this.maintainersCache = { list: result.fetchedMaintainers, fetchedAt: Date.now() };
          }
          if (result.commentId) this.sql.exec("UPDATE jobs SET comment=? WHERE pr=?", result.commentId, job.pr);
          if (result.retry) {
            this.sql.exec("UPDATE jobs SET due=? WHERE pr=? AND generation=?", Date.now() + DEBOUNCE_MS, job.pr, job.generation);
            console.log(JSON.stringify({ event: "assessment_stale", repository: scope.fullName, pr: job.pr, mode }));
          } else if (result.closed) {
            this.sql.exec("DELETE FROM jobs WHERE pr=? AND generation=?", job.pr, job.generation);
          } else {
            this.sql.exec(
              `UPDATE jobs SET due=NULL,reviewed=?,attempts=0,
                 last_head=?,last_base=?,last_base_ref=?,last_draft=?,last_policy=?
               WHERE pr=? AND generation=?`,
              Date.now(),
              result.head ?? null,
              result.base ?? null,
              result.baseRef ?? null,
              result.draft ? 1 : 0,
              policyKey,
              job.pr,
              job.generation,
            );
            console.log(JSON.stringify({
              event: "assessment", repository: scope.fullName, policyRevision: policyKey,
              pr: job.pr, head: result.head, base: result.base, mode, draft: result.draft,
              filesRead: result.filesRead, filesExpected: result.filesExpected, elapsedMs: Date.now() - started,
              rules: result.findings?.map(finding => finding.id), complete: result.complete,
              authorTrusted: result.authorTrusted, maintainersCount: result.maintainersCount,
              alwaysComment,
              riskScore: result.riskScore,
              heuristicTier: result.heuristicTier,
              signalIds: result.signalIds,
              patchCoverage: result.patchCoverage,
              testDelta: result.testDelta,
              modelStatus: result.modelStatus,
              advisoryStatus: result.advisoryStatus,
              advisorySource: result.advisorySource,
              advisoryModel: result.advisoryModel,
              advisoryDetail: result.advisoryDetail,
            }));
          }
        }
      } catch (error) {
        if (!current()) continue;
        if (error instanceof GitHubError && error.status === 401) {
          this.tokenCache.delete(`${instId}:${scope.repositoryId}:${access}`);
        }
        if (!publisher && error instanceof GitHubError && error.status === 404 &&
            error.endpoint === "POST /app/installations/{id}/access_tokens") {
          this.setPaused(true);
          console.error(JSON.stringify({ event: "assessment_access_paused", repository: scope.fullName,
            reason: "installation_token_unavailable" }));
          return;
        }
        const isRateLimit = error instanceof GitHubError &&
          (error.status === 429 || (error.status === 403 && error.category === "rate_limit"));
        const delay = Math.max(
          Math.min(2 ** job.attempts, 60) * MINUTE,
          error instanceof GitHubError ? (error.retryAfterSeconds ?? 0) * 1000 : 0,
        );
        const retryAt = Date.now() + delay;
        this.sql.exec("UPDATE jobs SET due=?,attempts=attempts+1 WHERE pr=? AND generation=?",
          retryAt, job.pr, job.generation);
        if (isRateLimit) {
          // Circuit breaker: back off the remaining batch instead of hammering GitHub rate limits.
          for (let j = idx + 1; j < batch.length; j++) {
            const remaining = batch[j]!;
            this.sql.exec("UPDATE jobs SET due=? WHERE pr=? AND generation=?",
              retryAt, remaining.pr, remaining.generation);
          }
          console.error(JSON.stringify({
            event: "assessment_rate_limited",
            repository: scope.fullName,
            pr: job.pr,
            status: error.status,
            deferredJobs: batch.length - idx,
            seconds: delay / 1000,
          }));
          await this.arm();
          return;
        }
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
