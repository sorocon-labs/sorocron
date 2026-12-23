#!/usr/bin/env node
/** Extract and promote the Keep-a-Changelog Unreleased section for releases. */
import { readFileSync, writeFileSync } from "node:fs";

const [, , rawVersion, ...flags] = process.argv;
if (!rawVersion) throw new Error("usage: changelog-release.mjs vX.Y.Z [--body path] [--promote]");
const version = rawVersion.replace(/^v/, "");
const file = "CHANGELOG.md";
const text = readFileSync(file, "utf8");
const match = /^## \[Unreleased\]\s*\n([\s\S]*?)(?=\n## \[|\s*$)/m.exec(text);
if (!match || !match[1].trim()) throw new Error("CHANGELOG.md has no non-empty [Unreleased] section");
const body = match[1].trim();
const bodyIndex = flags.indexOf("--body");
if (bodyIndex !== -1) writeFileSync(flags[bodyIndex + 1], `${body}\n`);
if (flags.includes("--promote")) {
  const date = new Date().toISOString().slice(0, 10);
  const promoted = `## [Unreleased]\n\n## [${version}] - ${date}\n\n${body}`;
  writeFileSync(file, text.replace(/^## \[Unreleased\][\s\S]*?(?=\n## \[|\s*$)/m, `${promoted}\n`));
}
console.log(`Prepared changelog section for ${version}.`);
