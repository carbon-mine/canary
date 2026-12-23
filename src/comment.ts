import { deriveReadiness, highestSensitivity, type Finding, type Readiness, type Sensitivity } from "./policy.js";
import { highestTier, type HeuristicAnalysis } from "./heuristics.js";
import type { VerboseAdvisory } from "./advisory.js";
import type { HybridAssessment } from "./decision-engine.js";
import { isValidLogin, normalizeMaintainers } from "./maintainers.js";

export const marker = "<!-- carbon-mine-canary:review:v1 -->";
export const DEFAULT_ART_BASE_URL = "https://carbon-mine-canary.naphadeatharv.workers.dev";
const VISIBLE_FILES_PER_FINDING = 5;

const SENSITIVITY_RANK: Record<Sensitivity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

const SENSITIVITY_LABEL: Record<Sensitivity, string> = {
  critical: "CRITICAL",
  high: "HIGH",
  medium: "MEDIUM",
  low: "LOW",
  none: "NONE",
};

const READINESS_TITLE: Record<Readiness, string> = {
  "needs-review": "Needs maintainer review",
  ready: "Cleared",
  draft: "Paused (draft)",
  incomplete: "Incomplete check",
  pending: "Checking",
};

/** Maps legacy rhetorical policy prompts to clear, declarative bot-native wording. */
const CLEAR_COPY: Readonly<Record<string, { title: string; action: string }>> = {
  "Does this change who can review, merge, build or publish a release?": {
    title: "CI & release workflows changed",
    action: "Verify required checks, token permissions, and how releases are built or published remain safe.",
  },
  "Does this change who can sign in or perform an operation?": {
    title: "Authentication & access control changed",
    action: "Verify sign-in flows, role/permission checks, and authorization boundaries stay enforced.",
  },
  "Does this change how existing installs are upgraded or how persistent data is handled?": {
    title: "Database & upgrade behavior changed",
    action: "Verify existing installs upgrade cleanly, persistent data is preserved, and rollback stays safe.",
  },
  "Does the change alter a public API contract?": {
    title: "Public API contract changed",
    action: "Verify request/response compatibility and whether clients or docs need updating.",
  },
};

function describeFinding(finding: Finding): { title: string; action?: string } {
  const mapped = CLEAR_COPY[finding.question];
  if (mapped) {
    return { title: mapped.title, action: finding.action ?? mapped.action };
  }
  return { title: finding.question, ...(finding.action ? { action: finding.action } : {}) };
}

function encodePath(path: string) {
  return path.split("/").map(part => encodeURIComponent(part).replace(/[!'()*]/g, char =>
    "%" + char.charCodeAt(0).toString(16))).join("/");
}

function safeCode(path: string) {
  return "<code>" + path.replace(/[\p{C}]/gu, "").replace(/[&<>`@|]/g, char =>
    "&#" + char.charCodeAt(0) + ";") + "</code>";
}

function safeBaseUrl(raw?: string): string {
  const candidate = (raw ?? DEFAULT_ART_BASE_URL).trim().replace(/\/+$/, "");
  return /^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._/-]*)?$/i.test(candidate) ? candidate : DEFAULT_ART_BASE_URL;
}

function sensitivityBarText(level: Sensitivity): string {
  switch (level) {
    case "critical": return "[####] CRITICAL";
    case "high": return "[###.] HIGH";
    case "medium": return "[##..] MEDIUM";
    case "low": return "[#...] LOW";
    default: return "[....] NONE";
  }
}

function readinessText(readiness: Readiness): string {
  switch (readiness) {
    case "needs-review": return "NEEDS REVIEW";
    case "ready": return "READY";
    case "draft": return "DRAFT · PAUSED";
    case "incomplete": return "INCOMPLETE";
    case "pending": return "CHECKING";
  }
}

function plainBird(state: "flagged" | "cleared" | "draft" | "incomplete" | "pending"): string[] {
  switch (state) {
    case "flagged": return ["   (^> !", "---/_)--"];
    case "cleared": return ["      (o> *", "------/_)"];
    case "draft": return [" (-_-)> z", "-/_)----"];
    case "incomplete": return [" (o> ?", "-/_)--"];
    case "pending": return ["  (o> ..", "--/_)---"];
  }
}

function fileRow(repository: string, base: string, head: string, compareUrl: string, path: string, previous: boolean): string {
  const revision = previous ? base : head;
  const label = previous ? "Base file" : "File";
  const location = "https://github.com/" + repository + "/blob/" + revision + "/" + encodePath(path);
  return "| " + safeCode(path) + " | [Diff](" + compareUrl + ") · [" + label + "](" + location + ") |";
}

function safeText(text: string) {
  return text.replace(/[\p{C}]/gu, " ").replace(/[<>]/g, "").replace(/@([a-z0-9_-]+)/gi, "$1").trim();
}

function formatBlastRadius(heuristics: HeuristicAnalysis): string {
  const br = heuristics.blastRadius;
  const parts = [
    "**Risk:** `" + heuristics.riskScore + "/100`",
    "`" + br.filesChanged + "` " + (br.filesChanged === 1 ? "file" : "files"),
  ];
  if (br.subsystems.length > 0) {
    parts.push("`" + br.subsystems.length + "` " + (br.subsystems.length === 1 ? "subsystem" : "subsystems"));
  }
  if (br.codeAdditions > 0 || br.codeDeletions > 0) {
    parts.push("`+" + br.codeAdditions + "/-" + br.codeDeletions + "` code lines");
  }
  if (br.testDelta === "missing") parts.push("Tests: not updated");
  else if (br.testDelta === "present") parts.push("Tests: updated");
  else if (br.testDelta === "test-only") parts.push("Tests only");
  if (br.patchCoverage === "partial") parts.push("Diff: partial");
  else if (br.patchCoverage === "none" && br.filesChanged > 0) parts.push("Diff: unavailable");
  return parts.join(" · ");
}

function formatHunkIds(ids: readonly string[] | undefined): string {
  if (!ids || ids.length === 0) return "";
  const shown = ids.slice(0, 4).map(id => "`" + safeText(id) + "`").join(", ");
  return ids.length > 4 ? shown + " +" + (ids.length - 4) + " more" : shown;
}

function isTestFilePath(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.endsWith("_test.go") ||
    lower.endsWith("_test.py") ||
    lower.endsWith("_test.rs") ||
    /\.test\.[cm]?[jt]sx?$/.test(lower) ||
    /\.spec\.[cm]?[jt]sx?$/.test(lower) ||
    /(?:^|\/)(?:tests?|__tests__|fixtures?)\//.test(lower)
  );
}

function prioritizeProdPaths(paths: readonly string[]): string[] {
  const prod: string[] = [];
  const tests: string[] = [];
  for (const path of paths) {
    if (isTestFilePath(path)) tests.push(path);
    else prod.push(path);
  }
  return [...prod, ...tests];
}

function renderDecisionNote(decision: HybridAssessment): string | undefined {
  const { model, combined } = decision;
  if (model.status === "completed") {
    const score = typeof model.confidence === "number" ? model.confidence : model.probability;
    const pct = typeof score === "number" ? Math.round(score * 100) + "% confidence" : "";
    const hunkText = formatHunkIds(model.evidenceIds);
    const details = [pct, hunkText ? "evidence " + hunkText : ""].filter(Boolean).join(" · ");
    const suffix = details ? " (" + details + ")" : "";
    if (model.choice === "owner") {
      const lead = score !== undefined && score < 0.4
        ? "Low-confidence signal — leans maintainer review"
        : score !== undefined && score < 0.7
          ? "Leans maintainer review"
          : "Flagged for maintainer review";
      return "> **Decision model:** " + lead + suffix + (model.coverage === "partial" ? " · partial diff coverage." : ".");
    }
    if (model.choice === "unknown") {
      return "> **Decision model:** Inconclusive — inspect the diff manually" + suffix + ".";
    }
    if (decision.escalated && combined.action !== "silent") {
      return "> **Decision model:** Rated routine" + suffix + ", but explicit rules or high-risk heuristics remain active.";
    }
    return undefined;
  }
  if (model.status === "suspected_secret") {
    return "> **Decision model:** Skipped because a suspected secret was detected in the diff. Rule and heuristic checks still ran.";
  }
  if (model.status === "budget_exhausted") {
    return "> **Decision model:** Skipped because the token budget was reached. Rule and heuristic checks still ran.";
  }
  if (model.status === "malformed" || model.status === "unavailable") {
    return "> **Decision model:** Unavailable (" + model.status + "). Rule and heuristic checks still ran.";
  }
  return undefined;
}

export function renderComment(input: {
  repository: string;
  pr: number;
  head: string;
  base: string;
  findings: Finding[];
  draft: boolean;
  complete: boolean;
  filesRead?: number;
  filesExpected?: number;
  artBaseUrl?: string;
  plain?: boolean;
  maintainers?: readonly string[];
  authorTrusted?: boolean;
  authorLogin?: string;
  alwaysComment?: boolean;
  heuristics?: HeuristicAnalysis;
  advisory?: VerboseAdvisory;
  decision?: HybridAssessment;
}, existing: boolean): string | undefined {
  const heuristics = input.heuristics;
  const advisory = input.advisory;
  const decision = input.decision;
  const hasSignals = Boolean(heuristics && heuristics.signals.length > 0);
  const semanticFlag = decision?.combined.action === "flag_semantic" ||
    Boolean(heuristics && (heuristics.tier === "high" || heuristics.tier === "critical"));
  const anyAttention = input.findings.length > 0 || hasSignals || semanticFlag;

  const panel = input.repository === "carbon-mine/carbonpanel";
  if (!input.alwaysComment) {
    if (panel && !existing && !input.complete) return;
    if ((input.draft || !anyAttention) && !existing && (input.draft || input.complete)) return;
  }

  const sortedFindings = [...input.findings].sort((a, b) => {
    const sa = SENSITIVITY_RANK[a.sensitivity ?? "medium"];
    const sb = SENSITIVITY_RANK[b.sensitivity ?? "medium"];
    return sb - sa || a.id.localeCompare(b.id);
  });

  const baseSensitivity = input.draft ? "none" : highestSensitivity(sortedFindings);
  const sensitivity = input.draft
    ? "none"
    : (decision?.effectiveSensitivity ?? highestTier(baseSensitivity, heuristics?.tier ?? "none"));
  const readiness: Readiness = input.draft
    ? "draft"
    : anyAttention
      ? "needs-review"
      : deriveReadiness({ findings: sortedFindings, draft: input.draft, complete: input.complete });
  const artState = input.draft ? "draft" : anyAttention ? "flagged" : input.complete ? "cleared" : "incomplete";
  const attentionCount = sortedFindings.length + (heuristics?.signals.length ?? 0);
  const shortHead = input.head.slice(0, 8);
  const commitUrl = "https://github.com/" + input.repository + "/pull/" + input.pr + "/commits/" + input.head;
  const compareUrl = "https://github.com/" + input.repository + "/compare/" + input.base + "..." + input.head;

  const firstQuiet = !input.draft && !anyAttention && input.complete && !existing;
  const title = firstQuiet ? "Checked — no flagged paths" : READINESS_TITLE[readiness];
  const summary = input.draft
    ? "Paused while this PR is a draft. Mark it ready for review to re-check."
    : sortedFindings.length > 0
      ? "Sensitive paths changed — verify the flagged areas below before merging."
      : anyAttention
        ? "Diff heuristics or model review flagged items to check before merging."
        : input.complete
          ? (firstQuiet
            ? "No files matched this repository's sensitivity rules in this revision. Rules only check listed paths — reviewers should still check logic and security."
            : "All clear — no sensitive files remain in this revision.")
          : "Could not read the full changed-file list" +
            (input.filesRead !== undefined && input.filesExpected !== undefined
              ? " (" + input.filesRead + " of " + input.filesExpected + " files)"
              : "") +
            ". Check the remaining changed files manually.";

  const lines: string[] = [marker];

  if (input.plain) {
    lines.push(
      "### canary · " + title,
      "",
      "**Sensitivity:** `" + sensitivityBarText(sensitivity) + "` · **PR Readiness:** `" + readinessText(readiness) + "`" +
        (heuristics ? " · **Risk:** `" + heuristics.riskScore + "/100`" : ""),
      "",
      summary,
    );
  } else {
    const baseUrl = safeBaseUrl(input.artBaseUrl);
    const cardUrl = baseUrl + "/art/card.svg?state=" + encodeURIComponent(artState) +
      "&sensitivity=" + encodeURIComponent(sensitivity) +
      "&readiness=" + encodeURIComponent(readiness) +
      "&findings=" + encodeURIComponent(String(attentionCount)) +
      (heuristics ? "&risk=" + encodeURIComponent(String(heuristics.riskScore)) : "") +
      (firstQuiet ? "&firstQuiet=1" : "");
    const cardAlt = "canary · " + title + " — Sensitivity: " + SENSITIVITY_LABEL[sensitivity] +
      (heuristics ? " | Risk: " + heuristics.riskScore + "/100" : "") +
      " | PR Readiness: " + readinessText(readiness);
    const birdUrl = baseUrl + "/art/perch.svg?state=" + encodeURIComponent(artState) + "&sensitivity=" + encodeURIComponent(sensitivity);
    const birdAlt = "canary perch animation: " + artState;
    lines.push(
      "<img src=\"" + cardUrl + "\" alt=\"" + cardAlt + "\" width=\"500\" />",
      "",
      summary,
      "",
      "<img src=\"" + birdUrl + "\" alt=\"" + birdAlt + "\" width=\"500\" />",
    );
  }

  if (!input.draft && heuristics && heuristics.blastRadius.filesChanged > 0) {
    lines.push("", formatBlastRadius(heuristics));
  }

  if (!input.draft && advisory && advisory.source !== "none" && advisory.whatChanged && advisory.checks.length > 0) {
    const cited = formatHunkIds(advisory.citedHunkIds);
    const provenance = advisory.source === "llm"
      ? "AI-assisted summary" + (cited ? " · evidence " + cited : "")
      : "Rule & heuristic summary";
    lines.push(
      "",
      "#### Review advice",
      "<sub>" + provenance + "</sub>",
      "",
      "**What changed:** " + safeText(advisory.whatChanged),
    );
    if (advisory.whyItMatters) {
      lines.push("", "**Why it matters:** " + safeText(advisory.whyItMatters));
    }
    lines.push("", "**What to check:**");
    for (const check of advisory.checks) {
      lines.push("- " + safeText(check));
    }
  }

  if (!input.draft && anyAttention) {
    const safeMaintainers = normalizeMaintainers(input.maintainers ?? []);
    if (safeMaintainers.length > 0) {
      lines.push("", "**Maintainers:** " + safeMaintainers.map(login => "@" + login).join(", "));
    }
    for (const finding of sortedFindings) {
      const level = finding.sensitivity ?? "medium";
      const copy = describeFinding(finding);
      lines.push("", "#### `" + SENSITIVITY_LABEL[level] + "` · " + copy.title);
      if (copy.action) {
        lines.push("> " + copy.action);
      }
      const orderedPaths = prioritizeProdPaths(finding.paths);
      const visible = orderedPaths.slice(0, VISIBLE_FILES_PER_FINDING);
      const hidden = orderedPaths.slice(VISIBLE_FILES_PER_FINDING);
      lines.push("", "| File | Inspect |", "| --- | --- |");
      for (const path of visible) {
        lines.push(fileRow(input.repository, input.base, input.head, compareUrl, path, Boolean(finding.previousPaths?.includes(path))));
      }
      if (hidden.length > 0) {
        const overflow = hidden.slice(0, 20);
        const remaining = hidden.length - overflow.length;
        lines.push(
          "",
          "<details><summary>Show " + hidden.length + " more matching " + (hidden.length === 1 ? "file" : "files") + "</summary>",
          "",
          "| File | Inspect |",
          "| --- | --- |",
        );
        for (const path of overflow) {
          lines.push(fileRow(input.repository, input.base, input.head, compareUrl, path, Boolean(finding.previousPaths?.includes(path))));
        }
        if (remaining > 0) {
          lines.push("", "_" + remaining + " additional matching paths omitted._");
        }
        lines.push("", "</details>");
      }
    }
    if (heuristics && heuristics.signals.length > 0) {
      lines.push(
        "",
        "#### Heuristic signals",
        "",
        "| Severity | Signal | Files | What to check |",
        "| --- | --- | --- | --- |",
      );
      const visibleSignals = heuristics.signals.slice(0, 6);
      const hiddenSignals = heuristics.signals.slice(6);
      const signalRow = (signal: typeof heuristics.signals[number]) => {
        const safeFiles = signal.paths.slice(0, 2).map(p => safeCode(p)).join(", ") +
          (signal.paths.length > 2 ? " +" + (signal.paths.length - 2) : "");
        const lineHint = signal.lineNumbers?.length ? " (L" + signal.lineNumbers.slice(0, 3).join(", L") + ")" : "";
        const titleCell = safeText(signal.title).replace(/\|/g, "&#124;") + lineHint;
        const actionCell = safeText(signal.action).replace(/\|/g, "&#124;");
        return "| `" + SENSITIVITY_LABEL[signal.severity] + "` | " + titleCell + " | " + safeFiles + " | " + actionCell + " |";
      };
      for (const signal of visibleSignals) {
        lines.push(signalRow(signal));
      }
      if (hiddenSignals.length > 0) {
        lines.push(
          "",
          "<details><summary>Show " + hiddenSignals.length + " more heuristic " + (hiddenSignals.length === 1 ? "signal" : "signals") + "</summary>",
          "",
          "| Severity | Signal | Files | What to check |",
          "| --- | --- | --- | --- |",
          ...hiddenSignals.map(signalRow),
          "",
          "</details>",
        );
      }
    }
    if (decision) {
      const note = renderDecisionNote(decision);
      if (note) lines.push("", note);
    }
    if (!input.complete) {
      lines.push("", "> **Note:** GitHub did not return the full changed-file list. Check the remaining files manually.");
    }
  }

  if (input.plain && (anyAttention || existing)) {
    lines.push("", "```text", ...plainBird(artState), "```");
  }

  const footerBits = [
    "canary",
    "[`" + shortHead + "`](" + commitUrl + ")",
  ];
  if (input.authorTrusted) {
    const author = isValidLogin(input.authorLogin) ? "`" + input.authorLogin + "`" : "verified";
    footerBits.push("Trusted maintainer PR (" + author + ")");
  }
  footerBits.push("Advisory only — GitHub checks and branch rules govern merging. Reply if a flag doesn't apply.");

  lines.push("", "---", "<sub>" + footerBits.join(" · ") + "</sub>");
  return lines.join("\n");
}
