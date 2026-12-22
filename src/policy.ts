export type Change = { path: string; previousPath?: string; status?: string };
export type Rule = { id: string; paths: readonly string[]; question: string };

export const selfPolicy: readonly Rule[] = [
  { id: "github-access", paths: ["src/github.ts", "src/worker.ts"],
    question: "Does this change what canary receives, reads, or writes on GitHub?" },
  { id: "review-policy", paths: ["src/policy.ts"],
    question: "Will this change which pull requests are brought to a maintainer?" },
  { id: "state", paths: ["src/repository.ts"],
    question: "Could this change how pending reviews recover after an interruption?" },
  { id: "release", paths: [".github/workflows/**", ".github/CODEOWNERS", "wrangler.jsonc", "package-lock.json"],
    question: "Does this change which code or dependencies run in CI or production?" },
  { id: "comment", paths: ["src/comment.ts"],
    question: "Could this change what canary publishes or who gets notified?" },
];

export type Finding = { id: string; question: string; paths: string[]; previousPaths?: string[] };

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
    return [{ id: rule.id, question: rule.question, paths,
      ...(previousPaths.length ? { previousPaths } : {}) }];
  });
}
