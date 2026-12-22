import type { Finding } from "./policy.js";

export const marker = "<!-- carbon-mine-canary:review:v1 -->";

function encodePath(path: string) {
  return path.split("/").map(part => encodeURIComponent(part).replace(/[!'()*]/g, char =>
    "%" + char.charCodeAt(0).toString(16))).join("/");
}

function safeCode(path: string) {
  return "<code>" + path.replace(/[\p{C}]/gu, "�").replace(/[&<>`@]/g, char =>
    "&#" + char.charCodeAt(0) + ";") + "</code>";
}

export function renderComment(input: {
  repository: string; pr: number; head: string; base: string; findings: Finding[];
  draft: boolean; complete: boolean;
}, existing: boolean): string | undefined {
  const panel = input.repository === "carbon-mine/carbonpanel";
  if (panel && !existing && !input.complete) return;
  if ((input.draft || !input.findings.length) && !existing && (input.draft || input.complete)) return;
  const title = input.draft ? "Assessment paused for draft" : input.findings.length
    ? "Owner review suggested" : input.complete ? "Earlier flag cleared" : "Assessment incomplete";
  const lines = [marker, "**canary · " + title + "**", "",
    "Advisory for revision [" + input.head.slice(0, 8) + "](https://github.com/" +
      input.repository + "/pull/" + input.pr + "/commits/" + input.head + ").",
  ];
  if (!input.draft) {
    for (const finding of input.findings) {
      lines.push("", "**" + finding.question + "**");
      for (const path of finding.paths.slice(0, 8)) {
        const url = "https://github.com/" + input.repository + "/compare/" + input.base + "..." + input.head;
        const previous = finding.previousPaths?.includes(path);
        const revision = previous ? input.base : input.head;
        const label = previous ? "Base file, if present" : "Current file";
        const location = "https://github.com/" + input.repository + "/blob/" + revision + "/" + encodePath(path);
        lines.push("- " + safeCode(path) + " · [Changes](" + url + ") · [" + label + "](" + location + ")");
      }
      if (finding.paths.length > 8) lines.push("- " + (finding.paths.length - 8) + " more matching paths.");
    }
    if (!input.complete) lines.push("", "GitHub did not return the full changed-file inventory. Please check the remaining paths.");
  }
  if (panel) {
    lines.push("", "GitHub branch rules and checks govern merging. Reply here with context if a flag looks out of scope.");
  }
  if (input.findings.length || existing) {
    const pose = input.draft || !input.complete ? [" (o>", "-/_)-------"] :
      input.findings.length ? ["     (^>", "-----/_)---"] : ["        (o>", "--------/_)"];
    lines.push("", "```text", ...pose, "```");
  }
  return lines.join("\n");
}
