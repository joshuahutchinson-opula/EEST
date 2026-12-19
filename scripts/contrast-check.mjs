// EEST-056: text contrast check across every main page in Dark, Light and Jet Black (dev only; not
// part of the build or the app). It signs in with a staff session token, opens each page, runs
// axe-core's color-contrast rule (4.5:1 for text, 3:1 for large text) and fails if anything is
// below the standard.
//
//   1. Run the app locally: the API (server: npm run dev) and the front end (npm run dev).
//   2. CONTRAST_TOKEN=<an admin session token> npm run check:contrast
//
// Options (environment): BASE_URL (default http://localhost:5173), CHROME_PATH (a Chrome or
// Chromium to use; default: Playwright's), THEMES (e.g. "light"), ONLY (page names, comma
// separated), REPORT (a file to write the full results to as JSON), PROJECT_ID / CLIENT_ID (the
// project and client whose pages are checked; default: the first ones the API returns).

import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const BASE = (process.env.BASE_URL || "http://localhost:5173").replace(/\/+$/, "");
const TOKEN = process.env.CONTRAST_TOKEN || "";
const THEMES = (process.env.THEMES || "dark,light,jet-black").split(",").map((s) => s.trim()).filter(Boolean);
if (!TOKEN) { console.error("Set CONTRAST_TOKEN to a staff (admin) session token."); process.exit(2); }

async function api(path) {
  const r = await fetch(`${BASE}/api${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

const projects = await api("/projects").catch(() => []);
const project = process.env.PROJECT_ID || (projects.find((p) => p.pipelineType === "project" && p.projectStage === "installation") || projects.find((p) => p.pipelineType === "project") || projects[0] || {}).id;
const clients = await api("/clients").catch(() => []);
const client = process.env.CLIENT_ID || (Array.isArray(clients) ? clients : clients.clients || [])[0]?.id;

// [name, path, localStorage to set first]
const PAGES = [
  ["dashboard-sales", "/?tab=sales"], ["dashboard-projects", "/?tab=projects"], ["dashboard-support", "/?tab=support"],
  ["pipeline-sales", "/pipeline", { pipeline_type: "sales", pipeline_forecast: "0" }],
  ["pipeline-forecast", "/pipeline", { pipeline_type: "sales", pipeline_forecast: "1" }],
  ["pipeline-projects", "/pipeline", { pipeline_type: "project", pipeline_forecast: "0" }],
  ["clients", "/clients", { clients_view: "clients" }], ["contractors", "/clients", { clients_view: "contractors" }], ["clients-cams", "/clients", { clients_view: "cams" }],
  ...(client ? [["client", `/clients/${client}`, { clients_view: "clients" }]] : []),
  ["installation", "/install"], ["inventory", "/inventory"], ["my-tasks", "/my-tasks"], ["procurement", "/procurement"],
  ["device-library", "/devices"], ["workbook", "/workbook"],
  ...(project ? [
    ["project-overview", `/projects/${project}`],
    ["project-tasks-board", `/projects/${project}/work/tasks`],
    ["project-tasks-grid", `/projects/${project}/work/tasks`, {}, "Grid"],
    ["project-tasks-schedule", `/projects/${project}/work/tasks`, {}, "Schedule"],
    ["project-equipment", `/projects/${project}/equipment`],
    ["project-files", `/projects/${project}/documents/files`],
    ["project-change-orders", `/projects/${project}/documents/change-orders`],
    ["project-exports", `/projects/${project}/documents/exports`],
    ["project-contractors", `/projects/${project}/people/subcontractors`],
    ["project-audit", `/projects/${project}/people/audit-log`],
  ] : []),
  // The contractor (and client) portal's sign-in page, served by Operations Center.
  ["portal-sign-in", "/portal", {}, null, true],
];
const only = (process.env.ONLY || "").split(",").map((s) => s.trim()).filter(Boolean);
const pages = only.length ? PAGES.filter(([n]) => only.includes(n)) : PAGES;

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const results = [];
let failures = 0;
for (const theme of THEMES) {
  for (const [name, path, storage = {}, click, signedOut] of pages) {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await ctx.addInitScript(([token, theme, storage, signedOut]) => {
      try {
        if (!signedOut) localStorage.setItem("auth_token", token);
        localStorage.setItem("eest_theme_last", theme);
        for (const k of Object.keys(localStorage)) if (k.startsWith("eest_theme:")) localStorage.setItem(k, theme);
        for (const k of Object.keys(localStorage)) if (k.startsWith("onboarding_complete")) localStorage.setItem(k, "true");
        localStorage.setItem("onboarding_complete:local", "true");
        for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
      } catch { /* sandboxed frames */ }
    }, [TOKEN, theme, storage, !!signedOut]);
    const page = await ctx.newPage();
    // The person's own theme key (eest_theme:<email>) is set once their email is known.
    await page.goto(BASE + path, { waitUntil: "networkidle" }).catch(() => {});
    await page.evaluate((theme) => { for (const k of Object.keys(localStorage)) if (k.startsWith("eest_theme:")) localStorage.setItem(k, theme); localStorage.setItem("eest_theme_last", theme); }, theme).catch(() => {});
    await page.goto(BASE + path, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(1500);
    // Skip the onboarding / tour overlays if they show.
    for (const label of ["Skip", "Maybe later", "Not now"]) await page.getByRole("button", { name: label, exact: true }).first().click({ timeout: 300 }).catch(() => {});
    if (click) { await page.getByRole("button", { name: click, exact: true }).first().click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(1000); }
    await page.mouse.move(1399, 899);
    await page.addScriptTag({ content: AXE });
    const r = await page.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const res = await axe.run(document, { runOnly: { type: "rule", values: ["color-contrast"] }, resultTypes: ["violations"] });
      return res.violations.flatMap((v) => v.nodes.map((n) => ({ target: n.target.join(" "), html: n.html.slice(0, 160), summary: (n.any[0]?.message || "").slice(0, 200), data: n.any[0]?.data || null })));
    });
    failures += r.length;
    results.push({ theme, page: name, violations: r });
    console.log(`${r.length ? "FAIL" : "ok  "}  ${theme.padEnd(9)} ${name.padEnd(24)} ${r.length ? `${r.length} below the standard` : ""}`);
    for (const v of r.slice(0, Number(process.env.SHOW || 6))) console.log(`        ${v.data ? `${v.data.contrastRatio}:1 (${v.data.fgColor} on ${v.data.bgColor})` : ""}  ${v.html}`);
    await ctx.close();
  }
}
await browser.close();
if (process.env.REPORT) writeFileSync(process.env.REPORT, JSON.stringify(results, null, 2));
const pagesFailing = results.filter((r) => r.violations.length).length;
console.log(`\n${results.length} page checks (${pages.length} pages × ${THEMES.length} themes): ${pagesFailing ? `${pagesFailing} with text below the contrast standard (${failures} elements)` : "all text meets the contrast standard"}.`);
process.exit(failures ? 1 : 0);
