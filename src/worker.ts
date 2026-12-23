import type { RepositoryReview } from "./repository.js";
import type { Credentials } from "./github.js";
import type { AdvisoryAiBinding } from "./advisory.js";
import { activeRepositories } from "./scope.js";
import { deliveryTarget, installationAccess, validSignature } from "./webhook.js";
import {
  ART_STATES, artHeaders, READINESS_STATES, renderBannerSvg, renderCanaryArtSvg, renderPerchSvg, renderStatusCardSvg, renderStatusStripSvg, SENSITIVITY_LEVELS,
  type ArtState, type ArtTheme, type Readiness, type Sensitivity,
} from "./art.js";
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
  CANARY_ART_BASE_URL?: string;
  CANARY_PLAIN_COMMENTS?: string;
  ALWAYS_COMMENT?: string;
  AI?: AdvisoryAiBinding;
  ADVISORY_LLM?: string;
  ADVISORY_MODEL?: string;
  HYBRID_MODEL?: string;
};

const MAX_BYTES = 1024 * 1024;
const VALID_THEMES = new Set<ArtTheme>(["dark", "light", "auto"]);

function pickTheme(value: string | null): ArtTheme {
  return value && VALID_THEMES.has(value as ArtTheme) ? (value as ArtTheme) : "auto";
}

function pickSensitivity(value: string | null, fallback: Sensitivity = "none"): Sensitivity {
  return value && (SENSITIVITY_LEVELS as readonly string[]).includes(value) ? (value as Sensitivity) : fallback;
}

function pickReadiness(value: string | null, fallback: Readiness = "ready"): Readiness {
  return value && (READINESS_STATES as readonly string[]).includes(value) ? (value as Readiness) : fallback;
}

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
    const url = new URL(request.url);
    const pathname = url.pathname;
    if (request.method === "GET" && pathname === "/health") {
      return Response.json({
        service: "canary",
        ok: true,
        mode: env.REVIEW_MODE ?? "shadow",
        panelAdvisoryScope: env.PANEL_ADVISORY_SCOPE ?? "designated-pr",
        artEnabled: env.CANARY_PLAIN_COMMENTS !== "1",
        alwaysComment: env.ALWAYS_COMMENT === "1",
        aiBound: Boolean(env.AI),
        advisoryLlm: env.ADVISORY_LLM === "1",
        hybridModel: env.HYBRID_MODEL === "1",
      });
    }
    if (request.method === "GET" && pathname.startsWith("/art/canary/") && pathname.endsWith(".svg")) {
      const state = pathname.slice("/art/canary/".length, -".svg".length);
      if (!(ART_STATES as readonly string[]).includes(state)) return new Response("Not found", { status: 404 });
      const svg = renderCanaryArtSvg({
        state: state as ArtState,
        sensitivity: pickSensitivity(url.searchParams.get("sensitivity"), state === "flagged" ? "high" : "none"),
        theme: pickTheme(url.searchParams.get("theme")),
      });
      return new Response(svg, { status: 200, headers: artHeaders() });
    }
    if (request.method === "GET" && (pathname === "/art/banner.svg" || pathname === "/art/card.svg")) {
      const rawState = url.searchParams.get("state") ?? "cleared";
      const state = (ART_STATES as readonly string[]).includes(rawState) ? (rawState as ArtState) : "cleared";
      const rawCount = Number(url.searchParams.get("findings") ?? "0");
      const findingsCount = Number.isSafeInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, 999) : 0;
      const riskParam = url.searchParams.get("risk");
      const parsedRisk = riskParam !== null && /^\d{1,3}$/.test(riskParam) ? Number(riskParam) : undefined;
      const riskScore = parsedRisk !== undefined && parsedRisk <= 100
        ? (parsedRisk <= 10 ? Math.max(1, parsedRisk) : Math.max(1, Math.min(10, Math.round(parsedRisk / 10))))
        : undefined;
      const renderFn = pathname === "/art/card.svg" ? renderStatusCardSvg : renderBannerSvg;
      const svg = renderFn({
        state,
        sensitivity: pickSensitivity(url.searchParams.get("sensitivity"), state === "flagged" ? "high" : "none"),
        readiness: pickReadiness(url.searchParams.get("readiness"), state === "flagged" ? "needs-review" : "ready"),
        findingsCount,
        firstQuiet: url.searchParams.get("firstQuiet") === "1",
        riskScore,
        theme: pickTheme(url.searchParams.get("theme")),
      });
      return new Response(svg, { status: 200, headers: artHeaders() });
    }
    if (request.method === "GET" && pathname === "/art/perch.svg") {
      const rawState = url.searchParams.get("state") ?? "cleared";
      const state = (ART_STATES as readonly string[]).includes(rawState) ? (rawState as ArtState) : "cleared";
      const svg = renderPerchSvg({
        state,
        sensitivity: pickSensitivity(url.searchParams.get("sensitivity"), state === "flagged" ? "high" : "none"),
        theme: pickTheme(url.searchParams.get("theme")),
      });
      return new Response(svg, { status: 200, headers: artHeaders() });
    }
    if (request.method === "GET" && pathname === "/art/status.svg") {
      const rawCount = Number(url.searchParams.get("findings") ?? "0");
      const findingsCount = Number.isSafeInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, 999) : 0;
      const svg = renderStatusStripSvg({
        sensitivity: pickSensitivity(url.searchParams.get("sensitivity"), "none"),
        readiness: pickReadiness(url.searchParams.get("readiness"), "ready"),
        findingsCount,
        theme: pickTheme(url.searchParams.get("theme")),
      });
      return new Response(svg, { status: 200, headers: artHeaders() });
    }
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
      const accepted = await env.REPOSITORY.getByName(scope.stateKey).schedule(
        delivery,
        "pr" in target ? (target.pr ?? 0) : 0,
        "immediate" in target ? Boolean(target.immediate) : false,
      );
      return new Response(null, { status: accepted ? 202 : 204 });
    }
    return new Response(null, { status: 204 });
  },
  async scheduled(_event, env) {
    await Promise.all(activeRepositories(env).map(scope =>
      env.REPOSITORY.getByName(scope.stateKey).schedule(null, 0)));
  },
} satisfies ExportedHandler<Env>;
