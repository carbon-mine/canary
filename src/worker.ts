import type { RepositoryReview } from "./repository.js";
import type { Credentials } from "./github.js";
import { activeRepositories } from "./scope.js";
import { deliveryTarget, installationAccess, validSignature } from "./webhook.js";
export { RepositoryReview } from "./repository.js";

export type Env = Credentials & {
  REPOSITORY: DurableObjectNamespace<RepositoryReview>;
  WEBHOOK_SECRET?: string;
  REPO_ID?: string;
  INSTALLATION_ID?: string;
  REVIEW_MODE?: string;
  // When set, canary publishes only on this designated dogfood PR.
  DOGFOOD_PR?: string;
  REPOSITORY_POLICIES?: string;
  PANEL_ADVISORY?: string;
  PANEL_ADVISORY_SCOPE?: string;
};

const MAX_BYTES = 1024 * 1024;

async function readBody(request: Request) {
  if (Number(request.headers.get("content-length")) > MAX_BYTES || !request.body) return;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(MAX_BYTES);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > MAX_BYTES) {
      await reader.cancel();
      return;
    }
    buffer.set(value, length);
    length += value.length;
  }
  return buffer.subarray(0, length);
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname === "/health") return Response.json({ service: "canary", ok: true });
    if (request.method !== "POST" || pathname !== "/github/webhook") return new Response("Not found", { status: 404 });
    if (!env.WEBHOOK_SECRET) return new Response("Webhook disabled", { status: 503 });
    const bytes = await readBody(request);
    if (!bytes) return new Response("Body too large or missing", { status: 413 });
    if (!await validSignature(bytes, env.WEBHOOK_SECRET, request.headers.get("x-hub-signature-256"))) {
      return new Response("Invalid signature", { status: 401 });
    }
    const event = request.headers.get("x-github-event") ?? "";
    if (event === "ping") return new Response(null, { status: 204 });
    const delivery = request.headers.get("x-github-delivery");
    if (!delivery || !/^[0-9a-f-]{36}$/i.test(delivery)) return new Response("Invalid delivery ID", { status: 400 });
    const accessEvent = event === "installation" || event === "installation_repositories";
    if (!accessEvent && event !== "pull_request" && event !== "push") return new Response(null, { status: 204 });
    let payload;
    try { payload = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { return new Response("Invalid JSON", { status: 400 }); }
    const repositories = activeRepositories(env);
    if (accessEvent) {
      const routed = await Promise.all(repositories.map(async scope => {
        const access = installationAccess(event, payload, scope);
        if (!access) return;
        await env.REPOSITORY.getByName(scope.stateKey).updateAccess(delivery, access);
        return scope.fullName;
      }));
      console.log(JSON.stringify({ event: "assessment_access_route", delivery, repositories: routed.filter(Boolean) }));
      return new Response(null, { status: 204 });
    }
    for (const scope of repositories) {
      const target = deliveryTarget(event, payload, scope);
      if (!target) continue;
      const accepted = await env.REPOSITORY.getByName(scope.stateKey).schedule(delivery, target.pr ?? 0);
      return new Response(null, { status: accepted ? 202 : 204 });
    }
    return new Response(null, { status: 204 });
  },
  async scheduled(_event, env) {
    await Promise.all(activeRepositories(env).map(scope =>
      env.REPOSITORY.getByName(scope.stateKey).schedule(null, 0)));
  },
} satisfies ExportedHandler<Env>;
