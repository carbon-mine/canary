import { readFile } from "node:fs/promises";
import { evaluate } from "./policy.js";

const file = process.argv[2];
if (!file) throw new Error("Usage: npm run replay -- path/to/changes.json");
const changes: unknown = JSON.parse(await readFile(file, "utf8"));
if (!Array.isArray(changes) || !changes.every(change => change && typeof change.path === "string" &&
  (change.previousPath === undefined || typeof change.previousPath === "string"))) {
  throw new Error("Expected an array of changes with path and optional previousPath.");
}
console.log(JSON.stringify(evaluate(changes), null, 2));
