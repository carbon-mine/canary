import { selfPolicy, type Rule } from "./policy.js";
import { isValidLogin, normalizeMaintainers } from "./maintainers.js";

export type RepositoryScope = {
  repositoryId: number;
  installationId: number;
  fullName: string;
  stateKey: string;
  policyRevision: string;
  rules: readonly Rule[];
  commentPr?: number;
  maintainers?: readonly string[];
  tagMaintainers?: boolean;
};

type Config = {
  REPO_ID?: string;
  INSTALLATION_ID?: string;
  REVIEW_MODE?: string;
  DOGFOOD_PR?: string;
  REPOSITORY_POLICIES?: string;
};

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ?
    value as Record<string, unknown> : {};
}

const VALID_SENSITIVITIES = new Set(["critical", "high", "medium", "low"]);
const VALID_APP_SLUGS = new Set(["canary", "carbon-canary", "canary-panel", "carbon-canary-panel", "mine-canary"]);

function safeRelativePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    !/[\p{C}]/u.test(value) && value.split("/").every(segment => segment &&
      segment !== "." && segment !== ".." && !segment.replaceAll("\\*", "").includes("\\"));
}

function rulesAt(value: unknown, field: string): Rule[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) throw new Error(field);
  const used = new Set<string>();
  return value.map((raw, index) => {
    const rule = object(raw);
    const key = field + "[" + index + "]";
    if (typeof rule.id !== "string" || !/^[a-z][a-z\d-]{0,63}$/.test(rule.id) || used.has(rule.id)) {
      throw new Error(key + ".id");
    }
    used.add(rule.id);
    if (typeof rule.question !== "string" || !rule.question.trim() || rule.question.length > 300 ||
        /[\p{C}]/u.test(rule.question)) throw new Error(key + ".question");
    if (!Array.isArray(rule.paths) || !rule.paths.length || rule.paths.length > 64 ||
        !rule.paths.every(safeRelativePath)) {
      throw new Error(key + ".paths");
    }
    if (rule.category !== undefined && (typeof rule.category !== "string" || !/^[a-z][a-z\d-]{0,31}$/.test(rule.category))) {
      throw new Error(key + ".category");
    }
    if (rule.sensitivity !== undefined && (typeof rule.sensitivity !== "string" || !VALID_SENSITIVITIES.has(rule.sensitivity))) {
      throw new Error(key + ".sensitivity");
    }
    if (rule.action !== undefined && (typeof rule.action !== "string" || !rule.action.trim() ||
        rule.action.length > 300 || /[\p{C}]/u.test(rule.action))) {
      throw new Error(key + ".action");
    }
    if (rule.references !== undefined && (!Array.isArray(rule.references) || rule.references.length > 16 ||
        !rule.references.every(ref => safeRelativePath(ref) && !/^[a-z]+:/i.test(ref)))) {
      throw new Error(key + ".references");
    }
    return {
      id: rule.id,
      question: rule.question,
      paths: rule.paths as string[],
      ...(rule.category !== undefined ? { category: rule.category as string } : {}),
      ...(rule.sensitivity !== undefined ? { sensitivity: rule.sensitivity as "critical" | "high" | "medium" | "low" } : {}),
      ...(rule.action !== undefined ? { action: rule.action as string } : {}),
      ...(rule.references !== undefined ? { references: rule.references as string[] } : {}),
    };
  });
}

/** Additional repositories are opt-in, Carbon Mine only, and always read-only. */
export function parseRepositoryPolicies(raw: string, reservedRepoId?: number): RepositoryScope[] {
  if (new TextEncoder().encode(raw).byteLength > 5000) throw new Error("REPOSITORY_POLICIES length");
  let document;
  try { document = object(JSON.parse(raw)); } catch { throw new Error("REPOSITORY_POLICIES JSON"); }
  if (document.version !== 1) throw new Error("REPOSITORY_POLICIES.version");
  if (!Array.isArray(document.repositories) || document.repositories.length > 20) {
    throw new Error("REPOSITORY_POLICIES.repositories");
  }
  const ids = new Set(reservedRepoId === undefined ? [] : [reservedRepoId]);
  const names = new Set(["carbon-mine/canary"]);
  const active: RepositoryScope[] = [];
  for (const [index, rawEntry] of document.repositories.entries()) {
    const entry = object(rawEntry);
    const field = "REPOSITORY_POLICIES.repositories[" + index + "]";
    const { repositoryId, installationId, fullName, policyRevision, mode } = entry;
    if (!positiveId(repositoryId) || ids.has(repositoryId)) throw new Error(field + ".repositoryId");
    ids.add(repositoryId);
    if (!positiveId(installationId)) throw new Error(field + ".installationId");
    if (typeof fullName !== "string" || !/^carbon-mine\/[a-z0-9_-][a-z0-9_.-]*$/.test(fullName) ||
        names.has(fullName)) throw new Error(field + ".fullName");
    names.add(fullName);
    if (typeof policyRevision !== "string" || policyRevision.length !== 40 || !/^[a-f\d]{40}$/.test(policyRevision)) {
      throw new Error(field + ".policyRevision");
    }
    if (mode !== undefined && mode !== "disabled" && mode !== "shadow") throw new Error(field + ".mode");
    const { maintainers: rawMaintainers, tagMaintainers } = entry;
    if (rawMaintainers !== undefined && (!Array.isArray(rawMaintainers) || rawMaintainers.length > 32 ||
        !rawMaintainers.every(isValidLogin))) {
      throw new Error(field + ".maintainers");
    }
    if (tagMaintainers !== undefined && typeof tagMaintainers !== "boolean") {
      throw new Error(field + ".tagMaintainers");
    }
    const rules = rulesAt(entry.rules, field + ".rules");
    if (mode === "shadow") {
      active.push({
        repositoryId,
        installationId,
        fullName,
        policyRevision,
        rules,
        stateKey: installationId + ":" + repositoryId,
        ...(rawMaintainers !== undefined ? { maintainers: normalizeMaintainers(rawMaintainers as string[]) } : {}),
        ...(tagMaintainers !== undefined ? { tagMaintainers } : {}),
      });
    }
  }
  return active;
}

/** The Panel-only installation starts with a single PR and requires explicit wider authorization. */
export function panelAdvisory(raw: string | undefined, scope: RepositoryScope, pr: number, mode?: string) {
  if (!raw || !positiveId(pr) || scope.fullName !== "carbon-mine/carbonpanel" ||
      (mode !== undefined && mode !== "repository")) return;
  let config;
  try { config = object(JSON.parse(raw)); } catch { return; }
  const { repositoryId, installationId, appId, appKey, appSlug, pullRequest } = config;
  if (repositoryId !== scope.repositoryId || (mode === undefined && pullRequest !== pr) ||
      !positiveId(installationId) || installationId === scope.installationId ||
      typeof appId !== "string" || !/^[1-9][0-9]*$/.test(appId) ||
      typeof appKey !== "string" || !appKey.startsWith("-----BEGIN PRIVATE KEY-----") ||
      typeof appSlug !== "string" || !VALID_APP_SLUGS.has(appSlug)) return;
  return { installationId, APP_ID: appId, APP_KEY: appKey, APP_SLUG: appSlug };
}

export function activeRepositories(env: Config): RepositoryScope[] {
  if (env.REVIEW_MODE === "disabled") return [];
  const repositoryId = Number(env.REPO_ID);
  const installationId = Number(env.INSTALLATION_ID);
  const commentPr = Number(env.DOGFOOD_PR);
  const scopes: RepositoryScope[] = [];
  if (positiveId(repositoryId) && positiveId(installationId)) {
    // Keep the established namespace key so existing canary comment identities survive the upgrade.
    scopes.push({ repositoryId, installationId, fullName: "carbon-mine/canary", stateKey: String(repositoryId),
      policyRevision: "deployed-self-policy", rules: selfPolicy,
      commentPr: env.REVIEW_MODE === "comments" && positiveId(commentPr) ? commentPr : undefined });
  }
  if (env.REPOSITORY_POLICIES) {
    try {
      scopes.push(...parseRepositoryPolicies(env.REPOSITORY_POLICIES, positiveId(repositoryId) ? repositoryId : undefined));
    } catch (error) {
      console.error(JSON.stringify({ event: "invalid_repository_policy",
        field: error instanceof Error ? error.message : "REPOSITORY_POLICIES" }));
    }
  }
  return scopes;
}
