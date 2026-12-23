import { evaluate, type Rule } from "./policy.js";
import { analyzeDiff, type DiffChange } from "./heuristics.js";
import { createClefAiAdapter, runHybridAssessment } from "./decision-engine.js";
import { generateVerboseAdvisory, type AdvisoryAiBinding } from "./advisory.js";
import type { BudgetTracker, RepoVisibility } from "./context.js";
import { marker, renderComment } from "./comment.js";
import {
  isTrustedAuthor, maintainersToTag, resolveTrustedMaintainers, type Collaborator,
} from "./maintainers.js";

const MAX_PATCH_BYTES_PER_FILE = 16_000;
const MAX_TOTAL_PATCH_BYTES = 128_000;

export type Credentials = {
  APP_ID?: string;
  APP_KEY?: string;
  APP_SLUG?: string;
};

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function appJwt(id: string, pem: string) {
  const encoder = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  const claims = base64url(encoder.encode(JSON.stringify({ iat: now - 30, exp: now + 540, iss: id })));
  const message = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9." + claims;
  const raw = atob(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, ""));
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(raw, ch => ch.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(message));
  return message + "." + base64url(new Uint8Array(signature));
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterSeconds?: number,
    readonly endpoint?: string,
    readonly acceptedPermissions?: string,
    readonly category?: string,
  ) {
    super("GitHub API status " + status);
  }
}

export async function github<T>(
  path: string, token: string, method = "GET", body?: object,
): Promise<{ data: T; next: boolean }> {
  const response = await fetch("https://api.github.com" + path, {
    method, redirect: "error",
    headers: {
      Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
      "User-Agent": "carbon-mine-canary", "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const retry = response.headers.get("retry-after");
    const reset = response.headers.get("x-ratelimit-remaining") === "0"
      ? Number(response.headers.get("x-ratelimit-reset")) - Math.floor(Date.now() / 1000)
      : undefined;
    const seconds = retry === null ? reset : Number(retry);
    const required = response.headers.get("x-accepted-github-permissions") ?? "";
    const accepted = /^[a-z0-9_,;= ]{1,240}$/.test(required) ? required : undefined;
    const payload = await response.json<{ message?: unknown }>().catch(() => null);
    const message = typeof payload?.message === "string" ? payload.message.toLowerCase() : "";
    const category = message.includes("rate limit") ? "rate_limit" :
      message.includes("not accessible by integration") ? "integration_access" : undefined;
    // The URL uses fixed GitHub routes, but IDs and queries do not belong in logs.
    const endpoint = method + " " + path.replace(/\?.*$/, "").replace(/\d+/g, "{id}");
    throw new GitHubError(response.status, seconds && seconds > 0 && Number.isFinite(seconds) ? seconds : undefined,
      endpoint, accepted, category);
  }
  return { data: await response.json<T>(), next: response.headers.get("link")?.includes('rel="next"') ?? false };
}

export async function installationTokenDetails(env: Credentials, installation: number, repoId: number,
  access: "read" | "write"): Promise<{ token: string; expiresAt: number }> {
  if (!env.APP_ID || !env.APP_KEY) throw new Error("GitHub App credentials are unset");
  const jwt = await appJwt(env.APP_ID, env.APP_KEY);
  const { data } = await github<{ token: string; expires_at?: string }>("/app/installations/" + installation + "/access_tokens",
    jwt, "POST", { repository_ids: [repoId], permissions: { pull_requests: access, metadata: "read" } });
  const parsedExpiry = data.expires_at ? Date.parse(data.expires_at) : NaN;
  const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + 50 * 60_000;
  return { token: data.token, expiresAt };
}

export async function installationToken(env: Credentials, installation: number, repoId: number,
  access: "read" | "write") {
  return (await installationTokenDetails(env, installation, repoId, access)).token;
}

export type Pull = {
  number: number; state: string; draft: boolean; changed_files: number;
  head: { sha: string }; base: { sha: string; ref: string; repo?: { private?: boolean } };
  user?: { login?: string; type?: string };
  author_association?: string;
};

type File = {
  filename: string;
  previous_filename?: string;
  status?: string;
  patch?: string;
  additions?: number;
  deletions?: number;
};
type Comment = {
  id: number; body: string | null; issue_url: string;
  user?: { type: string; login: string };
  performed_via_github_app?: { id: number } | null;
};

function sameRevision(a: Pull, b: Pull) {
  return a.head.sha === b.head.sha && a.base.sha === b.base.sha &&
    a.base.ref === b.base.ref && a.state === b.state && a.draft === b.draft;
}

async function listFiles(path: string, token: string, current: () => boolean) {
  const files: DiffChange[] = [];
  let totalPatchBytes = 0;
  for (let page = 1; page <= 30; page++) {
    const result = await github<File[]>(path + "/files?per_page=100&page=" + page, token);
    if (!current()) return;
    for (const file of result.data) {
      let patch: string | undefined;
      if (typeof file.patch === "string" && totalPatchBytes < MAX_TOTAL_PATCH_BYTES) {
        const remaining = MAX_TOTAL_PATCH_BYTES - totalPatchBytes;
        const limit = Math.min(MAX_PATCH_BYTES_PER_FILE, remaining);
        patch = file.patch.length > limit ? file.patch.slice(0, limit) : file.patch;
        totalPatchBytes += patch.length;
      }
      files.push({
        path: file.filename,
        previousPath: file.previous_filename,
        status: file.status,
        ...(patch !== undefined ? { patch } : {}),
        ...(typeof file.additions === "number" ? { additions: file.additions } : {}),
        ...(typeof file.deletions === "number" ? { deletions: file.deletions } : {}),
      });
    }
    if (!result.next) return { files, truncated: false };
  }
  return { files, truncated: true };
}

async function findComment(repoPath: string, path: string, token: string,
  identity: { slug: string; appId?: string }, knownId?: number) {
  const expectedIssue = "https://api.github.com" + path.replace(/\/comments$/, "");
  const owned = (comment: Comment) => {
    if (comment.issue_url !== expectedIssue || comment.user?.type !== "Bot" ||
        !comment.body?.startsWith(marker)) return false;
    if (identity.appId && comment.performed_via_github_app) {
      return String(comment.performed_via_github_app.id) === identity.appId;
    }
    return comment.user.login.toLowerCase() === identity.slug.toLowerCase() + "[bot]";
  };
  if (knownId) {
    try {
      const { data } = await github<Comment>(repoPath + "/issues/comments/" + knownId, token);
      if (owned(data)) return data;
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 404) throw error;
    }
    // A maintainer may have removed the advisory. Preserve the stored ID as a tombstone.
    return null;
  }
  for (let page = 1; page <= 20; page++) {
    const result = await github<Comment[]>(path + "?per_page=100&page=" + page, token);
    const ownedComment = result.data.find(owned);
    if (ownedComment) return ownedComment;
    if (!result.next) return undefined;
  }
  throw new Error("Comment inventory incomplete");
}

async function listMaintainers(repoPath: string, token: string, configured?: readonly string[]): Promise<string[]> {
  let collaborators: Collaborator[] = [];
  try {
    for (let page = 1; page <= 5; page++) {
      const result = await github<Collaborator[]>(repoPath + "/collaborators?per_page=100&page=" + page, token);
      collaborators.push(...result.data);
      if (!result.next) break;
    }
  } catch (error) {
    // Gracefully fall back to configured maintainers when token lacks collaborator read access.
    if (!(error instanceof GitHubError) || (error.status !== 403 && error.status !== 404)) throw error;
    collaborators = [];
  }
  return resolveTrustedMaintainers({ collaborators, configured });
}

export async function assessPull(input: {
  repository: string; policy: readonly Rule[];
  token: string; number: number; mode: "comments" | "shadow";
  slug?: string; appId?: string; commentId?: number;
  artBaseUrl?: string; plain?: boolean;
  configuredMaintainers?: readonly string[];
  cachedMaintainers?: readonly string[];
  tagMaintainers?: boolean;
  alwaysComment?: boolean;
  ai?: AdvisoryAiBinding;
  advisoryLlm?: boolean;
  advisoryModel?: string;
  hybridModel?: boolean;
  budget?: BudgetTracker;
  visibility?: RepoVisibility;
  current: () => boolean;
}) {
  const { token, number, repository } = input;
  const repoPath = "/repos/" + repository;
  const path = repoPath + "/pulls/" + number;
  const comments = repoPath + "/issues/" + number + "/comments";
  const { data: pr } = await github<Pull>(path, token);
  if (pr.state !== "open") return { closed: true as const, findings: [], complete: true };
  if (!input.current()) return { retry: true as const };
  const inventory = pr.draft ? { files: [], truncated: false } : await listFiles(path, token, input.current);
  if (!inventory) return { retry: true as const };
  const { files, truncated } = inventory;
  const findings = evaluate(files, input.policy);
  const heuristics = pr.draft ? undefined : analyzeDiff(files, { ruleFindings: findings });
  const complete = !truncated && new Set(files.map(file => file.path)).size === pr.changed_files;
  const visibility: RepoVisibility = input.visibility
    ?? (pr.base.repo?.private === false ? "public" : pr.base.repo?.private === true ? "private" : "unknown");
  const hasAttention = findings.length > 0 || Boolean(heuristics && (heuristics.signals.length > 0 || heuristics.tier === "high" || heuristics.tier === "critical"));
  const authorLogin = pr.user?.login;
  let trustedMaintainers: string[];
  let fetchedMaintainers: string[] | undefined;
  if (input.cachedMaintainers !== undefined) {
    trustedMaintainers = resolveTrustedMaintainers({
      configured: [...input.cachedMaintainers, ...(input.configuredMaintainers ?? [])],
    });
  } else if (!pr.draft && (hasAttention || input.mode === "shadow")) {
    fetchedMaintainers = await listMaintainers(repoPath, token, input.configuredMaintainers);
    trustedMaintainers = fetchedMaintainers;
  } else {
    trustedMaintainers = resolveTrustedMaintainers({ configured: input.configuredMaintainers });
  }
  const authorTrusted = isTrustedAuthor(authorLogin, trustedMaintainers);
  const taggedMaintainers = hasAttention && !pr.draft
    ? maintainersToTag({
      trustedMaintainers,
      authorLogin,
      enabled: input.tagMaintainers !== false,
    })
    : [];
  let commentId = input.commentId;
  const comment = input.mode === "comments" && input.slug
    ? await findComment(repoPath, comments, token, { slug: input.slug, appId: input.appId }, commentId)
    : undefined;
  const { data: current } = await github<Pull>(path, token);
  if (!sameRevision(pr, current) || !input.current()) return { retry: true as const };

  // Run optional Cloudflare Workers AI decision escalation & verbose advice only after freshness check.
  const decision = !pr.draft && heuristics
    ? await runHybridAssessment({
      repository,
      visibility,
      inferenceEnabled: Boolean(input.hybridModel && input.ai),
      provider: "cloudflare-clef-2",
      baseRevision: pr.base.sha,
      headRevision: pr.head.sha,
      fresh: true,
      ruleFindings: findings,
      heuristics,
      changes: files,
      budget: input.budget,
      adapter: input.ai && input.hybridModel ? createClefAiAdapter(input.ai) : undefined,
    })
    : undefined;
  const advisory = !pr.draft && heuristics
    ? await generateVerboseAdvisory({
      repository,
      visibility,
      enabled: Boolean(input.advisoryLlm && input.ai),
      baseRevision: pr.base.sha,
      headRevision: pr.head.sha,
      ruleFindings: findings,
      heuristics,
      effectiveRiskScore: decision?.effectiveRiskScore ?? heuristics.riskScore,
      changes: files,
      ai: input.ai,
      model: input.advisoryModel,
      budget: input.budget,
    })
    : undefined;

  if (input.mode === "comments" && input.slug && comment !== null) {
    const body = renderComment({ repository, pr: number, head: pr.head.sha,
      base: pr.base.sha, findings, complete, draft: pr.draft,
      filesRead: files.length, filesExpected: pr.changed_files,
      artBaseUrl: input.artBaseUrl, plain: input.plain,
      maintainers: taggedMaintainers,
      authorTrusted,
      authorLogin,
      alwaysComment: input.alwaysComment,
      heuristics,
      advisory,
      decision,
      changes: files,
    }, Boolean(comment));
    if (body && body !== comment?.body) {
      const target = comment ? repoPath + "/issues/comments/" + comment.id : comments;
      const { data } = await github<Comment>(target, token, comment ? "PATCH" : "POST", { body });
      commentId = data.id;
      const { data: publishedRevision } = await github<Pull>(path, token);
      if (!sameRevision(pr, publishedRevision) || !input.current()) return { retry: true as const, commentId };
    } else if (comment) {
      commentId = comment.id;
    }
  }
  return {
    head: pr.head.sha, base: pr.base.sha, baseRef: pr.base.ref, draft: pr.draft, filesRead: files.length,
    filesExpected: pr.changed_files, findings, complete, commentId, closed: false as const, retry: false as const,
    authorTrusted, maintainersCount: trustedMaintainers.length,
    ...(fetchedMaintainers !== undefined ? { fetchedMaintainers } : {}),
    ...(heuristics ? {
      riskScore: decision?.effectiveRiskScore ?? heuristics.riskScore,
      heuristicTier: decision?.effectiveSensitivity ?? heuristics.tier,
      signalIds: heuristics.signals.map(s => s.id),
      patchCoverage: heuristics.blastRadius.patchCoverage,
      testDelta: heuristics.blastRadius.testDelta,
    } : {}),
    ...(decision ? { modelStatus: decision.model.status, modelChoice: decision.model.choice } : {}),
    ...(advisory ? {
      advisoryStatus: advisory.status,
      advisorySource: advisory.source,
      ...(advisory.model ? { advisoryModel: advisory.model } : {}),
      ...(advisory.detail ? { advisoryDetail: advisory.detail } : {}),
    } : {}),
  };
}
