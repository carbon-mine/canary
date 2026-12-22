import type { RepositoryScope } from "./scope.js";

const actions = new Set(["opened", "synchronize", "reopened", "edited", "ready_for_review", "converted_to_draft", "closed"]);

export async function validSignature(body: Uint8Array<ArrayBuffer>, secret: string, header: string | null) {
  if (!header || !/^sha256=[a-f0-9]{64}$/.test(header)) return false;
  const bytes = Uint8Array.from(header.slice(7).match(/../g) ?? [], hex => Number.parseInt(hex, 16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, bytes, body);
}

type Envelope = {
  action?: string; number?: number; ref?: string;
  installation?: { id: number };
  repository?: { id: number; full_name: string };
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
  return { pr } as const;
}
