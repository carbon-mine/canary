import { DurableObject } from "cloudflare:workers";
import { assessPull, github, GitHubError, installationToken, repoPath } from "./github.js";
import { pilotScope, type Env } from "./worker.js";

type Job = { pr: number; generation: number; due: number; attempts: number; comment: number | null };
const DEBOUNCE_MS = 4000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export class RepositoryReview extends DurableObject<Env> {
  private get sql() { return this.ctx.storage.sql; }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec("CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, time INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS jobs (pr INTEGER PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL, comment INTEGER, reviewed INTEGER)");
  }

  private enqueue(pr: number, due: number) {
    this.sql.exec(`INSERT INTO jobs (pr,generation,due,attempts) VALUES (?,1,?,0)
      ON CONFLICT(pr) DO UPDATE SET generation=generation+1,due=excluded.due,attempts=0`, pr, due);
  }

  async schedule(delivery: string | null, pr: number) {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM deliveries WHERE time < ?", now - 7 * DAY);
      if (delivery && this.sql.exec("SELECT id FROM deliveries WHERE id = ?", delivery).toArray().length) return;
      if (delivery) this.sql.exec("INSERT INTO deliveries VALUES (?,?)", delivery, now);
      this.enqueue(pr, now + DEBOUNCE_MS);
    });
    await this.arm();
  }

  private async arm() {
    const next = this.sql.exec<{ due: number | null }>("SELECT MIN(due) AS due FROM jobs").one().due;
    if (next === null) return;
    const armed = await this.ctx.storage.getAlarm();
    if (armed === null || armed > next) await this.ctx.storage.setAlarm(Math.max(Date.now() + 100, next));
  }

  private async reconcile(token: string) {
    const open = new Set<number>();
    for (let page = 1; page <= 10; page++) {
      const result = await github<{ number: number }[]>(repoPath + "/pulls?state=open&per_page=100&page=" + page, token);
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
    const scope = pilotScope(this.env);
    if (!scope || this.env.REVIEW_MODE === "disabled") return;
    const batch = this.sql.exec<Job>("SELECT * FROM jobs WHERE due <= ? ORDER BY due LIMIT 3", Date.now()).toArray();
    let token: string | undefined;
    for (const job of batch) {
      const current = () => this.sql.exec<{ generation: number }>(
        "SELECT generation FROM jobs WHERE pr = ?", job.pr).toArray()[0]?.generation === job.generation;
      if (!current()) continue;
      try {
        token ??= await installationToken(this.env, scope.installation, scope.repo);
        if (job.pr === 0) {
          await this.reconcile(token);
          this.sql.exec("DELETE FROM jobs WHERE pr=0 AND generation=?", job.generation);
        } else {
          const mode = this.env.REVIEW_MODE === "comments" && String(job.pr) === this.env.DOGFOOD_PR ? "comments" : "shadow";
          const result = await assessPull({ token, number: job.pr, mode, slug: this.env.APP_SLUG,
            commentId: job.comment ?? undefined, current });
          if (result.commentId) this.sql.exec("UPDATE jobs SET comment=? WHERE pr=?", result.commentId, job.pr);
          if (result.retry) {
            this.sql.exec("UPDATE jobs SET due=? WHERE pr=? AND generation=?", Date.now() + DEBOUNCE_MS, job.pr, job.generation);
          } else if (result.closed) {
            this.sql.exec("DELETE FROM jobs WHERE pr=? AND generation=?", job.pr, job.generation);
          } else {
            this.sql.exec("UPDATE jobs SET due=NULL,reviewed=?,attempts=0 WHERE pr=? AND generation=?",
              Date.now(), job.pr, job.generation);
            console.log(JSON.stringify({ event: "assessment", pr: job.pr, head: result.head, mode,
              rules: result.findings?.map(finding => finding.id), complete: result.complete }));
          }
        }
      } catch (error) {
        const delay = Math.max(Math.min(2 ** job.attempts, 60) * MINUTE,
          error instanceof GitHubError ? (error.retryAfterSeconds ?? 0) * 1000 : 0);
        this.sql.exec("UPDATE jobs SET due=?,attempts=attempts+1 WHERE pr=? AND generation=?",
          Date.now() + delay, job.pr, job.generation);
        console.error(JSON.stringify({ event: "assessment_retry", pr: job.pr,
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
