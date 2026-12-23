import { deriveReadiness, highestSensitivity, type Finding, type Readiness, type Sensitivity } from "./policy.js";

export const marker = "<!-- carbon-mine-canary:review:v1 -->";
export const DEFAULT_ART_BASE_URL = "https://carbon-mine-canary.naphadeatharv.workers.dev";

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
  "needs-review": "Needs owner review",
  ready: "Cleared",
  draft: "Paused (draft)",
  incomplete: "Incomplete check",
  pending: "Checking",
};

function encodePath(path: string) {
  return path.split("/").map(part => encodeURIComponent(part).replace(/[!'()*]/g, char =>
    "%" + char.charCodeAt(0).toString(16))).join("/");
}

function safeCode(path: string) {
  return "<code>" + path.replace(/[\p{C}]/gu, "").replace(/[&<>`@]/g, char =>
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
}, existing: boolean): string | undefined {
  const panel = input.repository === "carbon-mine/carbonpanel";
  if (panel && !existing && !input.complete) return;
  if ((input.draft || !input.findings.length) && !existing && (input.draft || input.complete)) return;

  const sortedFindings = [...input.findings].sort((a, b) => {
    const sa = SENSITIVITY_RANK[a.sensitivity ?? "medium"];
    const sb = SENSITIVITY_RANK[b.sensitivity ?? "medium"];
    return sb - sa || a.id.localeCompare(b.id);
  });

  const sensitivity = input.draft ? "none" : highestSensitivity(sortedFindings);
  const readiness = deriveReadiness({ findings: sortedFindings, draft: input.draft, complete: input.complete });
  const artState = input.draft ? "draft" : sortedFindings.length > 0 ? "flagged" : input.complete ? "cleared" : "incomplete";
  const shortHead = input.head.slice(0, 8);
  const commitUrl = "https://github.com/" + input.repository + "/pull/" + input.pr + "/commits/" + input.head;
  const compareUrl = "https://github.com/" + input.repository + "/compare/" + input.base + "..." + input.head;

  const title = READINESS_TITLE[readiness];
  const summary = input.draft
    ? "This PR is a draft, so canary paused review. Mark it ready for review when you want a fresh check."
    : sortedFindings.length > 0
      ? "Sensitive areas changed. Have a maintainer review the flagged files below and confirm each change is intentional before merging."
      : input.complete
        ? "All clear — no sensitive areas remain in this revision. You can proceed with normal review and CI checks."
        : "GitHub did not return the full changed-file list" +
          (input.filesRead !== undefined && input.filesExpected !== undefined
            ? " (" + input.filesRead + " of " + input.filesExpected + " files)"
            : "") +
          ". Please review the remaining changed files manually.";

  const lines: string[] = [
    marker,
    "### canary · " + title,
    "",
  ];

  if (input.plain) {
    lines.push(
      "**Sensitivity:** `" + sensitivityBarText(sensitivity) + "` · **PR Readiness:** `" + readinessText(readiness) + "`",
      "",
      summary,
      "",
      "Revision: [" + shortHead + "](" + commitUrl + ")",
    );
  } else {
    const baseUrl = safeBaseUrl(input.artBaseUrl);
    const statusUrl = baseUrl + "/art/status.svg?sensitivity=" + encodeURIComponent(sensitivity) +
      "&readiness=" + encodeURIComponent(readiness) +
      "&findings=" + encodeURIComponent(String(sortedFindings.length));
    const birdUrl = baseUrl + "/art/canary/" + encodeURIComponent(artState) + ".svg?sensitivity=" + encodeURIComponent(sensitivity);
    const statusAlt = "Sensitivity: " + SENSITIVITY_LABEL[sensitivity] + " | PR Readiness: " + readinessText(readiness);
    const birdAlt = "canary animated status: " + title;
    lines.push(
      "<img src=\"" + statusUrl + "\" alt=\"" + statusAlt + "\" width=\"460\" />",
      "",
      summary,
      "",
      "Revision: [" + shortHead + "](" + commitUrl + ") · Sensitivity: **" + SENSITIVITY_LABEL[sensitivity] + "** · Readiness: **" + readinessText(readiness) + "**",
      "",
      "<img src=\"" + birdUrl + "\" alt=\"" + birdAlt + "\" width=\"420\" />",
    );
  }

  if (!input.draft && sortedFindings.length > 0) {
    lines.push("", "#### What needs attention");
    for (const finding of sortedFindings) {
      const level = finding.sensitivity ?? "medium";
      lines.push("", "- **[" + SENSITIVITY_LABEL[level] + "]** " + finding.question);
      if (finding.action) {
        lines.push("  - *What to do:* " + finding.action);
      }
      for (const path of finding.paths.slice(0, 8)) {
        const previous = finding.previousPaths?.includes(path);
        const revision = previous ? input.base : input.head;
        const label = previous ? "Base file" : "Current file";
        const location = "https://github.com/" + input.repository + "/blob/" + revision + "/" + encodePath(path);
        lines.push("  - " + safeCode(path) + " · [View diff](" + compareUrl + ") · [" + label + "](" + location + ")");
      }
      if (finding.paths.length > 8) {
        lines.push("  - *" + (finding.paths.length - 8) + " more matching paths*");
      }
    }
    if (!input.complete) {
      lines.push("", "> **Note:** GitHub did not return the full changed-file list. Please check the remaining files manually.");
    }
  }

  if (input.plain && (sortedFindings.length > 0 || existing)) {
    lines.push("", "```text", ...plainBird(artState), "```");
  }

  lines.push(
    "",
    "<sub>Advisories are informational — GitHub branch rules and checks govern merging. Reply here if a flag doesn't apply.</sub>",
  );
  return lines.join("\n");
}
