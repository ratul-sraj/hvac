// Standalone browser test: a project saved by an OLDER parser (rooms with no `at`) is recovered by
// re-reading the drawing the browser already keeps, when "Place all rooms on the plan" is clicked —
// without changing the load and without touching any other room field.
//
// npm run test:edge starts a disposable local server unless given a URL.
import puppeteer from "puppeteer-core";
import { fileURLToPath } from "node:url";
import { startServer, closeServer } from "../server.js";

const target = process.argv[2] || process.env.LOADLENS_APP_URL;
const EDGE = process.env.LOADLENS_EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const SAMPLE = fileURLToPath(new URL("./samples/sample-plan.pdf", import.meta.url));
const EXPECTED_ROOMS = 159;
const KEY = "webhvac.state.v1";
const KEEP = ["id", "name", "area", "length", "width", "type", "include", "page", "level"];

let pass = 0, fail = 0;
const ok = (label, good, detail = "") => {
  if (good) { pass += 1; console.log(`  PASS  ${label}${detail ? "  — " + detail : ""}`); }
  else {
    fail += 1;
    if (process.env.GITHUB_ACTIONS) console.error(`::error::${label}`);
    console.log(`  FAIL  ${label}${detail ? "  — " + detail : ""}`);
  }
};

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: "new",
  args: [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), "--disable-gpu", "--window-size=1400,1000"],
  protocolTimeout: 180000,
});
let local, page;
const waitRooms = (n) => page.waitForFunction(
  (m) => window.webhvac?.state.rooms.length >= m, { timeout: 120000 }, n);
const readState = () => page.evaluate(() => {
  const rooms = window.webhvac.state.rooms;
  return {
    total: rooms.length,
    withAt: rooms.filter((r) => r && r.at).length,
    withRect: rooms.filter((r) => r && r.rect).length,
  };
});
const readLoad = () => page.evaluate(() => {
  const v = document.querySelector("#summaryCards .scard.hero .v");
  const m = v ? v.textContent.replace(/\s+/g, " ").match(/([\d.]+)/) : null;
  return m ? Number(m[1]) : NaN;
});
const readStatus = () => page.evaluate(() => {
  const el = document.querySelector("#statusBox");
  return el && !el.classList.contains("hidden") ? el.textContent.replace(/\s+/g, " ").trim() : "";
});
const clearStorage = () => page.evaluate(() => new Promise((resolve) => {
  try { localStorage.clear(); } catch (e) { /* ignore */ }
  const req = indexedDB.deleteDatabase("loadlens");
  req.onsuccess = req.onerror = req.onblocked = () => resolve();
  setTimeout(resolve, 1500);
}));
const upload = async () => {
  const input = await page.$("#fileInput");
  await input.uploadFile(SAMPLE);
  await waitRooms(EXPECTED_ROOMS);
  // A slower runner can still be placing rooms when the table appears.
  // Let setup finish before emulating an older saved project.
  await page.waitForFunction(() => {
    const {plan, planAutoSetupDone, state} = window.webhvac;
    return plan.loaded && planAutoSetupDone.has(plan.drawingId) && !state.ui.autoSetupBusy;
  }, {timeout: 120000});
};


try {
  if (!target) local = await startServer({host:"127.0.0.1", port:0});
  const appUrl = target || `http://127.0.0.1:${local.port}/app.html`;
  page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 1000 });

  await page.goto(appUrl, { waitUntil: "networkidle2", timeout: 60000 });
  await clearStorage();
  await page.reload({ waitUntil: "networkidle2" });
  await upload();

  const fresh = await readState();
  ok("fresh upload gives 159 rooms, each with a position",
    fresh.total === EXPECTED_ROOMS && fresh.withAt === EXPECTED_ROOMS, `${fresh.withAt}/${fresh.total}`);

  // remember every non-position field so we can prove the recovery left them alone
  const before = await page.evaluate((fields) => window.webhvac.state.rooms.map((r) => {
    const o = {};
    for (const f of fields) o[f] = r[f];
    return o;
  }), KEEP);

  // simulate the OLD saved project: write the app's exact saved shape with no `at` anywhere
  await page.evaluate((k) => {
    const h = window.webhvac;
    h.state.rooms.forEach((r) => { delete r.at; });
    localStorage.setItem(k, JSON.stringify({ v: 1, project: h.state.project, rooms: h.state.rooms }));
  }, KEY);
  await page.waitForFunction((k) => !/"at"/.test(localStorage.getItem(k) || ""), { timeout: 5000 }, KEY);

  await page.reload({ waitUntil: "networkidle2" });
  await waitRooms(EXPECTED_ROOMS);
  await page.waitForFunction(() => window.webhvac.plan.loaded, {timeout: 60000});
  const restored = await readState();
  ok("reload restores the rooms with NO positions",
    restored.total === EXPECTED_ROOMS && restored.withAt === 0, `withAt=${restored.withAt}`);

  // The app refuses to total a load on an unconfirmed design basis (js/basis.js), so a suite that wants
  // a load must confirm it first — the same action the visitor takes from the summary card.
  await page.evaluate(() => window.webhvac.confirmBasisAll());
  await new Promise((r) => setTimeout(r, 600));
  const loadBefore = await readLoad();
  if (await page.$("#rail [data-do=plan]")) await page.click("#rail [data-do=plan]");
  await page.click("#planPlaceAll");
  // The rooms already carry the locator boxes the automatic setup placed, so a wait for `rect` would
  // be satisfied before the click's work begins. Wait for the click's REAL effect instead: the
  // re-read recovering a position for every room (the thing this suite is about).
  await page.waitForFunction((n) => window.webhvac.state.rooms.filter((r) => r.at).length >= n,
    { timeout: 120000 }, EXPECTED_ROOMS).catch(() => {});
  await new Promise((r) => setTimeout(r, 600));   // let the status line settle before reading it
  const after = await readState();
  const status = await readStatus();
  const loadAfter = await readLoad();

  ok("the button recovered a position for every room", after.withAt === EXPECTED_ROOMS,
    `${after.withAt}/${after.total}`);
  ok("every room was placed on the plan", after.withRect === EXPECTED_ROOMS, `${after.withRect}`);
  ok("the status line says the drawing was re-read",
    /Re-read the drawing to find where the rooms are named/.test(status), status);
  ok("the load is unchanged before vs after placing",
    Number.isFinite(loadBefore) && loadBefore === loadAfter, `${loadBefore} -> ${loadAfter} TR`);

  // every non-position field is exactly what it was before the recovery ran
  const after2 = await page.evaluate((fields) => window.webhvac.state.rooms.map((r) => {
    const o = {};
    for (const f of fields) o[f] = r[f];
    return o;
  }), KEEP);
  ok("no other room field was touched (name/area/size/type/include/… )",
    JSON.stringify(before) === JSON.stringify(after2), `${before.length} rooms compared`);

  await clearStorage();
} catch (err) {
  ok("test completed without throwing", false, (err && err.message) || String(err));
} finally {
  await browser.close();
  await closeServer(local?.server);
}

console.log(`\n${pass}/${pass + fail} rehydrate checks passed`);
if (fail) process.exit(1);
console.log("ALL REHYDRATE CHECKS PASSED");
