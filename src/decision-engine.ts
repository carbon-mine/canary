import {
  CLEF_MODEL,
  clefContextRequest,
  clefResult,
  type ClefContextRequest,
} from "./clef-replay.js";
import {
  BudgetTracker,
  buildDecisionContext,
  combineAssessment,
  detectSecret,
  type BlockedReason,
  type CombinedAssessment,
  type CoverageStatus,
  type DiffHunk,
  type ModelAssessment,
  type ProviderId,
  type RepoVisibility,
  type RuleContext,
  type TrustedRef,
} from "./context.js";
import {
  parseUnifiedPatchHunks,
  RISK_MAX,
  RISK_MIN,
  riskScoreToTier,
  type DiffChange,
  type HeuristicAnalysis,
} from "./heuristics.js";
import type { Finding, Sensitivity } from "./policy.js";

export type DecisionAdapter = {
  readonly provider: ProviderId;
  readonly model: string;
  run(request: ClefContextRequest): Promise<unknown>;
};

export type AiBinding = {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
};

export function createClefAiAdapter(ai: AiBinding): DecisionAdapter {
  return {
    provider: "cloudflare-clef-2",
    model: "clef-2",
    run(request: ClefContextRequest): Promise<unknown> {
      return ai.run(CLEF_MODEL, request as unknown as Record<string, unknown>);
    },
  };
}

export type HybridModelStatus =
  | "not_escalated"
  | "disabled"
  | "non_public"
  | "unapproved_provider"
  | "suspected_secret"
  | "no_evidence"
  | "budget_exhausted"
  | "unavailable"
  | "malformed"
  | "completed";

export type HybridModelOutcome = {
  status: HybridModelStatus;
  choice?: "owner" | "routine" | "unknown";
  probability?: number;
  confidence?: number;
  evidenceIds?: string[];
  coverage?: "complete" | "partial";
  omittedHunkIds?: string[];
  inputTokens?: number;
  detail?: string;
};

export type HybridAssessment = {
  combined: CombinedAssessment;
  effectiveRiskScore: number;
  effectiveSensitivity: Sensitivity;
  model: HybridModelOutcome;
  escalated: boolean;
};

export const DEFAULT_APPROVED_PROVIDERS: readonly ProviderId[] = [
  "cloudflare-clef-2",
];

export type HybridAssessmentInput = {
  repository: string;
  visibility: RepoVisibility;
  inferenceEnabled: boolean;
  provider: ProviderId;
  approvedProviders?: readonly ProviderId[];
  baseRevision: string;
  headRevision: string;
  fresh: boolean;
  ruleFindings: readonly Finding[];
  heuristics: HeuristicAnalysis;
  changes: readonly DiffChange[];
  trustedReferences?: readonly TrustedRef[];
  priorSemanticFlag?: boolean;
  maxInputTokens?: number;
  budget?: BudgetTracker;
  adapter?: DecisionAdapter;
};

const CONTROL_CHARS = /[\x00-\x1f\x7f]/g;
const MAX_POLICY_SUMMARY_LENGTH = 512;

function sanitizeToken(value: string): string {
  return value.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
}

function isHighRiskTier(tier: Sensitivity): boolean {
  return tier === "high" || tier === "critical";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return sanitizeToken(error.message).slice(0, 200);
  }
  return "Unknown error";
}

function buildPolicySummary(heuristics: HeuristicAnalysis): string | undefined {
  const signalIds = [...new Set(heuristics.signals.map((s) => sanitizeToken(s.id)).filter(Boolean))].sort();
  const radius = heuristics.blastRadius;
  const parts = [
    `tier=${heuristics.tier}`,
    `riskScore=${heuristics.riskScore}`,
    `signals=${signalIds.length > 0 ? signalIds.join(",") : "none"}`,
    `files=${radius.filesChanged}`,
    `patched=${radius.filesWithPatch}`,
    `patchCoverage=${radius.patchCoverage}`,
    `subsystems=${radius.subsystems.length}`,
    `layers=${radius.layers.length}`,
    `churn=${radius.churn}`,
    `tests=${radius.testDelta}`,
  ];
  const summary = sanitizeToken(parts.join(" ")).slice(0, MAX_POLICY_SUMMARY_LENGTH);
  if (summary.length === 0 || detectSecret(summary) !== undefined) {
    return undefined;
  }
  return summary;
}

function collectDiffHunks(changes: readonly DiffChange[]): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  for (const change of changes) {
    if (typeof change.patch === "string" && change.patch.length > 0) {
      hunks.push(...parseUnifiedPatchHunks(change.path, change.patch));
    }
  }
  return hunks;
}

function mapBlockedReason(reason: BlockedReason): {
  modelStatus: HybridModelStatus;
  combineStatus: "disabled" | "unavailable";
} {
  switch (reason) {
    case "non_public_repository":
      return { modelStatus: "non_public", combineStatus: "disabled" };
    case "inference_disabled":
      return { modelStatus: "disabled", combineStatus: "disabled" };
    case "unapproved_provider":
      return { modelStatus: "unapproved_provider", combineStatus: "unavailable" };
    case "suspected_secret":
      return { modelStatus: "suspected_secret", combineStatus: "unavailable" };
    case "no_evidence":
    case "invalid_reference":
      return { modelStatus: "no_evidence", combineStatus: "unavailable" };
  }
}

function applyAntiFalseClearance(
  combined: CombinedAssessment,
  ruleFindings: readonly Finding[],
  heuristics: HeuristicAnalysis,
  coverage: CoverageStatus,
  priorSemanticFlag: boolean,
): CombinedAssessment {
  if (combined.action === "discard_and_refresh") {
    return combined;
  }
  if (ruleFindings.length > 0 || !isHighRiskTier(heuristics.tier)) {
    return combined;
  }

  const reasons = combined.reasons.includes("heuristic_high_risk")
    ? combined.reasons
    : ["heuristic_high_risk", ...combined.reasons];

  if (combined.action === "silent" || combined.action === "cleared") {
    return {
      action: coverage === "partial" ? "incomplete" : "flag_semantic",
      reasons,
      unresolvedPriorSemantic: combined.unresolvedPriorSemantic || priorSemanticFlag,
      ...(combined.coverageGap !== undefined
        ? { coverageGap: combined.coverageGap }
        : coverage === "partial"
          ? { coverageGap: "partial_context" }
          : {}),
    };
  }

  return {
    ...combined,
    reasons,
  };
}

function normalizeRiskScore(rawScore: number, hasRuleFindings: boolean): number {
  const clamped = Number.isFinite(rawScore)
    ? Math.max(RISK_MIN, Math.min(RISK_MAX, Math.round(rawScore)))
    : RISK_MIN;
  return hasRuleFindings ? Math.max(3, clamped) : clamped;
}

function finalizeResult(input: {
  ruleFindings: readonly Finding[];
  heuristics: HeuristicAnalysis;
  effectiveRiskScore: number;
  coverage: CoverageStatus;
  fresh: boolean;
  priorSemanticFlag: boolean;
  modelAssessment?: ModelAssessment;
  modelOutcome: HybridModelOutcome;
  escalated: boolean;
}): HybridAssessment {
  const rawCombined = combineAssessment({
    ruleFindingIds: input.ruleFindings.map((finding) => finding.id),
    ...(input.modelAssessment !== undefined ? { model: input.modelAssessment } : {}),
    coverage: input.coverage,
    fresh: input.fresh,
    priorSemanticFlag: input.priorSemanticFlag,
  });

  const combined = applyAntiFalseClearance(
    rawCombined,
    input.ruleFindings,
    input.heuristics,
    input.coverage,
    input.priorSemanticFlag,
  );

  const effectiveRiskScore = normalizeRiskScore(
    input.effectiveRiskScore,
    input.ruleFindings.length > 0,
  );

  return {
    combined,
    effectiveRiskScore,
    effectiveSensitivity: riskScoreToTier(effectiveRiskScore),
    model: input.modelOutcome,
    escalated: input.escalated,
  };
}

export async function runHybridAssessment(
  input: HybridAssessmentInput,
): Promise<HybridAssessment> {
  const approvedProviders = input.approvedProviders ?? DEFAULT_APPROVED_PROVIDERS;
  const effectiveRiskScore = normalizeRiskScore(
    input.heuristics.riskScore,
    input.ruleFindings.length > 0,
  );
  const heuristicCoverage: CoverageStatus =
    input.heuristics.blastRadius.patchCoverage === "complete" ? "complete" : "partial";
  const priorSemanticFlag = input.priorSemanticFlag === true;

  if (!input.fresh) {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: false,
      priorSemanticFlag,
      modelOutcome: { status: "not_escalated", coverage: heuristicCoverage, detail: "stale_snapshot" },
      escalated: false,
    });
  }

  if (!input.heuristics.shouldEscalateToModel) {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: true,
      priorSemanticFlag,
      modelOutcome: { status: "not_escalated", coverage: heuristicCoverage },
      escalated: false,
    });
  }

  if (input.visibility !== "public") {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "disabled" },
      modelOutcome: {
        status: "non_public",
        coverage: heuristicCoverage,
        detail: `Repository visibility "${input.visibility}" is not allowed for model inference.`,
      },
      escalated: false,
    });
  }

  if (!input.inferenceEnabled) {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "disabled" },
      modelOutcome: {
        status: "disabled",
        coverage: heuristicCoverage,
        detail: "Model inference is disabled for this repository.",
      },
      escalated: false,
    });
  }

  if (!approvedProviders.includes(input.provider)) {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "unavailable" },
      modelOutcome: {
        status: "unapproved_provider",
        coverage: heuristicCoverage,
        detail: `Provider "${input.provider}" is not in the approved provider list.`,
      },
      escalated: false,
    });
  }

  if (input.adapter === undefined) {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "disabled" },
      modelOutcome: {
        status: "disabled",
        coverage: heuristicCoverage,
        detail: "No decision adapter configured.",
      },
      escalated: false,
    });
  }

  if (!approvedProviders.includes(input.adapter.provider)) {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "unavailable" },
      modelOutcome: {
        status: "unapproved_provider",
        coverage: heuristicCoverage,
        detail: `Adapter provider "${input.adapter.provider}" is not in the approved provider list.`,
      },
      escalated: false,
    });
  }

  const hunks = collectDiffHunks(input.changes);
  const matchedRules: RuleContext[] = input.ruleFindings.map((finding) => ({
    id: finding.id,
    ...(finding.category !== undefined ? { category: finding.category } : {}),
    ...(finding.sensitivity !== undefined ? { sensitivity: finding.sensitivity } : {}),
    question: finding.question,
    paths: [...finding.paths],
  }));

  const built = buildDecisionContext({
    repository: input.repository,
    visibility: input.visibility,
    inferenceEnabled: input.inferenceEnabled,
    provider: input.provider,
    approvedProviders,
    baseRevision: input.baseRevision,
    headRevision: input.headRevision,
    hunks,
    matchedRules,
    ...(input.trustedReferences !== undefined ? { trustedReferences: input.trustedReferences } : {}),
    ...(input.maxInputTokens !== undefined ? { maxInputTokens: input.maxInputTokens } : {}),
  });

  if (!built.allowed) {
    const mapped = mapBlockedReason(built.reason);
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: heuristicCoverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: mapped.combineStatus },
      modelOutcome: {
        status: mapped.modelStatus,
        coverage: heuristicCoverage,
        detail: built.detail,
      },
      escalated: false,
    });
  }

  const coverage: CoverageStatus =
    input.heuristics.blastRadius.patchCoverage !== "complete" ||
    built.context.coverage !== "complete"
      ? "partial"
      : "complete";

  const omittedField =
    built.context.omittedHunkIds.length > 0
      ? { omittedHunkIds: [...built.context.omittedHunkIds] }
      : {};

  if (built.context.evidence.length === 0) {
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage: "partial",
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "unavailable" },
      modelOutcome: {
        status: "no_evidence",
        coverage: "partial",
        ...omittedField,
        detail: "No diff hunks fit within the input token budget.",
      },
      escalated: false,
    });
  }

  const policySummary = buildPolicySummary(input.heuristics);
  let request: ClefContextRequest;
  try {
    request = clefContextRequest(built.context, policySummary);
  } catch (error) {
    const detail = errorMessage(error);
    const status: HybridModelStatus = /secret/i.test(detail) ? "suspected_secret" : "malformed";
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: status === "malformed" ? "malformed" : "unavailable" },
      modelOutcome: {
        status,
        coverage,
        ...omittedField,
        detail,
      },
      escalated: false,
    });
  }

  let reservationId: string | undefined;
  if (input.budget !== undefined) {
    const estimated = Math.max(1, built.context.estimatedInputTokens);
    const reservation = input.budget.reserve(input.repository, estimated);
    if (!reservation.ok) {
      return finalizeResult({
        ruleFindings: input.ruleFindings,
        heuristics: input.heuristics,
        effectiveRiskScore,
        coverage,
        fresh: true,
        priorSemanticFlag,
        modelAssessment: { status: "unavailable" },
        modelOutcome: {
          status: "budget_exhausted",
          coverage,
          ...omittedField,
          detail: reservation.reason,
        },
        escalated: false,
      });
    }
    reservationId = reservation.reservationId;
  }

  let rawResponse: unknown;
  try {
    rawResponse = await input.adapter.run(request);
  } catch (error) {
    if (reservationId !== undefined) {
      input.budget?.release(reservationId);
    }
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "unavailable" },
      modelOutcome: {
        status: "unavailable",
        coverage,
        ...omittedField,
        detail: errorMessage(error),
      },
      escalated: true,
    });
  }

  const validHunkIds = built.context.evidence.map((hunk) => hunk.id);
  let parsed: ReturnType<typeof clefResult>;
  try {
    parsed = clefResult(rawResponse, validHunkIds);
  } catch (error) {
    if (reservationId !== undefined) {
      input.budget?.release(reservationId);
    }
    return finalizeResult({
      ruleFindings: input.ruleFindings,
      heuristics: input.heuristics,
      effectiveRiskScore,
      coverage,
      fresh: true,
      priorSemanticFlag,
      modelAssessment: { status: "malformed" },
      modelOutcome: {
        status: "malformed",
        coverage,
        ...omittedField,
        detail: errorMessage(error),
      },
      escalated: true,
    });
  }

  if (reservationId !== undefined) {
    input.budget?.commit(reservationId, parsed.inputTokens);
  }

  // High-confidence semantic owner-review confirmation nudges mid-band risk up by +1 (capped at 7).
  const modelScore = parsed.confidence ?? parsed.probability;
  const adjustedRiskScore =
    parsed.choice === "owner" && modelScore >= 0.7 && effectiveRiskScore < 7
      ? Math.min(7, effectiveRiskScore + 1)
      : effectiveRiskScore;

  return finalizeResult({
    ruleFindings: input.ruleFindings,
    heuristics: input.heuristics,
    effectiveRiskScore: adjustedRiskScore,
    coverage,
    fresh: true,
    priorSemanticFlag,
    modelAssessment: {
      choice: parsed.choice,
      evidenceIds: parsed.evidenceIds ?? [],
    },
    modelOutcome: {
      status: "completed",
      choice: parsed.choice,
      probability: parsed.probability,
      ...(parsed.confidence !== undefined ? { confidence: parsed.confidence } : {}),
      ...(parsed.evidenceIds !== undefined ? { evidenceIds: parsed.evidenceIds } : {}),
      coverage,
      ...omittedField,
      inputTokens: parsed.inputTokens,
    },
    escalated: true,
  });
}
