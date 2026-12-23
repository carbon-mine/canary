import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PARTITIONS = ["calibration", "blind"];
const VARIANTS = ["rules", "diff-only", "policy-aware"];
const STATUSES = ["ok", "missing", "error"];

const PARTITION_SET = new Set(PARTITIONS);
const VARIANT_SET = new Set(VARIANTS);
const STATUS_SET = new Set(STATUSES);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateNonNegativeInt(value, field, label) {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${field} on ${label}: expected a non-negative integer`);
  }
  return value;
}

function validateNonNegativeNumber(value, field, label) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid ${field} on ${label}: expected a non-negative finite number`);
  }
  return value;
}

function validateRecord(raw, label) {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid record on ${label}: expected a JSON object`);
  }
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
    throw new Error(`Invalid id on ${label}: expected a non-empty string`);
  }
  if (!PARTITION_SET.has(raw.partition)) {
    throw new Error(`Invalid partition on ${label}: expected one of ${PARTITIONS.join(", ")}`);
  }
  if (typeof raw.category !== "string" || raw.category.trim().length === 0) {
    throw new Error(`Invalid category on ${label}: expected a non-empty string`);
  }
  if (typeof raw.expectedOwner !== "boolean") {
    throw new Error(`Invalid expectedOwner on ${label}: expected a boolean`);
  }
  if (typeof raw.rulesFlagged !== "boolean") {
    throw new Error(`Invalid rulesFlagged on ${label}: expected a boolean`);
  }
  if (!VARIANT_SET.has(raw.variant)) {
    throw new Error(`Invalid variant on ${label}: expected one of ${VARIANTS.join(", ")}`);
  }
  if (!STATUS_SET.has(raw.status)) {
    throw new Error(`Invalid status on ${label}: expected one of ${STATUSES.join(", ")}`);
  }
  if (raw.abstained !== undefined && typeof raw.abstained !== "boolean") {
    throw new Error(`Invalid abstained on ${label}: expected a boolean`);
  }
  if (raw.predictedOwner !== undefined && typeof raw.predictedOwner !== "boolean") {
    throw new Error(`Invalid predictedOwner on ${label}: expected a boolean`);
  }
  if (raw.status === "ok" && raw.abstained !== true && typeof raw.predictedOwner !== "boolean") {
    throw new Error(
      `Invalid predictedOwner on ${label}: status "ok" without abstention requires a boolean predictedOwner`,
    );
  }
  const unsupportedReferences = validateNonNegativeInt(raw.unsupportedReferences, "unsupportedReferences", label);
  const latencyMs = validateNonNegativeNumber(raw.latencyMs, "latencyMs", label);
  const inputTokens = validateNonNegativeInt(raw.inputTokens, "inputTokens", label);
  const costUsd = validateNonNegativeNumber(raw.costUsd, "costUsd", label);

  return {
    id: raw.id,
    partition: raw.partition,
    category: raw.category,
    expectedOwner: raw.expectedOwner,
    rulesFlagged: raw.rulesFlagged,
    variant: raw.variant,
    status: raw.status,
    ...(raw.predictedOwner !== undefined ? { predictedOwner: raw.predictedOwner } : {}),
    ...(raw.abstained !== undefined ? { abstained: raw.abstained } : {}),
    ...(unsupportedReferences !== undefined ? { unsupportedReferences } : {}),
    ...(latencyMs !== undefined ? { latencyMs } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

export function parseJsonl(text) {
  if (typeof text !== "string") {
    throw new Error("Expected JSONL input as a string");
  }
  const records = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const line = lines[i];
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Malformed JSONL on line ${lineNumber}`);
    }
    records.push(validateRecord(parsed, `line ${lineNumber}`));
  }
  return records;
}

function createAccumulator() {
  return {
    totalCases: 0,
    evaluated: 0,
    missingOrError: 0,
    abstained: 0,
    ownerTotal: 0,
    routineTotal: 0,
    truePositives: 0,
    falsePositives: 0,
    trueNegatives: 0,
    falseNegatives: 0,
    addedTrueOwnerOverRules: 0,
    missedCategories: new Map(),
    unsupportedReferences: 0,
    latencySum: 0,
    latencyCount: 0,
    totalInputTokens: 0,
    totalCostUsd: 0,
  };
}

function applyRecord(acc, record) {
  acc.totalCases++;

  if (record.latencyMs !== undefined) {
    acc.latencySum += record.latencyMs;
    acc.latencyCount++;
  }
  if (record.inputTokens !== undefined) {
    acc.totalInputTokens += record.inputTokens;
  }
  if (record.costUsd !== undefined) {
    acc.totalCostUsd += record.costUsd;
  }

  if (record.status !== "ok") {
    acc.missingOrError++;
    return;
  }

  acc.evaluated++;
  if (record.expectedOwner) {
    acc.ownerTotal++;
  } else {
    acc.routineTotal++;
  }

  if (record.unsupportedReferences !== undefined) {
    acc.unsupportedReferences += record.unsupportedReferences;
  }

  if (record.abstained === true) {
    acc.abstained++;
    return;
  }

  if (record.expectedOwner && record.predictedOwner) {
    acc.truePositives++;
    if (!record.rulesFlagged) {
      acc.addedTrueOwnerOverRules++;
    }
  } else if (!record.expectedOwner && record.predictedOwner) {
    acc.falsePositives++;
  } else if (!record.expectedOwner && !record.predictedOwner) {
    acc.trueNegatives++;
  } else {
    acc.falseNegatives++;
    acc.missedCategories.set(
      record.category,
      (acc.missedCategories.get(record.category) ?? 0) + 1,
    );
  }
}

function finalizeAccumulator(acc) {
  const missedCategories = {};
  for (const [category, count] of [...acc.missedCategories.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    missedCategories[category] = count;
  }
  return {
    totalCases: acc.totalCases,
    evaluated: acc.evaluated,
    missingOrError: acc.missingOrError,
    abstained: acc.abstained,
    ownerTotal: acc.ownerTotal,
    routineTotal: acc.routineTotal,
    truePositives: acc.truePositives,
    falsePositives: acc.falsePositives,
    trueNegatives: acc.trueNegatives,
    falseNegatives: acc.falseNegatives,
    addedTrueOwnerOverRules: acc.addedTrueOwnerOverRules,
    falseAlarmsPer100Routine: acc.routineTotal === 0 ? null : (acc.falsePositives / acc.routineTotal) * 100,
    missedCategories,
    unsupportedReferences: acc.unsupportedReferences,
    avgLatencyMs: acc.latencyCount === 0 ? null : acc.latencySum / acc.latencyCount,
    totalInputTokens: acc.totalInputTokens,
    totalCostUsd: Number(acc.totalCostUsd.toFixed(12)),
  };
}

function summarizeSlice(records) {
  const accumulators = Object.fromEntries(VARIANTS.map(variant => [variant, createAccumulator()]));
  for (const record of records) {
    applyRecord(accumulators[record.variant], record);
  }
  const variants = {};
  for (const variant of VARIANTS) {
    variants[variant] = finalizeAccumulator(accumulators[variant]);
  }
  return variants;
}

export function compareVariants(records) {
  if (!Array.isArray(records)) {
    throw new Error("Expected records to be an array");
  }
  const validated = [];
  const seen = new Set();
  for (let i = 0; i < records.length; i++) {
    const label = `record[${i}]`;
    const record = validateRecord(records[i], label);
    const key = `${record.partition}\0${record.id}\0${record.variant}`;
    if (seen.has(key)) {
      throw new Error(`Duplicate evaluation on ${label} for (${record.partition}, ${record.id}, ${record.variant})`);
    }
    seen.add(key);
    validated.push(record);
  }

  const byPartition = {
    calibration: validated.filter(r => r.partition === "calibration"),
    blind: validated.filter(r => r.partition === "blind"),
  };

  return {
    totalRecords: validated.length,
    variants: summarizeSlice(validated),
    partitions: {
      calibration: {
        totalRecords: byPartition.calibration.length,
        variants: summarizeSlice(byPartition.calibration),
      },
      blind: {
        totalRecords: byPartition.blind.length,
        variants: summarizeSlice(byPartition.blind),
      },
    },
  };
}

function main() {
  const [inputPath] = process.argv.slice(2);
  if (!inputPath || process.argv.length !== 3) {
    throw new Error("Usage: node scripts/eval-compare.mjs <results.jsonl>");
  }
  const records = parseJsonl(readFileSync(inputPath, "utf8"));
  console.log(JSON.stringify(compareVariants(records), null, 2));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
