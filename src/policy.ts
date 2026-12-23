export type Sensitivity = "critical" | "high" | "medium" | "low" | "none";
export type Readiness = "ready" | "needs-review" | "draft" | "incomplete" | "pending";

export type Change = { path: string; previousPath?: string; status?: string };
export type Rule = {
  id: string;
  paths: readonly string[];
  question: string;
  category?: string;
  sensitivity?: Exclude<Sensitivity, "none">;
  action?: string;
  references?: readonly string[];
};

export const selfPolicy: readonly Rule[] = [
  { id: "github-access", category: "permissions", sensitivity: "critical",
    paths: ["src/github.ts", "src/worker.ts"],
    question: "Does this change what canary receives, reads, or writes on GitHub?",
    action: "Confirm webhook verification, permissions, and API access stay minimal and safe." },
  { id: "review-policy", category: "policy", sensitivity: "high",
    paths: ["src/policy.ts", "src/scope.ts"],
    question: "Will this change which pull requests are brought to a maintainer?",
    action: "Verify sensitive paths stay covered and no existing rule is unintentionally weakened." },
  { id: "state", category: "reliability", sensitivity: "high",
    paths: ["src/repository.ts"],
    question: "Could this change how pending reviews recover after an interruption?",
    action: "Check lease, retry, debounce, and pause/removal handling across restarts." },
  { id: "release", category: "ci-release", sensitivity: "high",
    paths: [".github/workflows/**", ".github/CODEOWNERS", "wrangler.jsonc", "package-lock.json"],
    question: "Does this change which code or dependencies run in CI or production?",
    action: "Confirm release gates, pinned dependencies, and deployment bindings remain intact." },
  { id: "comment", category: "communication", sensitivity: "medium",
    paths: ["src/comment.ts", "src/art.ts"],
    question: "Could this change what canary publishes or who gets notified?",
    action: "Check escaping, branding (canary), clarity, and sticky-comment behavior." },
  { id: "context", category: "data-egress", sensitivity: "high",
    paths: ["src/context.ts", "src/clef-replay.ts"],
    question: "Could this change what context or data is sent to a decision model?",
    action: "Confirm public-only gating, secret redaction, and bounded evidence IDs stay enforced." },
];

export type Finding = {
  id: string;
  question: string;
  paths: string[];
  previousPaths?: string[];
  category?: string;
  sensitivity?: Exclude<Sensitivity, "none">;
  action?: string;
  references?: string[];
};

const SENSITIVITY_RANK: Record<Sensitivity, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function highestSensitivity(findings: readonly Finding[]): Sensitivity {
  let max: Sensitivity = "none";
  for (const finding of findings) {
    const level: Sensitivity = finding.sensitivity ?? "medium";
    if (SENSITIVITY_RANK[level] > SENSITIVITY_RANK[max]) max = level;
  }
  return max;
}

export function deriveReadiness(input: {
  findings: readonly Finding[];
  draft: boolean;
  complete: boolean;
  pending?: boolean;
}): Readiness {
  if (input.pending) return "pending";
  if (input.draft) return "draft";
  if (input.findings.length > 0) return "needs-review";
  if (!input.complete) return "incomplete";
  return "ready";
}

export function inferSensitivityFromRule(rule: Pick<Rule, "id" | "sensitivity" | "category">): Exclude<Sensitivity, "none"> {
  if (rule.sensitivity) return rule.sensitivity;
  const text = (rule.id + " " + (rule.category ?? "")).toLowerCase();
  if (/(auth|secret|token|perm|access|security|egress|priv)/.test(text)) return "critical";
  if (/(workflow|release|ci|migrat|db|data|policy|state|deploy|updater|api|contract)/.test(text)) return "high";
  if (/(doc|copy|comment|ui|brand|config)/.test(text)) return "medium";
  return "medium";
}

/** Only stars are special. Two stars spanning an entire segment cross directory boundaries. */
function pathMatcher(pattern: string): RegExp {
  const parts = pattern.split("/");
  const fragments = parts.map((segment, index) => {
    const last = index === parts.length - 1;
    if (segment === "**") return last ? "[^/]+(?:/[^/]+)*" : "(?:[^/]+/)*";
    const escaped = segment.replace(/\\\*|\*+|[.+?^${}()|[\]\\]/g, token =>
      token === "\\*" ? "\\*" : token.startsWith("*") ? "[^/]*" : "\\" + token);
    return escaped + (last ? "" : "/");
  });
  // The negative lookahead matches the absolute end, including paths containing newlines.
  return new RegExp("^" + fragments.join("") + "(?![\\s\\S])", "u");
}

export function evaluate(changes: readonly Change[], policy: readonly Rule[] = selfPolicy): Finding[] {
  const current = new Set<string>();
  const previous = new Set<string>();
  for (const change of changes) {
    if (change.status === "removed") previous.add(change.path);
    else current.add(change.path);
    if (change.previousPath !== undefined) previous.add(change.previousPath);
  }
  const all = [...new Set([...current, ...previous])].sort();
  return policy.flatMap(rule => {
    const matchers = rule.paths.map(pathMatcher);
    const paths = all.filter(path => matchers.some(matcher => matcher.test(path)));
    if (!paths.length) return [];
    const previousPaths = paths.filter(path => !current.has(path));
    return [{
      id: rule.id,
      question: rule.question,
      paths,
      ...(rule.category ? { category: rule.category } : {}),
      sensitivity: inferSensitivityFromRule(rule),
      ...(rule.action ? { action: rule.action } : {}),
      ...(rule.references?.length ? { references: [...rule.references] } : {}),
      ...(previousPaths.length ? { previousPaths } : {}),
    }];
  });
}
