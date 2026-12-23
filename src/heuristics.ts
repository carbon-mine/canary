import type { Change, Finding, Sensitivity } from "./policy.js";

export const HEURISTICS_VERSION = "4";
export const RISK_MIN = 1;
export const RISK_MAX = 10;

const MAX_LINE_LENGTH = 500;
const MAX_LINE_NUMBERS = 20;

export type DiffChange = Change & {
  patch?: string;
  additions?: number;
  deletions?: number;
};

export type HeuristicCategory =
  | "ci-release"
  | "auth-crypto"
  | "injection"
  | "database"
  | "egress-path"
  | "supply-chain"
  | "blast-radius"
  | "docs-guarantee";

export type HeuristicSignal = {
  id: string;
  category: HeuristicCategory;
  severity: Exclude<Sensitivity, "none">;
  weight: number;
  title: string;
  action: string;
  paths: string[];
  matchCount: number;
  lineNumbers?: number[];
};

export type BlastRadius = {
  filesChanged: number;
  filesWithPatch: number;
  patchCoverage: "complete" | "partial" | "none";
  subsystems: string[];
  layers: string[];
  codeAdditions: number;
  codeDeletions: number;
  churn: number;
  renamedCount: number;
  deletedCount: number;
  testsChanged: number;
  testDelta: "present" | "missing" | "test-only" | "n/a";
  commentOnlyFiles: number;
  docsOnly: boolean;
  testsOnly: boolean;
  commentsOnly: boolean;
};

export type HeuristicAnalysis = {
  version: string;
  riskScore: number;
  tier: Sensitivity;
  signals: HeuristicSignal[];
  blastRadius: BlastRadius;
  dampening: string[];
  shouldEscalateToModel: boolean;
  escalationReasons: string[];
  suppressedFindingsCount: number;
};

export type ParsedHunk = {
  path: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  content: string;
};

type CommentStyle = "slash" | "hash" | "css" | "sql" | "markup" | "none";

type SignalMeta = {
  id: string;
  category: HeuristicCategory;
  severity: Exclude<Sensitivity, "none">;
  weight: number;
  title: string;
  action: string;
};

type SignalAccumulator = SignalMeta & {
  paths: Set<string>;
  lineNumbers: Set<number>;
  matchCount: number;
};

const SENSITIVITY_RANK: Record<Sensitivity, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const HASH_COMMENT_EXTS = new Set([
  ".yml",
  ".yaml",
  ".py",
  ".sh",
  ".bash",
  ".zsh",
  ".rb",
  ".pl",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".tf",
  ".hcl",
  ".gitignore",
  ".gitattributes",
  ".properties",
]);

const SLASH_COMMENT_EXTS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".java",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".go",
  ".rs",
  ".swift",
  ".kt",
  ".kts",
  ".scala",
  ".php",
  ".jsonc",
]);

const CSS_COMMENT_EXTS = new Set([".css", ".scss", ".sass", ".less"]);

const MARKUP_COMMENT_EXTS = new Set([".html", ".htm", ".xml", ".svg", ".md", ".mdx", ".vue", ".svelte"]);

const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "cargo.lock",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "go.sum",
]);

function isDependencyManifest(filePath: string): boolean {
  const name = baseName(normalizePath(filePath)).toLowerCase();
  return (
    name === "package.json" ||
    name === "cargo.toml" ||
    name === "go.mod" ||
    name === "pyproject.toml" ||
    (name.startsWith("requirements") && name.endsWith(".txt"))
  );
}

function isConfigOnlyFile(filePath: string): boolean {
  const normalized = normalizePath(filePath).toLowerCase();
  const name = baseName(normalized);
  if (
    name === "dockerfile" ||
    name.startsWith("dockerfile.") ||
    name === ".dockerignore" ||
    name === ".gitignore" ||
    name === ".gitattributes" ||
    name === ".editorconfig" ||
    name.startsWith(".env") ||
    name.startsWith("tsconfig") ||
    name.startsWith("wrangler.")
  ) {
    return true;
  }
  const ext = extName(normalized);
  return ext === ".json" || ext === ".jsonc" || ext === ".yml" || ext === ".yaml" || ext === ".toml" || ext === ".ini" || ext === ".cfg" || ext === ".conf";
}

const SAFE_EXEC_RECEIVERS = new Set([
  "re",
  "regex",
  "regexp",
  "pattern",
  "pat",
  "rx",
  "sql",
  "stmt",
  "statement",
  "db",
  "database",
  "matcher",
  "query",
]);

const SAFE_EVAL_RECEIVERS = new Set(["model", "net", "module", "network", "policy", "torch"]);

const PACKAGE_JSON_METADATA_KEYS = new Set([
  "$schema",
  "homepage",
  "repository",
  "bugs",
  "url",
  "funding",
  "documentation",
  "readme",
  "license",
  "author",
  "icon",
  "download",
]);

const SIGNAL_DEFS: Record<string, SignalMeta> = {
  "workflow-pull-request-target": {
    id: "workflow-pull-request-target",
    category: "ci-release",
    severity: "critical",
    weight: 55,
    title: "Workflow uses pull_request_target trigger",
    action: "Verify untrusted PR code is never checked out or executed with write tokens or secrets.",
  },
  "workflow-write-all": {
    id: "workflow-write-all",
    category: "ci-release",
    severity: "high",
    weight: 32,
    title: "Workflow grants write-all permissions",
    action: "Restrict permissions to the minimal per-scope read/write keys required by each job.",
  },
  "workflow-unpinned-action": {
    id: "workflow-unpinned-action",
    category: "ci-release",
    severity: "medium",
    weight: 16,
    title: "Workflow references unpinned GitHub Action",
    action: "Pin third-party actions to a full 40-character commit SHA.",
  },
  "workflow-expression-injection": {
    id: "workflow-expression-injection",
    category: "ci-release",
    severity: "high",
    weight: 35,
    title: "Potential workflow expression injection in run block",
    action: "Pass untrusted github event fields through environment variables instead of interpolating into shell commands.",
  },
  "workflow-secret-exposure": {
    id: "workflow-secret-exposure",
    category: "ci-release",
    severity: "high",
    weight: 30,
    title: "Potential secret exposure in workflow shell command",
    action: "Avoid passing secrets directly on run lines or piping them to shell output or network tools.",
  },
  "auth-crypto-weakness": {
    id: "auth-crypto-weakness",
    category: "auth-crypto",
    severity: "high",
    weight: 28,
    title: "Weak TLS, cryptography, JWT, or CORS configuration",
    action: "Enforce certificate verification, strong hashes/ciphers, strict JWT checks, and non-wildcard credentialed CORS.",
  },
  "auth-boundary-bypass": {
    id: "auth-boundary-bypass",
    category: "auth-crypto",
    severity: "high",
    weight: 30,
    title: "Potential authentication or permission boundary bypass",
    action: "Verify auth checks remain enforced and file modes stay least-privilege.",
  },
  "command-injection": {
    id: "command-injection",
    category: "injection",
    severity: "critical",
    weight: 50,
    title: "Potential command or code execution sink",
    action: "Use parameterized process execution without a shell and avoid dynamic code evaluation.",
  },
  "sql-injection": {
    id: "sql-injection",
    category: "injection",
    severity: "critical",
    weight: 50,
    title: "Potential SQL injection via string interpolation or concatenation",
    action: "Use parameterized queries with bound placeholders instead of interpolating values into SQL text.",
  },
  "destructive-db-ddl": {
    id: "destructive-db-ddl",
    category: "database",
    severity: "high",
    weight: 30,
    title: "Destructive database DDL or unbounded DELETE statement",
    action: "Verify backups, rollback plan, and intended row or schema scope before applying.",
  },
  "ssrf-path-traversal": {
    id: "ssrf-path-traversal",
    category: "egress-path",
    severity: "high",
    weight: 26,
    title: "Potential SSRF, path traversal, archive slip, or unsafe HTML sink",
    action: "Validate resolved paths, block link-local metadata endpoints, and escape untrusted HTML.",
  },
  "supply-chain-hook": {
    id: "supply-chain-hook",
    category: "supply-chain",
    severity: "high",
    weight: 28,
    title: "Supply-chain lifecycle hook, pipe-to-shell, or URL dependency",
    action: "Audit added install scripts, remote script pipes, and non-registry dependency URLs.",
  },
  "docs-security-guarantee": {
    id: "docs-security-guarantee",
    category: "docs-guarantee",
    severity: "low",
    weight: 12,
    title: "Documentation changes security, guarantee, or compliance language",
    action: "Have a maintainer confirm updated security, compliance, or SLA statements remain accurate.",
  },
};

const SHA40 = /^[0-9a-f]{40}$/i;
const WORKFLOW_PATH = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i;

const PR_TARGET_RE = /\bpull_request_target\b/;
const WRITE_ALL_INLINE_RE = /\bpermissions\s*:\s*["']?write-all["']?(?![A-Za-z0-9_-])/i;
const WRITE_ALL_VALUE_RE = /^\s*write-all\s*(?:#.*)?$/i;
const USES_RE = /\buses\s*:\s*["']?([^"'\s#]+)["']?/;
const RUN_LINE_RE = /^(\s*)(?:-\s*)?run\s*:\s*(.*)$/;
const BLOCK_SCALAR_RE = /^[|>][+-]?\d*(?:\s+#.*)?$/;
const UNTRUSTED_GH_FIELD_RE =
  /\bgithub\.(?:head_ref\b|event\.(?:issue|pull_request|comment|review|head_commit|commits|discussion|pages)\b)/;
const SECRETS_REF_RE = /\bsecrets\.[A-Za-z_][A-Za-z0-9_]*/;
const SECRET_PIPE_RE = /\bsecrets\.[A-Za-z_][A-Za-z0-9_]*\b[^\n]{0,200}\|\s*(?:echo|curl|wget|printenv|env)\b/;
const SECRET_CMD_RE = /\b(?:echo|curl|wget|printenv)\b[^\n]{0,200}\bsecrets\.[A-Za-z_][A-Za-z0-9_]*/;

const AUTH_CRYPTO_RES: readonly RegExp[] = [
  /\brejectUnauthorized\s*:\s*false\b/i,
  /\bverify\s*=\s*False\b/,
  /\bInsecureSkipVerify\s*:\s*true\b/i,
  /\bNODE_TLS_REJECT_UNAUTHORIZED\s*["']?\s*[:=]\s*["']?0["']?(?![0-9])/,
  /\bcreateHash\s*\(\s*["'`](?:md5|sha1)["'`]\s*\)/i,
  /\bcreateCipher\s*\(/,
  /\balgorithms\s*:\s*\[\s*["'`]none["'`]/i,
  /\bignoreExpiration\s*:\s*true\b/i,
  /\bverify\s*:\s*false\b/i,
];
const CORS_WILDCARD_RE = /Access-Control-Allow-Origin["']?\s*[:=,]\s*["']?\*["']?/i;
const CORS_CREDENTIALS_RE = /(?:Access-Control-Allow-Credentials["']?\s*[:=,]\s*["']?true|\bcredentials\s*:\s*true\b)/i;

const AUTH_BYPASS_RES: readonly RegExp[] = [
  /\b(?:skipAuth|bypassAuth|disableAuth|allowAnonymous)\b/i,
  /\brequireAuth\s*:\s*false\b/i,
  /\bchmod\s+(?:-[A-Za-z]+\s+)*0?777\b/,
  /\b0o777\b/i,
];

const CMD_INJECTION_DIRECT_RES: readonly RegExp[] = [
  /\bexecSync\s*\(/,
  /\bos\.system\s*\(/,
  /\bnew\s+Function\s*\(/,
  /\bvm\.runIn\w+\s*\(/,
  /\b(?:child_process|cp)\.exec\s*\(/,
  /\bshell\s*[:=]\s*[Tt]rue\b/,
];
const EVAL_CALL_RE = /(?:\b([A-Za-z_$][A-Za-z0-9_$]*)\.)?\beval\s*\(/g;
const EXEC_CALL_RE = /(?:\b([A-Za-z_$][A-Za-z0-9_$]*)\.)?\bexec\s*\(/g;
const FUNC_DECL_PREFIX_RE = /\b(?:function|def|method)\s*$/;

const SQL_KEYWORD_RE = /\b(?:SELECT|INSERT\s+INTO|UPDATE\s+[A-Za-z0-9_."`[\]]+\s+SET|DELETE\s+FROM)\b/i;
const SQL_SELECT_CLAUSE_RE = /\bSELECT\b[\s\S]*\bFROM\b/i;
const SQL_CALL_RE = /\.(?:query|execute|raw)\s*\(/i;
const SQL_SIMPLE_VERB_RE = /\b(?:SELECT|INSERT|UPDATE|DELETE)\b/i;

const DESTRUCTIVE_DDL_RES: readonly RegExp[] = [
  /\bDROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|COLUMN)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bALTER\s+TABLE\b[^;\n]{0,200}\bDROP\b/i,
  /\bDELETE\s+FROM\s+[A-Za-z0-9_."`[\]]+\s*;/i,
];

const PATH_JOIN_INPUT_RE =
  /\bpath\.(?:join|resolve)\s*\([^)\n]{0,250}(?:\breq\.|\bparams\.|\bquery\.|\bbody\.|\buserInput\b|\bfilename\b)/i;
const PATH_CONFINEMENT_GUARD_RE =
  /\b(?:commonpath|OpenRoot|filepath\.Rel|path\.relative|realpath|Realpath|EvalSymlinks)\b|\.(?:startsWith|startswith)\s*\(|strings\.HasPrefix\s*\(/;
const IMPORT_EXPORT_RE = /^\s*(?:import|export)\b/;
const EGRESS_TRAVERSAL_RES: readonly RegExp[] = [
  /\bextractall\s*\(/,
  /\b169\.254\.169\.254\b/,
  /\bdangerouslySetInnerHTML\b/,
  /\.innerHTML\s*=/,
];

const LIFECYCLE_SCRIPT_RE = /^\s*"(?:preinstall|postinstall|install|prepare)"\s*:\s*"/;
const PKG_KV_URL_RE = /^\s*"([^"]+)"\s*:\s*"(?:https?:\/\/|git\+)/i;
const PIPE_TO_SHELL_RE = /\b(?:curl|wget)\b[^|\n]{0,250}\|\s*(?:sudo\s+)?(?:sh|bash)\b/i;

const DOCS_GUARANTEE_RE =
  /\b(?:warranty|warranties|guarantee[sd]?|SLA|encryption|encrypted|zero-trust|compliance|compliant|SOC\s*2|GDPR|HIPAA|CVE|branch\s+protection|security\s+policy)\b/i;

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

function baseName(normalizedPath: string): string {
  const index = normalizedPath.lastIndexOf("/");
  return index === -1 ? normalizedPath : normalizedPath.slice(index + 1);
}

function extName(normalizedPath: string): string {
  const name = baseName(normalizedPath).toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return name;
  return name.slice(dot);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareChanges(a: DiffChange, b: DiffChange): number {
  const byPath = compareStrings(a.path, b.path);
  if (byPath !== 0) return byPath;
  const byPrev = compareStrings(a.previousPath ?? "", b.previousPath ?? "");
  if (byPrev !== 0) return byPrev;
  return compareStrings(a.status ?? "", b.status ?? "");
}

function getCommentStyle(filePath: string): CommentStyle {
  const normalized = normalizePath(filePath);
  const name = baseName(normalized).toLowerCase();
  if (name === "dockerfile" || name === "makefile" || name.startsWith("dockerfile.")) return "hash";
  if (name === ".gitignore" || name === ".gitattributes" || name === ".env" || name.startsWith(".env.")) {
    return "hash";
  }
  const ext = extName(normalized);
  if (HASH_COMMENT_EXTS.has(ext)) return "hash";
  if (SLASH_COMMENT_EXTS.has(ext)) return "slash";
  if (CSS_COMMENT_EXTS.has(ext)) return "css";
  if (ext === ".sql") return "sql";
  if (MARKUP_COMMENT_EXTS.has(ext)) return "markup";
  return "none";
}

function isDocFile(filePath: string): boolean {
  const lower = normalizePath(filePath).toLowerCase();
  return (
    lower.endsWith(".md") ||
    lower.endsWith(".mdx") ||
    lower.endsWith(".rst") ||
    lower.endsWith(".txt") ||
    lower.startsWith("docs/") ||
    lower.includes("/docs/")
  );
}

function isLockfile(filePath: string): boolean {
  const name = baseName(normalizePath(filePath)).toLowerCase();
  return LOCKFILE_NAMES.has(name) || name.endsWith(".lock");
}

function isGeneratedFile(filePath: string): boolean {
  const lower = normalizePath(filePath).toLowerCase();
  return (
    lower.endsWith(".min.js") ||
    lower.endsWith(".snap") ||
    lower.startsWith("dist/") ||
    lower.includes("/dist/")
  );
}

function isTestFile(filePath: string): boolean {
  const lower = normalizePath(filePath).toLowerCase();
  if (
    lower.startsWith("test/") ||
    lower.startsWith("tests/") ||
    lower.startsWith("__tests__/") ||
    lower.startsWith("spec/") ||
    lower.includes("/test/") ||
    lower.includes("/tests/") ||
    lower.includes("/__tests__/") ||
    lower.includes("/spec/")
  ) {
    return true;
  }
  return (
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(lower) ||
    /_test\.(?:go|py|rs)$/i.test(lower) ||
    /(?:^|\/)test_[^/]+\.py$/i.test(lower)
  );
}

function isWorkflowFile(filePath: string): boolean {
  return WORKFLOW_PATH.test(normalizePath(filePath));
}

function isPackageJson(filePath: string): boolean {
  return baseName(normalizePath(filePath)).toLowerCase() === "package.json";
}

function isExcludedFromCodeChurn(filePath: string): boolean {
  return isDocFile(filePath) || isLockfile(filePath) || isGeneratedFile(filePath);
}

function classifySubsystem(filePath: string): string {
  const normalized = normalizePath(filePath);
  const lower = normalized.toLowerCase();
  if (lower.startsWith(".github/workflows/")) return ".github/workflows";
  const slash = normalized.indexOf("/");
  if (slash === -1) return "root";
  return normalized.slice(0, slash);
}

function classifyLayer(filePath: string): string {
  const lower = normalizePath(filePath).toLowerCase();
  if (isDocFile(lower)) return "docs";
  if (isTestFile(lower)) return "tests";
  if (isGeneratedFile(lower)) return "generated";
  if (lower.startsWith(".github/") || lower.includes("/.github/")) return "ci";
  const name = baseName(lower);
  if (
    isLockfile(lower) ||
    name === "package.json" ||
    name === "cargo.toml" ||
    name === "go.mod" ||
    name === "pyproject.toml" ||
    (name.startsWith("requirements") && name.endsWith(".txt"))
  ) {
    return "dependencies";
  }
  if (
    lower.endsWith(".sql") ||
    /(?:^|\/)(?:migrations?|schema|db|database)(?:\/|\.|$)/.test(lower)
  ) {
    return "database";
  }
  if (/(?:^|\/)(?:auth|oauth|jwt|session|permissions?|rbac|crypto|security|policy|scope)(?:\/|\.|$)/.test(lower)) {
    return "auth";
  }
  if (/(?:^|\/)(?:api|routes?|controllers?|handlers?|server|worker|webhooks?|endpoints?)(?:\/|\.|$)/.test(lower)) {
    return "api";
  }
  if (
    /(?:^|\/)(?:ui|components?|views?|pages?|styles?|art|comment)(?:\/|\.|$)/.test(lower) ||
    lower.endsWith(".tsx") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".css") ||
    lower.endsWith(".html") ||
    lower.endsWith(".svg")
  ) {
    return "ui";
  }
  return "core";
}

export function riskScoreToTier(score: number): Exclude<Sensitivity, "none"> {
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "medium";
  return "low";
}

function scoreToTier(score: number): Sensitivity {
  return riskScoreToTier(score);
}

export function highestTier(a: Sensitivity, b: Sensitivity): Sensitivity {
  return SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b] ? a : b;
}

export function parseUnifiedPatchHunks(path: string, patch: string): ParsedHunk[] {
  if (!patch) return [];
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const hunks: ParsedHunk[] = [];
  let current: {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: string[];
  } | undefined;

  const flush = (): void => {
    if (!current) return;
    while (current.lines.length > 0 && current.lines[current.lines.length - 1] === "") {
      current.lines.pop();
    }
    hunks.push({
      path,
      oldStart: current.oldStart,
      oldLines: current.oldLines,
      newStart: current.newStart,
      newLines: current.newLines,
      content: current.lines.join("\n"),
    });
    current = undefined;
  };

  for (const line of lines) {
    const match = HUNK_HEADER.exec(line);
    if (match) {
      flush();
      const oldStart = Number.parseInt(match[1] ?? "0", 10);
      const oldLines = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
      const newStart = Number.parseInt(match[3] ?? "0", 10);
      const newLines = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1;
      current = { oldStart, oldLines, newStart, newLines, lines: [] };
      continue;
    }
    if (current) {
      current.lines.push(line);
    }
  }

  flush();
  return hunks;
}

type BlockState = {
  inBlock: boolean;
  closer: "*/" | "-->";
};

function isPureCommentLine(rawLine: string, style: CommentStyle, state: BlockState): boolean {
  const trimmed = rawLine.trim();
  if (trimmed === "") return true;

  const supportsCBlock = style === "slash" || style === "css" || style === "sql";
  const supportsMarkupBlock = style === "markup";

  if (!supportsCBlock && !supportsMarkupBlock) {
    if (style === "hash") return trimmed.startsWith("#");
    return false;
  }

  let index = 0;
  const len = trimmed.length;
  let sawComment = false;

  while (index < len) {
    while (index < len && (trimmed[index] === " " || trimmed[index] === "\t")) {
      index += 1;
    }
    if (index >= len) return true;

    if (state.inBlock) {
      const closeIndex = trimmed.indexOf(state.closer, index);
      if (closeIndex === -1) return true;
      state.inBlock = false;
      index = closeIndex + state.closer.length;
      sawComment = true;
      continue;
    }

    if (style === "slash" && trimmed.startsWith("//", index)) return true;
    if (style === "sql" && trimmed.startsWith("--", index)) return true;

    if (supportsCBlock && trimmed.startsWith("/*", index)) {
      const closeIndex = trimmed.indexOf("*/", index + 2);
      if (closeIndex === -1) {
        state.inBlock = true;
        state.closer = "*/";
        return true;
      }
      index = closeIndex + 2;
      sawComment = true;
      continue;
    }

    if (supportsMarkupBlock && trimmed.startsWith("<!--", index)) {
      const closeIndex = trimmed.indexOf("-->", index + 4);
      if (closeIndex === -1) {
        state.inBlock = true;
        state.closer = "-->";
        return true;
      }
      index = closeIndex + 3;
      sawComment = true;
      continue;
    }

    // Handle standalone JSDoc/block-comment continuation lines in partial hunks.
    if (!sawComment && supportsCBlock && index === 0) {
      if (trimmed.startsWith("*/")) {
        index = 2;
        sawComment = true;
        continue;
      }
      if (trimmed === "*" || trimmed.startsWith("* ")) {
        return true;
      }
    }

    return false;
  }

  return true;
}

function hasWorkflowExpressionInjection(line: string): boolean {
  let cursor = 0;
  while (cursor < line.length) {
    const start = line.indexOf("${{", cursor);
    if (start === -1) return false;
    const end = line.indexOf("}}", start + 3);
    if (end === -1) return false;
    const expr = line.slice(start + 3, end);
    if (UNTRUSTED_GH_FIELD_RE.test(expr)) return true;
    cursor = end + 2;
  }
  return false;
}

function hasCommandInjection(line: string): boolean {
  for (const pattern of CMD_INJECTION_DIRECT_RES) {
    if (pattern.test(line)) return true;
  }

  EVAL_CALL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EVAL_CALL_RE.exec(line)) !== null) {
    const receiver = match[1]?.toLowerCase();
    const prefix = line.slice(0, match.index);
    if (FUNC_DECL_PREFIX_RE.test(prefix)) continue;
    if (receiver && SAFE_EVAL_RECEIVERS.has(receiver)) continue;
    return true;
  }

  EXEC_CALL_RE.lastIndex = 0;
  while ((match = EXEC_CALL_RE.exec(line)) !== null) {
    const receiver = match[1]?.toLowerCase();
    const prefix = line.slice(0, match.index);
    if (FUNC_DECL_PREFIX_RE.test(prefix)) continue;
    if (receiver && SAFE_EXEC_RECEIVERS.has(receiver)) continue;
    return true;
  }

  return false;
}

function hasSqlStatement(text: string): boolean {
  return SQL_KEYWORD_RE.test(text) || SQL_SELECT_CLAUSE_RE.test(text);
}

function hasSqlInjection(line: string): boolean {
  // Template literal with SQL statement and ${...} interpolation.
  let pos = 0;
  while (pos < line.length) {
    const start = line.indexOf("`", pos);
    if (start === -1) break;
    const end = line.indexOf("`", start + 1);
    if (end === -1) break;
    const inner = line.slice(start + 1, end);
    if (inner.includes("${") && hasSqlStatement(inner)) return true;
    pos = end + 1;
  }

  // Concatenated string literal with SQL statement.
  const quoted = /(["'])(?:\\.|(?!\1).){4,400}\1/g;
  let match: RegExpExecArray | null;
  while ((match = quoted.exec(line)) !== null) {
    const literal = match[0];
    if (!hasSqlStatement(literal)) continue;
    const before = line.slice(Math.max(0, match.index - 20), match.index);
    const after = line.slice(match.index + literal.length, match.index + literal.length + 20);
    // Python f-string interpolation: f"SELECT ... {id}"
    if (before.endsWith("f") && literal.includes("{") && literal.includes("}")) return true;
    if (/^\s*\+/.test(after) || /\+\s*$/.test(before)) return true;
  }

  // Explicit .query/.execute/.raw call with SQL verb and interpolation or concatenation.
  if (SQL_CALL_RE.test(line) && SQL_SIMPLE_VERB_RE.test(line)) {
    if (line.includes("${")) return true;
    if (/["'][^"']*["']\s*\+/.test(line) || /\+\s*["']/.test(line)) return true;
  }

  return false;
}

function recordSignal(
  signals: Map<string, SignalAccumulator>,
  id: string,
  filePath: string,
  lineNumber: number,
): void {
  const def = SIGNAL_DEFS[id];
  if (!def) return;
  let acc = signals.get(id);
  if (!acc) {
    acc = {
      ...def,
      paths: new Set<string>(),
      lineNumbers: new Set<number>(),
      matchCount: 0,
    };
    signals.set(id, acc);
  }
  acc.paths.add(filePath);
  acc.lineNumbers.add(lineNumber);
  acc.matchCount += 1;
}

function finalizeSignals(signals: Map<string, SignalAccumulator>): HeuristicSignal[] {
  const out: HeuristicSignal[] = [];
  for (const acc of signals.values()) {
    const sortedLines = [...acc.lineNumbers].sort((a, b) => a - b).slice(0, MAX_LINE_NUMBERS);
    out.push({
      id: acc.id,
      category: acc.category,
      severity: acc.severity,
      weight: acc.weight,
      title: acc.title,
      action: acc.action,
      paths: [...acc.paths].sort(compareStrings),
      matchCount: acc.matchCount,
      ...(sortedLines.length > 0 ? { lineNumbers: sortedLines } : {}),
    });
  }
  out.sort((a, b) => {
    const byRank = SENSITIVITY_RANK[b.severity] - SENSITIVITY_RANK[a.severity];
    if (byRank !== 0) return byRank;
    const byWeight = b.weight - a.weight;
    if (byWeight !== 0) return byWeight;
    return compareStrings(a.id, b.id);
  });
  return out;
}

function collectRuledPaths(ruleFindings?: readonly Finding[]): Set<string> {
  const ruled = new Set<string>();
  if (!ruleFindings) return ruled;
  for (const finding of ruleFindings) {
    for (const p of finding.paths) ruled.add(normalizePath(p));
    if (finding.previousPaths) {
      for (const p of finding.previousPaths) ruled.add(normalizePath(p));
    }
  }
  return ruled;
}

function computeBlastRadiusPoints(
  blast: BlastRadius,
  nonTestNonDocLayerCount: number,
): number {
  let points = 0;
  if (blast.churn >= 1000) points += 1.8;
  else if (blast.churn >= 400) points += 1.3;
  else if (blast.churn >= 150) points += 0.9;
  else if (blast.churn >= 40) points += 0.5;
  else if (blast.churn >= 15) points += 0.2;

  if (blast.filesChanged >= 25) points += 1.0;
  else if (blast.filesChanged >= 10) points += 0.6;
  else if (blast.filesChanged >= 5) points += 0.3;

  if (nonTestNonDocLayerCount >= 3) points += 0.8;
  else if (nonTestNonDocLayerCount >= 2) points += 0.4;

  if (blast.testDelta === "missing" && blast.churn >= 20) points += 0.6;
  else if (blast.testDelta === "present" && blast.churn >= 20) points -= 0.4;

  return points;
}

function computeSignalPoints(
  signals: readonly HeuristicSignal[],
  testsOnly: boolean,
): { points: number; hasCritical: boolean; hasHigh: boolean; dampenedCount: number } {
  const counts: Record<Exclude<Sensitivity, "none">, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  let points = 0;
  let dampenedCount = 0;

  for (const signal of signals) {
    const seen = counts[signal.severity];
    counts[signal.severity] = seen + 1;
    let delta: number;
    switch (signal.severity) {
      case "critical":
        delta = seen === 0 ? 7.8 : 0.8;
        break;
      case "high":
        delta = seen === 0 ? 5.4 : 1.0;
        break;
      case "medium":
        delta = seen === 0 ? 2.4 : 0.6;
        break;
      case "low":
        delta = seen === 0 ? 1.2 : 0.4;
        break;
    }
    if (testsOnly && signal.severity !== "critical") {
      points += delta * 0.3;
      dampenedCount += 1;
    } else {
      points += delta;
    }
  }

  return {
    points,
    hasCritical: counts.critical > 0,
    hasHigh: counts.high > 0,
    dampenedCount,
  };
}

function computePathRulePoints(
  ruleFindings: readonly Finding[] | undefined,
  blast: BlastRadius,
  signalCount: number,
  testsOnly: boolean,
): { points: number; nonTestRuleCount: number; testOnlyRuleDampened: boolean } {
  if (!ruleFindings || ruleFindings.length === 0) {
    return { points: 0, nonTestRuleCount: 0, testOnlyRuleDampened: false };
  }

  let maxSens: Sensitivity = "none";
  let nonTestRuleCount = 0;

  for (const finding of ruleFindings) {
    const hasNonTestPath = finding.paths.some(p => !isTestFile(normalizePath(p)));
    if (!hasNonTestPath) continue;
    nonTestRuleCount += 1;
    maxSens = highestTier(maxSens, finding.sensitivity ?? "medium");
  }

  if (nonTestRuleCount === 0) {
    return { points: testsOnly ? 0.1 : 0.4, nonTestRuleCount: 0, testOnlyRuleDampened: true };
  }

  let base: number;
  switch (maxSens) {
    case "critical":
      base = 2.8;
      break;
    case "high":
      base = 1.8;
      break;
    case "medium":
      base = 1.0;
      break;
    default:
      base = 0.5;
      break;
  }

  if (nonTestRuleCount >= 3) base += 1.0;
  else if (nonTestRuleCount === 2) base += 0.6;

  // Dampen trivial 1-2 file edits on sensitive paths when no dangerous diff heuristics fired.
  if (signalCount === 0 && blast.churn <= 15 && blast.filesChanged <= 2) {
    base *= 0.7;
  }

  // Substantial production edits on critical paths (auth, webhooks, permissions) carry elevated risk.
  if (
    maxSens === "critical" &&
    (blast.churn >= 80 || (blast.testDelta === "missing" && blast.churn >= 30))
  ) {
    base += 1.2;
  }

  if (testsOnly) {
    base *= 0.25;
  }

  return { points: base, nonTestRuleCount, testOnlyRuleDampened: false };
}

export function analyzeDiff(
  changes: readonly DiffChange[],
  options?: { ruleFindings?: readonly Finding[] },
): HeuristicAnalysis {
  const sortedChanges = [...changes].sort(compareChanges);

  const subsystemsSet = new Set<string>();
  const layersSet = new Set<string>();
  const signalMap = new Map<string, SignalAccumulator>();

  let filesWithPatch = 0;
  let codeAdditions = 0;
  let codeDeletions = 0;
  let renamedCount = 0;
  let deletedCount = 0;
  let nonDocDeletions = 0;
  let testsChanged = 0;
  let docsCount = 0;
  let prodCodeCount = 0;
  let commentOnlyFiles = 0;

  for (const change of sortedChanges) {
    const filePath = change.path;
    const normalized = normalizePath(filePath);
    const docFile = isDocFile(normalized);
    const testFile = !docFile && isTestFile(normalized);
    const workflowFile = isWorkflowFile(normalized);
    const pkgJson = isPackageJson(normalized);
    const excludedFromChurn = isExcludedFromCodeChurn(normalized);

    subsystemsSet.add(classifySubsystem(normalized));
    layersSet.add(classifyLayer(normalized));

    if (docFile) docsCount += 1;
    if (testFile) testsChanged += 1;
    if (
      !docFile &&
      !testFile &&
      !workflowFile &&
      !excludedFromChurn &&
      !isDependencyManifest(normalized) &&
      !isConfigOnlyFile(normalized)
    ) {
      prodCodeCount += 1;
    }
    if (change.status === "renamed" || change.previousPath !== undefined) renamedCount += 1;
    if (change.status === "removed") {
      deletedCount += 1;
      if (!docFile) nonDocDeletions += 1;
    }

    const hasPatch = typeof change.patch === "string" && change.patch.length > 0;
    let parsedAdditions = 0;
    let parsedDeletions = 0;

    if (hasPatch && change.patch) {
      filesWithPatch += 1;
      const hunks = parseUnifiedPatchHunks(filePath, change.patch);
      const commentStyle = getCommentStyle(normalized);

      let totalChangedLines = 0;
      let trivialChangedLines = 0;

      for (const hunk of hunks) {
        const addedBlockState: BlockState = { inBlock: false, closer: "*/" };
        const removedBlockState: BlockState = { inBlock: false, closer: "*/" };
        let newLine = hunk.newStart;
        let inRunBlock = false;
        let runIndent = -1;
        let prevKeyPermissions = false;
        let prevPermissionsIndent = -1;
        let corsWildcardLines: number[] = [];
        let hunkHasCorsCredentials = false;
        const hunkHasPathGuard = PATH_CONFINEMENT_GUARD_RE.test(hunk.content);

        const hunkLines = hunk.content.length > 0 ? hunk.content.split("\n") : [];

        for (const rawHunkLine of hunkLines) {
          if (rawHunkLine.startsWith("\\")) continue;

          const isAdded = rawHunkLine.startsWith("+") && !rawHunkLine.startsWith("+++");
          const isRemoved = rawHunkLine.startsWith("-") && !rawHunkLine.startsWith("---");

          const body = (isAdded || isRemoved ? rawHunkLine.slice(1) : rawHunkLine).slice(0, MAX_LINE_LENGTH);

          if (isRemoved) {
            parsedDeletions += 1;
            totalChangedLines += 1;
            if (isPureCommentLine(body, commentStyle, removedBlockState)) {
              trivialChangedLines += 1;
            }
            continue;
          }

          const lineNumber = newLine;
          newLine += 1;

          // Track YAML run:/permissions: blocks across context and added lines.
          let onRunLine = false;
          if (workflowFile) {
            const trimmedYaml = body.trim();
            const indent = body.length - body.trimStart().length;

            if (trimmedYaml !== "" && !trimmedYaml.startsWith("#")) {
              if (inRunBlock && indent <= runIndent) {
                inRunBlock = false;
                runIndent = -1;
              }
              if (prevKeyPermissions && indent <= prevPermissionsIndent) {
                prevKeyPermissions = false;
                prevPermissionsIndent = -1;
              }

              if (inRunBlock) {
                onRunLine = true;
              }

              const runMatch = RUN_LINE_RE.exec(body);
              if (runMatch) {
                onRunLine = true;
                const rhs = (runMatch[2] ?? "").trim();
                if (BLOCK_SCALAR_RE.test(rhs)) {
                  inRunBlock = true;
                  runIndent = indent;
                }
              }

              if (/^\s*permissions\s*:\s*(?:#.*)?$/i.test(body)) {
                prevKeyPermissions = true;
                prevPermissionsIndent = indent;
              }
            } else if (inRunBlock) {
              onRunLine = true;
            }
          }

          if (!isAdded) continue;

          parsedAdditions += 1;
          totalChangedLines += 1;

          if (isPureCommentLine(body, commentStyle, addedBlockState)) {
            trivialChangedLines += 1;
            continue;
          }

          if (docFile) {
            if (DOCS_GUARANTEE_RE.test(body)) {
              recordSignal(signalMap, "docs-security-guarantee", filePath, lineNumber);
            }
            continue;
          }

          if (workflowFile) {
            if (PR_TARGET_RE.test(body)) {
              recordSignal(signalMap, "workflow-pull-request-target", filePath, lineNumber);
            }
            if (
              WRITE_ALL_INLINE_RE.test(body) ||
              (prevKeyPermissions && WRITE_ALL_VALUE_RE.test(body))
            ) {
              recordSignal(signalMap, "workflow-write-all", filePath, lineNumber);
            }
            const usesMatch = USES_RE.exec(body);
            if (usesMatch && usesMatch[1]) {
              const target = usesMatch[1];
              if (!target.startsWith("./") && !target.startsWith("../") && !target.startsWith("docker://")) {
                const atIndex = target.lastIndexOf("@");
                if (atIndex > 0) {
                  const actionName = target.slice(0, atIndex);
                  const ref = target.slice(atIndex + 1);
                  if (actionName.includes("/") && ref.length > 0 && !SHA40.test(ref)) {
                    recordSignal(signalMap, "workflow-unpinned-action", filePath, lineNumber);
                  }
                }
              }
            }
            if (onRunLine && hasWorkflowExpressionInjection(body)) {
              recordSignal(signalMap, "workflow-expression-injection", filePath, lineNumber);
            }
            if (
              (onRunLine && SECRETS_REF_RE.test(body)) ||
              SECRET_PIPE_RE.test(body) ||
              SECRET_CMD_RE.test(body)
            ) {
              recordSignal(signalMap, "workflow-secret-exposure", filePath, lineNumber);
            }
          }

          if (AUTH_CRYPTO_RES.some(re => re.test(body))) {
            recordSignal(signalMap, "auth-crypto-weakness", filePath, lineNumber);
          }
          if (CORS_WILDCARD_RE.test(body)) {
            corsWildcardLines.push(lineNumber);
          }
          if (CORS_CREDENTIALS_RE.test(body)) {
            hunkHasCorsCredentials = true;
          }

          if (AUTH_BYPASS_RES.some(re => re.test(body))) {
            recordSignal(signalMap, "auth-boundary-bypass", filePath, lineNumber);
          }

          if (hasCommandInjection(body)) {
            recordSignal(signalMap, "command-injection", filePath, lineNumber);
          }

          if (hasSqlInjection(body)) {
            recordSignal(signalMap, "sql-injection", filePath, lineNumber);
          }

          if (DESTRUCTIVE_DDL_RES.some(re => re.test(body))) {
            recordSignal(signalMap, "destructive-db-ddl", filePath, lineNumber);
          }

          const isImportExport = IMPORT_EXPORT_RE.test(body);
          if (
            (!hunkHasPathGuard && PATH_JOIN_INPUT_RE.test(body)) ||
            (!testFile && !isImportExport && body.includes("../../")) ||
            EGRESS_TRAVERSAL_RES.some(re => re.test(body))
          ) {
            recordSignal(signalMap, "ssrf-path-traversal", filePath, lineNumber);
          }

          if (PIPE_TO_SHELL_RE.test(body)) {
            recordSignal(signalMap, "supply-chain-hook", filePath, lineNumber);
          } else if (pkgJson) {
            if (LIFECYCLE_SCRIPT_RE.test(body)) {
              recordSignal(signalMap, "supply-chain-hook", filePath, lineNumber);
            } else {
              const kvMatch = PKG_KV_URL_RE.exec(body);
              const key = kvMatch?.[1]?.toLowerCase();
              if (key && !PACKAGE_JSON_METADATA_KEYS.has(key)) {
                recordSignal(signalMap, "supply-chain-hook", filePath, lineNumber);
              }
            }
          }
        }

        if (hunkHasCorsCredentials && corsWildcardLines.length > 0) {
          for (const corsLine of corsWildcardLines) {
            recordSignal(signalMap, "auth-crypto-weakness", filePath, corsLine);
          }
        }
      }

      if (totalChangedLines > 0 && trivialChangedLines === totalChangedLines) {
        commentOnlyFiles += 1;
      }
    }

    if (!excludedFromChurn) {
      codeAdditions += typeof change.additions === "number" ? change.additions : parsedAdditions;
      codeDeletions += typeof change.deletions === "number" ? change.deletions : parsedDeletions;
    }
  }

  const filesChanged = sortedChanges.length;
  const patchCoverage: BlastRadius["patchCoverage"] =
    filesWithPatch === 0
      ? "none"
      : filesWithPatch === filesChanged
        ? "complete"
        : "partial";

  const subsystems = [...subsystemsSet].sort(compareStrings);
  const layers = [...layersSet].sort(compareStrings);
  const nonTestNonDocLayers = layers.filter(layer => layer !== "tests" && layer !== "docs");

  const docsOnly = filesChanged > 0 && docsCount === filesChanged;
  const testsOnly = filesChanged > 0 && testsChanged === filesChanged;
  const nonDocNonTestCount = filesChanged - docsCount - testsChanged;

  const testDelta: BlastRadius["testDelta"] =
    filesChanged === 0 || docsOnly || (prodCodeCount === 0 && testsChanged === 0)
      ? "n/a"
      : testsOnly
        ? "test-only"
        : testsChanged > 0
          ? "present"
          : "missing";

  const hasSupplyChainHook = signalMap.has("supply-chain-hook");
  const commentsOnly =
    filesChanged > 0 &&
    filesWithPatch === filesChanged &&
    commentOnlyFiles === filesChanged &&
    nonDocDeletions === 0 &&
    renamedCount === 0 &&
    !hasSupplyChainHook;

  const blastRadius: BlastRadius = {
    filesChanged,
    filesWithPatch,
    patchCoverage,
    subsystems,
    layers,
    codeAdditions,
    codeDeletions,
    churn: codeAdditions + codeDeletions,
    renamedCount,
    deletedCount,
    testsChanged,
    testDelta,
    commentOnlyFiles,
    docsOnly,
    testsOnly,
    commentsOnly,
  };

  let signals = finalizeSignals(signalMap);
  const hasDocsGuarantee = signalMap.has("docs-security-guarantee");
  const dampening: string[] = [];
  let suppressedFindingsCount = 0;

  let riskScore = RISK_MIN;
  let tier: Sensitivity = "low";

  if (commentsOnly) {
    suppressedFindingsCount = signals.length + (options?.ruleFindings?.length ?? 0);
    signals = [];
    riskScore = RISK_MIN;
    tier = "low";
    dampening.push("comments_only_dampened");
  } else if (docsOnly && !hasDocsGuarantee) {
    suppressedFindingsCount = signals.length + (options?.ruleFindings?.length ?? 0);
    signals = [];
    riskScore = RISK_MIN;
    tier = "low";
    dampening.push("docs_only_dampened");
  } else {
    const blastPoints = computeBlastRadiusPoints(blastRadius, nonTestNonDocLayers.length);
    const sigEval = computeSignalPoints(signals, testsOnly);
    const ruleEval = computePathRulePoints(
      options?.ruleFindings,
      blastRadius,
      signals.length,
      testsOnly,
    );

    if (testsOnly) {
      suppressedFindingsCount += sigEval.dampenedCount;
      dampening.push("tests_only_dampened");
    }
    if (ruleEval.testOnlyRuleDampened) {
      dampening.push("test_path_rule_dampened");
    }

    const scaledBlast = testsOnly ? Math.max(0, blastPoints) * 0.3 : blastPoints;
    let raw = RISK_MIN + sigEval.points + ruleEval.points + scaledBlast;

    if (!testsOnly && sigEval.hasCritical) {
      raw = Math.max(raw, 9.0);
    } else if (!testsOnly && sigEval.hasHigh) {
      raw = Math.max(raw, 7.0);
    } else if (!testsOnly && ruleEval.nonTestRuleCount > 0) {
      raw = Math.max(raw, 3.0);
    }

    // Routine unflagged refactors without rules or diff heuristics should not jump into HIGH.
    if (signals.length === 0 && ruleEval.nonTestRuleCount === 0) {
      raw = Math.min(raw, 6.0);
    }

    riskScore = Math.max(RISK_MIN, Math.min(RISK_MAX, Math.round(raw)));
    tier = scoreToTier(riskScore);
  }

  const escalationReasons: string[] = [];
  if (!commentsOnly && !(docsOnly && !hasDocsGuarantee)) {
    if (riskScore >= 4 && riskScore <= 6) {
      escalationReasons.push("ambiguous_risk_band");
    }

    const ruledPaths = collectRuledPaths(options?.ruleFindings);
    const hasUnruledProdCode = sortedChanges.some(change => {
      const normalized = normalizePath(change.path);
      return (
        !isDocFile(normalized) &&
        !isTestFile(normalized) &&
        !isConfigOnlyFile(normalized) &&
        !isDependencyManifest(normalized) &&
        !isLockfile(normalized) &&
        !ruledPaths.has(normalized)
      );
    });
    if (hasUnruledProdCode && riskScore >= 3) {
      escalationReasons.push("unruled_code_risk");
    }

    if (nonTestNonDocLayers.length >= 2 && testDelta === "missing") {
      escalationReasons.push("cross_layer_missing_tests");
    }

    if (hasDocsGuarantee) {
      escalationReasons.push("docs_security_guarantee");
    }
  }

  return {
    version: HEURISTICS_VERSION,
    riskScore,
    tier,
    signals,
    blastRadius,
    dampening,
    shouldEscalateToModel: escalationReasons.length > 0,
    escalationReasons,
    suppressedFindingsCount,
  };
}
