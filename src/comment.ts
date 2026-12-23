import { deriveReadiness, highestSensitivity, type Finding, type Readiness, type Sensitivity } from "./policy.js";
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
}, existing: boolean): string | undefined {
  const panel = input.repository === "carbon-mine/carbonpanel";
  if (!input.alwaysComment) {
    if (panel && !existing && !input.complete) return;
    if ((input.draft || !input.findings.length) && !existing && (input.draft || input.complete)) return;
  }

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

  const firstQuiet = !input.draft && sortedFindings.length === 0 && input.complete && !existing;
  const title = firstQuiet ? "Checked — no flagged paths" : READINESS_TITLE[readiness];
  const summary = input.draft
    ? "Paused while this PR is a draft. Mark it ready for review to re-check."
    : sortedFindings.length > 0
      ? "Sensitive paths changed — verify the flagged areas below before merging."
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
      "**Sensitivity:** `" + sensitivityBarText(sensitivity) + "` · **PR Readiness:** `" + readinessText(readiness) + "`",
      "",
      summary,
    );
  } else {
    const baseUrl = safeBaseUrl(input.artBaseUrl);
    const bannerUrl = baseUrl + "/art/banner.svg?state=" + encodeURIComponent(artState) +
      "&sensitivity=" + encodeURIComponent(sensitivity) +
      "&readiness=" + encodeURIComponent(readiness) +
      "&findings=" + encodeURIComponent(String(sortedFindings.length)) +
      (firstQuiet ? "&firstQuiet=1" : "");
    const bannerAlt = "canary · " + title + " — Sensitivity: " + SENSITIVITY_LABEL[sensitivity] +
      " | PR Readiness: " + readinessText(readiness);
    lines.push(
      "<img src=\"" + bannerUrl + "\" alt=\"" + bannerAlt + "\" width=\"640\" />",
      "",
      summary,
    );
  }

  if (!input.draft && sortedFindings.length > 0) {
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
      const visible = finding.paths.slice(0, VISIBLE_FILES_PER_FINDING);
      const hidden = finding.paths.slice(VISIBLE_FILES_PER_FINDING);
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
    if (!input.complete) {
      lines.push("", "> **Note:** GitHub did not return the full changed-file list. Check the remaining files manually.");
    }
  }

  if (input.plain && (sortedFindings.length > 0 || existing)) {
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
