import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const run = promisify(execFile);
const revision = /^[a-f0-9]{40}$/;
const slug = /^[a-z][a-z\d-]{0,63}$/;

export async function shadowReport(input, { repository, policy, pulls }) {
  const active = new Map(pulls.filter(pr => pr.state === "open" && !pr.draft).map(pr => [pr.number, pr]));
  const matches = new Map();
  const counters = { superseded: 0, retries: 0 };
  let lineNumber = 0;
  for await (const line of input) {
    lineNumber++;
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      throw new Error("Invalid assessment JSON on line " + lineNumber);
    }
    if (entry?.repository !== repository || entry.mode === "comments") continue;
    if (entry.event === "assessment_stale") counters.superseded++;
    if (entry.event === "assessment_retry") counters.retries++;
    if (entry.event !== "assessment" || entry.mode !== "shadow" || entry.policyRevision !== policy) continue;
    const pr = active.get(entry.pr);
    if (!pr || pr.head.sha !== entry.head || pr.base.sha !== entry.base || entry.draft !== false) continue;
    if (!Number.isSafeInteger(entry.observedAt) ||
        typeof entry.complete !== "boolean" || !Array.isArray(entry.rules) ||
        !entry.rules.every(rule => typeof rule === "string" && slug.test(rule)) ||
        ![entry.filesRead, entry.filesExpected, entry.elapsedMs].every(value =>
          Number.isSafeInteger(value) && value >= 0)) continue;
    const previous = matches.get(entry.pr);
    if (previous && previous.observedAt > entry.observedAt) continue;
    matches.set(entry.pr, {
      number: entry.pr, url: "https://github.com/" + repository + "/pull/" + entry.pr,
      head: entry.head, base: entry.base, observedAt: entry.observedAt, complete: entry.complete,
      filesRead: entry.filesRead, filesExpected: entry.filesExpected, elapsedMs: entry.elapsedMs,
      rules: entry.rules,
    });
  }
  const assessments = [...matches.values()].sort((a, b) => a.number - b.number);
  const withinCount = assessments.filter(item => item.elapsedMs <= 120_000).length;
  const total = assessments.length;
  const withinTwoMinutes = {
    count: withinCount,
    total,
    fraction: total === 0 ? null : withinCount / total,
  };
  return {
    repository, policy, comparedAt: new Date().toISOString(),
    openNonDraft: active.size, currentAssessments: matches.size, ...counters,
    withinTwoMinutes,
    assessments,
  };
}

export async function* assessmentCapture(input) {
  let frame = "";
  for await (const line of input) {
    if (!frame && !line.startsWith("{")) continue;
    frame += line + "\n";
    if (!line.startsWith("}") && !(line.startsWith("{") && line.endsWith("}"))) continue;
    const invocation = JSON.parse(frame);
    frame = "";
    for (const log of invocation.logs ?? []) {
      for (const message of log.message ?? []) {
        if (typeof message !== "string" || !message.startsWith("{")) continue;
        let entry;
        try { entry = JSON.parse(message); } catch { continue; }
        if (entry?.event === "assessment_access_route") {
          yield JSON.stringify({ event: entry.event, delivery: entry.delivery, repositories: entry.repositories,
            observedAt: invocation.eventTimestamp });
          continue;
        }
        if (!["assessment", "assessment_retry", "assessment_stale"].includes(entry?.event)) continue;
        const { event, repository, policyRevision, pr, mode, head, base, draft, complete,
          filesRead, filesExpected, elapsedMs, rules } = entry;
        yield JSON.stringify({ event, repository, policyRevision, pr, mode, head, base, draft, complete,
          filesRead, filesExpected, elapsedMs, rules, observedAt: invocation.eventTimestamp });
      }
    }
  }
}

async function main() {
  if (process.argv[2] === "capture") {
    const worker = process.argv[3];
    if (process.argv.length > 4 || (worker && !/^carbon-mine-canary(?:-staging)?$/.test(worker))) {
      throw new Error("Usage: node scripts/shadow-report.mjs capture [worker]");
    }
    const entry = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
    const tail = worker ? spawn(process.execPath, [entry, "tail", worker, "--format", "json",
      "--search", "assessment"], { stdio: ["ignore", "pipe", "inherit"] }) : undefined;
    const exit = tail && once(tail, "exit").catch(() => [1, null]);
    const stop = () => tail?.kill();
    if (tail) process.once("SIGINT", stop);
    const input = createInterface({ input: tail?.stdout ?? process.stdin, crlfDelay: Infinity });
    try {
      for await (const record of assessmentCapture(input)) console.log(record);
      if (exit) {
        const [code, signal] = await exit;
        if (code !== 0 && signal !== "SIGTERM") throw new Error("Wrangler tail ended unexpectedly");
      }
    } finally {
      process.off("SIGINT", stop);
      stop();
      input.close();
    }
    return;
  }
  const [repository, policy, capture] = process.argv.slice(2);
  if (!/^carbon-mine\/[a-z0-9_-][a-z0-9_.-]*$/.test(repository ?? "") ||
      !(revision.test(policy ?? "") || (repository === "carbon-mine/canary" && policy === "deployed-self-policy")) ||
      !capture || process.argv.length !== 5) {
    throw new Error("Usage: node scripts/shadow-report.mjs <repository> <policy-revision> <capture.ndjson>");
  }
  const { stdout } = await run("gh", ["api", "--hostname", "github.com", "--paginate", "--slurp",
    "repos/" + repository + "/pulls?state=open&per_page=100"], { timeout: 30000, maxBuffer: 20 * 1024 * 1024 })
    .catch(() => { throw new Error("Could not read current open PRs using GitHub CLI"); });
  const pulls = JSON.parse(stdout).flat();
  const input = createInterface({ input: createReadStream(capture, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    console.log(JSON.stringify(await shadowReport(input, { repository, policy, pulls }), null, 2));
  } finally {
    input.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
