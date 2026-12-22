import { readFile } from "node:fs/promises";
import { parseRepositoryPolicies } from "./scope.js";

try {
  const file = process.argv[2];
  if (!file || process.argv.length !== 3) {
    throw new Error("Usage: npm run policy:check -- <repository-policies.json>");
  }
  const scopes = parseRepositoryPolicies(await readFile(file, "utf8"));
  console.log(JSON.stringify({ valid: true, shadowRepositories: scopes.map(scope => ({
    repository: scope.fullName, policyRevision: scope.policyRevision,
  })) }, null, 2));
} catch (error) {
  console.error("Invalid policy registry. " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
