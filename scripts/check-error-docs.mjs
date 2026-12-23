#!/usr/bin/env node
/**
 * Keep the public registry error-code table in architecture.md in lockstep
 * with the contract enum. Error numbers are an API, so missing, renamed or
 * re-numbered rows must fail documentation CI.
 */
import { readFileSync } from "node:fs";

const source = readFileSync("contracts/registry/src/errors.rs", "utf8");
const docs = readFileSync("docs/architecture.md", "utf8");
const rust = new Map();
for (const [, name, code] of source.matchAll(/^\s*([A-Z][A-Za-z0-9_]*)\s*=\s*(\d+)\s*,/gm)) rust.set(Number(code), name);
const table = new Map();
for (const [, code, name] of docs.matchAll(/^\|\s*(\d+)\s*\|\s*`([^`]+)`\s*\|/gm)) table.set(Number(code), name);

const problems = [];
for (const [code, name] of rust) {
  if (table.get(code) !== name) problems.push(`docs row for ${code} is ${table.get(code) ?? "missing"}; expected ${name}`);
}
for (const [code, name] of table) {
  if (!rust.has(code)) problems.push(`docs has unknown error ${code} (${name})`);
}
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(`Error table matches ${rust.size} registry errors.`);
