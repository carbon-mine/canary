export type Change = { path: string; previousPath?: string };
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

export type Finding = { id: string; question: string; paths: string[] };

function matches(path: string, pattern: string) {
  return pattern.endsWith("/**") ? path.startsWith(pattern.slice(0, -2)) : path === pattern;
}

export function evaluate(changes: readonly Change[], policy = selfPolicy): Finding[] {
  const uniquePaths = new Set(changes.flatMap(({ path, previousPath }) =>
    previousPath === undefined ? [path] : [path, previousPath]));
  return policy.flatMap(rule => {
    const paths = [...uniquePaths].filter(path => rule.paths.some(pattern => matches(path, pattern))).sort();
    return paths.length ? [{ id: rule.id, question: rule.question, paths }] : [];
  });
}

/* Dogfood fixture: a policy-file change should request owner judgment. */
