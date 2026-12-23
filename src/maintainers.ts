/** Strict GitHub username pattern (1-39 chars, alphanumeric or single hyphens, no leading/trailing hyphen). */
const GITHUB_LOGIN_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

const MAX_MAINTAINERS = 32;
const DEFAULT_MAX_TAGS = 10;

export type Collaborator = {
  login?: string;
  type?: string;
  role_name?: string;
  permissions?: {
    admin?: boolean;
    maintain?: boolean;
    push?: boolean;
    triage?: boolean;
    pull?: boolean;
  };
};

export function isValidLogin(value: unknown): value is string {
  return typeof value === "string" && GITHUB_LOGIN_RE.test(value);
}

/** Filters to valid human GitHub logins, deduplicates case-insensitively, and sorts deterministically. */
export function normalizeMaintainers(logins: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const login of logins) {
    if (!isValidLogin(login)) continue;
    const key = login.toLowerCase();
    if (!seen.has(key)) seen.set(key, login);
  }
  return [...seen.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, login]) => login)
    .slice(0, MAX_MAINTAINERS);
}

function isMaintainerCollaborator(collaborator: Collaborator): boolean {
  if (!collaborator || !isValidLogin(collaborator.login)) return false;
  if (collaborator.type !== undefined && collaborator.type !== "User") return false;
  if (collaborator.login.toLowerCase().endsWith("[bot]")) return false;
  const role = collaborator.role_name?.toLowerCase();
  return Boolean(
    collaborator.permissions?.admin === true ||
    collaborator.permissions?.maintain === true ||
    role === "admin" ||
    role === "maintain",
  );
}

/** Resolves trusted maintainers dynamically from GitHub collaborators plus optional policy entries. */
export function resolveTrustedMaintainers(input: {
  collaborators?: readonly Collaborator[];
  configured?: readonly string[];
}): string[] {
  const candidates: string[] = [];
  for (const collaborator of input.collaborators ?? []) {
    if (isMaintainerCollaborator(collaborator) && collaborator.login) {
      candidates.push(collaborator.login);
    }
  }
  for (const login of input.configured ?? []) {
    candidates.push(login);
  }
  return normalizeMaintainers(candidates);
}

/** Returns true only when the PR author is a verified trusted maintainer. */
export function isTrustedAuthor(
  authorLogin: string | undefined,
  trustedMaintainers: readonly string[],
): boolean {
  if (!isValidLogin(authorLogin)) return false;
  const target = authorLogin.toLowerCase();
  return trustedMaintainers.some(login => login.toLowerCase() === target);
}

/** Selects deterministic maintainer handles to mention, excluding the PR author. */
export function maintainersToTag(input: {
  trustedMaintainers: readonly string[];
  authorLogin?: string;
  enabled?: boolean;
  maxTags?: number;
}): string[] {
  if (input.enabled === false) return [];
  const max = input.maxTags ?? DEFAULT_MAX_TAGS;
  if (max <= 0) return [];
  const authorKey = isValidLogin(input.authorLogin) ? input.authorLogin.toLowerCase() : undefined;
  return normalizeMaintainers(input.trustedMaintainers)
    .filter(login => login.toLowerCase() !== authorKey)
    .slice(0, max);
}
