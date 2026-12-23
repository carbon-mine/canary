import type { RepositoryScope } from "./scope.js";

const actions = new Set(["opened", "synchronize", "reopened", "edited", "ready_for_review", "converted_to_draft", "closed"]);

export async function validSignature(body: Uint8Array<ArrayBuffer>, secret: string, header: string | null) {
  if (!header || !/^sha256=[a-f0-9]{64}$/.test(header)) return false;
  const bytes = Uint8Array.from(header.slice(7).match(/../g) ?? [], hex => Number.parseInt(hex, 16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, bytes, body);
}

type RepositoryIdentity = { id: number; full_name: string };

export type InstallationAccess = "suspend" | "remove" | "resume";

type Envelope = {
  action?: string; number?: number; ref?: string;
  installation?: { id: number };
  repository?: RepositoryIdentity;
  repositories_added?: RepositoryIdentity[];
  repositories_removed?: RepositoryIdentity[];
};

export function deliveryTarget(event: string, payload: Envelope,
  scope: Pick<RepositoryScope, "repositoryId" | "installationId" | "fullName">) {
  if (payload?.installation?.id !== scope.installationId || payload?.repository?.id !== scope.repositoryId ||
    typeof payload.repository.full_name !== "string" ||
    payload.repository.full_name.toLowerCase() !== scope.fullName) return;
  if (event === "push") return { reconcile: true } as const;
  if (event !== "pull_request" || !payload.action || !actions.has(payload.action)) return;
  const pr = payload.number;
  if (typeof pr !== "number" || !Number.isSafeInteger(pr) || pr < 1) return;
  return { pr, immediate: payload.action === "opened" } as const;
}

/** An installation-wide event applies only to scopes with that exact installation ID. */
export function installationAccess(event: string, payload: Envelope,
  scope: Pick<RepositoryScope, "repositoryId" | "installationId" | "fullName">): InstallationAccess | undefined {
  if (payload?.installation?.id !== scope.installationId) return;
  if (event === "installation") {
    if (payload.action === "deleted") return "remove";
    if (payload.action === "suspend") return "suspend";
    if (payload.action === "unsuspend") return "resume";
  }
  if (event !== "installation_repositories") return;
  const repositories = payload.action === "added" ? payload.repositories_added :
    payload.action === "removed" ? payload.repositories_removed : undefined;
  if (!Array.isArray(repositories) || !repositories.some(repo =>
    repo?.id === scope.repositoryId && typeof repo.full_name === "string" &&
    repo.full_name.toLowerCase() === scope.fullName)) return;
  return payload.action === "added" ? "resume" : "remove";
}
