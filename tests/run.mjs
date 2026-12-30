// Test runner: plain node, no framework.
//   cd D:/webhvac && node tests/run.mjs
// Prints PASS/FAIL per test and exits 1 on the first failing run.
//
// Node suites always run. The saved-project suite starts its own local server
// when Edge is installed. Windows CI runs npm run test:edge directly so a
// missing browser fails that job. test:browser is the separate manual suite.
import { writeSample } from "./make-sample.mjs";
import { writeSamplePlan } from "../tools/make-sample-plan.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import * as calc from "./test-calc.mjs";
import * as samplePlan from "./test-sample-plan.mjs";
import * as parseText from "./test-parseText.mjs";
import * as samplePdf from "./test-sample-pdf.mjs";
import * as labelHygiene from "./test-label-hygiene.mjs";

const suites = [
  ["engine/calc", calc],
  ["text/parseText", parseText],
  ["pdf/sample", samplePdf],
  ["pdf/sample-plan", samplePlan],
  ["pdf/label-hygiene", labelHygiene],
];

const only = process.argv[2];

// the synthetic fixtures are (re)generated on every run: schedule-sample.pdf (hand-built
// schedule table) and sample-plan.pdf (the 3-page sample drawing the sample button loads)
writeSample();
writeSamplePlan();

let pass = 0;
const failures = [];
const skipped = [];
for (const [label, mod] of suites) {
  if (only && !label.includes(only)) continue;
  console.log(`\n${label}`);
  for (const name of Object.keys(mod)) {
    if (!/^test/.test(name) || typeof mod[name] !== "function") continue;
    const title = `${label} :: ${name}`;
    try {
      await mod[name]();
      console.log(`  PASS  ${name}`);
      pass++;
    } catch (err) {
      failures.push(title);
      console.log(`  FAIL  ${name}`);
      console.log(
        "        " + String((err && err.message) || err).split("\n").join("\n        ")
      );
    }
  }
}

// Run one standalone suite: a self-contained script that prints its own PASS/FAIL and exits
// non-zero on failure (rather than a module exporting test* functions).
function runStandalone(label, file) {
  const run = spawnSync(process.execPath, [file], { encoding: "utf8" });
  const lines = String(run.stdout || "").split("\n").filter((l) => l.trim());
  if (run.status === 0) {
    pass += 1;
    console.log(`  PASS  ${file}  — ${lines[lines.length - 1] || ""}`);
    return;
  }
  failures.push(`${label} :: ${file}`);
  console.log(`  FAIL  ${file}`);
  for (const l of lines.slice(-14)) console.log("        " + l);
  if (run.stderr) console.log("        " + String(run.stderr).split("\n").join("\n        "));
}

// Standalone PURE-NODE suites (no browser, no server): they always gate CI. js/planview.js is the
// geometry behind drawing rooms on the plan (69 checks), js/trace.js owns the outline geometry
// (41 checks), and tests/test-input-guards.mjs pins the negative / impossible-input rules of
// js/calc.js (41 checks).
const STANDALONE_NODE = [
  ["plan/geometry", "tests/test-planview.mjs"],
  ["room outlines", "tests/test-trace.mjs"],
  ["trace optimizations", "tests/test-trace-performance.mjs"],
  ["room splitting", "tests/test-splitregion.mjs"],
  ["diagnostic privacy", "tests/diagnostic-privacy.mjs"],
  ["page scan", "tests/test-enclosures.mjs"],
  ["room corrections", "tests/test-room-corrections.mjs"],
  ["envelope review", "tests/test-envelope.mjs"],
  ["room benchmark scoring", "tests/room-benchmark/scorer.mjs"],
  ["room recovery", "tests/test-room-recovery.mjs"],
  ["input guards", "tests/test-input-guards.mjs"],
  // The evidence layer: what the load stands on (js/basis.js), whether each area can be checked
  // (js/reconcile.js), how wide the answer really is (js/uncertainty.js), and the same calculation
  // worked a second way (js/crosscheck.js).
  ["design basis", "tests/test-basis.mjs"],
  ["area reconciliation", "tests/test-reconcile.mjs"],
  ["uncertainty", "tests/test-uncertainty.mjs"],
  ["cross-check", "tests/test-crosscheck.mjs"],
  ["printable report", "tests/test-report.mjs"],
  ["scale calibration", "tests/test-scalecal.mjs"],
  ["area provenance", "tests/test-area-source.mjs"],
  ["rate limit", "tests/test-ratelimit.mjs"],
  // LoadLens as a remote MCP server (POST /mcp): mounts the real app and drives
  // the JSON-RPC handshake, tools/list and tools/call over HTTP.
  ["remote MCP", "tests/test-mcp.mjs"],
  // The published OpenAPI spec must describe exactly the routes lib/app.js serves — a spec that
  // documents a route the app does not have sends an agent to a 404.
  ["openapi spec", "tests/test-openapi.mjs"],
];

for (const [label, file] of STANDALONE_NODE) {
  if (only && !label.includes(only)) continue;
  console.log(`\n${label}`);
  runStandalone(label, file);
}

// ---------------------------------------------------------------- browser/server tier
const edge = process.env.LOADLENS_EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const label = "saved projects";
if (!only || label.includes(only)) {
  if (process.env.LOADLENS_EDGE || fs.existsSync(edge)) {
    runStandalone(label, "tests/test-rehydrate.mjs");
  } else {
    skipped.push(label);
    console.log("  SKIP  saved projects — set LOADLENS_EDGE to the Edge executable or run in Windows CI.");
  }
}

const total = pass + failures.length;
console.log(
  `\n${pass}/${total} tests passed` +
    (skipped.length
      ? `, ${skipped.length} skipped (saved projects requires Edge)`
      : "")
);
if (failures.length) {
  console.log("failed:");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}
console.log(skipped.length ? "ALL RUNNABLE TESTS PASSED" : "ALL TESTS PASSED");
