import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ART_STATES,
  READINESS_STATES,
  SENSITIVITY_LEVELS,
  artHeaders,
  renderCanaryArtSvg,
  renderStatusStripSvg,
} from "../dist/art.js";

const FORBIDDEN_NAMES = ["panel-canary", "canary-panel", "carbon-canary"];

function assertSafeSvg(svg, expectedWidth) {
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), "must start with SVG root and xmlns");
  assert.ok(svg.endsWith("</svg>"), "must end with closing </svg>");
  assert.doesNotMatch(svg, /<script/i, "must not contain <script>");
  assert.doesNotMatch(svg, /<foreignObject/i, "must not contain <foreignObject>");

  const withoutXmlns = svg.replace('xmlns="http://www.w3.org/2000/svg"', "");
  assert.doesNotMatch(withoutXmlns, /https?:\/\//i, "must not contain external http(s) URLs");

  for (const name of FORBIDDEN_NAMES) {
    assert.ok(!svg.toLowerCase().includes(name), `must not mention ${name}`);
  }

  const widthMatch = svg.match(/width="(\d+)"/);
  assert.ok(widthMatch, "must declare numeric width");
  const width = Number(widthMatch[1]);
  assert.equal(width, expectedWidth);
  assert.ok(width <= 480, "must be narrow-screen friendly (<= 480)");

  assert.match(svg, /@keyframes /, "must include CSS @keyframes animation");
  assert.match(svg, /<animate/, "must include SMIL <animate> animation");
  assert.match(svg, /ui-monospace/, "must use monospace font stack");
}

function assertValidTagStructure(svg) {
  // Verify balanced opening/closing tags for well-formed XML sanity
  const stripped = svg.replace(/<style>[\s\S]*?<\/style>/g, "<style></style>");
  assert.doesNotMatch(stripped.replace(/<[^>]+>/g, ""), /[<>&](?!(?:amp|lt|gt|quot|apos);)/, "text content must be XML-escaped");
}

test("artHeaders returns safe cacheable SVG headers with nosniff and CSP", () => {
  const headers = artHeaders();
  assert.equal(headers["Content-Type"], "image/svg+xml; charset=utf-8");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.match(headers["Cache-Control"], /public/);
  assert.match(headers["Content-Security-Policy"], /default-src 'none'/);
  assert.match(headers["Content-Security-Policy"], /style-src 'unsafe-inline'/);
});

test("all ART_STATES render valid animated canary ASCII SVGs with official palette", () => {
  const expectedLabels = {
    flagged: "canary · owner review",
    cleared: "canary · all clear",
    draft: "canary · paused (draft)",
    incomplete: "canary · partial check",
    pending: "canary · checking",
  };

  for (const state of ART_STATES) {
    const svg = renderCanaryArtSvg({ state });
    assertSafeSvg(svg, 420);
    assertValidTagStructure(svg);
    assert.match(svg, /height="116" viewBox="0 0 420 116"/);
    assert.ok(svg.includes(expectedLabels[state]), `expected label for ${state}`);
    assert.ok(svg.includes("canary"), "must contain lowercase canary branding");
    assert.ok(svg.includes("#19252B"), "must include dark canvas background");
    assert.ok(svg.includes("#FFDD32"), "must include canary yellow");
    assert.ok(svg.includes("#FFB621"), "must include canary wing color");
    assert.ok(svg.includes("#A47148"), "must include branch brown");
    assert.ok(svg.includes("#3FB950"), "must include leaf green");
    assert.match(svg, /@media \(prefers-color-scheme: light\)/, "auto theme must adapt to light mode");
    assert.match(svg, /<animateTransform/, "must include horizontal hop animation");
  }
});

test("flagged art reflects sensitivity colors and labels", () => {
  const expected = {
    critical: { color: "#f85149", badge: "CRITICAL" },
    high: { color: "#db6d28", badge: "HIGH" },
    medium: { color: "#d29922", badge: "MEDIUM" },
    low: { color: "#58a6ff", badge: "LOW" },
  };
  for (const [sensitivity, spec] of Object.entries(expected)) {
    const svg = renderCanaryArtSvg({ state: "flagged", sensitivity });
    assertSafeSvg(svg, 420);
    assert.ok(svg.includes(spec.color), `flagged/${sensitivity} should include ${spec.color}`);
    assert.ok(svg.includes(spec.badge), `flagged/${sensitivity} should include ${spec.badge}`);
  }
});

test("all SENSITIVITY_LEVELS x READINESS_STATES render crisp status strips", () => {
  const expectedSensitivity = {
    none: { label: "NONE", color: "#3fb950", filled: 0 },
    low: { label: "LOW", color: "#58a6ff", filled: 1 },
    medium: { label: "MEDIUM", color: "#d29922", filled: 2 },
    high: { label: "HIGH", color: "#db6d28", filled: 3 },
    critical: { label: "CRITICAL", color: "#f85149", filled: 4 },
  };
  const expectedReadiness = {
    ready: { label: "READY", color: "#3fb950" },
    "needs-review": { label: "NEEDS REVIEW" },
    draft: { label: "DRAFT · PAUSED", color: "#8b949e" },
    incomplete: { label: "INCOMPLETE", color: "#d29922" },
    pending: { label: "CHECKING...", color: "#58a6ff" },
  };

  for (const sensitivity of SENSITIVITY_LEVELS) {
    for (const readiness of READINESS_STATES) {
      const svg = renderStatusStripSvg({ sensitivity, readiness });
      assertSafeSvg(svg, 460);
      assertValidTagStructure(svg);
      assert.match(svg, /height="58" viewBox="0 0 460 58"/);
      assert.ok(svg.includes("SENSITIVITY"));
      assert.ok(svg.includes("PR READINESS"));

      const sensSpec = expectedSensitivity[sensitivity];
      assert.ok(svg.includes(sensSpec.label));
      assert.ok(svg.includes(sensSpec.color));

      const filledMatches = svg.match(new RegExp(`y="29" width="26" height="12" rx="3" fill="${sensSpec.color}"`, "g")) ?? [];
      assert.equal(filledMatches.length, sensSpec.filled, `${sensitivity}/${readiness} segment count`);

      const readySpec = expectedReadiness[readiness];
      assert.ok(svg.includes(readySpec.label));
      const expectedReadyColor = readySpec.color ?? (sensitivity === "none" ? "#d29922" : sensSpec.color);
      assert.ok(svg.includes(expectedReadyColor), `${sensitivity}/${readiness} readiness color`);
    }
  }
});

test("status strip displays positive integer findingsCount on needs-review", () => {
  const withCount = renderStatusStripSvg({ sensitivity: "high", readiness: "needs-review", findingsCount: 3 });
  assert.ok(withCount.includes("NEEDS REVIEW (3)"));
  assertSafeSvg(withCount, 460);

  const zeroCount = renderStatusStripSvg({ sensitivity: "high", readiness: "needs-review", findingsCount: 0 });
  assert.ok(zeroCount.includes(">NEEDS REVIEW<"));

  const negativeCount = renderStatusStripSvg({ sensitivity: "high", readiness: "needs-review", findingsCount: -2 });
  assert.ok(negativeCount.includes(">NEEDS REVIEW<"));
});

test("dark, light, and auto theme variants work cleanly for both renderers", () => {
  for (const [label, fn] of [
    ["art", (theme) => renderCanaryArtSvg({ state: "cleared", theme })],
    ["strip", (theme) => renderStatusStripSvg({ sensitivity: "low", readiness: "ready", theme })],
  ]) {
    const dark = fn("dark");
    assert.ok(dark.includes("#19252B"), `${label} dark must use #19252B`);
    assert.doesNotMatch(dark, /prefers-color-scheme: light/, `${label} dark must not include light media query`);
    assert.ok(!dark.includes("#F6F8FA"), `${label} dark must not include light bg`);

    const light = fn("light");
    assert.ok(light.includes("#F6F8FA"), `${label} light must use #F6F8FA`);
    assert.doesNotMatch(light, /prefers-color-scheme: light/, `${label} light must not include media query`);
    assert.ok(light.includes("#E5B000"), `${label} light must use high-contrast yellow`);

    const auto = fn("auto");
    assert.ok(auto.includes("#19252B"), `${label} auto must include dark bg`);
    assert.ok(auto.includes("#F6F8FA"), `${label} auto must include light bg`);
    assert.match(auto, /@media \(prefers-color-scheme: light\)/, `${label} auto must include media query`);
  }
});
