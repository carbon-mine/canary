import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { pathToFileURL } from "node:url";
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
  return {
    repository, policy, comparedAt: new Date().toISOString(),
    openNonDraft: active.size, currentAssessments: matches.size, ...counters,
    assessments: [...matches.values()].sort((a, b) => a.number - b.number),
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
  if (process.argv[2] === "capture" && process.argv.length === 3) {
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const record of assessmentCapture(input)) console.log(record);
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
