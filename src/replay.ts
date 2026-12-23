import { readFile } from "node:fs/promises";
import { evaluate } from "./policy.js";
import { analyzeDiff, type DiffChange } from "./heuristics.js";
import { buildDeterministicAdvisory, shouldGenerateAdvisory } from "./advisory.js";
import { renderComment } from "./comment.js";

const USAGE = "Usage: npm run replay -- <fixture.json> [--format json|markdown] [--plain] [--hybrid]";
const args = process.argv.slice(2);
const plain = args.includes("--plain");
const hybrid = args.includes("--hybrid");
const positional = args.filter((arg: string) => arg !== "--plain" && arg !== "--hybrid");
const [fixture, option, format, ...extra] = positional;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function path(value: unknown): value is string {
  return typeof value === "string" && value.split("/").every(segment =>
    segment.length > 0 && segment !== "." && segment !== "..") && !value.includes("\0");
}

function changesFrom(raw: unknown): DiffChange[] {
  if (!Array.isArray(raw)) throw new Error("changes must be an array");
  return raw.map((value, i) => {
    const change = record(value);
    if (!path(change.path)) throw new Error("changes[" + i + "].path must be a repository-relative path");
    if (change.previousPath !== undefined && !path(change.previousPath)) {
      throw new Error("changes[" + i + "].previousPath must be a repository-relative path");
    }
    if (change.status !== undefined && typeof change.status !== "string") {
      throw new Error("changes[" + i + "].status must be a string");
    }
    if (change.patch !== undefined && typeof change.patch !== "string") {
      throw new Error("changes[" + i + "].patch must be a string");
    }
    return {
      path: change.path,
      previousPath: change.previousPath,
      status: change.status,
      ...(typeof change.patch === "string" ? { patch: change.patch } : {}),
      ...(typeof change.additions === "number" ? { additions: change.additions } : {}),
      ...(typeof change.deletions === "number" ? { deletions: change.deletions } : {}),
    };
  });
}

async function replay() {
  if (!fixture || extra.length || option && (option !== "--format" || !["json", "markdown"].includes(format ?? ""))) {
    throw new Error(USAGE);
  }
  const raw: unknown = JSON.parse(await readFile(fixture, "utf8"));
  const snapshot = record(raw);
  const changes = changesFrom(Array.isArray(raw) ? raw : snapshot.changes);
  const findings = evaluate(changes);
  const hasPatch = changes.some(c => c.patch !== undefined);
  const heuristics = hybrid || hasPatch ? analyzeDiff(changes, { ruleFindings: findings }) : undefined;
  const advisory = heuristics && shouldGenerateAdvisory({ ruleFindings: findings, heuristics })
    ? buildDeterministicAdvisory({ ruleFindings: findings, heuristics, changes })
    : undefined;
  if (format !== "markdown") {
    console.log(JSON.stringify(hybrid ? { findings, heuristics, ...(advisory ? { advisory } : {}) } : findings, null, 2));
    return;
  }

  const { repository, pr, head, base, draft, complete, existing } = snapshot;
  if (typeof repository !== "string" || !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repository) ||
      repository.endsWith("/.") || repository.endsWith("/..")) {
    throw new Error("repository must be a GitHub owner/repository name");
  }
  if (typeof pr !== "number" || !Number.isSafeInteger(pr) || pr < 1) throw new Error("pr must be a positive integer");
  if (typeof head !== "string" || !/^[a-f0-9]{40}$/.test(head)) throw new Error("head must be a Git commit SHA");
  if (typeof base !== "string" || !/^[a-f0-9]{40}$/.test(base)) throw new Error("base must be a Git commit SHA");
  if (typeof draft !== "boolean" || typeof complete !== "boolean" || typeof existing !== "boolean") {
    throw new Error("draft, complete and existing must be booleans");
  }
  const rendered = renderComment({ repository, pr, head, base, draft, complete, findings, plain, heuristics, advisory, changes }, existing);
  if (rendered) console.log(rendered);
}

try {
  await replay();
} catch (error) {
  console.error("Replay failed. " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
