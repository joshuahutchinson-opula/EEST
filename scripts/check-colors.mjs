#!/usr/bin/env node
// Flags new hard-coded colours in src/**/*.tsx so they don't creep back (EEST-056).
// Warn only: always exits 0, never blocks the build.
//
//   npm run check:colors              warn about anything not in the baseline
//   npm run check:colors -- --update  accept today's colours as the baseline
//
// Use theme tokens instead: text-ink / text-fg-2 / text-muted, var(--color-c-*) for
// data colours, var(--color-solid-*) + text-on-solid for solid fills, or themed() /
// solidFill() from src/lib/contrast.ts for colours that come from data.
// A line ending in `// colour-ok` is skipped (e.g. a brand logo's own colours).
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = join(root, "scripts", "colors-baseline.json");
const PATTERNS = [
  ["text-white", /\btext-white\b/g],
  ["white", /["'`]white["'`]/g],
  ["rgba-white", /rgba\(\s*255\s*,\s*255\s*,\s*255/g],
  ["hex", /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![0-9a-fA-F])/g],
  ["arbitrary-colour", /\b(?:text|bg|border)-\[#[0-9a-fA-F]{3,8}\]/g],
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

const counts = {};
const where = {};
for (const file of walk(join(root, "src"))) {
  const rel = relative(root, file).replace(/\\/g, "/");
  readFileSync(file, "utf8").split(/\r?\n/).forEach((line, i) => {
    if (/\/\/\s*colou?r-ok\s*$/.test(line)) return;
    for (const [name, re] of PATTERNS) {
      const n = (line.match(re) || []).length;
      if (!n) continue;
      const key = `${rel} ${name}`;
      counts[key] = (counts[key] || 0) + n;
      (where[key] ||= []).push(i + 1);
    }
  });
}

if (process.argv.includes("--update")) {
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(baselinePath, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`check:colors: baseline updated (${Object.keys(sorted).length} entries).`);
  process.exit(0);
}

const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : {};
const grown = Object.entries(counts).filter(([k, n]) => n > (baseline[k] || 0));
if (!grown.length) {
  console.log("check:colors: no new hard-coded colours.");
} else {
  console.warn(`check:colors: warning, ${grown.length} new hard-coded colour use(s); use theme tokens instead:`);
  for (const [k, n] of grown) {
    const [file, name] = k.split(" ");
    console.warn(`  ${file}:${where[k].join(",")}  ${name} (${baseline[k] || 0} → ${n})`);
  }
}
process.exit(0);
