export type ArtState = "flagged" | "cleared" | "draft" | "incomplete" | "pending";
export type Sensitivity = "critical" | "high" | "medium" | "low" | "none";
export type Readiness = "ready" | "needs-review" | "draft" | "incomplete" | "pending";
export type ArtTheme = "dark" | "light" | "auto";

export const ART_STATES: readonly ArtState[] = ["flagged", "cleared", "draft", "incomplete", "pending"];
export const SENSITIVITY_LEVELS: readonly Sensitivity[] = ["none", "low", "medium", "high", "critical"];
export const READINESS_STATES: readonly Readiness[] = ["ready", "needs-review", "draft", "incomplete", "pending"];

const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

interface Palette {
  bg: string;
  border: string;
  divider: string;
  text: string;
  muted: string;
  track: string;
  trackBorder: string;
  body: string;
  wing: string;
  belly: string;
  beak: string;
  beakDark: string;
  eye: string;
  eyeGlint: string;
  branch: string;
  leaf: string;
  pillBg: string;
}

const DARK_PALETTE: Palette = {
  bg: "#19252B",
  border: "#2B3E47",
  divider: "#2B3E47",
  text: "#E6EDF3",
  muted: "#8B949E",
  track: "#22323A",
  trackBorder: "#344A55",
  body: "#FFDD32",
  wing: "#FFB621",
  belly: "#FFF294",
  beak: "#FF9A1F",
  beakDark: "#F07B17",
  eye: "#19252B",
  eyeGlint: "#FFFFFF",
  branch: "#A47148",
  leaf: "#3FB950",
  pillBg: "#213139",
};

const LIGHT_PALETTE: Palette = {
  bg: "#F6F8FA",
  border: "#D0D7DE",
  divider: "#D0D7DE",
  text: "#1F2328",
  muted: "#59636E",
  track: "#EAEEF2",
  trackBorder: "#D0D7DE",
  body: "#E5B000",
  wing: "#F09D00",
  belly: "#D9A400",
  beak: "#F07B17",
  beakDark: "#D9660A",
  eye: "#19252B",
  eyeGlint: "#19252B",
  branch: "#8C5A32",
  leaf: "#2DA44E",
  pillBg: "#FFFFFF",
};

const DARK_GREEN = "#3fb950";
const LIGHT_GREEN = "#1a7f37";

function lightColor(color: string): string {
  return color.toLowerCase() === DARK_GREEN ? LIGHT_GREEN : color;
}

const SENSITIVITY_META: Record<Sensitivity, { label: string; color: string; segments: number }> = {
  none: { label: "NONE", color: DARK_GREEN, segments: 0 },
  low: { label: "LOW", color: "#58a6ff", segments: 1 },
  medium: { label: "MEDIUM", color: "#d29922", segments: 2 },
  high: { label: "HIGH", color: "#db6d28", segments: 3 },
  critical: { label: "CRITICAL", color: "#f85149", segments: 4 },
};

const STATE_META: Record<ArtState, { label: string; badge: string; color: string; headline: string; subline: string }> = {
  flagged: {
    label: "canary · maintainer review",
    badge: "REVIEW",
    color: "#d29922",
    headline: "maintainer review",
    subline: "check flagged paths",
  },
  cleared: {
    label: "canary · all clear",
    badge: "CLEAR",
    color: "#3fb950",
    headline: "all clear",
    subline: "no flags active",
  },
  draft: {
    label: "canary · paused (draft)",
    badge: "DRAFT",
    color: "#8b949e",
    headline: "paused (draft)",
    subline: "checks on hold",
  },
  incomplete: {
    label: "canary · partial check",
    badge: "PARTIAL",
    color: "#d29922",
    headline: "partial check",
    subline: "inventory truncated",
  },
  pending: {
    label: "canary · checking",
    badge: "SCAN",
    color: "#58a6ff",
    headline: "checking",
    subline: "evaluating diff",
  },
};

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function themeCss(palette: Palette, accent: string, sensAccent?: string): string {
  const rules = [
    `.card{fill:${palette.bg};stroke:${palette.border};stroke-width:1}`,
    `.divider{stroke:${palette.divider};stroke-width:1}`,
    `.title{fill:${palette.text}}`,
    `.muted{fill:${palette.muted}}`,
    `.track{fill:${palette.track};stroke:${palette.trackBorder};stroke-width:1}`,
    `.pill-bg{fill:${palette.pillBg};stroke:${palette.border};stroke-width:1}`,
    `.body{fill:${palette.body}}`,
    `.wing{fill:${palette.wing}}`,
    `.belly{fill:${palette.belly}}`,
    `.beak{fill:${palette.beak}}`,
    `.feet{fill:${palette.beakDark}}`,
    `.eye{fill:${palette.eyeGlint}}`,
    `.branch{fill:${palette.branch}}`,
    `.leaf{fill:${palette.leaf}}`,
    `.accent{fill:${accent}}`,
    `.accent-stroke{stroke:${accent}}`,
    `.accent-pill{fill:${accent};fill-opacity:0.16;stroke:${accent};stroke-opacity:0.55;stroke-width:1}`,
    `.ready-pill{fill:${accent};fill-opacity:0.14;stroke:${accent};stroke-opacity:0.6;stroke-width:1}`,
    `.halo{fill:${palette.body};opacity:0.10}`,
  ];
  if (sensAccent) {
    rules.push(
      `.sens-text{fill:${sensAccent}}`,
      `.sens-badge{fill:${sensAccent};fill-opacity:0.18;stroke:${sensAccent};stroke-width:1}`,
      `.sens-check{fill:none;stroke:${sensAccent};stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}`,
    );
  }
  return rules.join("");
}

function buildThemeStyle(theme: ArtTheme, accent: string, extraCss: string, sensAccent?: string): string {
  const darkCss = themeCss(DARK_PALETTE, accent, sensAccent);
  const lightCss = themeCss(LIGHT_PALETTE, lightColor(accent), sensAccent ? lightColor(sensAccent) : undefined);
  if (theme === "light") {
    return `<style>${lightCss}${extraCss}</style>`;
  }
  if (theme === "dark") {
    return `<style>${darkCss}${extraCss}</style>`;
  }
  return `<style>${darkCss}@media (prefers-color-scheme: light){${lightCss}}${extraCss}</style>`;
}

function renderSpan(cls: string, text: string): string {
  return `<tspan class="${cls}">${escapeXml(text)}</tspan>`;
}

function renderAsciiRow(x: number, y: number, spans: ReadonlyArray<readonly [string, string]>, extraClass = ""): string {
  const cls = extraClass ? `ascii ${extraClass}` : "ascii";
  const body = spans.map(([spanClass, text]) => renderSpan(spanClass, text)).join("");
  return `<text x="${x}" y="${y}" xml:space="preserve" class="${cls}" font-family="${MONO_FONT}" font-size="13">${body}</text>`;
}

function renderCanaryFrames(state: ArtState): string {
  const x = 68;
  switch (state) {
    case "flagged":
      return [
        `<g class="frame f0">`,
        renderAsciiRow(x, 51, [["body", "   \\v/"]]),
        renderAsciiRow(x, 65, [["body", "  ("], ["eye", " o"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 79, [["wing", "  <("], ["belly", "="], ["wing", ")"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
        `<g class="frame f1">`,
        renderAsciiRow(x, 51, [["body", "   \\v/"]]),
        renderAsciiRow(x, 65, [["beak", " <"], ["body", "("], ["eye", "o "], ["body", ")"]]),
        renderAsciiRow(x, 79, [["wing", "  ("], ["belly", "="], ["wing", ")>"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
        `<g class="frame f2">`,
        renderAsciiRow(x, 49, [["body", "   ^v^"]]),
        renderAsciiRow(x, 63, [["body", "  ("], ["eye", " >"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 77, [["wing", "  <("], ["belly", "#"], ["wing", ")"]]),
        renderAsciiRow(x, 90, [["feet", "   \" \""]]),
        `</g>`,
      ].join("");

    case "cleared":
      return [
        `<g class="frame f0">`,
        renderAsciiRow(x, 51, [["body", "   \\v/"], ["accent", "  ♪"]]),
        renderAsciiRow(x, 65, [["body", "  ("], ["eye", " ^"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 79, [["wing", "  /("], ["belly", "~"], ["wing", ")\\"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
        `<g class="frame f1">`,
        renderAsciiRow(x, 49, [["accent", " ♪ "], ["body", "\\v/"], ["accent", "  ✓"]]),
        renderAsciiRow(x, 63, [["body", "  ("], ["eye", " ^"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 77, [["wing", "  \\("], ["belly", "~"], ["wing", ")/"]]),
        renderAsciiRow(x, 90, [["feet", "   \" \""]]),
        `</g>`,
        `<g class="frame f2">`,
        renderAsciiRow(x, 51, [["body", "   ^v^"], ["accent", "  ♪"]]),
        renderAsciiRow(x, 65, [["body", "  ("], ["eye", " o"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 79, [["wing", "  /("], ["belly", "~"], ["wing", ")\\"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
      ].join("");

    case "draft":
      return [
        `<g class="frame f0">`,
        renderAsciiRow(x, 52, [["body", "   \\v/"], ["accent", "  z"]]),
        renderAsciiRow(x, 66, [["body", "  ("], ["muted", " -"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 80, [["wing", "  ("], ["belly", "__"], ["wing", ")"]]),
        renderAsciiRow(x, 92, [["feet", "   - -"]]),
        `</g>`,
        `<g class="frame f1">`,
        renderAsciiRow(x, 50, [["body", "   \\v/"], ["accent", "   Z"]]),
        renderAsciiRow(x, 64, [["body", "  ("], ["muted", " -"], ["body", ")"], ["beak", ">"], ["accent", " z"]]),
        renderAsciiRow(x, 79, [["wing", "  ("], ["belly", "__"], ["wing", ")"]]),
        renderAsciiRow(x, 92, [["feet", "   - -"]]),
        `</g>`,
        `<g class="frame f2">`,
        renderAsciiRow(x, 52, [["body", "   _v_"], ["accent", "  z Z"]]),
        renderAsciiRow(x, 66, [["body", "  ("], ["muted", " -"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 80, [["wing", "  ("], ["belly", "__"], ["wing", ")"]]),
        renderAsciiRow(x, 92, [["feet", "   - -"]]),
        `</g>`,
      ].join("");

    case "incomplete":
      return [
        `<g class="frame f0">`,
        renderAsciiRow(x, 51, [["body", "   \\v/"], ["accent", "  ?"]]),
        renderAsciiRow(x, 65, [["body", "  ("], ["eye", " o"], ["body", ")"], ["beak", ">"]]),
        renderAsciiRow(x, 79, [["wing", "  /("], ["belly", "?"], ["wing", ")\\"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
        `<g class="frame f1">`,
        renderAsciiRow(x, 51, [["accent", " ? "], ["body", "\\v/"]]),
        renderAsciiRow(x, 65, [["beak", " <"], ["body", "("], ["eye", "o "], ["body", ")"]]),
        renderAsciiRow(x, 79, [["wing", "  /("], ["belly", "?"], ["wing", ")\\"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
        `<g class="frame f2">`,
        renderAsciiRow(x, 50, [["body", "   /v\\"]]),
        renderAsciiRow(x, 64, [["body", "  ("], ["eye", " O"], ["body", ")"], ["beak", ">"], ["accent", " ?"]]),
        renderAsciiRow(x, 78, [["wing", "  /("], ["belly", "~"], ["wing", ")\\"]]),
        renderAsciiRow(x, 91, [["feet", "   \" \""]]),
        `</g>`,
      ].join("");

    case "pending":
      return [
        `<g class="frame f0">`,
        renderAsciiRow(x, 51, [["body", "   \\v/"]]),
        renderAsciiRow(x, 65, [["body", "  ("], ["eye", " o"], ["body", ")"], ["beak", ">"], ["accent", " ."]]),
        renderAsciiRow(x, 79, [["wing", "  /("], ["belly", "~"], ["wing", ")\\"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
        `<g class="frame f1">`,
        renderAsciiRow(x, 49, [["body", "   ^v^"]]),
        renderAsciiRow(x, 63, [["body", "  ("], ["eye", " o"], ["body", ")"], ["beak", ">"], ["accent", " .."]]),
        renderAsciiRow(x, 77, [["wing", "  \\("], ["belly", "~"], ["wing", ")/"]]),
        renderAsciiRow(x, 90, [["feet", "   \" \""]]),
        `</g>`,
        `<g class="frame f2">`,
        renderAsciiRow(x, 51, [["body", "   \\v/"]]),
        renderAsciiRow(x, 65, [["body", "  ("], ["eye", " >"], ["body", ")"], ["beak", ">"], ["accent", " ..."]]),
        renderAsciiRow(x, 79, [["wing", "  /("], ["belly", "~"], ["wing", ")\\"]]),
        renderAsciiRow(x, 92, [["feet", "   ^ ^"]]),
        `</g>`,
      ].join("");
  }
}

function renderStateBeacon(state: ArtState, headline: string, subline: string): string {
  const beaconX = 240;
  let glyph: string;
  switch (state) {
    case "flagged":
      glyph = `<text x="${beaconX}" y="62" xml:space="preserve" class="accent pulse" font-family="${MONO_FONT}" font-size="14" font-weight="700">[ ! ]<animate attributeName="opacity" values="1;0.35;1" dur="1.4s" repeatCount="indefinite"/></text>`;
      break;
    case "cleared":
      glyph = `<text x="${beaconX}" y="62" xml:space="preserve" class="accent pulse" font-family="${MONO_FONT}" font-size="14" font-weight="700">✓  ♪<animate attributeName="opacity" values="1;0.65;1" dur="2.2s" repeatCount="indefinite"/></text>`;
      break;
    case "draft":
      glyph = `<text x="${beaconX}" y="62" xml:space="preserve" class="accent drift" font-family="${MONO_FONT}" font-size="14" font-weight="700">z Z z<animate attributeName="opacity" values="0.85;0.35;0.85" dur="3.4s" repeatCount="indefinite"/></text>`;
      break;
    case "incomplete":
      glyph = `<text x="${beaconX}" y="62" xml:space="preserve" class="accent pulse" font-family="${MONO_FONT}" font-size="14" font-weight="700">[ ? ] .<animate attributeName="opacity" values="1;0.4;1" dur="1.8s" repeatCount="indefinite"/></text>`;
      break;
    case "pending":
      glyph = [
        `<text x="${beaconX}" y="62" xml:space="preserve" class="accent" font-family="${MONO_FONT}" font-size="14" font-weight="700">`,
        `[`,
        `<tspan>.<animate attributeName="opacity" values="0.2;1;0.2" dur="1.2s" begin="0s" repeatCount="indefinite"/></tspan>`,
        `<tspan>.<animate attributeName="opacity" values="0.2;1;0.2" dur="1.2s" begin="0.3s" repeatCount="indefinite"/></tspan>`,
        `<tspan>.<animate attributeName="opacity" values="0.2;1;0.2" dur="1.2s" begin="0.6s" repeatCount="indefinite"/></tspan>`,
        `]`,
        `</text>`,
      ].join("");
      break;
  }

  return [
    glyph,
    `<text x="${beaconX}" y="81" class="title" font-family="${MONO_FONT}" font-size="12" font-weight="700">${escapeXml(headline)}</text>`,
    `<text x="${beaconX}" y="97" class="muted" font-family="${MONO_FONT}" font-size="10.5">${escapeXml(subline)}</text>`,
  ].join("");
}

function hopValuesForState(state: ArtState): { values: string; dur: string; frameDur: string } {
  switch (state) {
    case "flagged":
      return { values: "0 0; -8 0; -8 -2; 6 0; 6 -2; 0 0", dur: "3.2s", frameDur: "2.4s" };
    case "cleared":
      return { values: "0 0; 4 -3; 8 0; 2 -2; -4 0; 0 0", dur: "3.4s", frameDur: "2.6s" };
    case "draft":
      return { values: "0 0; 0 -1; 0 0", dur: "4.2s", frameDur: "4.2s" };
    case "incomplete":
      return { values: "0 0; -14 0; -10 -2; 12 0; 8 -2; 0 0", dur: "4.0s", frameDur: "3.0s" };
    case "pending":
      return { values: "0 0; 6 -3; 12 0; 6 -3; 0 0; -6 -2; 0 0", dur: "2.8s", frameDur: "2.1s" };
  }
}

export function artHeaders(): Record<string, string> {
  return {
    "Content-Type": "image/svg+xml; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline';",
  };
}

export function renderCanaryArtSvg(options: {
  state: ArtState;
  sensitivity?: Sensitivity;
  theme?: ArtTheme;
}): string {
  const { state, sensitivity, theme = "auto" } = options;
  const meta = STATE_META[state];
  const activeSensitivity = state === "flagged" && sensitivity && sensitivity !== "none"
    ? SENSITIVITY_META[sensitivity]
    : undefined;

  const accent = activeSensitivity ? activeSensitivity.color : meta.color;
  const badge = activeSensitivity ? activeSensitivity.label : meta.badge;
  const subline = activeSensitivity ? `${activeSensitivity.label.toLowerCase()} sensitivity` : meta.subline;
  const timing = hopValuesForState(state);

  const extraCss = [
    `.frame{opacity:0}`,
    `.f0{animation:cf0 ${timing.frameDur} steps(1,end) infinite}`,
    `.f1{animation:cf1 ${timing.frameDur} steps(1,end) infinite}`,
    `.f2{animation:cf2 ${timing.frameDur} steps(1,end) infinite}`,
    `@keyframes cf0{0%,33.3%{opacity:1}33.4%,100%{opacity:0}}`,
    `@keyframes cf1{0%,33.3%{opacity:0}33.4%,66.6%{opacity:1}66.7%,100%{opacity:0}}`,
    `@keyframes cf2{0%,66.6%{opacity:0}66.7%,100%{opacity:1}}`,
    `@keyframes pulseDot{0%,100%{opacity:1}50%{opacity:0.35}}`,
    `.dot-pulse{animation:pulseDot 1.6s ease-in-out infinite}`,
    `@keyframes pulseGlyph{0%,100%{opacity:1}50%{opacity:0.45}}`,
    `.pulse{animation:pulseGlyph 1.6s ease-in-out infinite}`,
    `@keyframes driftZ{0%,100%{transform:translateY(0px)}50%{transform:translateY(-2px)}}`,
    `.drift{animation:driftZ 3.4s ease-in-out infinite}`,
    `@media (prefers-reduced-motion: reduce){.frame{animation:none}.f0{opacity:1}.dot-pulse,.pulse,.drift{animation:none}}`,
  ].join("");

  const title = escapeXml(`${meta.label} (${badge.toLowerCase()})`);
  const headerLabel = escapeXml(meta.label);
  const badgeText = escapeXml(badge);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="116" viewBox="0 0 420 116" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    buildThemeStyle(theme, accent, extraCss),
    `<rect class="card" x="0.5" y="0.5" width="419" height="115" rx="10"/>`,
    `<circle class="accent dot-pulse" cx="18" cy="16" r="3.5"><animate attributeName="opacity" values="1;0.35;1" dur="1.6s" repeatCount="indefinite"/></circle>`,
    `<text x="28" y="20" class="title" font-family="${MONO_FONT}" font-size="11.5" font-weight="600">${headerLabel}</text>`,
    `<rect class="accent-pill" x="336" y="7" width="70" height="18" rx="9"/>`,
    `<text x="371" y="19.5" text-anchor="middle" class="accent" font-family="${MONO_FONT}" font-size="9.5" font-weight="700" letter-spacing="0.06em">${badgeText}</text>`,
    `<line class="divider" x1="14" y1="30" x2="406" y2="30"/>`,
    `<g>`,
    `<ellipse class="halo" cx="108" cy="69" rx="44" ry="22"/>`,
    `<g>`,
    `<animateTransform attributeName="transform" type="translate" values="${timing.values}" dur="${timing.dur}" repeatCount="indefinite"/>`,
    renderCanaryFrames(state),
    `</g>`,
    `<text x="22" y="103" xml:space="preserve" font-family="${MONO_FONT}" font-size="13"><tspan class="leaf">~</tspan><tspan class="branch">=====o=====o=====</tspan><tspan class="leaf">\\/</tspan></text>`,
    `</g>`,
    `<line class="divider" x1="224" y1="42" x2="224" y2="102"/>`,
    renderStateBeacon(state, meta.headline, subline),
    `</svg>`,
  ].join("");
}

function readinessMeta(
  readiness: Readiness,
  sensitivity: Sensitivity,
  findingsCount?: number,
  compactReview = false,
): { label: string; color: string } {
  const safeCount = typeof findingsCount === "number" && Number.isFinite(findingsCount) && findingsCount > 0
    ? Math.floor(findingsCount)
    : 0;

  switch (readiness) {
    case "ready":
      return { label: "READY", color: "#3fb950" };
    case "needs-review": {
      const reviewColor = sensitivity !== "none" ? SENSITIVITY_META[sensitivity].color : "#d29922";
      const verb = compactReview && (sensitivity === "low" || sensitivity === "medium")
        ? "REVIEW"
        : "NEEDS REVIEW";
      const label = safeCount > 0 ? `${verb} (${safeCount})` : verb;
      return { label, color: reviewColor };
    }
    case "draft":
      return { label: "DRAFT · PAUSED", color: "#8b949e" };
    case "incomplete":
      return { label: "INCOMPLETE", color: "#d29922" };
    case "pending":
      return { label: "CHECKING...", color: "#58a6ff" };
  }
}

function normalizeScaleTen(riskScore?: number): number | undefined {
  if (typeof riskScore !== "number" || !Number.isFinite(riskScore)) return undefined;
  const rounded = Math.round(riskScore);
  if (rounded <= 0) return 1;
  if (rounded <= 10) return rounded;
  return Math.max(1, Math.min(10, Math.round(rounded / 10)));
}

function tierForScaleTen(score: number): Exclude<Sensitivity, "none"> {
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "medium";
  return "low";
}

function renderReadinessIcon(readiness: Readiness): string {
  switch (readiness) {
    case "ready":
      return `<path d="M13.5 36.5l2.5 2.5 4.8-5" class="accent-stroke" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
    case "needs-review":
      return `<text x="17" y="40.5" text-anchor="middle" class="accent" font-family="${MONO_FONT}" font-size="11.5" font-weight="700">!</text>`;
    case "draft":
      return `<rect x="14" y="32.5" width="2" height="8" rx="0.8" class="accent"/><rect x="18" y="32.5" width="2" height="8" rx="0.8" class="accent"/>`;
    case "incomplete":
      return `<text x="17" y="40.5" text-anchor="middle" class="accent" font-family="${MONO_FONT}" font-size="11" font-weight="700">?</text>`;
    case "pending":
      return `<circle cx="17" cy="36.5" r="3.6" class="accent-stroke" fill="none" stroke-width="1.6" stroke-dasharray="14 8"><animateTransform attributeName="transform" type="rotate" from="0 17 36.5" to="360 17 36.5" dur="1.4s" repeatCount="indefinite"/></circle>`;
  }
}

export function renderStatusStripSvg(options: {
  sensitivity: Sensitivity;
  readiness: Readiness;
  findingsCount?: number;
  theme?: ArtTheme;
}): string {
  const { sensitivity, readiness, findingsCount, theme = "auto" } = options;
  const sens = SENSITIVITY_META[sensitivity];
  const ready = readinessMeta(readiness, sensitivity, findingsCount);

  const extraCss = [
    `@keyframes segPulse{0%,100%{opacity:1}50%{opacity:0.45}}`,
    `.seg-critical{animation:segPulse 1.1s ease-in-out infinite}`,
    `@keyframes readyPulse{0%,100%{opacity:1}50%{opacity:0.35}}`,
    `.ready-dot{animation:readyPulse 1.5s ease-in-out infinite}`,
    `@media (prefers-reduced-motion: reduce){.seg-critical,.ready-dot{animation:none}}`,
  ].join("");

  const segments: string[] = [];
  for (let i = 0; i < 4; i++) {
    const sx = 16 + i * 31;
    const filled = i < sens.segments;
    if (filled) {
      const pulseClass = sensitivity === "critical" ? ` class="seg-critical"` : "";
      const anim = sensitivity === "critical"
        ? `<animate attributeName="opacity" values="1;0.45;1" dur="1.1s" begin="${(i * 0.14).toFixed(2)}s" repeatCount="indefinite"/>`
        : "";
      segments.push(`<rect x="${sx}" y="29" width="26" height="12" rx="3" fill="${sens.color}"${pulseClass}>${anim}</rect>`);
    } else {
      segments.push(`<rect class="track" x="${sx}" y="29" width="26" height="12" rx="3"/>`);
    }
  }

  const noneCheck = sensitivity === "none"
    ? `<circle class="sens-badge" cx="151" cy="35" r="5"/><path class="sens-check" d="M148.5 35l1.8 1.8 3.2-3.4"/>`
    : "";
  const sensTextX = sensitivity === "none" ? 161 : 147;

  const pillX = 249;
  const pillWidth = 195;
  const readyFontSizeNum = ready.label.length > 14 ? 9.5 : 10.5;
  const readyFontSize = String(readyFontSizeNum);
  const prefixWidth = 27;
  const approxTextWidth = ready.label.length * readyFontSizeNum * 0.63;
  const groupX = Math.max(pillX + 10, pillX + (pillWidth - (prefixWidth + approxTextWidth)) / 2).toFixed(1);
  const ariaLabel = escapeXml(`canary status: sensitivity ${sens.label.toLowerCase()}, readiness ${ready.label.toLowerCase()}`);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="460" height="58" viewBox="0 0 460 58" role="img" aria-label="${ariaLabel}">`,
    `<title>${ariaLabel}</title>`,
    buildThemeStyle(theme, ready.color, extraCss, sens.color),
    `<rect class="card" x="0.5" y="0.5" width="459" height="57" rx="10"/>`,
    `<text x="16" y="19" class="muted" font-family="${MONO_FONT}" font-size="9.5" font-weight="700" letter-spacing="0.08em">SENSITIVITY</text>`,
    ...segments,
    noneCheck,
    `<text x="${sensTextX}" y="39.5" class="sens-text" font-family="${MONO_FONT}" font-size="12" font-weight="700">${escapeXml(sens.label)}</text>`,
    `<line class="divider" x1="234" y1="10" x2="234" y2="48"/>`,
    `<text x="249" y="19" class="muted" font-family="${MONO_FONT}" font-size="9.5" font-weight="700" letter-spacing="0.08em">PR READINESS</text>`,
    `<rect class="ready-pill" x="${pillX}" y="25" width="${pillWidth}" height="23" rx="11.5"/>`,
    `<g class="ready-group" transform="translate(${groupX}, 0)">`,
    `<circle class="accent ready-dot" cx="3.5" cy="36.5" r="3.5"><animate attributeName="opacity" values="1;0.35;1" dur="1.5s" repeatCount="indefinite"/></circle>`,
    renderReadinessIcon(readiness),
    `<text x="27" y="40" class="accent" font-family="${MONO_FONT}" font-size="${readyFontSize}" font-weight="700" letter-spacing="0.03em">${escapeXml(ready.label)}</text>`,
    `</g>`,
    `</svg>`,
  ].join("");
}

function bannerHeadline(state: ArtState, firstQuiet: boolean): string {
  if (firstQuiet && state === "cleared") return "Checked — no flagged paths";
  switch (state) {
    case "flagged": return "Needs maintainer review";
    case "cleared": return "Cleared";
    case "draft": return "Paused (draft)";
    case "incomplete": return "Incomplete check";
    case "pending": return "Checking";
  }
}

function bannerBadge(state: ArtState, firstQuiet: boolean): string {
  if (firstQuiet && state === "cleared") return "CHECKED";
  return STATE_META[state].badge;
}

/** Unified 640x112 hero banner combining the animated ASCII canary stage, sensitivity meter, and PR readiness pill. */
export function renderBannerSvg(options: {
  state: ArtState;
  sensitivity: Sensitivity;
  readiness: Readiness;
  findingsCount?: number;
  firstQuiet?: boolean;
  riskScore?: number;
  theme?: ArtTheme;
}): string {
  const { state, sensitivity, readiness, findingsCount, firstQuiet = false, riskScore, theme = "auto" } = options;
  const clampedRisk = normalizeScaleTen(riskScore);
  const sens = SENSITIVITY_META[sensitivity];
  const ready = readinessMeta(readiness, sensitivity, findingsCount);
  const timing = hopValuesForState(state);
  const headline = bannerHeadline(state, firstQuiet);
  const badge = bannerBadge(state, firstQuiet);
  const badgeColor = state === "flagged" && sensitivity !== "none" ? sens.color : STATE_META[state].color;
  const stageBgDark = "#121B20";
  const stageBgLight = "#FFFFFF";
  const outlineDark = "rgba(255,255,255,0.10)";
  const outlineLight = "rgba(0,0,0,0.10)";

  const darkBannerCss = [
    `.banner-card{fill:${DARK_PALETTE.bg};stroke:${outlineDark};stroke-width:1}`,
    `.stage{fill:${stageBgDark};stroke:${outlineDark};stroke-width:1}`,
    `.badge-pill{fill:${badgeColor};fill-opacity:0.15;stroke:${badgeColor};stroke-opacity:0.55;stroke-width:1}`,
    `.badge-text{fill:${badgeColor}}`,
  ].join("");
  const lightBannerCss = [
    `.banner-card{fill:${LIGHT_PALETTE.bg};stroke:${outlineLight};stroke-width:1}`,
    `.stage{fill:${stageBgLight};stroke:${outlineLight};stroke-width:1}`,
    `.badge-pill{fill:${lightColor(badgeColor)};fill-opacity:0.12;stroke:${lightColor(badgeColor)};stroke-opacity:0.55;stroke-width:1}`,
    `.badge-text{fill:${lightColor(badgeColor)}}`,
  ].join("");
  const bannerThemeCss = theme === "light"
    ? lightBannerCss
    : theme === "dark"
      ? darkBannerCss
      : `${darkBannerCss}@media (prefers-color-scheme: light){${lightBannerCss}}`;

  const extraCss = [
    bannerThemeCss,
    `.frame{opacity:0}`,
    `.f0{animation:cf0 ${timing.frameDur} steps(1,end) infinite}`,
    `.f1{animation:cf1 ${timing.frameDur} steps(1,end) infinite}`,
    `.f2{animation:cf2 ${timing.frameDur} steps(1,end) infinite}`,
    `@keyframes cf0{0%,33.3%{opacity:1}33.4%,100%{opacity:0}}`,
    `@keyframes cf1{0%,33.3%{opacity:0}33.4%,66.6%{opacity:1}66.7%,100%{opacity:0}}`,
    `@keyframes cf2{0%,66.6%{opacity:0}66.7%,100%{opacity:1}}`,
    `@keyframes segPulse{0%,100%{opacity:1}50%{opacity:0.45}}`,
    `.seg-critical{animation:segPulse 1.1s ease-in-out infinite}`,
    `@keyframes readyPulse{0%,100%{opacity:1}50%{opacity:0.35}}`,
    `.ready-dot{animation:readyPulse 1.5s ease-in-out infinite}`,
    `@media (prefers-reduced-motion: reduce){.frame{animation:none}.f0{opacity:1}.seg-critical,.ready-dot{animation:none}}`,
  ].join("");

  const segments: string[] = [];
  for (let i = 0; i < 4; i++) {
    const sx = 240 + i * 31;
    if (i < sens.segments) {
      const pulseClass = sensitivity === "critical" ? ` class="seg-critical"` : "";
      const anim = sensitivity === "critical"
        ? `<animate attributeName="opacity" values="1;0.45;1" dur="1.1s" begin="${(i * 0.14).toFixed(2)}s" repeatCount="indefinite"/>`
        : "";
      segments.push(`<rect x="${sx}" y="73" width="26" height="11" rx="3" fill="${sens.color}"${pulseClass}>${anim}</rect>`);
    } else {
      segments.push(`<rect class="track" x="${sx}" y="73" width="26" height="11" rx="3"/>`);
    }
  }

  const noneCheck = sensitivity === "none"
    ? `<circle class="sens-badge" cx="371" cy="78.5" r="5"/><path class="sens-check" d="M368.5 78.5l1.8 1.8 3.2-3.4"/>`
    : "";
  const sensTextX = sensitivity === "none" ? 381 : 368;

  const pillX = 450;
  const pillWidth = 172;
  const readyFontSizeNum = ready.label.length > 14 ? 9.5 : 10.5;
  const prefixWidth = 27;
  const approxTextWidth = ready.label.length * readyFontSizeNum * 0.62;
  const groupX = Math.max(pillX + 10, pillX + (pillWidth - (prefixWidth + approxTextWidth)) / 2).toFixed(1);

  const badgeWidth = Math.max(66, Math.round(badge.length * 7.2 + 22));
  const badgeX = 622 - badgeWidth;
  const ariaLabel = escapeXml(`canary: ${headline} — sensitivity ${sens.label.toLowerCase()}${clampedRisk !== undefined ? `, risk ${clampedRisk} of 10` : ""}, readiness ${ready.label.toLowerCase()}`);
  const riskChip = clampedRisk !== undefined
    ? `<text x="422" y="63" text-anchor="end" class="${clampedRisk >= 4 ? "sens-text" : "muted"}" font-family="${MONO_FONT}" font-size="9.5" font-weight="700" letter-spacing="0.06em">RISK ${clampedRisk}/10</text>`
    : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="112" viewBox="0 0 640 112" role="img" aria-label="${ariaLabel}">`,
    `<title>${ariaLabel}</title>`,
    buildThemeStyle(theme, ready.color, extraCss, sens.color),
    `<rect class="banner-card" x="0.5" y="0.5" width="639" height="111" rx="12"/>`,
    `<rect class="stage" x="10" y="10" width="212" height="92" rx="7"/>`,
    `<g transform="translate(8, -10)">`,
    `<ellipse class="halo" cx="108" cy="69" rx="44" ry="22"/>`,
    `<g>`,
    `<animateTransform attributeName="transform" type="translate" values="${timing.values}" dur="${timing.dur}" repeatCount="indefinite"/>`,
    renderCanaryFrames(state),
    `</g>`,
    `<text x="20" y="103" xml:space="preserve" font-family="${MONO_FONT}" font-size="13"><tspan class="leaf">~</tspan><tspan class="branch">=====o=====o=====</tspan><tspan class="leaf">\\/</tspan></text>`,
    `</g>`,
    `<circle class="badge-text ready-dot" cx="246" cy="27.5" r="3.8"><animate attributeName="opacity" values="1;0.35;1" dur="1.6s" repeatCount="indefinite"/></circle>`,
    `<text x="257" y="32" font-family="${MONO_FONT}" font-size="13.5" font-weight="700"><tspan class="title">canary</tspan><tspan class="muted"> · </tspan><tspan class="title" font-weight="600" font-size="12.5">${escapeXml(headline)}</tspan></text>`,
    `<rect class="badge-pill" x="${badgeX}" y="18" width="${badgeWidth}" height="19" rx="9.5"/>`,
    `<text x="${(badgeX + badgeWidth / 2).toFixed(1)}" y="31" text-anchor="middle" class="badge-text" font-family="${MONO_FONT}" font-size="9.5" font-weight="700" letter-spacing="0.06em">${escapeXml(badge)}</text>`,
    `<line class="divider" x1="240" y1="45" x2="622" y2="45"/>`,
    `<text x="240" y="63" class="muted" font-family="${MONO_FONT}" font-size="9.5" font-weight="700" letter-spacing="0.08em">SENSITIVITY</text>`,
    riskChip,
    ...segments,
    noneCheck,
    `<text x="${sensTextX}" y="82.5" class="sens-text" font-family="${MONO_FONT}" font-size="11.5" font-weight="700">${escapeXml(sens.label)}</text>`,
    `<line class="divider" x1="434" y1="54" x2="434" y2="96"/>`,
    `<text x="${pillX}" y="63" class="muted" font-family="${MONO_FONT}" font-size="9.5" font-weight="700" letter-spacing="0.08em">PR READINESS</text>`,
    `<rect class="ready-pill" x="${pillX}" y="67" width="${pillWidth}" height="24" rx="12"/>`,
    `<g class="ready-group" transform="translate(${groupX}, 42)">`,
    `<circle class="accent ready-dot" cx="3.5" cy="36.5" r="3.5"><animate attributeName="opacity" values="1;0.35;1" dur="1.5s" repeatCount="indefinite"/></circle>`,
    renderReadinessIcon(readiness),
    `<text x="27" y="40" class="accent" font-family="${MONO_FONT}" font-size="${readyFontSizeNum}" font-weight="700" letter-spacing="0.03em">${escapeXml(ready.label)}</text>`,
    `</g>`,
    `</svg>`,
  ].join("");
}

function darkTierColor(tier: Sensitivity, cleared: boolean): string {
  if (cleared) return DARK_GREEN;
  switch (tier) {
    case "critical": return "#f85149";
    case "high": return "#db6d28";
    case "medium": return "#d29922";
    case "low": return "#58a6ff";
    default: return DARK_GREEN;
  }
}

function lightTierColor(tier: Sensitivity, cleared: boolean): string {
  if (cleared) return LIGHT_GREEN;
  switch (tier) {
    case "critical": return "#cf222e";
    case "high": return "#bc4c00";
    case "medium": return "#9a6700";
    case "low": return "#0969da";
    default: return LIGHT_GREEN;
  }
}

function fallbackScoreForTier(state: ArtState, sensitivity: Sensitivity): number | undefined {
  if (state === "draft") return undefined;
  if (state === "cleared") return 1;
  switch (sensitivity) {
    case "critical": return 9;
    case "high": return 7;
    case "medium": return 5;
    case "low": return 3;
    default: return 1;
  }
}

/** Full-width 500x122 status card with unified 1-10 Risk gauge + tier badge and PR Readiness pill. */
export function renderStatusCardSvg(options: {
  state: ArtState;
  sensitivity: Sensitivity;
  readiness: Readiness;
  findingsCount?: number;
  firstQuiet?: boolean;
  riskScore?: number;
  theme?: ArtTheme;
}): string {
  const { state, sensitivity, readiness, findingsCount, firstQuiet = false, riskScore, theme = "auto" } = options;
  const isDraft = state === "draft";
  const isCleared = state === "cleared" || readiness === "ready";
  const normalizedRisk = isDraft ? undefined : (normalizeScaleTen(riskScore) ?? fallbackScoreForTier(state, sensitivity));
  const unifiedTier: Sensitivity = isDraft
    ? "none"
    : normalizedRisk !== undefined
      ? tierForScaleTen(normalizedRisk)
      : sensitivity;

  const ready = readinessMeta(readiness, unifiedTier, findingsCount, true);
  const headline = bannerHeadline(state, firstQuiet);
  const tierLabel = isDraft ? "PAUSED" : SENSITIVITY_META[unifiedTier].label;
  const badge = state === "flagged" ? tierLabel : bannerBadge(state, firstQuiet);

  const riskAccentDark = isDraft ? DARK_PALETTE.muted : darkTierColor(unifiedTier, isCleared);
  const riskAccentLight = isDraft ? LIGHT_PALETTE.muted : lightTierColor(unifiedTier, isCleared);
  const badgeColor = state === "flagged" ? riskAccentDark : STATE_META[state].color;
  const lightBadgeColor = state === "flagged"
    ? riskAccentLight
    : badgeColor === "#f85149" ? "#cf222e"
      : badgeColor === "#db6d28" ? "#bc4c00"
        : badgeColor === "#d29922" ? "#9a6700"
          : badgeColor === "#58a6ff" ? "#0969da"
            : lightColor(badgeColor);
  const lightReadyColor = ready.color === "#f85149" ? "#cf222e"
    : ready.color === "#db6d28" ? "#bc4c00"
      : ready.color === "#d29922" ? "#9a6700"
        : ready.color === "#58a6ff" ? "#0969da"
          : lightColor(ready.color);

  const outlineDark = "rgba(255,255,255,0.10)";
  const outlineLight = "rgba(0,0,0,0.10)";

  const darkCardCss = [
    `.status-card{fill:url(#cardGradDark);stroke:${outlineDark};stroke-width:1}`,
    `.badge-pill{fill:${badgeColor};fill-opacity:0.15;stroke:${badgeColor};stroke-opacity:0.55;stroke-width:1}`,
    `.badge-text{fill:${badgeColor}}`,
    `.accent-bar{fill:url(#topBarDark)}`,
    `.risk-track{stroke:rgba(255,255,255,0.13);fill:none}`,
    `.risk-arc{stroke:${riskAccentDark};fill:none}`,
    `.risk-num{fill:${DARK_PALETTE.text}}`,
    `.risk-tier-pill{fill:${riskAccentDark};fill-opacity:0.15;stroke:${riskAccentDark};stroke-opacity:0.55;stroke-width:1}`,
    `.risk-tier-text{fill:${riskAccentDark}}`,
    `.pip-fill{fill:${riskAccentDark}}`,
    `.pip-empty{fill:rgba(255,255,255,0.10)}`,
    `.beacon-ring{fill:${badgeColor};fill-opacity:0.22}`,
    `.accent{fill:${ready.color}}`,
    `.accent-stroke{stroke:${ready.color}}`,
    `.ready-pill{fill:${ready.color};fill-opacity:0.15;stroke:${ready.color};stroke-opacity:0.58;stroke-width:1}`,
  ].join("");
  const lightCardCss = [
    `.status-card{fill:url(#cardGradLight);stroke:${outlineLight};stroke-width:1}`,
    `.badge-pill{fill:${lightBadgeColor};fill-opacity:0.10;stroke:${lightBadgeColor};stroke-opacity:0.50;stroke-width:1}`,
    `.badge-text{fill:${lightBadgeColor}}`,
    `.accent-bar{fill:url(#topBarLight)}`,
    `.risk-track{stroke:rgba(0,0,0,0.11);fill:none}`,
    `.risk-arc{stroke:${riskAccentLight};fill:none}`,
    `.risk-num{fill:${LIGHT_PALETTE.text}}`,
    `.risk-tier-pill{fill:${riskAccentLight};fill-opacity:0.10;stroke:${riskAccentLight};stroke-opacity:0.48;stroke-width:1}`,
    `.risk-tier-text{fill:${riskAccentLight}}`,
    `.pip-fill{fill:${riskAccentLight}}`,
    `.pip-empty{fill:rgba(0,0,0,0.09)}`,
    `.beacon-ring{fill:${lightBadgeColor};fill-opacity:0.18}`,
    `.accent{fill:${lightReadyColor}}`,
    `.accent-stroke{stroke:${lightReadyColor}}`,
    `.ready-pill{fill:${lightReadyColor};fill-opacity:0.10;stroke:${lightReadyColor};stroke-opacity:0.50;stroke-width:1}`,
  ].join("");
  const cardThemeCss = theme === "light"
    ? lightCardCss
    : theme === "dark"
      ? darkCardCss
      : `${darkCardCss}@media (prefers-color-scheme: light){${lightCardCss}}`;

  const extraCss = [
    cardThemeCss,
    `@keyframes pipPulse{0%,100%{opacity:1}50%{opacity:0.48}}`,
    `.pip-critical{animation:pipPulse 1.2s ease-in-out infinite}`,
    `@keyframes readyPulse{0%,100%{opacity:1}50%{opacity:0.4}}`,
    `.ready-dot{animation:readyPulse 1.6s ease-in-out infinite}`,
    `@keyframes ringPing{0%{r:5;opacity:0.55}100%{r:11;opacity:0}}`,
    `.ping-ring{animation:ringPing 2.2s ease-out infinite}`,
    `@media (prefers-reduced-motion: reduce){.pip-critical,.ready-dot,.ping-ring{animation:none}.ping-ring{opacity:0}}`,
  ].join("");

  const r = 14;
  const circ = 2 * Math.PI * r;
  const dash = normalizedRisk !== undefined ? ((normalizedRisk / 10) * circ).toFixed(2) : "0";
  const gap = circ.toFixed(2);
  const riskArc = normalizedRisk !== undefined
    ? `<circle class="risk-arc" cx="0" cy="0" r="${r}" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${dash} ${gap}" transform="rotate(-90)"/>`
    : `<text x="0" y="4" text-anchor="middle" class="muted" font-family="${MONO_FONT}" font-size="12" font-weight="700">—</text>`;

  const scoreText = normalizedRisk !== undefined
    ? `<text x="64" y="95" font-family="${MONO_FONT}" font-weight="700"><tspan class="risk-num" font-size="20">${normalizedRisk}</tspan><tspan class="muted" font-size="11.5">/10</tspan></text>`
    : `<text x="64" y="94" class="muted" font-family="${MONO_FONT}" font-size="14" font-weight="700">PAUSED</text>`;

  const tierPillX = normalizedRisk !== undefined && normalizedRisk >= 10 ? 124 : 114;
  const tierPillWidth = Math.max(52, Math.round(tierLabel.length * 7.2 + 18));
  const tierPill = normalizedRisk !== undefined
    ? [
      `<rect class="risk-tier-pill" x="${tierPillX}" y="78" width="${tierPillWidth}" height="20" rx="10"/>`,
      `<text x="${(tierPillX + tierPillWidth / 2).toFixed(1)}" y="91.5" text-anchor="middle" class="risk-tier-text" font-family="${MONO_FONT}" font-size="10" font-weight="700" letter-spacing="0.06em">${escapeXml(tierLabel)}</text>`,
    ].join("")
    : "";

  // 10-pip mini meter communicating the 1-10 scale cleanly alongside the radial gauge.
  const pips: string[] = [];
  const pipCount = 10;
  const pipW = 14;
  const pipGap = 4;
  const pipStartX = 64;
  for (let i = 0; i < pipCount; i++) {
    const px = pipStartX + i * (pipW + pipGap);
    const filled = normalizedRisk !== undefined && i < normalizedRisk;
    if (filled) {
      const pulseClass = unifiedTier === "critical" ? " pip-critical" : "";
      const anim = unifiedTier === "critical"
        ? `<animate attributeName="opacity" values="1;0.48;1" dur="1.2s" begin="${(i * 0.08).toFixed(2)}s" repeatCount="indefinite"/>`
        : "";
      pips.push(`<rect class="pip-fill${pulseClass}" x="${px}" y="104" width="${pipW}" height="4" rx="2">${anim}</rect>`);
    } else {
      pips.push(`<rect class="pip-empty" x="${px}" y="104" width="${pipW}" height="4" rx="2"/>`);
    }
  }

  const rightDividerX = 270;
  const pillX = 286;
  const pillWidth = 482 - pillX;
  const readyFontSizeNum = ready.label.length > 15 ? 10.5 : 11.5;
  const prefixWidth = 22;
  const approxTextWidth = ready.label.length * readyFontSizeNum * 0.60;
  const groupX = Math.max(pillX + 10, pillX + (pillWidth - (prefixWidth + approxTextWidth)) / 2).toFixed(1);

  const badgeWidth = Math.max(72, Math.round(badge.length * 7.6 + 24));
  const badgeX = 482 - badgeWidth;
  const ariaLabel = escapeXml(
    `canary: ${headline} — ${normalizedRisk !== undefined ? `risk ${normalizedRisk} of 10 (${tierLabel.toLowerCase()})` : "risk paused"}, readiness ${ready.label.toLowerCase()}`,
  );

  const defs = [
    `<defs>`,
    `<clipPath id="cardClip"><rect x="1" y="1" width="498" height="120" rx="11.5"/></clipPath>`,
    `<linearGradient id="cardGradDark" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1D2B33"/><stop offset="100%" stop-color="#152026"/></linearGradient>`,
    `<linearGradient id="cardGradLight" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="#F6F8FA"/></linearGradient>`,
    `<linearGradient id="topBarDark" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${badgeColor}" stop-opacity="0.95"/><stop offset="55%" stop-color="${badgeColor}" stop-opacity="0.45"/><stop offset="100%" stop-color="${badgeColor}" stop-opacity="0.08"/></linearGradient>`,
    `<linearGradient id="topBarLight" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${lightBadgeColor}" stop-opacity="0.90"/><stop offset="55%" stop-color="${lightBadgeColor}" stop-opacity="0.35"/><stop offset="100%" stop-color="${lightBadgeColor}" stop-opacity="0.05"/></linearGradient>`,
    `</defs>`,
  ].join("");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="122" viewBox="0 0 500 122" role="img" aria-label="${ariaLabel}">`,
    `<title>${ariaLabel}</title>`,
    defs,
    buildThemeStyle(theme, ready.color, extraCss, riskAccentDark),
    `<rect class="status-card" x="0.5" y="0.5" width="499" height="121" rx="12"/>`,
    `<g clip-path="url(#cardClip)">`,
    `<rect class="accent-bar" x="0" y="0" width="500" height="3.5"/>`,
    `</g>`,
    `<circle class="beacon-ring ping-ring" cx="26" cy="29" r="5"><animate attributeName="r" values="5;11" dur="2.2s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.55;0" dur="2.2s" repeatCount="indefinite"/></circle>`,
    `<circle class="badge-text ready-dot" cx="26" cy="29" r="4.5"><animate attributeName="opacity" values="1;0.4;1" dur="1.6s" repeatCount="indefinite"/></circle>`,
    `<text x="40" y="34.5" font-family="${MONO_FONT}" font-size="16" font-weight="700"><tspan class="title">canary</tspan><tspan class="muted"> · </tspan><tspan class="title" font-weight="600" font-size="15">${escapeXml(headline)}</tspan></text>`,
    `<rect class="badge-pill" x="${badgeX}" y="18" width="${badgeWidth}" height="22" rx="11"/>`,
    `<text x="${(badgeX + badgeWidth / 2).toFixed(1)}" y="32.5" text-anchor="middle" class="badge-text" font-family="${MONO_FONT}" font-size="10.5" font-weight="700" letter-spacing="0.06em">${escapeXml(badge)}</text>`,
    `<line class="divider" x1="18" y1="50" x2="482" y2="50"/>`,
    `<text x="18" y="69" class="muted" font-family="${MONO_FONT}" font-size="10.5" font-weight="700" letter-spacing="0.08em">RISK</text>`,
    `<g transform="translate(38, 93)">`,
    `<circle class="risk-track" cx="0" cy="0" r="${r}" stroke-width="3.5"/>`,
    riskArc,
    `</g>`,
    scoreText,
    tierPill,
    ...pips,
    `<line class="divider" x1="${rightDividerX}" y1="60" x2="${rightDividerX}" y2="108"/>`,
    `<text x="${pillX}" y="69" class="muted" font-family="${MONO_FONT}" font-size="10.5" font-weight="700" letter-spacing="0.08em">PR READINESS</text>`,
    `<rect class="ready-pill" x="${pillX}" y="79" width="${pillWidth}" height="28" rx="14"/>`,
    `<g class="ready-group" transform="translate(${groupX}, 56.5)">`,
    `<circle class="accent ready-dot" cx="3.5" cy="36.5" r="3.5"><animate attributeName="opacity" values="1;0.4;1" dur="1.6s" repeatCount="indefinite"/></circle>`,
    renderReadinessIcon(readiness),
    `<text x="25" y="40.5" class="accent" font-family="${MONO_FONT}" font-size="${readyFontSizeNum}" font-weight="700" letter-spacing="0.03em">${escapeXml(ready.label)}</text>`,
    `</g>`,
    `</svg>`,
  ].join("");
}

function perchMood(state: ArtState): { label: string; detail: string } {
  switch (state) {
    case "flagged": return { label: "watchful", detail: "verify flagged signals before merge" };
    case "cleared": return { label: "singing", detail: "no rules or diff alerts active" };
    case "draft": return { label: "perched", detail: "paused until ready for review" };
    case "incomplete": return { label: "peering", detail: "partial file list — check manually" };
    case "pending": return { label: "scanning", detail: "checking files and diff context" };
  }
}

/** Panoramic 500x84 animated ASCII canary perch strip matched to the status card width across all GitHub viewports. */
export function renderPerchSvg(options: {
  state: ArtState;
  sensitivity?: Sensitivity;
  theme?: ArtTheme;
}): string {
  const { state, sensitivity, theme = "auto" } = options;
  const activeSens = state === "flagged" && sensitivity && sensitivity !== "none"
    ? SENSITIVITY_META[sensitivity]
    : undefined;
  const accent = activeSens ? activeSens.color : STATE_META[state].color;
  const lightAccent = accent === "#f85149" ? "#cf222e"
    : accent === "#db6d28" ? "#bc4c00"
      : accent === "#d29922" ? "#9a6700"
        : accent === "#58a6ff" ? "#0969da"
          : lightColor(accent);
  const timing = hopValuesForState(state);
  const mood = perchMood(state);
  const outlineDark = "rgba(255,255,255,0.10)";
  const outlineLight = "rgba(0,0,0,0.10)";

  const darkPerchCss = [
    `.perch-card{fill:url(#perchBgDark);stroke:${outlineDark};stroke-width:1}`,
    `.glow{fill:url(#birdGlowDark)}`,
    `.grid-line{stroke:rgba(255,255,255,0.035);stroke-width:1}`,
    `.p-accent{fill:${accent}}`,
    `.p-accent-stroke{stroke:${accent};fill:none}`,
    `.p-branch{stroke:#A47148;stroke-width:2.8;stroke-linecap:round;fill:none}`,
    `.p-twig{stroke:#8C5A32;stroke-width:1.6;stroke-linecap:round;fill:none}`,
    `.p-leaf{fill:#3FB950}`,
    `.p-leaf-alt{fill:#2DA44E}`,
    `.p-title{fill:${DARK_PALETTE.text}}`,
    `.p-muted{fill:${DARK_PALETTE.muted}}`,
    `.ascii{font-weight:600}`,
  ].join("");
  const lightPerchCss = [
    `.perch-card{fill:url(#perchBgLight);stroke:${outlineLight};stroke-width:1}`,
    `.glow{fill:url(#birdGlowLight)}`,
    `.grid-line{stroke:rgba(0,0,0,0.035);stroke-width:1}`,
    `.p-accent{fill:${lightAccent}}`,
    `.p-accent-stroke{stroke:${lightAccent};fill:none}`,
    `.p-branch{stroke:#7D4E2A;stroke-width:2.8;stroke-linecap:round;fill:none}`,
    `.p-twig{stroke:#653D1F;stroke-width:1.6;stroke-linecap:round;fill:none}`,
    `.p-leaf{fill:#1a7f37}`,
    `.p-leaf-alt{fill:#2da44e}`,
    `.p-title{fill:${LIGHT_PALETTE.text}}`,
    `.p-muted{fill:${LIGHT_PALETTE.muted}}`,
    `.body{fill:#9A6700}`,
    `.wing{fill:#BC4C00}`,
    `.belly{fill:#B07D00}`,
    `.beak{fill:#C85000}`,
    `.feet{fill:#7D4E00}`,
    `.eye{fill:#1F2328}`,
    `.accent{fill:${lightAccent}}`,
    `.ascii{font-weight:700}`,
  ].join("");
  const perchThemeCss = theme === "light"
    ? lightPerchCss
    : theme === "dark"
      ? darkPerchCss
      : `${darkPerchCss}@media (prefers-color-scheme: light){${lightPerchCss}}`;

  const extraCss = [
    perchThemeCss,
    `.frame{opacity:0}`,
    `.f0{animation:cf0 ${timing.frameDur} steps(1,end) infinite}`,
    `.f1{animation:cf1 ${timing.frameDur} steps(1,end) infinite}`,
    `.f2{animation:cf2 ${timing.frameDur} steps(1,end) infinite}`,
    `@keyframes cf0{0%,33.3%{opacity:1}33.4%,100%{opacity:0}}`,
    `@keyframes cf1{0%,33.3%{opacity:0}33.4%,66.6%{opacity:1}66.7%,100%{opacity:0}}`,
    `@keyframes cf2{0%,66.6%{opacity:0}66.7%,100%{opacity:1}}`,
    `@keyframes leafSway{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(6deg)}}`,
    `.leaf-sway{transform-origin:174px 66px;animation:leafSway 4.2s ease-in-out infinite}`,
    `.leaf-sway-l{transform-origin:34px 66px;animation:leafSway 4.8s ease-in-out infinite reverse}`,
    `@media (prefers-reduced-motion: reduce){.frame{animation:none}.f0{opacity:1}.leaf-sway,.leaf-sway-l{animation:none}}`,
  ].join("");

  let ambient = "";
  if (state === "flagged") {
    ambient = [
      `<g clip-path="url(#skyClip)"><circle class="p-accent-stroke" cx="102" cy="36" r="16" stroke-width="1.2" opacity="0"><animate attributeName="r" values="18;36" dur="2.4s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.38;0" dur="2.4s" repeatCount="indefinite"/></circle></g>`,
      `<text x="148" y="30" class="p-accent" font-family="${MONO_FONT}" font-size="13" font-weight="700">!<animate attributeName="opacity" values="1;0.25;1" dur="1.3s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;0 -4;0 0" dur="1.3s" repeatCount="indefinite"/></text>`,
      `<text x="48" y="36" class="p-accent" font-family="${MONO_FONT}" font-size="11" font-weight="700">•<animate attributeName="opacity" values="0.25;1;0.25" dur="1.7s" repeatCount="indefinite"/></text>`,
    ].join("");
  } else if (state === "cleared") {
    ambient = [
      `<text x="144" y="38" class="p-accent" font-family="${MONO_FONT}" font-size="13" font-weight="700">♪<animate attributeName="opacity" values="0;1;0" dur="2.6s" begin="0s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;4 -16" dur="2.6s" begin="0s" repeatCount="indefinite"/></text>`,
      `<text x="160" y="44" class="p-accent" font-family="${MONO_FONT}" font-size="11" font-weight="700">♫<animate attributeName="opacity" values="0;1;0" dur="2.8s" begin="1.1s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;6 -18" dur="2.8s" begin="1.1s" repeatCount="indefinite"/></text>`,
      `<text x="46" y="34" class="p-accent" font-family="${MONO_FONT}" font-size="11" font-weight="700">✦<animate attributeName="opacity" values="0.2;1;0.2" dur="2.2s" repeatCount="indefinite"/></text>`,
    ].join("");
  } else if (state === "draft") {
    ambient = [
      `<text x="140" y="40" class="p-accent" font-family="${MONO_FONT}" font-size="10.5" font-weight="700">z<animate attributeName="opacity" values="0;0.9;0" dur="3.4s" begin="0s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;4 -14" dur="3.4s" begin="0s" repeatCount="indefinite"/></text>`,
      `<text x="152" y="34" class="p-accent" font-family="${MONO_FONT}" font-size="13" font-weight="700">Z<animate attributeName="opacity" values="0;0.85;0" dur="3.4s" begin="1.1s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;5 -16" dur="3.4s" begin="1.1s" repeatCount="indefinite"/></text>`,
      `<text x="168" y="29" class="p-accent" font-family="${MONO_FONT}" font-size="9.5" font-weight="700">z<animate attributeName="opacity" values="0;0.75;0" dur="3.4s" begin="2.2s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;3 -12" dur="3.4s" begin="2.2s" repeatCount="indefinite"/></text>`,
    ].join("");
  } else if (state === "incomplete") {
    ambient = [
      `<text x="144" y="34" class="p-accent" font-family="${MONO_FONT}" font-size="13" font-weight="700">?<animate attributeName="opacity" values="1;0.25;1" dur="1.8s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;0 -4;0 0" dur="1.8s" repeatCount="indefinite"/></text>`,
      `<text x="50" y="38" class="p-accent" font-family="${MONO_FONT}" font-size="11" font-weight="700">?<animate attributeName="opacity" values="0.25;0.9;0.25" dur="2.1s" begin="0.7s" repeatCount="indefinite"/></text>`,
    ].join("");
  } else {
    ambient = [
      `<g clip-path="url(#skyClip)"><circle class="p-accent-stroke" cx="102" cy="36" r="16" stroke-width="1.2" opacity="0"><animate attributeName="r" values="18;36" dur="1.9s" begin="0s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.42;0" dur="1.9s" begin="0s" repeatCount="indefinite"/></circle>`,
      `<circle class="p-accent-stroke" cx="102" cy="36" r="16" stroke-width="1.2" opacity="0"><animate attributeName="r" values="18;36" dur="1.9s" begin="0.95s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.42;0" dur="1.9s" begin="0.95s" repeatCount="indefinite"/></circle></g>`,
    ].join("");
  }

  const scanlines = [22, 42, 62].map(y => `<line class="grid-line" x1="12" y1="${y}" x2="192" y2="${y}"/>`).join("");

  const defs = [
    `<defs>`,
    `<clipPath id="skyClip"><rect x="0" y="0" width="198" height="63"/></clipPath>`,
    `<linearGradient id="perchBgDark" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#111A20"/><stop offset="45%" stop-color="#17232A"/><stop offset="100%" stop-color="#141E24"/></linearGradient>`,
    `<linearGradient id="perchBgLight" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#F6F8FA"/><stop offset="45%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="#F6F8FA"/></linearGradient>`,
    `<radialGradient id="birdGlowDark" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="${accent}" stop-opacity="0.20"/><stop offset="65%" stop-color="#FFDD32" stop-opacity="0.06"/><stop offset="100%" stop-color="${accent}" stop-opacity="0"/></radialGradient>`,
    `<radialGradient id="birdGlowLight" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="${lightAccent}" stop-opacity="0.10"/><stop offset="100%" stop-color="${lightAccent}" stop-opacity="0"/></radialGradient>`,
    `</defs>`,
  ].join("");

  const ariaLabel = escapeXml(`canary perch animation: ${mood.label} — ${mood.detail}`);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="84" viewBox="0 0 500 84" role="img" aria-label="${ariaLabel}">`,
    `<title>${ariaLabel}</title>`,
    defs,
    buildThemeStyle(theme, accent, extraCss),
    `<rect class="perch-card" x="0.5" y="0.5" width="499" height="83" rx="10"/>`,
    scanlines,
    `<ellipse class="glow" cx="102" cy="40" rx="70" ry="30"/>`,
    ambient,
    `<path class="p-branch" d="M22 66 Q104 62 184 66"/>`,
    `<path class="p-twig" d="M58 64 L48 72 M142 64 L152 72"/>`,
    `<g class="leaf-sway-l">`,
    `<path class="p-leaf" d="M34 66 Q22 56 16 63 Q24 70 34 66 Z"/>`,
    `<path class="p-leaf-alt" d="M34 66 Q27 76 18 73 Q24 67 34 66 Z"/>`,
    `</g>`,
    `<g class="leaf-sway">`,
    `<path class="p-leaf" d="M174 66 Q186 56 192 63 Q184 70 174 66 Z"/>`,
    `<path class="p-leaf-alt" d="M174 66 Q181 76 190 73 Q184 67 174 66 Z"/>`,
    `</g>`,
    `<g transform="translate(12, -33)">`,
    `<g>`,
    `<animateTransform attributeName="transform" type="translate" values="${timing.values}" dur="${timing.dur}" repeatCount="indefinite"/>`,
    renderCanaryFrames(state),
    `</g>`,
    `</g>`,
    `<line class="divider" x1="202" y1="18" x2="202" y2="66"/>`,
    `<circle class="p-accent" cx="222" cy="34" r="3.5"><animate attributeName="opacity" values="1;0.35;1" dur="1.8s" repeatCount="indefinite"/></circle>`,
    `<text x="234" y="38.5" font-family="${MONO_FONT}" font-size="13.5" font-weight="700"><tspan class="p-title">canary</tspan><tspan class="p-muted"> · </tspan><tspan class="p-accent">${escapeXml(mood.label)}</tspan></text>`,
    `<text x="222" y="58" class="p-muted" font-family="${MONO_FONT}" font-size="11.5">${escapeXml(mood.detail)}</text>`,
    `</svg>`,
  ].join("");
}
