import {wireWorld} from './world-weather.js';
import {CLIMATE_TABLE} from './climates.js';
import { createPlanTools } from './plan-tools.js';
import { createSummaryModule } from './app-summary.js';
import { createTableModule } from './app-table.js';
import { createUploadModule } from './app-upload.js';
import { createDesignBasis } from './design-basis-view.js';
import { createClimateDetection } from './climate-detection.js';
import { createPlanGestures } from './plan-gestures.js';
import { createProjectActions } from './project-actions.js';
import {createProjectCalculator} from './calc.js';
import {storeDraft} from './studio-core.js';
// LoadLens — app state, room table, events, rendering.
// No frameworks, no build step. Plain ES modules.

import {
  COUNTRIES, CLIMATES, ORIENTS, SPACE_TYPES, DEFAULT_PROJECT,
  normalizeRoom, calcRoom, calcProject, guessSpaceType, NON_AC_WORDS,
} from './calc.js';
import { buildReportHtml, toCsv, fmt, groupByLevel, breakdown, esc, typeLabel, refusalHtml } from './report.js';
// The single source of truth for every conversion, unit and label (js/units.js). The load itself is
// always computed in SI; these helpers only convert an already-computed result for display, so the
// screen can never disagree with itself about what a number means. No literal factor is written here.
import {
  air, airUnit, power, powerUnit, area, areaUnit,
  areaPerTr, areaPerTrUnit, length, lengthUnit,
  fmtValue, fmtPower, fmtAir, fmtArea,
  header, systemLabel, normSystem,
} from './units.js';
// Which system the SHEET itself uses (js/unitdetect.js) - plain-English evidence for the user, never a
// silent switch on its own (the project setting decides; detection only informs or offers a one-click).
import { detectUnits } from './unitdetect.js';
import { parsePdf } from './pdfparse.js';
import * as pdfjs from '../vendor/pdf.min.mjs';
import {
  roomFromRect, areaFromRect, dimsFromRect, round2, isDrawnRoom,
  rectFromLabel, isPlacedRoom,
  normalizeRect, rectIsUsable, rectToViewBox, pdfPointToView, viewPointToPdf,
  DRAWING_SCALES, DEFAULT_SCALE_DENOM,
} from './planview.js';
// Pure ring maths for a hand-drawn polygon (js/polyshape.js): the shoelace area in m² (through the
// SAME scale conversion the placed rectangles use) and the simplicity test that lets the app refuse
// a self-crossing or zero-area shape. No DOM, so it is loaded with the app, not on demand.
import { polyAreaM2, ringIsUsable, ringBBox, roundRing } from './polyshape.js';
// The stairwell rule for the "Fill areas" control: js/autotrace.js owns it, and the control needs it
// synchronously to decide whether a blank named room is worth offering (a stairwell never is). The
// matcher itself is still loaded on demand, with the tracer.
import { isStairwellName } from './autotrace.js';

// The design basis: every figure the load depends on with its source, and the gate that refuses to
// total a load built on figures nobody has stood behind (js/basis.js).
import { BASIS_FIELDS, basisFromProject, basisGaps, basisStats, basisLine, confirmField, savedBasis,
  basisStatements, openStatements } from './basis.js';
// Anonymous usage counting (js/usage.js): a strict allowlist of real actions plus
// the utm_* campaign tags already in the URL. No cookies, no ids, no plan data —
// see the module header. Every call is a no-op if counting is unavailable.
import { track, bucketBytes, bucketPages, bucketRooms } from './usage.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

/* ------------------------------------------------------------------ */
/* the two new readers: room schedules (js/schedule.js) and OCR        */
/* (js/ocr.js). Both are loaded on demand, NOT with a top-level        */
/* static import:                                                      */
/*   1. a browser that never ticks the OCR box must never download     */
/*      the tesseract wasm (the spec asks for that);                   */
/*   2. if one of those two files is not in this build yet, the page   */
/*      still loads and the upload panel says so instead of dying.     */
/* Nothing is requested until a schedule file is dropped or the box    */
/* is ticked.                                                          */
/* ------------------------------------------------------------------ */

const MISSING_SCHEDULE = 'the room-schedule reader is not in this build';
const MISSING_OCR = 'the OCR reader is not in this build';
const MISSING_TRACE = 'the outline tracer is not in this build';
const MISSING_AUTOTRACE = 'the area filler is not in this build';
const MISSING_SCALECAL = 'the scale reader is not in this build';

// vendored tesseract files, served from the site (no CDN at runtime)
const OCR_VENDOR = new URL('../vendor/tesseract/', import.meta.url).href;

let scheduleMod = null, scheduleTried = false;
let ocrMod = null, ocrTried = false;
let traceMod = null, traceTried = false;
let autotraceMod = null, autotraceTried = false;
let scaleCalMod = null, scaleCalTried = false;

/** js/scalecal.js — pure maths: the drawing scale read OFF the sheet (scale note, printed areas,
 *  door-leaf arcs) instead of trusted from the panel. Loaded on demand; when it is missing the app
 *  simply keeps the manual dropdown's value. */
async function loadScaleCalModule() {
  if (!scaleCalMod && !scaleCalTried) {
    scaleCalTried = true;
    try { scaleCalMod = await import('./scalecal.js'); } catch (e) { scaleCalMod = null; }
  }
  if (!scaleCalMod || typeof scaleCalMod.calibrateScale !== 'function') throw new Error(MISSING_SCALECAL);
  return scaleCalMod;
}

async function loadScheduleModule() {
  if (!scheduleMod && !scheduleTried) {
    scheduleTried = true;
    try { scheduleMod = await import('./schedule.js'); } catch (e) { scheduleMod = null; }
  }
  if (!scheduleMod || typeof scheduleMod.parseSchedule !== 'function') throw new Error(MISSING_SCHEDULE);
  return scheduleMod;
}

async function loadOcrModule() {
  if (!ocrMod && !ocrTried) {
    ocrTried = true;
    try { ocrMod = await import('./ocr.js'); } catch (e) { ocrMod = null; }
  }
  if (!ocrMod || typeof ocrMod.ocrPdf !== 'function') throw new Error(MISSING_OCR);
  return ocrMod;
}

/** js/trace.js — pure geometry: the plan's vector paths -> real room outlines. Loaded on demand like
 *  the widgets above, so a build without it still runs the calculator (the plan panel is an
 *  enhancement, and the outline tracer is an enhancement INSIDE it). */
async function loadTraceModule() {
  if (!traceMod && !traceTried) {
    traceTried = true;
    try { traceMod = await import('./trace.js'); } catch (e) { traceMod = null; }
  }
  if (!traceMod || typeof traceMod.traceRooms !== 'function') throw new Error(MISSING_TRACE);
  return traceMod;
}

/** js/autotrace.js — pure geometry: traced regions + named rooms -> confident areas, or a reason why
 *  not. Loaded on demand like the tracer, so a build without it still runs the calculator. */
async function loadAutotraceModule() {
  if (!autotraceMod && !autotraceTried) {
    autotraceTried = true;
    try { autotraceMod = await import('./autotrace.js'); } catch (e) { autotraceMod = null; }
  }
  if (!autotraceMod || typeof autotraceMod.matchRoomsToRegions !== 'function') throw new Error(MISSING_AUTOTRACE);
  return autotraceMod;
}

let labelMod = null, labelTried = false;
/** js/labelclass.js — tells a ROOM NAME from an ANNOTATION LABEL inside a room (MONITOR, SEATING,
 *  IN/OUT, COMMISSIONERS' BENCH, WITNESS ...). Loaded on demand; a missing module returns null and the
 *  app behaves exactly as it did before. */
async function loadLabelModule() {
  if (!labelMod && !labelTried) {
    labelTried = true;
    try { labelMod = await import('./labelclass.js'); } catch (e) { labelMod = null; }
  }
  return labelMod;
}

/** Keep ANNOTATION LABELS out of the load.
 *
 *  26 of the sample's 56 detected names are labels, not rooms (MONITOR x7, SEATING x3, IN/OUT,
 *  ESCAPE ONLY, WITNESS, COUNSEL, COMMISSIONERS' BENCH, WHEELCHAIR BAY, PRESS/PUBLIC SEATING). On the
 *  owner's own run three of them were carrying real areas - "IN" 11.06 m2 and two "COMMISSIONERS'
 *  BENCH" 28.57 / 29.76 m2 - about 3.4 TR of a 20 TR load attributed to fittings instead of rooms.
 *
 *  js/labelclass.js decides with the region geometry the tracer already produced (never the name
 *  alone, so a real "WITNESS ROOM" of its own stays a room). This:
 *    - marks the row `subZone` so the table can say what it is;
 *    - takes back an area that CAME FROM THE DRAWING (a typed area is the user's and is left alone);
 *    - excludes it from the totals, so the load is over rooms only.
 *  Returns how many rows it changed, for the status line. Never throws. */
async function planMarkFittings(regions, pageRooms, where) {
  const ids = new Set();
  try {
    const mod = await loadLabelModule();
    if (!mod || typeof mod.classifyLabels !== 'function') return ids;
    const rooms = (pageRooms || []).filter((r) => r && r.at && Number.isFinite(r.at.x) && Number.isFinite(r.at.y));
    if (!rooms.length || !(regions || []).length) return ids;
    const cls = mod.classifyLabels(rooms.map((r) => ({ id: r.id, name: r.name, at: r.at })), regions);
    // Visible to tests/qa: what the classifier saw on this pass (rooms in, regions in, verdict).
    try {
      if (window.webhvac && window.webhvac.plan) {
        const rec = { where: where || '?', rooms: rooms.length,
          regions: (regions || []).length, sub: cls.subZones, real: cls.realRooms,
          ids: [...cls.subZoneIds], byRegion: cls.byRegion.map((g) => ({
            real: g.real.map((x) => x.name), sub: g.sub.map((x) => x.name), r: (g.rings || []).length })) };
        window.webhvac.plan.lastFit = rec;
        window.webhvac.plan.fitLog = (window.webhvac.plan.fitLog || []).concat([rec]).slice(-8);
      }
    } catch (e) { /* diagnostics only */ }
    for (const id of cls.subZoneIds) {
      const room = rooms.find((r) => r.id === id);
      if (!room) continue;
      const wasTyped = typeof areaIsTyped === 'function' && areaIsTyped(room);
      ids.add(id);
      room.subZone = true;
      room.include = false;
      if (!wasTyped && (room.areaFromDrawing || room.source === 'drawn' || room.poly || room.rect)) {
        delete room.area; delete room.areaFromDrawing; delete room.areaUnknown; delete room.areaSource;
        delete room.poly; delete room.polyPage; delete room.polyDrawing; delete room.polyArea; delete room.polyRatio;
        delete room.rect; delete room.rectDrawing;
      }
    }
  } catch (e) { /* an annotation lost is a wrong area; a crash here must not cost the user the rest */ }
  return ids;
}

/* js/labelclass.js EXISTS and is measured (tests/qa/zone-accuracy.mjs uses it): it tells a ROOM NAME
 * from an ANNOTATION LABEL inside a room - MONITOR, SEATING, IN/OUT, WHEELCHAIR BAY, COMMISSIONERS'
 * BENCH, COUNSEL, WITNESS, ESCAPE ONLY - and on the real sample 26 of the 56 detected names are such
 * labels, not rooms.
 *
 * It is deliberately NOT wired into the app yet. Two attempts were measured and REVERTED:
 *   1. handing its sub-zone ids to the filler (matchRoomsToRegions, options.subZoneIds) changed the
 *      sample's own fill result - 22 areas became 24 - and the two extras were annotation labels,
 *      while five trace-progress checks in tests/browser-check.mjs went red;
 *   2. refusing fitting-named results inside the outline pass missed them anyway: `IN` gets its area
 *      from the FILL path (room.areaFromDrawing === true, areaSource 'drawing'), not from the trace.
 * The way in is the spec's step 0 - mark the annotation labels ONCE, together with the parent room
 * they sit in, and let every path (place, trace, fill, load) skip them. A hook per path is not it.
 * Evidence and the measuring probe: docs/ZONE-DETECTION-RESEARCH.md section 2 step 0 and
 * tests/qa/app-annot-areas.mjs, which reproduces the defect today (`IN 11.06 m2`, BENCH x2). */

/* ------------------------------------------------------------------ */
/* state                                                              */
/* ------------------------------------------------------------------ */

// KEEP the old brand in this key: renaming it would throw away every user's saved project.
const HOME_DEMO = (() => {
  try { return new URLSearchParams(location.search).get('go') === '1'; } catch { return false; }
})();
const STORAGE_KEY = HOME_DEMO ? 'webhvac.home-demo.v1' : 'webhvac.state.v1';
const DRAWING_STORE_KEY = HOME_DEMO ? 'home-demo' : 'current';
const NUM_FIELDS = ['area', 'height', 'people', 'light', 'equip', 'extWall', 'glass', 'partition'];

const state = {
  project: { ...DEFAULT_PROJECT },
  rooms: [],
  warnings: [],
  ui: {
    q: '',
    level: 'all',
    sort: { key: null, dir: 1 },
    openId: null,
    order: [],
    busy: false,
    planMode: 'shape',
    // True while the automatic "place then trace" of a freshly opened plan runs, so a manual press of
    // a plan button during it is a no-op rather than a second run (see maybeAutoSetupPlan).
    autoSetupBusy: false,
  },
  // Filled once on load by probeServer(): is the Express server (server.js) there?
  server: { available: false, version: null, checked: false },
};

const $ = (sel) => document.querySelector(sel);
const el = {
  roomsBody: $('#roomsBody'),
  roomsTable: $('#roomsTable'),
  roomsEmpty: $('#roomsEmpty'),
  roomsCount: $('#roomsCount'),
  summaryCards: $('#summaryCards'),
  // Sticky totals bar (UX pass). Its text is written from renderSummary() so it always matches the
  // summary card exactly. The bar itself is hidden while nothing is included in the load.
  totalsBar: $('#totalsBar'),
  tbTr: $('#tbTr'),
  tbAir: $('#tbAir'),
  tbRooms: $('#tbRooms'),
  quickStart: $('#quickStart'),
  levelBody: $('#levelBody'),
  levelTable: $('#levelTable'),
  detailPanel: $('#detailPanel'),
  detailBody: $('#detailBody'),
  filterName: $('#filterName'),
  filterLevel: $('#filterLevel'),
  dropzone: $('#dropzone'),
  fileInput: $('#fileInput'),
  parseWhere: $('#parseWhere'),
  progressBox: $('#progressBox'),
  progressText: $('#progressText'),
  progressFill: $('#progressFill'),
  statusBox: $('#statusBox'),
  warnBox: $('#warnBox'),
  warnList: $('#warnList'),
  warnCount: $('#warnCount'),
  bulkOrient: $('#bulkOrient'),
  bulkRoof: $('#bulkRoof'),
  jsonInput: $('#jsonInput'),
  ocrCheck: $('#chkOcr'),
  ocrOption: $('#ocrOption'),
  planCard: $('#planCard'),
  planView: $('#planView'),
  planPage: $('#planPage'),
  planPages: $('#planPages'),
  planPrev: $('#planPrev'),
  planNext: $('#planNext'),
  planZoomIn: $('#planZoomIn'),
  planZoomOut: $('#planZoomOut'),
  planZoomPct: $('#planZoomPct'),
  planFit: $('#planFit'),
  planScale: $('#planScale'),
  planModeShape: $('#planModeShape'),
  planModeSelect: $('#planModeSelect'),
  planPlaceAll: $('#planPlaceAll'),
  planPlaceClear: $('#planPlaceClear'),
  planTraceOutlines: $('#planTraceOutlines'),
  planTraceClear: $('#planTraceClear'),
  planFillAreas: $('#planFillAreas'),
  planFillUndo: $('#planFillUndo'),
  planShapeAssign: $('#planShapeAssign'),
  planShapeAssignRoom: $('#planShapeAssignRoom'),
  planShapeAssignGo: $('#planShapeAssignGo'),
  planShapeAssignClose: $('#planShapeAssignClose'),
  planHint: $('#planHint'),
  planShapeLink: $('#planShapeLink'), planShapeLinkName: $('#planShapeLinkName'),
  planLinkTarget: $('#planLinkTarget'), planLinkMove: $('#planLinkMove'), planLinkDetach: $('#planLinkDetach'), planShapeFit: $('#planShapeFit'),
  planStatus: $('#planStatus'),
  planScaleFix: $('#planScaleFix'),
  planProgress: $('#planProgress'),
  planProgressText: $('#planProgressText'),
  planProgressFill: $('#planProgressFill'),
  projectPanel: $('#projectPanel'),
  unitsSi: $('#proj-units-si'),
  unitsIp: $('#proj-units-ip'),
  unitDetect: $('#unitDetect'),
  geoNote: $('#geoNote'),
  reportView: $('#reportView'),
  reportFrame: $('#reportFrame'),
  reportPrint: $('#reportPrint'),
  reportClose: $('#reportClose'),
};

const PROJ_FIELDS = [
  ['name', 'text'],
  ['outDb', 'num'], ['outWb', 'num'], ['inDb', 'num'], ['inRh', 'num'],
  ['uWall', 'num'], ['uGlass', 'num'], ['sc', 'num'], ['uRoof', 'num'], ['roofEtd', 'num'],
  ['uPart', 'num'], ['infilAch', 'num'], ['safety', 'num'], ['supplyDt', 'num'], ['wwr', 'num'],
];

const projInput = (key) => document.getElementById('proj-' + key);

/* ------------------------------------------------------------------ */
/* small helpers                                                      */
/* ------------------------------------------------------------------ */

let idSeq = 0;
function newId() {
  idSeq += 1;
  return 'r' + Date.now().toString(36) + idSeq.toString(36);
}

/** The one place a status message's TEXT lives, exactly as before.
 *  `scope` may be 'plan': the SAME string is also mirrored into the plan panel's own message line
 *  (#planStatus, aria-live) so an answer to a plan-panel button is visible where the user is looking.
 *  #statusBox lives in the upload section, ~155 px above the plan panel's buttons — off-screen, so
 *  "Real outlines for 105 of 159 room(s)…" was never seen (UX review, item 1). The text is built once
 *  and passed to both, never duplicated. */
function setStatus(kind, msg, scope, opts) {
  if (!msg) {
    el.statusBox.classList.add('hidden'); el.statusBox.textContent = '';
    if (scope === 'plan') hidePlanStatus();
    return;
  }
  el.statusBox.className = 'status ' + (kind || '');
  el.statusBox.textContent = msg;
  window.dispatchEvent(new CustomEvent('ll-message',{detail:{kind,msg}}));
  el.statusBox.classList.remove('hidden');
  if (scope === 'plan') showPlanStatus(kind, msg, opts && opts.hideAfterMs);
}

/** Mirror a status message into the plan panel's own line (see setStatus).
 *  Good news fades itself away after 10 s (the room count after outlining has
 *  been read by then); problems stay on screen until the next action. A caller can
 *  shorten that with opts.hideAfterMs - a confirmation that only says an edit was
 *  taken back is a flash, not a paragraph. */
let planStatusTimer = 0;
function showPlanStatus(kind, msg, hideAfterMs) {
  if (!el.planStatus) return;
  el.planStatus.className = 'plan-status ' + (kind || '');
  el.planStatus.textContent = msg;
  el.planStatus.classList.remove('hidden');
  placePlanStatus();
  // Re-measure on the next frame: the toast's wrapped height can settle a frame after its text
  // changes, so a single pass can position it using a stale height and leave it over the drawing.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(placePlanStatus);
  clearTimeout(planStatusTimer);
  if (kind !== 'warn' && kind !== 'err') {
    const hold = Number.isFinite(hideAfterMs) && hideAfterMs > 0 ? hideAfterMs : 10000;
    planStatusTimer = setTimeout(hidePlanStatus, hold);
  }
}

/** Keep the fixed plan toast clear of the drawing. It used to sit at the bottom-centre of the
 *  viewport, which is exactly where the plan view is while the user works on it — right after Place
 *  all / draw the toast covered the rooms being worked on for its 10 s. Prefer the strip under the
 *  sticky header; if that would sit over #planView, move it just below the drawing, or just above it
 *  when the drawing reaches the bottom of the screen. Re-run on scroll/resize so it stays clear. */
function placePlanStatus() {
  const t = el.planStatus;
  if (!t || t.classList.contains('hidden')) return;
  const vh = window.innerHeight || 0;
  const gap = 10;
  const h = t.offsetHeight || 0;
  const nav = document.querySelector('.app-nav');
  const navBottom = nav ? Math.max(0, nav.getBoundingClientRect().bottom) : 0;
  let top = navBottom + gap;
  const view = el.planView;
  if (view) {
    const r = view.getBoundingClientRect();
    const overlaps = (y) => y < r.bottom + gap && y + h > r.top - gap;
    if (overlaps(top)) {
      const below = r.bottom + gap;
      const above = r.top - h - gap;
      // Prefer a position that fully clears the drawing. The old test required a whole `gap` of room at
      // the bottom, and fractional rects made it fail by a fraction of a pixel - the toast then fell
      // through to a fallback that sat over the drawing. Fit within the viewport instead, and only fall
      // back to the least-bad clamped spot when neither side has room.
      if (below + h <= vh) top = below;
      else if (above >= navBottom) top = above;
      else top = Math.max(navBottom + gap, Math.min(above, vh - h));
    }
  }
  t.style.top = Math.round(top) + 'px';
}

function hidePlanStatus() {
  clearTimeout(planStatusTimer);
  if (!el.planStatus) return;
  el.planStatus.classList.add('hidden');
  el.planStatus.textContent = '';
}

function setProgress(text, pct) {
  if (HOME_DEMO && text !== null && typeof window.__homeDemoProgress === 'function') {
    const message = String(text || 'Working…');
    const stage = /download|fetch/i.test(message) ? 'Fetching the sample plan…'
      : /reading|opening/i.test(message) ? 'Reading room labels…' : 'Preparing the sample plan…';
    window.__homeDemoProgress(stage, pct, message);
  }
  if (text === null) {
    el.progressBox.classList.add('hidden');
    el.progressBox.classList.remove('indeterminate');
    el.progressBox.setAttribute('aria-hidden', 'true');
    return;
  }
  el.progressBox.classList.remove('hidden');
  el.progressBox.removeAttribute('aria-hidden');
  el.progressText.textContent = text;
  if (pct == null) {
    // The total is genuinely unknown: an INDETERMINATE bar. No aria-valuenow, no made-up percentage.
    el.progressBox.classList.add('indeterminate');
    el.progressBox.removeAttribute('aria-valuenow');
    el.progressFill.style.width = '';
    return;
  }
  el.progressBox.classList.remove('indeterminate');
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  el.progressBox.setAttribute('aria-valuenow', String(Math.round(p)));
  el.progressFill.style.width = p + '%';
}

const computeProject=createProjectCalculator();
function currentCalc() {
  return computeProject(state.rooms, state.project);
}

/** The system every DISPLAYED figure follows. Never the calculation - js/calc.js is always SI. */
const unitsSys = () => normSystem(state.project.units);

/** SI area served per ton (m²/TR), from the SI area and the SI tonnage. Never a stored imperial
 *  figure: the ft²/TR the user sees in imperial is derived from THIS through units.js, so the two
 *  systems can never drift apart. */
const m2PerTr = (areaM2, tr) => (tr > 0 ? Math.max(0, Number(areaM2) || 0) / tr : 0);

// Anonymous, once-per-page-load signal that a calculation produced zero included
// rooms — the honest "it did not work for me" case (a load that added nothing, or
// every room excluded). Sent at most once, and only after a real attempt, so an
// untouched empty page never counts. See js/usage.js.
let calcEmptySent = false;
function noteCalcEmpty(source) {
  if (calcEmptySent) return;
  if (currentCalc().totals.rooms > 0) return;
  calcEmptySent = true;
  track('calc_empty', { source });
}

// The one drop-off signal: how far a visit got, sent on the way out (pagehide, or a hidden tab as a
// fallback) through the existing beacon path. `exportedThisLoad` is set by the CSV download and by
// opening the report; the rest is read live from state, so a restored project counts too.
let leftSent = false;
let exportedThisLoad = false;
function leftPageStage() {
  try {
    if (exportedThisLoad) return 'exported';
    if (currentCalc().totals.tr > 0) return 'has_load';
    if (state.rooms && state.rooms.length) return 'has_rooms';
    return 'loaded';
  } catch (e) {
    return 'nothing';
  }
}
function sendLeftPage() {
  if (leftSent) return;
  leftSent = true;
  try { track('left_page', { stage: leftPageStage() }); } catch (e) { /* never break the unload */ }
}
function initDropoffTracking() {
  try {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    window.addEventListener('pagehide', sendLeftPage);
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') sendLeftPage();
      });
    }
  } catch (e) { /* counting must never break the app */ }
}

// Which FILE GROUP an uncaught error came from, most specific first. Only the group is ever sent
// (js/usage.js) — never the message, the stack, a URL or a line number. track() caps js_error at 3
// per page load, so a broken loop cannot flood the counter.
const JS_ERROR_AREAS = [
  [/pdfparse|ocr|schedule/i, 'parse'],
  [/trace|autotrace|overlay|planview/i, 'trace'],
  [/calc/i, 'calc'],
  [/app|viewer|report/i, 'ui'],
];
function jsErrorArea(source) {
  const s = String(source == null ? '' : source);
  for (const [re, area] of JS_ERROR_AREAS) if (re.test(s)) return area;
  return 'other';
}
function noteJsError(source) {
  try { track('js_error', { area: jsErrorArea(source) }); } catch (e) { /* swallowed */ }
}
function initErrorTracking() {
  try {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    window.addEventListener('error', (ev) => {
      try {
        const src = (ev && (ev.filename || (ev.error && ev.error.stack))) || '';
        noteJsError(src);
      } catch (e) { /* the handler itself must never throw */ }
    });
    window.addEventListener('unhandledrejection', (ev) => {
      try {
        const r = ev && ev.reason;
        // classify by the stack only (a file name); a bare reason has no source file -> 'other'
        noteJsError((r && typeof r === 'object' && r.stack) || '');
      } catch (e) { /* the handler itself must never throw */ }
    });
  } catch (e) { /* counting must never break the app */ }
}

/* ------------------------------------------------------------------ */
/* persistence                                                        */
/* ------------------------------------------------------------------ */

let saveTimer = null;
function saveSoon() {
  window.dispatchEvent(new Event('ll-dirty'));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 300);
}

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer=null;
  try {
    const stored=storeDraft(localStorage,STORAGE_KEY,JSON.stringify({
      v: 1, project: state.project, rooms: state.rooms,
      // The plan mode is remembered too, so a reload hands the panel back as the user left it.
      // An older saved project may carry the retired 'draw' mode; loadStored migrates it.
      ui: { planMode: state.ui.planMode },
    }));
    window.dispatchEvent(new CustomEvent("ll-save",{detail:stored}));
  } catch (e) {
    window.dispatchEvent(new CustomEvent("ll-save",{detail:false}));
  }
}

/** The two plan modes the UI offers. Anything else — including the retired 'draw' — becomes
 *  'shape', so an old saved mode can never leave the panel without a drawing tool. */
function normalizePlanMode(m) {
  return m === 'select' ? 'select' : 'shape';
}

function loadStored() {
  let raw = null;
  try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
  if (!raw) return false;
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') {
      if (data.project) {
        state.project = mergeProject(data.project);  // older files have no country -> derived from the city
        state.project.country = inferCountry(state.project);
      }
      if (Array.isArray(data.rooms)) state.rooms = data.rooms.filter((r) => r && typeof r === 'object');
      // SILENT migration: a project saved by an older version may hold the retired 'draw' mode
      // (the panel used to offer Draw room / Draw shape / Select). It becomes 'shape' here, with
      // nothing said on screen — the two-gesture shape tool covers what Draw room used to do.
      if (data.ui && data.ui.planMode != null) state.ui.planMode = normalizePlanMode(data.ui.planMode);
      return true;
    }
  } catch (e) { /* ignore bad data */ }
  return false;
}

/* ------------------------------------------------------------------ */
/* project settings panel                                             */
/* ------------------------------------------------------------------ */

let resetWeather;
function showWeather(){
  const info=document.getElementById('world-current');
  const p=state.project;
  info.hidden=!p.worldWeather;
  info.textContent=p.worldWeather ? [p.city,p.country,p.worldWeather.station || p.worldWeather.why,
    p.outDb+' °C DB / '+p.outWb+' °C WB','Check local conditions before sizing.'].join(' · ') : '';
}
function clearWeather(){
  resetWeather?.();
  delete state.project.worldWeather;
  if(state.project.basis){
    delete state.project.basis.outDb;
    delete state.project.basis.outWb;
  }
  showWeather();
}
function fillCountrySelect() {
  projInput('country').innerHTML = [...new Set([...Object.keys(COUNTRIES),...Object.keys(CLIMATE_TABLE)])].sort()
    .map((c) => `<option value="${esc(c)}">${esc(c)}${c === 'Custom' ? ' (type your own DB / WB)' : ''}</option>`)
    .join('');
}

function citiesOf(country) {
  return [...new Set([...Object.keys(COUNTRIES[country] || {}),...Object.keys(CLIMATE_TABLE[country]?.cities || {})])].sort((a, b) => a.localeCompare(b));
}

// Fill the city list for the selected country and keep the stored city if possible.
function fillCitySelect() {
  const country = state.project.country;
  let cities = citiesOf(country);
  if (!cities.length) cities = citiesOf('Custom');
  if (state.project.city && !cities.includes(state.project.city)) cities = cities.concat(state.project.city);
  if (!state.project.city || !cities.includes(state.project.city)) {
    state.project.city = (country === 'India' && cities.includes('Kochi')) ? 'Kochi' : cities[0];
  }
  projInput('city').innerHTML = cities.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  projInput('city').value = state.project.city;
}

// Copy the climate table values of the selected city into the outdoor DB / WB inputs.
function applyClimate() {
  clearWeather();
  const cl = COUNTRIES[state.project.country]?.[state.project.city] || CLIMATE_TABLE[state.project.country]?.cities?.[state.project.city];
  if (cl && state.project.country !== 'Custom') {
    state.project.outDb = cl.db;
    state.project.outWb = cl.wb;
    projInput('outDb').value = cl.db;
    projInput('outWb').value = cl.wb;
  }
}

// Old saved projects have no country: take it from the flat CLIMATES table (city -> country).
// If a saved country does not contain the saved city, the city wins (the country was changed by hand).
function inferCountry(proj) {
  if(proj.worldWeather || CLIMATE_TABLE[proj.country]?.cities?.[proj.city])return proj.country;
  const list = proj.country ? COUNTRIES[proj.country] : null;
  if (list && list[proj.city]) return proj.country;
  const cl = CLIMATES[proj.city];
  if (cl && COUNTRIES[cl.country]) return cl.country;
  if (list) return proj.country;
  return DEFAULT_PROJECT.country || 'India';
}

// Merge a project loaded from localStorage / a .json file with the defaults.
// A missing country is left undefined so inferCountry() can derive it from the city.
function mergeProject(saved) {
  const p = { ...DEFAULT_PROJECT, ...(saved || {}) };
  if (!saved || !saved.country) delete p.country;
  return p;
}

function syncProjectInputs() {
  resetWeather?.();
  fillCountrySelect();
  if(state.project.worldWeather && !Array.from(projInput('country').options).some(o=>o.value===state.project.country)){
    projInput('country').add(new Option(state.project.country,state.project.country));
  }
  showWeather();
  for (const [key, kind] of PROJ_FIELDS) {
    const input = projInput(key);
    if (!input) continue;
    input.value = state.project[key] === undefined || state.project[key] === null ? '' : state.project[key];
  }
  state.project.country = inferCountry(state.project);
  projInput('country').value = state.project.country;
  fillCitySelect();
  syncUnitsControl();
  // A project can carry a scale the preset list does not contain (a custom 1:N). Rebuild the drawing-
  // scale list so the select SHOWS that value again instead of snapping to the nearest preset — which
  // would silently change EVERY area on the next edit.
  planRenderScaleOptions();
}

function readProjectInput(key, kind) {
  const raw = projInput(key).value;
  if (kind === 'text') {
    state.project[key] = raw;
    return;
  }
  const n = parseFloat(raw);
  state.project[key] = Number.isFinite(n) ? n : DEFAULT_PROJECT[key];
}

// If the user types his own outdoor values, the climate becomes "Custom".
function checkCustomClimate() {
  resetWeather?.();
  if(state.project.worldWeather){
    const p=state.project;
    p.worldWeather={indicative:true,why:'Manually edited outdoor conditions'};
    showWeather();
    return;
  }
  const cl = CLIMATES[state.project.city] || CLIMATE_TABLE[state.project.country]?.cities?.[state.project.city];
  if (!cl) return;
  if (Math.abs(cl.db - state.project.outDb) < 0.001 && Math.abs(cl.wb - state.project.outWb) < 0.001) return;
  state.project.country = 'Custom';
  state.project.city = 'Custom';
  projInput('country').value = 'Custom';
  fillCitySelect();
}

/* ------------------------------------------------------------------ */
/* results system: metric (SI) or imperial (IP)                        */
/* ------------------------------------------------------------------ */
// STATE: proj.units = 'si' | 'ip' (default 'si' in DEFAULT_PROJECT, js/calc.js). 'unitsExplicit' is
// only set when the USER picks a system here. That distinction is the whole point: an explicit choice
// always wins, while a system the detector merely suggested may be replaced when a later sheet says
// something different. A saved project without either field reads as metric/SI and not-explicit.

/** Point the radio control at state.project.units and label both choices from js/units.js. */
function syncUnitsControl() {
  const sys = unitsSys();
  if (el.unitsSi) {
    el.unitsSi.checked = sys === 'si';
    el.unitsSi.parentNode.querySelector('span').textContent = systemLabel('si');
  }
  if (el.unitsIp) {
    el.unitsIp.checked = sys === 'ip';
    el.unitsIp.parentNode.querySelector('span').textContent = systemLabel('ip');
  }
}

/** Choose the results system.
 *  explicit: the user clicked it, so the choice is remembered and detection can no longer switch it. */
function setUnits(sys, opts) {
  const next = normSystem(sys);
  state.project.units = next;
  if (opts && opts.explicit) state.project.unitsExplicit = true;
  detectSwitched = false;         // a by-hand choice is not an automatic follow any more
  syncUnitsControl();
  renderAll();
  saveSoon();
  updateUnitDetectLine();
}

/* ------------------------------------------------------------------ */
/* what the SHEET says it is (js/unitdetect.js)                        */
/* ------------------------------------------------------------------ */

// The last detection, kept so the line can be redrawn when the setting changes without re-parsing.
let lastDetection = null;
// True while the current line reflects an automatic follow of the detection (cleared if the user
// then chooses a system by hand, so the line stops claiming the app switched for them).
let detectSwitched = false;

/** Ask js/unitdetect.js what system the drawing uses and show one plain line beside the plan panel.
 *  Behaviour follows the contract: the project setting decides. Detection only auto-follows when it
 *  says imperial AND the user has not chosen a system explicitly; otherwise it just informs, with a
 *  one-click switch when the two disagree. A sheet with no evidence says so plainly - never "error",
 *  never a guess. */
function noteDetectedUnits(parseResult) {
  let det = null;
  try { det = detectUnits(parseResult); } catch (e) { det = null; }
  if (!det || typeof det !== 'object') {
    det = {
      system: 'unknown', confidence: 'none',
      reason: 'This sheet does not state whether its measurements are metric or imperial, so the results stay in the system you have chosen.',
    };
  }
  lastDetection = det;

  // Follow the detection ONLY when it says imperial and the user has not chosen explicitly.
  let switched = false;
  if (det.system === 'ip' && !state.project.unitsExplicit && unitsSys() !== 'ip') {
    state.project.units = 'ip';
    switched = true;
    syncUnitsControl();
    saveSoon();
  }
  updateUnitDetectLine(switched);
  renderAll();
}

/** Draw the detection line (#unitDetect). `switched` says whether we just followed the detection;
 *  when omitted the last known state is reused, so a plain re-render never drops that clause. */
function updateUnitDetectLine(switched) {
  if (switched === undefined) switched = detectSwitched; else detectSwitched = switched;
  const node = el.unitDetect || document.getElementById('unitDetect');
  if (!node) return;
  if (!lastDetection) { node.classList.add('hidden'); node.textContent = ''; return; }
  const d = lastDetection;
  const sys = unitsSys();
  const reason = String(d.reason || '').trim()
    || 'This sheet does not state whether its measurements are metric or imperial.';
  let text = reason;
  if (switched) text += ` This sheet looks imperial, so the results are now shown in ${systemLabel('ip')}.`;
  else if ((d.system === 'si' || d.system === 'ip') && d.system !== sys) {
    text += ` The results are being shown in ${systemLabel(sys)}.`;
  }
  node.innerHTML = '';
  node.classList.remove('hidden');
  const span = document.createElement('span');
  span.textContent = text;
  node.appendChild(span);
  // One-click switch when the sheet and the chosen system disagree.
  if (!switched && (d.system === 'si' || d.system === 'ip') && d.system !== sys) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'unitDetectSwitch';
    btn.className = 'btn btn-small btn-ghost';
    btn.textContent = `Show results in ${systemLabel(d.system)}`;
    btn.addEventListener('click', () => setUnits(d.system, { explicit: true }));
    node.appendChild(document.createTextNode(' '));
    node.appendChild(btn);
  }
}

const { autoDetectClimate } = createClimateDetection({
  state, el, projInput, setStatus, currentCalc, saveNow,
  syncProjectInputs, renderDetail: (...a) => renderDetail(...a), renderAll
});

/* ------------------------------------------------------------------ */
/* rooms: add / delete / bulk                                         */
/* ------------------------------------------------------------------ */

function sameRoom(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (norm(a.name) !== norm(b.name)) return false;
  if (String(a.level || '') !== String(b.level || '')) return false;
  const aa = parseFloat(a.area) || 0, ba = parseFloat(b.area) || 0;
  if (Math.abs(aa - ba) >= 0.05) return false;
  // Two rooms with NO area cannot be told apart by name + level alone. A plan that prints room NAMES
  // but no AREAS (the LEVEL 11 sample: six rooms called MEETING ROOM, seven called MONITOR) would have
  // all but one of each name dropped here as a "duplicate" — silently losing real rooms and making the
  // parser's own "56 room names detected" note contradict the table. When neither room carries an area,
  // fall back to the point that names it on the sheet (room.at), so distinct rooms stay distinct while
  // re-loading the SAME drawing still de-duplicates (the label sits at the same point). Rooms with an
  // area, or with no position, keep the original name + level + area behaviour.
  if (aa === 0 && ba === 0 && a.at && b.at
    && Number.isFinite(a.at.x) && Number.isFinite(a.at.y)
    && Number.isFinite(b.at.x) && Number.isFinite(b.at.y)) {
    return Math.abs(a.at.x - b.at.x) < 0.5 && Math.abs(a.at.y - b.at.y) < 0.5;
  }
  return true;
}

function addRooms(rooms, opts = {}) {
  let added = 0, skipped = 0;
  for (const src of rooms || []) {
    if (!src || typeof src !== 'object') continue;
    const room = { ...src };
    if (!room.name) room.name = 'Room ' + (state.rooms.length + 1);
    if (!room.id) room.id = newId();
    if (state.rooms.some((r) => r.id === room.id)) room.id = newId();
    if (state.rooms.some((r) => sameRoom(r, room))) { skipped += 1; continue; }
    state.rooms.push(room);
    added += 1;
  }
  return { added, skipped };
}

/* ---- one-step undo for a deleted room -----------------------------------------------------------
 * Deleting a room is otherwise permanent (state.rooms is auto-saved to this browser), so a mis-click
 * costs the row. Keep the room OBJECT and its index from the most recent delete only; the small
 * button beside Add/Clear restores it, fields (area, poly, areaFromDrawing, page, ...) intact. */
let deleteUndo = null;        // { room, index } of the MOST RECENT delete, or null
let btnUndoDelete = null;     // the button, created lazily (app.html is not edited for this)

/** Create the Undo-delete button beside #btnClear once, and wire it. Returns the button (or null if
 *  the toolbar is not in the DOM, e.g. an unusual embed). */
function ensureUndoDeleteButton() {
  if (btnUndoDelete) return btnUndoDelete;
  const clearBtn = $('#btnClear');
  if (!clearBtn || !clearBtn.parentNode) return null;
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'btnUndoDelete';
  b.className = 'btn btn-danger-ghost btn-undo-delete';
  b.hidden = true;
  b.disabled = true;
  b.textContent = 'Undo delete';
  b.addEventListener('click', undoDeleteRoom);
  clearBtn.parentNode.insertBefore(b, clearBtn.nextSibling);
  btnUndoDelete = b;
  return b;
}

/** Reflect the single undoable delete on the button: labelled with the room, enabled only while a
 *  delete can still be undone, hidden otherwise. */
function updateUndoDeleteButton() {
  const b = ensureUndoDeleteButton();
  if (!b) return;
  if (deleteUndo && deleteUndo.room) {
    b.hidden = false;
    b.disabled = false;
    b.textContent = `Undo delete (${deleteUndo.room.name || 'room'})`;
    b.setAttribute('aria-label', b.textContent);
  } else {
    b.hidden = true;
    b.disabled = true;
    b.textContent = 'Undo delete';
    b.setAttribute('aria-label', 'Undo delete');
  }
}

/** Forget the undoable delete (used when the whole room list is replaced or cleared). */
function clearDeleteUndo() {
  deleteUndo = null;
  updateUndoDeleteButton();
}

/** Put the most recently deleted room back at its old index, with every field as it was. */
function undoDeleteRoom() {
  if (!deleteUndo || !deleteUndo.room) return;
  const { room, index } = deleteUndo;
  deleteUndo = null;                       // the undo is single-use
  const at = Math.max(0, Math.min(Number(index) || 0, state.rooms.length));
  state.rooms.splice(at, 0, room);
  updateUndoDeleteButton();
  renderAll();
  saveSoon();
  setStatus('ok', `Put ${room.name || 'the room'} back at its old place in the table.`);
  try {
    const tr = el.roomsBody && el.roomsBody.querySelector(`tr[data-id="${room.id}"]`);
    if (tr) { scrollRowIntoView(tr); flashTableRow(tr); }
  } catch (err) { /* ignore */ }
}

function deleteRoom(idx) {
  const room = state.rooms[idx];
  if (!room) return;
  if (state.ui.openId === room.id) closeDetail();
  state.rooms.splice(idx, 1);
  deleteUndo = { room, index: idx };       // only the MOST RECENT delete is undoable
  renderAll();
  saveSoon();
  updateUndoDeleteButton();
  setStatus('ok', `Removed ${room.name || 'the room'} — press Undo delete (${room.name || 'room'}) to put it back.`);
}

function visibleIndices() {
  const q = state.ui.q.trim().toLowerCase();
  const lvl = state.ui.level;
  const idc = [];
  state.rooms.forEach((r, i) => {
    const rn = normalizeRoom(r, state.project);
    if (lvl !== 'all' && ((rn.level || '').trim() || 'Unspecified') !== lvl) return;
    // Search the labels the user can SEE, not only the name: the space type is shown in its own
    // column, so typing "conference" must find the rooms whose name is "CONF. RM." and whose type
    // reads "Conference/Meeting".
    if (q && !String(rn.name || '').toLowerCase().includes(q)
      && !typeLabel(rn.type).toLowerCase().includes(q)) return;
    idc.push(i);
  });
  return idc;
}

function sortedIndices(calc) {
  const list = visibleIndices();
  const { key, dir } = state.ui.sort;
  if (!key) return list;
  const val = (i) => {
    const r = calc.results[i], room = r.room;
    switch (key) {
      case 'include': return room.include ? 1 : 0;
      case 'roof': return room.roof ? 1 : 0;
      case 'name': return String(room.name || '').toLowerCase();
      case 'level': return String(room.level || '').toLowerCase();
      case 'number': return String(room.number || '');
      case 'type': return typeLabel(room.type).toLowerCase();
      case 'orient': return String(room.orient || '');
      case 'source': return String(room.source || '').toLowerCase();
      case 'sensible': return r.rsh;
      case 'latent': return r.rlh;
      case 'total': return r.totalW;
      case 'tr': return r.tr;
      case 'ls': return r.supplyLs;
      case 'sqftPerTr': return r.sqftPerTr;
      default: return parseFloat(room[key]) || 0;
    }
  };
  return list.sort((a, b) => {
    const va = val(a), vb = val(b);
    let c;
    if (typeof va === 'number' && typeof vb === 'number') c = va - vb;
    else c = String(va).localeCompare(String(vb), undefined, { numeric: true });
    return c * dir;
  });
}

/* update only the computed cells + placeholders (keeps focus while typing) */
/** Refresh everything an in-table edit can change EXCEPT the table itself — rebuilding that would
 *  take the caret out of the cell the user is typing in, which is why this exists next to renderAll().
 *  That includes the parts of the screen that show the same room: the summary cards, the open room's
 *  description under the table, and the room's box label on the drawing. The drawing one was missing,
 *  so renaming a room left its box on the plan still labelled with the old name. */
function updateLive() {
  const calc = currentCalc();
  const sys = unitsSys();
  el.roomsBody.querySelectorAll('tr').forEach((tr) => {
    const idx = parseInt(tr.dataset.idx, 10);
    const r = calc.results[idx];
    if (!r) return;
    const raw = state.rooms[idx];
    tr.querySelector('.v-sensible').textContent = fmtPower(r.rsh, sys);
    tr.querySelector('.v-latent').textContent = fmtPower(r.rlh, sys);
    tr.querySelector('.v-total').textContent = fmtPower(r.totalW, sys);
    tr.querySelector('.v-tr').textContent = fmt(r.tr, 2);
    tr.querySelector('.v-ls').textContent = r.supplyOk === false ? '-' : fmtAir(r.supplyLs, sys);
    tr.querySelector('.v-sqftPerTr').textContent = fmtValue(areaPerTr(m2PerTr(r.room.area, r.tr), sys), 0);
    for (const f of NUM_FIELDS) {
      const inp = tr.querySelector(`input[data-field="${f}"]`);
      if (inp) inp.placeholder = defaultText(f, r.room);
    }
    // keep the two dropdowns in step with the guessed defaults while nothing was chosen by hand
    const typeSel = tr.querySelector('select[data-field="type"]');
    if (typeSel && raw.type === undefined) typeSel.value = r.room.type;
    const orSel = tr.querySelector('select[data-field="orient"]');
    if (orSel && raw.orient === undefined) orSel.value = r.room.orient;
    tr.classList.toggle('excluded', r.room.include === false);
    // `subZone` lives on the RAW room: the normalised room the engine builds has no such field, so this
    // toggle never fired and a fitting came out looking like an ordinary room that simply failed
    // ("excluded"), which is exactly how MONITOR/BENCH/SEATING read as "no longer detected".
    tr.classList.toggle('fitting', !!(raw.subZone || r.room.subZone));   // styled and findable as a fitting, not a room
    if (raw && r.room.include !== false) {
      const cb = tr.querySelector('input[data-field="include"]');
      if (cb) cb.checked = true;
    }
  });
  renderSummary(calc);
  // The engine's own warnings (a negative area counted as 0, a zero supply ΔT, ...) are recomputed on
  // every render; an in-table edit must surface them immediately, not only after an unrelated
  // re-render (the old path never called this, so typing -5 into Area moved the load silently).
  renderWarnings(calc);
  if (state.ui.openId) renderDetail(calc);
  // the box label on the plan is drawn from room.name, so it has to be redrawn too — otherwise the
  // drawing keeps showing the name the room had before the edit
  if (plan.overlay) plan.overlay.render();
}

/* ------------------------------------------------------------------ */
/* summary                                                            */
/* ------------------------------------------------------------------ */

function card(k, v, unit, hero) {
  return `<div class="scard${hero ? ' hero' : ''}"><div class="k">${esc(k)}</div>
    <div class="v">${v}${unit ? ` <small>${esc(unit)}</small>` : ''}</div></div>`;
}

/** Classify the stated area by source for the table's provenance chip. */
function areaSourceOf(raw) {
  if (!raw) return null;
  const area = Number(raw.area);
  if (!Number.isFinite(area) || area <= 0) return null;
  if (raw.areaFromDrawing) return null;
  const src = String(raw.source || '').toLowerCase();
  const page = Number(raw.page) > 0 ? Number(raw.page) : null;
  if (src === 'manual' || src === 'user') {
    return { key: 'typed', label: 'typed', title: 'area typed in by hand — not measured and not from the sheet' };
  }
  if (src === 'schedule') {
    return { key: 'sheet', label: 'CSV/Excel', title: 'area imported from the CSV/Excel schedule' };
  }
  if (src === 'ocr') {
    return { key: 'ocr', label: 'OCR', title: 'area read by OCR from the scanned sheet — check it against the scan' };
  }
  if (src === 'drawn') {
    return { key: 'drawn', label: 'drawn', title: "area of the shape drawn on the plan by hand" };
  }
  if (src === 'pdf' || src === 'label' || src === 'table') {
    return { key: 'printed', label: 'printed',
      title: `area printed on the sheet${page ? ` (page ${page})` : ''} — read from the drawing's own text, not measured` };
  }
  return null;
}


function setExportEnabled(enabled, reason) {
  ['#btnPrint', '#btnCsv', '#btnPrint2', '#btnCsv2'].forEach((sel) => {
    const b = document.querySelector(sel);
    if (!b) return;
    b.disabled = !enabled;
    b.title = enabled ? '' : (reason || 'Add rooms first');
  });
}

const BASIS_PER_TYPE = new Set(['oap', 'oaa', 'light', 'equip', 'm2pp', 'ps', 'pl']);
const { basisClimate, currentBasis, basisGate, renderBasisPanel, confirmBasisAll, renderBasisRefusal } = createDesignBasis({
  state, el, CLIMATES, SPACE_TYPES, fmtValue, esc, BASIS_PER_TYPE, BASIS_FIELDS, basisStats, basisGaps,
  basisLine, savedBasis, basisStatements, openStatements, setExportEnabled, setStatus, saveSoon, afterProjectChange,
});

/** Bring a room on the plan into view after its table row is clicked (the row asks to SEE it). The
 *  overlay can only outline a room that has geometry; a room read from a PDF label carries just `at`
 *  (where the sheet names it, PDF space) and gets a focus pointer there. This switches to the room's
 *  page when it lives on another one, then centres the plan's own scroll box on that point and, only
 *  when the plan panel is not already on screen, scrolls the window to it. Safe no-op for a
 *  schedule-only project, and it never throws. */
async function planRevealRoom(id) {
  try {
    if (!plan.viewer || plan.unavailable) return;
    const room = state.rooms.find((r) => String(r.id) === String(id));
    if (!room) return;
    const src = room.at || room.rect || null;
    const roomPage = Number(room.page != null ? room.page : (src && src.page != null ? src.page : 1));
    const target = Number.isFinite(roomPage) ? roomPage : 1;
    if (target !== plan.page) await planGoTo(target);
    const at = room.at;
    if (!at || !Number.isFinite(Number(at.x)) || !Number.isFinite(Number(at.y))) return;
    const vp = plan.viewer.getViewport ? plan.viewer.getViewport() : null;
    if (!vp || typeof vp.convertToViewportPoint !== 'function') return;
    // pdfPointToView maps the PDF point into the CANVAS' CSS box — the very space the overlay draws in
    // (js/overlay.js resize() reads canvas.clientWidth). If a stale viewport ever disagreed with the
    // canvas' own size, scale the point back to it rather than scrolling to a wrong place.
    const pt = pdfPointToView(vp, at);
    const canvas = el.planView.querySelector('canvas');
    let vx = pt.x, vy = pt.y;
    if (canvas && vp.width) {
      const sx = canvas.clientWidth / vp.width;
      if (Number.isFinite(sx) && sx > 0) vx *= sx;
    }
    if (canvas && vp.height) {
      const sy = canvas.clientHeight / vp.height;
      if (Number.isFinite(sy) && sy > 0) vy *= sy;
    }
    const box = planScrollBox();
    if (box) {
      box.scrollLeft = Math.max(0, vx - box.clientWidth / 2);
      box.scrollTop = Math.max(0, vy - box.clientHeight / 2);
    }
    // Bring the plan PANEL into the window only when it is not visible right now; clicking a row must
    // not yank a page the user is already looking at.
    const r = el.planView.getBoundingClientRect();
    const onScreen = el.planView.offsetHeight > 0 && r.bottom > 0 && r.top < window.innerHeight
      && r.right > 0 && r.left < window.innerWidth;
    if (!onScreen) el.planView.scrollIntoView({ block: 'center' });
  } catch (err) {
    // enhancement only: a plan that cannot be scrolled must never stop a room's breakdown opening
  }
}

/** The element a reveal (or a pan) must scroll: the nearest scrollable box at or above #planView —
 *  the choice js/overlay.js scrollBox() makes, so the two agree (rootEl when there is none). */
function planScrollBox() {
  let node = el.planView;
  for (let i = 0; node && i < 6; i += 1) {
    const cs = getComputedStyle(node);
    const scrolls = /(auto|scroll|overlay)/.test(`${cs.overflow}${cs.overflowX}${cs.overflowY}`);
    const overflow = node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1;
    if (scrolls && overflow) return node;
    node = node.parentElement;
  }
  return el.planView;
}

/* ------------------------------------------------------------------ */
/* edit events                                                        */
/* ------------------------------------------------------------------ */

function onTableInput(ev) {
  const t = ev.target;
  const field = t.dataset.field;
  if (!field) return;
  const tr = t.closest('tr');
  const idx = parseInt(tr.dataset.idx, 10);
  const room = state.rooms[idx];
  if (!room) return;

  if (field === 'include' || field === 'roof') {
    room[field] = t.checked;
  } else if (field === 'type') {
    const guess = guessSpaceType(room.name);
    if (t.value === guess) delete room.type; else room.type = t.value;
  } else if (field === 'orient') {
    room.orient = t.value;
  } else {
    const v = t.value.trim();
    if (v === '') delete room[field]; else room[field] = v;
    if (field === 'area') {
      // The user has typed the area themselves, so it is no longer "from the drawing" — drop the mark
      // (and the badge) rather than keep claiming a provenance that is no longer true.
      delete room.areaFromDrawing;
      delete room.areaSource;
      // ...and MARK it as the owner's own figure (areaTyped). Every geometry path checks this marker
      // before it recomputes an area: a shape edit may only replace an area a SHAPE provided, never one
      // the user typed. This is the opposite direction from a row that GIVES its shape away — that one
      // blanks the area the shape was providing (planDetachShape). An EMPTY cell leaves the area
      // unknown, so the marker goes and a shape may drive the area once more.
      if (v === '') delete room.areaTyped; else room.areaTyped = true;
    }
  }
  saveSoon();
  if (field === 'include' || field === 'roof' || field === 'type') renderAll();
  else { updateLive(); if (field === 'name') renderFilters(); }
}

function onTableClick(ev) {
  const tr = ev.target.closest('tr[data-idx]');
  if (!tr) return;
  const idx = parseInt(tr.dataset.idx, 10);

  if (ev.target.dataset.act === 'del') {
    ev.stopPropagation();
    deleteRoom(idx);
    return;
  }
  if (ev.target.matches('input, select, button, option, label')) return;
  const id = tr.dataset.id;
  if (state.ui.openId === id) closeDetail(); else openDetail(id);
}

/* ------------------------------------------------------------------ */
/* filters, sorting, bulk                                             */
/* ------------------------------------------------------------------ */

function renderFilters() {
  const levels = [...new Set(state.rooms.map((r) => {
    const n = normalizeRoom(r, state.project);
    return (n.level || '').trim() || 'Unspecified';
  }))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const cur = state.ui.level;
  el.filterLevel.innerHTML = '<option value="all">All levels</option>' +
    levels.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
  if (levels.includes(cur)) el.filterLevel.value = cur; else { state.ui.level = 'all'; el.filterLevel.value = 'all'; }
}

function bulkTargets() {
  return state.ui.order.length ? state.ui.order : visibleIndices();
}

function onHeaderClick(ev) {
  const th = ev.target.closest('th[data-sort]');
  if (!th) return;
  const key = th.dataset.sort;
  const s = state.ui.sort;
  if (s.key !== key) { s.key = key; s.dir = 1; }
  else if (s.dir === 1) { s.dir = -1; }
  else { s.key = null; s.dir = 1; }
  renderAll();
}

/* ------------------------------------------------------------------ */
/* render all                                                         */
/* ------------------------------------------------------------------ */

function renderAll() {
  // the plan overlay draws straight from state.rooms, so refresh it with every re-render
  renderFilters();
  applyUnitLabels(unitsSys());
  const calc=currentCalc();
  renderTable(calc);
  renderSortHeaders();
  renderSummary(calc);
  renderWarnings(calc);
  if (state.ui.openId) renderDetail(calc);
  if (plan.overlay) plan.overlay.render();
  planSyncFillButton();
  updateUnitDetectLine();
}

// Everything that must be refreshed after a project setting changed.
function afterProjectChange() {
  applyUnitLabels(unitsSys());
  if (state.rooms.length) {
    renderTable();
    renderSortHeaders();
  }
  renderSummary(currentCalc());
  renderWarnings();
  if (state.ui.openId) renderDetail(currentCalc());
  saveSoon();
}

/* ------------------------------------------------------------------ */
/* PDF upload                                                         */
/* ------------------------------------------------------------------ */

// pdfparse.js calls onProgress(page, total) (see the pdfparse contract).
function onParseProgress(info, fileName, fileIdx, fileCount, total2) {
  let page = 0, pages = 0, phase = 'reading';
  if (typeof info === 'number') {
    page = info;
    pages = Number(total2) || 0;
  } else if (info && typeof info === 'object') {
    page = info.page || info.pageNumber || info.num || 0;
    pages = info.pages || info.pageCount || info.total || 0;
    phase = info.phase || info.status || info.stage || 'reading';
  }
  // Total pages known -> a real percentage; unknown -> leave `pct` null so setProgress shows an
  // INDETERMINATE bar. A made-up percentage is worse than no number.
  const pct = pages ? (100 * page) / pages : null;
  setProgress(
    `File ${fileIdx + 1} of ${fileCount}: ${fileName} — ${phase} ${page ? `page ${page}` : ''}${pages ? ` of ${pages}` : ''}`.replace(/\s+/g, ' '),
    pct,
  );
}

async function parseOne(arrayBuffer, fileName, fileIdx, fileCount) {
  return parsePdf(arrayBuffer, {
    pdfjs,
    onProgress: (page, total) => onParseProgress(page, fileName, fileIdx, fileCount, total),
  });
}

function pushWarnings(list) {
  if (!list || !list.length) return;
  state.warnings = state.warnings.concat(list);
  renderWarnings();
}

// The warnings box shows two kinds of note together:
// - file/parse notes, which are permanent until cleared (state.warnings);
// - live engine warnings from js/calc.js (impossible conditions, clamped
//   geometry), which are recomputed on every render, so they never pile up.
function renderWarnings(calc) {
  const live = (calc || currentCalc()).warnings || [];
  const list = state.warnings.concat(live);
  if (!list.length) {
    el.warnBox.classList.add('hidden');
    el.warnCount.textContent = '0';
    el.warnList.innerHTML = '';
    return;
  }
  el.warnBox.classList.remove('hidden');
  el.warnCount.textContent = String(list.length);
  el.warnList.innerHTML = list.map((w) => `<li>${esc(w)}</li>`).join('');
}

/* ------------------------------------------------------------------ */
/* the new readers: which file is which, and who read it              */
/* ------------------------------------------------------------------ */

// Plain words for the status line: who read the file.
const READER_LABEL = {
  server: 'the server',
  browser: 'your browser',
  ocr: 'OCR in your browser',
  schedule: 'the room-schedule reader',
};

const NO_FILES_MSG = 'No supported file found. Please choose a floor plan .pdf drawing, ' +
  'or a room schedule in .csv, .tsv or .xlsx.';

// Exactly one clear line, shown when a PDF has no text layer and OCR is off.
const SCANNED_MSG = "This PDF looks scanned (no text layer). " +
  "Tick 'Read scanned drawings with OCR' and try again.";

/* Which drawing 'Try sample drawing' loads.
 *
 * The DEFAULT is a real, credited CAD sheet — LEVEL 11 FLOOR PLAN, from Wikimedia Commons under
 * CC BY-SA 4.0 (the credit sits under the button; the full entry is in docs/SAMPLE-CREDITS.md and on
 * about.html). It is genuine vector linework, which is what a first-time visitor should see.
 *
 * `?sample=synthetic` loads the synthetic tests/samples/sample-plan.pdf fixture instead. That hook is
 * deliberately unadvertised: the browser suite uses it so its 159-room / 363.86 TR baselines stay
 * exact now that the button no longer loads the synthetic plan. */
const SAMPLE_REAL = ['samples/level-11-floor-plan.pdf'];
const SAMPLE_HOUSE = ['samples/waller-estate-floor-plan.pdf'];
const SAMPLE_SYNTHETIC = ['samples/sample-plan.pdf', 'tests/samples/sample-plan.pdf'];

/* Each sample is somebody else's drawing used under its licence, so whichever one is loaded is named
 * in the credit line under the plan panel. The synthetic plan is ours (a built-in test drawing). */
const SAMPLE_CREDITS = {
  office: 'The sample drawing is a real plan: <strong>LEVEL 11 FLOOR PLAN</strong> by Vivianwwj on ' +
    '<a href="https://commons.wikimedia.org/wiki/File:LEVEL_11_FLOOR_PLAN.pdf">Wikimedia Commons</a>, ' +
    'used under the <a href="https://creativecommons.org/licenses/by-sa/4.0/">Creative Commons ' +
    'Attribution-ShareAlike 4.0</a> licence',
  house: 'The sample drawing is a real plan: <strong>BALLARAT Waller Estate</strong> by MichaelScott99 ' +
    'on <a href="https://commons.wikimedia.org/wiki/File:BALLARAT_Waller_Estate_Floor_plan.pdf">Wikimedia Commons</a>, ' +
    'used under the <a href="https://creativecommons.org/licenses/by-sa/3.0/">Creative Commons ' +
    'Attribution-ShareAlike 3.0</a> licence',
  synthetic: 'The drawing shown is a synthetic test plan built for LoadLens (not a real building)',
};

function sampleChoice(which) {
  let key = which;
  if (!key) {
    try { key = new URLSearchParams(location.search).get('sample'); } catch (err) { key = null; }
  }
  key = String(key || '').toLowerCase();
  if (key === 'synthetic') return 'synthetic';
  if (key === 'house' || key === 'waller') return 'house';
  return 'office';
}
function samplePaths(which) {
  const choice = sampleChoice(which);
  if (choice === 'synthetic') return SAMPLE_SYNTHETIC;
  if (choice === 'house') return SAMPLE_HOUSE;
  return SAMPLE_REAL;
}
function setSampleCredit(which) {
  const el = document.getElementById('sampleCredit');
  if (!el) return;
  const credit = SAMPLE_CREDITS[sampleChoice(which)];
  if (credit) el.innerHTML = credit + ' &middot; <a href="about.html#sample-credit">full credit</a>.';
}

async function loadSample(which) {
  if (state.ui.busy) {
    if (HOME_DEMO && typeof window.__homeDemoFinish === 'function') {
      window.__homeDemoFinish(false, 'The calculator is busy with another import. Dismiss this notice, wait for it to finish, then try the sample again.');
    }
    return;
  }
  state.ui.busy = true;
  setStatus(null);
  setProgress('Fetching the sample drawing ...');
  const paths = samplePaths(which);
  let buf = null, used = '';
  let lastErr = null;
  const readResponse = async (res) => {
    const length = Number(res.headers.get('content-length')) || 0;
    if (!HOME_DEMO || !length || res.headers.get('content-encoding') || !res.body || typeof res.body.getReader !== 'function') return res.arrayBuffer();
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      if (HOME_DEMO && typeof window.__homeDemoProgress === 'function') {
        const pct = Math.min(100, loaded / length * 100);
        window.__homeDemoProgress('Fetching the sample plan…', pct, `PDF download · ${Math.floor(pct)}%`);
      }
    }
    const bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes.buffer;
  };
  for (const path of paths) {
    try {
      const res = await fetch(path, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      buf = await readResponse(res);
      // A 200 does not prove it is a PDF: on a static host a missing sample can be answered by the
      // single-page-app fallback with index.html, and pdf.js then fails with a cryptic
      // "Invalid PDF structure". Check the magic bytes and treat anything else as "not available".
      const magic = new Uint8Array(buf, 0, Math.min(5, buf.byteLength));
      const isPdf = magic.length === 5 && String.fromCharCode(...magic) === '%PDF-';
      if (!isPdf) {
        lastErr = new Error(`not a PDF (${res.headers.get('content-type') || 'unknown type'})`);
        buf = null;
        continue;
      }
      used = path;
      break;
    } catch (err) { lastErr = err; }
  }
  if (!buf) {
    setProgress(null);
    state.ui.busy = false;
    if (HOME_DEMO && typeof window.__homeDemoFinish === 'function') {
      window.__homeDemoFinish(false, 'The sample PDF could not be fetched. Reload to retry or return to import your own plan.');
    }
    setStatus('warn',
      'The sample drawing is not part of this deployment, so there is nothing to load here. ' +
      'Upload your own PDF, import a room schedule (Excel/CSV), or use "Add room manually". ' +
      `(${(lastErr && lastErr.message) || lastErr})`);
    return;
  }
  try {
    await openPlan(buf, { name: used });   // show the sample drawing before its rooms are read
    setSampleCredit(which);          // and name whichever drawing this is, under its licence
    setProgress(`Reading room labels from ${used} ...`);
    const out = await parseOne(buf, used, 0, 1);
    const r = addRooms(out.rooms);
    if (out.warnings && out.warnings.length) pushWarnings(out.warnings);
    noteDetectedUnits(out);   // one plain line: what system the SAMPLE SHEET uses
    track('sample_loaded', { source: 'sample' });
    if (!r.added) noteCalcEmpty('sample');
    setProgress(null);
    renderAll();
    saveSoon();
    // A drawing that prints room NAMES but no AREAS comes in with every area unknown and every room
    // out of the load (the parser also pushes its own note into the warning box). Say the headline and
    // the exact next step rather than a hollow "please check the areas".
    const unknown = out.rooms.filter((x) => x && x.areaUnknown).length;
    if (out.rooms.length && unknown >= out.rooms.length) {
      // This sheet prints room NAMES but no AREAS, so the page would open on a load of zero.
      // A first-time visitor must not have to discover the "Fill areas" button to see a number:
      // the drawing's own outlines can supply those areas, so try that once, here, first.
      await planFillAreas();
      if (!currentCalc().totals.rooms) {
        noteCalcEmpty('sample');   // still honestly nothing to compute, recorded only now
        setStatus('warn',
          `Sample drawing loaded: ${r.added} room(s). This drawing prints no room areas, so every room ` +
          `came in with its area unknown and is left out of the load. Give each room an area — type it ` +
          `in the Area column, or drag a rectangle over the room on the plan and set it to that room's ` +
          `row — then tick its Include box. Click a row to open its Load breakdown.`);
      } else {
        const measured = state.rooms.filter((x) => x && !x.areaUnknown && roomHasArea(x)).length;
        const total = state.rooms.length;
        setStatus('ok',
          `Sample drawing loaded: ${r.added} room(s). The drawing prints no areas, so ${measured} of the ` +
          `${total} areas were measured from the outline the drawing itself draws — the load below is real. ` +
          `The rest stay blank on purpose. Click any row to open its breakdown.`);
      }
    } else {
      setStatus('ok', r.added
        ? `Sample drawing loaded: ${r.added} room(s) added${r.skipped ? `, ${r.skipped} duplicate(s) skipped` : ''}. Please check the areas.`
        : 'The sample drawing was read but no rooms were found. Please add rooms manually.');
    }
    // The rooms exist and the drawing is up: place them, then trace the outlines, by itself.
    await maybeAutoSetupPlan();
    if (HOME_DEMO && typeof window.__homeDemoProgress === 'function') {
      window.__homeDemoProgress('Finishing the sample…', null, 'Updating the room counts after tracing and measuring are complete.');
      await new Promise(resolve => requestAnimationFrame(() => resolve()));
    }
    if (HOME_DEMO && typeof window.__homeDemoFinish === 'function') {
      const detected = state.rooms.filter(r => r.at && Number.isFinite(Number(r.at.x)) && Number.isFinite(Number(r.at.y))).length;
      const outlined = state.rooms.filter(r => Array.isArray(r.poly) && r.poly.length > 2).length;
      const areas = state.rooms.filter(r => Number(r.area) > 0 && !r.areaUnknown).length;
      const included = currentCalc().totals.rooms;
      const missing = Math.max(0, detected - areas);
      const summary = `${detected} room labels · ${outlined} outlined · ${areas} with areas · ${included} included in the load`;
      window.__homeDemoFinish(true, summary + (missing ? `. ${missing} labels still have no area and are left out of the load.` : '.'));
    }
  } catch (err) {
    setProgress(null);
    setStatus('err', `The sample drawing could not be read (${(err && err.message) || err}).`);
    if (HOME_DEMO && typeof window.__homeDemoFinish === 'function') {
      window.__homeDemoFinish(false, `The sample drawing could not be read. Reload to retry or upload your own plan. ${(err && err.message) || err}`);
    }
  } finally {
    state.ui.busy = false;
  }
}

/* ------------------------------------------------------------------ */
/* plan view — draw rooms straight onto the drawing                    */
/* ------------------------------------------------------------------ */
/* js/viewer.js paints the PDF page into a canvas and js/overlay.js draws the coloured room boxes on
 * top of it. Both are imported on demand: the panel only appears once a drawing is open, and if
 * either module is unavailable the calculator behaves exactly as it did before (the static build must
 * never break because an enhancement is missing).
 *
 * The geometry lives in the planner-owned js/planview.js — a drawn room stores its rectangle in PDF
 * points plus the drawing scale it was measured at, never screen pixels, so zoom and page rotation
 * cannot corrupt it. */
const planTools = createPlanTools({
  state, el, $, setStatus, saveSoon, saveNow, renderAll, currentCalc, unitsSys, addRooms,
  closeDetail: (...a) => summary.closeDetail(...a), deleteRoom,
  ensureTableRoom: (...a) => table.ensureTableRoom(...a), ensureUndoDeleteButton,
  loadTraceModule, loadAutotraceModule, loadScaleCalModule, newId,
  normalizePlanMode, openDetail: (...a) => summary.openDetail(...a),
  pickerRooms: (...a) => table.pickerRooms(...a), roomOptionLabel: (...a) => table.roomOptionLabel(...a),
  planMarkFittings, parseOne, onTableInput,
  updateLive, pdfjs, createPlanGestures, fmt, fmtArea, areaUnit, esc, normalizeRoom, NON_AC_WORDS, track,
  drawingStoreKey: DRAWING_STORE_KEY,
});
const { sameDrawingKey, ensurePlanModules, planScaleDenom, planRoomAreaText, planHintText, planSync, planRenderGeometry, drawingIdentity, polyIsStale, rectIsStale, staleShapeRooms, ensureStaleShapesButton, updateStaleShapesButton, planAnnounceStaleShapes, removeStaleShapes, planSelectRoom, scrollRowIntoView, flashTableRow, roomDenom, roomById, undoBegin, undoCommit, undoPush, undoPlanEdit, planRoomMoved, planRoomMoveEnd, planDeleteRoom, planPlaceAllRooms, planClearPlaced, lineSegmentsForPage, segmentsInBox, ringFor, largestRing, traceReasonBucket, bump, positionedRooms, drawingBytesForTrace, nextFrame, planTraceBusy, placePlanProgress, planProgressShow, planProgressCount, planProgressIndeterminate, planProgressHide, planButtonWorking, yieldToBrowser, planTraceOutlines, roomsHavePlanGeometry, maybeAutoSetupPlan, planAutoSetup, planAutoSetupStatus, planShowScaleFix, planHideScaleFix, planCalibrateScale, scaleBannerText, planShowScaleConfidence, planOfferScale, isPresetScale, planRenderScaleOptions, planApplyCustomScale, planAskCustomScale, passLabel, planTraceClear, roomHasArea, fillableRooms, fillReasonWords, fillReasonSummary, planSyncFillButton, planUndoFill, planApplyFill, planFillSignature, planFillAreas, planLevelForPage, areaIsTyped, isDrawnPolyRoom, roomHasShape, shapeRing, shapePage, setRoomRing, drawnPolyArea, ringAreaIfUsable, planConvertRectToPoly, planFitShapeToWalls, planDrawShape, planShowShapeChooser, planHideShapeChooser, planCommitShape, planDetachShape, planMoveShapeTo, planDrawRoom, planCreateShapeRoom, planApplyScale, storeDrawing, restoreDrawing, unloadPlan, normalizeRoomName, rehydratePositions, planGoTo, planZoomBy, planFitWidth, planSetMode, reserveTotalsBar, planWire, openPlan, plan, scaleFixUsedDrawing, DRAWING_ID_SAMPLE, btnStaleShapes, rowFlashTimer, undoStack, UNDO_DEPTH, pendingUndo, cloneRooms, TRACE_PX_PER_PT, TRACE_THICKNESS, yieldChannel, yieldResolvers, CUSTOM_SCALE_VALUE, CUSTOM_SCALE_MAX, FILL_REASON_WORDS, lastFill, FIT_BUBBLE_M, FIT_PRUNE_M, zoomBusy, zoomFactor, planAutoSetupDone, planDebugSnapshot, hasPendingShape, invalidatePlanSetup } = planTools;

const table = createTableModule({ state, el, fmtArea, unitsSys, areaUnit, esc, roomHasShape, areaSourceOf,
  normalizeRoom, fmt, SPACE_TYPES, ORIENTS, fmtPower, fmtAir, areaPerTr, m2PerTr, fmtValue,
  sortedIndices, currentCalc });
const { sourceLabel, areaBadge, areaSourceBadge, shapeBadge, shapeNote, pickerRooms,
  shapeTargetOptions, roomOptionLabel, shapeOwnerLabel, renderPlanShapeLink, shapeLinkBlock,
  openAreaBlock, defaultText, numInput, rowHtml, ensureTableRoom, renderTable, renderSortHeaders,
  studioPageSize } = table;
const summary = createSummaryModule({ state, el, esc, fmt, fmtPower, fmtAir, powerUnit, airUnit,
  fmtArea, areaUnit, fmtValue, areaPerTrUnit, areaPerTr, m2PerTr, unitsSys, groupByLevel,
  renderBasisPanel, basisGate, renderBasisRefusal, setExportEnabled, reserveTotalsBar, header,
  breakdown, typeLabel, length, lengthUnit, shapeNote, shapeLinkBlock, openAreaBlock,
  renderPlanShapeLink: (...a) => table.renderPlanShapeLink(...a), planMoveShapeTo,
  planFitShapeToWalls, planDetachShape, setStatus, currentCalc,
  planRevealRoom: (...a) => planRevealRoom(...a), plan, card });
const { renderSummary, applyUnitLabels, renderDetail, openDetail, closeDetail } = summary;

/* ------------------------------------------------------------------ */
/* export / import                                                    */
/* ------------------------------------------------------------------ */

const { download, safeName, exportCsv, copyLoadLensLink, printReport, closeReport,
  printReportFrame, saveProjectFile, openProjectFile, LOADLENS_URL } = createProjectActions({
  state, el, plan, setStatus, currentCalc, saveNow, mergeProject, syncProjectInputs,
  clearDeleteUndo, BASIS_PER_TYPE, basisClimate, closeDetail, renderAll, unloadPlan, markExported: () => { exportedThisLoad = true; }
});

/* ------------------------------------------------------------------ */
/* wiring                                                             */
/* ------------------------------------------------------------------ */

const upload = createUploadModule({ state, el, setProgress, setStatus, loadScheduleModule, loadOcrModule,
  OCR_VENDOR, pdfjs, addRooms, pushWarnings, noteDetectedUnits, parseOne, openPlan, renderAll, saveSoon,
  noteCalcEmpty, planAutoSetupDone, invalidatePlanSetup, maybeAutoSetupPlan,
  track, bucketBytes, bucketPages, bucketRooms, NO_FILES_MSG, SCANNED_MSG, READER_LABEL });
const { handleFiles, stopImport, probeServer, updateParseWhere } = upload;

function wire() {
  resetWeather=wireWorld({state,apply(country,city,weather){
    clearWeather();
    el.geoNote?.classList.add('hidden');
    Object.assign(state.project,{country,city,worldWeather:weather,outDb:weather.db,outWb:weather.wb});
    syncProjectInputs();
    renderAll();
    afterProjectChange();
    saveNow();
  }});
  // project inputs
  for (const [key, kind] of PROJ_FIELDS) {
    const input = projInput(key);
    if (!input) continue;
    // A blank numeric field silently uses the default (readProjectInput writes DEFAULT_PROJECT[key]),
    // so show that default as the placeholder: the user can see the value the engine is using instead
    // of an empty box that hides it.
    if (kind === 'num' && Number.isFinite(DEFAULT_PROJECT[key])) input.placeholder = String(DEFAULT_PROJECT[key]);
    input.addEventListener('input', () => {
      readProjectInput(key, kind);
      if (key === 'outDb' || key === 'outWb') checkCustomClimate();
      afterProjectChange();
    });
  }

  projInput('country').addEventListener('change', () => {
    state.project.country = projInput('country').value;
    fillCountrySelect();
    projInput('country').value=state.project.country;
    const cities = citiesOf(state.project.country);
    if (state.project.country === 'Custom') state.project.city = 'Custom';
    else if (state.project.country === 'India' && cities.includes('Kochi')) state.project.city = 'Kochi';
    else state.project.city = cities[0];
    fillCitySelect();
    applyClimate();
    afterProjectChange();
    setStatus('ok', `Climate changed to ${state.project.country} — ${state.project.city}. Outdoor ${state.project.outDb}°C DB / ${state.project.outWb}°C WB.`);
  });

  projInput('city').addEventListener('change', () => {
    state.project.city = projInput('city').value;
    if(state.project.city==='Custom')state.project.country='Custom';
    fillCountrySelect();
    projInput('country').value=state.project.country;
    applyClimate();
    fillCitySelect();
    afterProjectChange();
  });

  // The results system: two plain choices in a radio group (keyboard reachable with the arrow keys).
  // Clicking either is an EXPLICIT choice, which from then on wins over what a sheet is detected to be.
  const onUnitsChoice = () => setUnits(el.unitsIp && el.unitsIp.checked ? 'ip' : 'si', { explicit: true });
  if (el.unitsSi) el.unitsSi.addEventListener('change', onUnitsChoice);
  if (el.unitsIp) el.unitsIp.addEventListener('change', onUnitsChoice);

  $('#btnResetProject').addEventListener('click', () => {
    state.project = { ...DEFAULT_PROJECT };
    syncProjectInputs();
    renderAll();
    if (state.ui.openId) renderDetail(currentCalc());
    saveSoon();
    setStatus('ok', 'Design conditions reset to the default values.');
  });

  // upload
  // The OCR box is off by default. Ticking it only changes the wording here:
  // the tesseract files are fetched the first time a PDF is read with OCR.
  if (el.ocrCheck) {
    el.ocrCheck.addEventListener('change', () => {
      updateParseWhere();
      setStatus(el.ocrCheck.checked ? 'warn' : 'ok', el.ocrCheck.checked
        ? 'OCR is on. PDF drawings will be read with OCR in this browser — slow, and the first run fetches the OCR files.'
        : 'OCR is off. PDF drawings are read normally.');
    });
  }
  el.dropzone.addEventListener('click', () => el.fileInput.click());
  el.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); }
  });
  el.fileInput.addEventListener('change', () => {
    if (el.fileInput.files && el.fileInput.files.length) handleFiles(el.fileInput.files);
    el.fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach((ev) => el.dropzone.addEventListener(ev, (e) => {
    e.preventDefault(); e.stopPropagation(); el.dropzone.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => el.dropzone.addEventListener(ev, (e) => {
    e.preventDefault(); e.stopPropagation(); el.dropzone.classList.remove('over');
  }));
  el.dropzone.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    if (dt && dt.files && dt.files.length) handleFiles(dt.files);
  });
  // also allow dropping anywhere on the page
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.target.closest('#dropzone')) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
  });

  $('#btnSample').addEventListener('click', () => loadSample());
    if ($('#btnSampleHouse')) $('#btnSampleHouse').addEventListener('click', () => loadSample('house'));

    // Quick start strip: upload opens the EXISTING #fileInput (never a second one), and the two sample
    // buttons just press the existing #btnSample / #btnSampleHouse, so the ?sample= hooks and the
    // auto-fill are completely unchanged. The strip itself is hidden/shown by renderTable().
    {
      const qsUpload = $('#qsUpload');
      if (qsUpload) qsUpload.addEventListener('click', () => el.fileInput.click());
      const qsSample = $('#qsSample');
      if (qsSample) qsSample.addEventListener('click', () => $('#btnSample').click());
      const qsHouse = $('#qsHouse');
      if (qsHouse) qsHouse.addEventListener('click', () => { const b = $('#btnSampleHouse'); if (b) b.click(); });
    }

  $('#btnManual').addEventListener('click', () => {
    const room = { id: newId(), name: 'New Room', level: state.ui.level === 'all' ? '' : state.ui.level, area: 20, height: 3, type: 'office', include: true, source: 'manual' };
    state.rooms.push(room);
    state.ui.tablePage=Math.floor((state.rooms.length-1)/studioPageSize);
    state.ui.q = '';
    el.filterName.value = '';
    if (state.ui.level !== 'all') { /* keep the level filter as the user set it */ }
    renderAll();
    saveSoon();
    const tr = el.roomsBody.querySelector(`tr[data-id="${room.id}"]`);
    if (tr) {
      tr.scrollIntoView({ block: 'center' });
      const inp = tr.querySelector('input[data-field="name"]');
      if (inp) { inp.focus(); inp.select(); }
    }
    openDetail(room.id);
  });

  $('#btnClear').addEventListener('click', () => {
    if (!state.rooms.length) { setStatus('warn', 'The room list is already empty.'); return; }
    if (!window.confirm(`Delete all ${state.rooms.length} room(s) and unload the drawing? This cannot be undone.`)) return;
    state.rooms = [];
        state.warnings = [];
    clearDeleteUndo();
        renderWarnings();
    closeDetail();
    renderAll();
    unloadPlan();          // also drop the drawing, hide the plan panel, and forget the stored copy
    saveNow();
    setStatus('ok', 'All rooms cleared. The drawing was unloaded and will not come back on a reload.');
  });

  // table
  el.roomsBody.addEventListener('input', onTableInput);
  el.roomsBody.addEventListener('change', onTableInput);
  el.roomsBody.addEventListener('click', onTableClick);
  el.roomsTable.querySelector('thead').addEventListener('click', onHeaderClick);

  // one-step undo for a deleted room: create/reflect the button beside Add/Clear (app.html untouched)
  updateUndoDeleteButton();

  // filters
  el.filterName.addEventListener('input', () => {
    state.ui.tablePage=0;
    state.ui.q = el.filterName.value;
    renderTable();
    renderSortHeaders();
  });
  el.filterLevel.addEventListener('change', () => {
    state.ui.tablePage=0;
    state.ui.level = el.filterLevel.value;
    renderTable();
    renderSortHeaders();
  });

  el.bulkOrient.innerHTML = '<option value="">-- choose --</option>' +
    ORIENTS.map((o) => `<option value="${o}">${o}</option>`).join('');

  $('#btnIncludeAll').addEventListener('click', () => {
    bulkTargets().forEach((i) => { if(!state.rooms[i].pendingMeasurement)state.rooms[i].include = true; });
    renderAll(); saveSoon();
    setStatus('ok', 'All shown rooms are now included in the load.');
  });
  $('#btnIncludeNone').addEventListener('click', () => {
    bulkTargets().forEach((i) => { state.rooms[i].include = false; });
    renderAll(); saveSoon();
    setStatus('ok', 'All shown rooms are now excluded from the load.');
  });
  $('#btnBulkOrient').addEventListener('click', () => {
    const v = el.bulkOrient.value;
    if (!v) { setStatus('warn', 'Choose an orientation first.'); return; }
    const t = bulkTargets();
    if (!t.length) { setStatus('warn', 'No rows are shown. Change the filters.'); return; }
    t.forEach((i) => { state.rooms[i].orient = v; });
    renderAll(); saveSoon();
    setStatus('ok', `Orientation ${v} applied to ${t.length} room(s).`);
  });
  $('#btnBulkRoof').addEventListener('click', () => {
    const v = el.bulkRoof.value;
    if (!v) { setStatus('warn', 'Choose yes or no for the roof first.'); return; }
    const t = bulkTargets();
    if (!t.length) { setStatus('warn', 'No rows are shown. Change the filters.'); return; }
    t.forEach((i) => { state.rooms[i].roof = v === 'yes'; });
    renderAll(); saveSoon();
    setStatus('ok', `Roof set to "${v === 'yes' ? 'has roof' : 'no roof'}" for ${t.length} room(s).`);
  });

  // detail
  $('#btnCloseDetail').addEventListener('click', closeDetail);

  // The plan toast is fixed; keep it clear of the drawing as the page scrolls or the window resizes.
  window.addEventListener('scroll', () => { placePlanStatus(); placePlanProgress(); }, { passive: true });
  window.addEventListener('resize', () => { placePlanStatus(); placePlanProgress(); });

  // export / import
  $('#btnCsv').addEventListener('click', exportCsv);
  $('#btnCsv2').addEventListener('click', exportCsv);
  $('#btnPrint').addEventListener('click', printReport);
  $('#btnPrint2').addEventListener('click', printReport);
  if (el.reportPrint) el.reportPrint.addEventListener('click', printReportFrame);
  if (el.reportClose) el.reportClose.addEventListener('click', () => { closeReport(); });
  $('#btnSave').addEventListener('click', saveProjectFile);
  $('#btnOpen').addEventListener('click', () => el.jsonInput.click());

  // One quiet way to hand the tool to a colleague. Built here rather than in the HTML so the share
  // control sits with the export buttons without a page change; the same address is printed in every
  // report foot and CSV, so a forwarded file carries it too.
  {
    const anchor = $('#btnPrint2');
    if (anchor && anchor.parentNode) {
      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.id = 'btnShare';
      shareBtn.className = 'btn btn-ghost';
      shareBtn.textContent = 'Copy link to LoadLens';
      shareBtn.title = `Copies ${LOADLENS_URL} to the clipboard so you can paste it to a colleague`;
      shareBtn.addEventListener('click', copyLoadLensLink);
      anchor.parentNode.insertBefore(shareBtn, anchor.nextSibling);
    }
  }

  el.jsonInput.addEventListener('change', () => {
    if (el.jsonInput.files && el.jsonInput.files[0]) openProjectFile(el.jsonInput.files[0]);
    el.jsonInput.value = '';
  });

  // Escape backs out one layer at a time: an in-progress drawn shape (left to the overlay, which owns
  // it — do NOT also close the breakdown under it), a shape waiting for the chooser (kept as a new
  // room, the tool's normal behaviour), the report if it is open, otherwise the room breakdown.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (plan.overlay && typeof plan.overlay.hasDraft === 'function' && plan.overlay.hasDraft()) return;
    if (hasPendingShape()) { planCommitShape(null); return; }
    if (closeReport()) return;
    closeDetail();
  });
}

/* ------------------------------------------------------------------ */
/* start                                                              */
/* ------------------------------------------------------------------ */

/* A landing-page link can name the sample it wants (?sample=house). The whole point is that the
 * visitor's first sight is a REAL number, not an empty calculator they must find a button in - the
 * measured bounce here was 13 arrivals on the landing page and 1 reaching the calculator.
 * Guarded three ways so it can never eat a returning visitor's own work: only when the URL names a
 * sample, only when nothing was restored, and only when this browser kept no drawing of its own. */
/* What the plan panel should show on arrival - ONE decision, made once.
 *
 * A landing-page link can ask to be landed on a worked example (`?go=1`), because the measured bounce
 * here was 13 arrivals on the landing page to 1 reaching the calculator: an empty calculator that
 * asks the visitor to find a button is where they left.
 *
 * This is deliberately a SINGLE async decision rather than two independent ones. Restoring a stored
 * drawing and loading a sample are both "open a plan" paths; when they ran separately at boot they
 * raced, and the panel ended up showing a restored drawing while the sample's credit line was on
 * screen (measured in the suite: 159 rooms of the fixture, 363.86 TR, named as LEVEL 11).
 *
 * Precedence, and the reasons:
 *   1. work saved in this browser WINS - a returning visitor must never have it replaced by a sample;
 *   2. otherwise an explicit ?go=1 loads that sample (or the default real sheet);
 *   3. otherwise nothing here - a plain visit stays an empty calculator.
 * A bare ?sample= never triggers this: those are the suites' hooks and load only when asked. */
async function bootPlan() {
  if (!el.planCard) return;
  let params = null;
  try { params = new URLSearchParams(location.search); } catch (err) { params = null; }
  const wantsExample = !!params && params.get('go') === '1';

  // A landing-page demo is always a clean, isolated example. Its saved state and PDF use dedicated
  // demo keys, so starting one never restores over or replaces the visitor's ordinary draft/drawing.
  if (wantsExample) {
    if (HOME_DEMO) {
      try { const mod = await import('./drawstore.js'); await mod.clearDrawing(DRAWING_STORE_KEY); } catch {}
    }
    loadSample(params.get('sample') || undefined);
    return;
  }

  let stored = null;
  try {
    const mod = await import('./drawstore.js');
    stored = await mod.getDrawing(DRAWING_STORE_KEY);
  } catch (err) { stored = null; }   // no drawstore: treat as nothing saved

  if (stored) { await restoreDrawing(); return; }          // a plain visit restores the visitor's own drawing
  // A plain first visit remains empty; only the explicit homepage link starts a demo.
}

let hadStoredProject = false;
function start() {
  initErrorTracking();     // catch anything the startup below throws (coarse area only)
  initDropoffTracking();   // the one left_page signal, on the way out
  track('app_open');   // once per page load — the calculator was opened
  fillCountrySelect();
  // A repeated homepage-demo visit must start clean, but never touch the normal project key.
  if (HOME_DEMO) { try { localStorage.removeItem(STORAGE_KEY); } catch {} }
  const restored = loadStored();
  hadStoredProject = restored;
  syncProjectInputs();
  wire();
  renderAll();
  updateParseWhere(); // the browser text until the one-time check answers
  probeServer();      // asks the server if it is there; never blocks the page
  bootPlan();         // either the drawing this browser kept for us, or the landing page's worked example
  if(!window.isPreview)autoDetectClimate(hadStoredProject); // one free IP lookup -> the editable table -> pre-fill, if it is a first visit

  if (restored && state.rooms.length) {
    setStatus('ok', `Restored your last work from this browser: ${state.rooms.length} room(s).`);
  } else {
    setStatus(null);
  }
}

start();

/* keep a couple of internals reachable for quick console debugging */
// A read-only peek at the automatic setup's own bookkeeping, for the checks and for diagnosing a
// drawing that did not set itself up. Nothing writes through it.
window.__planSetupDebug = () => ({ ...planDebugSnapshot(),
  busy: state.ui.autoSetupBusy, marks: planAutoSetupDone.size, drawingId: plan.drawingId,
  rooms: state.rooms.length, withAt: state.rooms.filter((r) => r.at).length,
  placed: state.rooms.filter((r) => r.rect && r.rect.placed === true).length,
  traced: state.rooms.filter((r) => Array.isArray(r.poly) && r.poly.length > 2).length });
window.webhvac = {
  confirmBasisAll, state, currentCalc, renderAll, addRooms,
  // The report, as the app itself builds it: with the resolved climate and the saved confirmations, so a
  // caller (a test, a console, another page) gets exactly what the Print button gives — refusal included.
  buildReportHtml: (project, calc, opts) => buildReportHtml(project || state.project, calc || currentCalc(),
    Object.assign({ climate: basisClimate(), basis: currentBasis() }, opts || {})),
  toCsv, calcRoom, normalizeRoom, planMoveShapeTo, planDetachShape, planPlaceAllRooms, planClearPlaced, planTraceOutlines, planTraceClear, planFillAreas, planUndoFill, plan, planDrawShape, planCommitShape, planShowShapeChooser, setUnits, detectUnits: (...a) => detectUnits(...a), planAutoSetup, maybeAutoSetupPlan, roomsHavePlanGeometry, planAutoSetupDone };

import {studio} from './studio.js';
if(!new URLSearchParams(location.search).has('classic'))studio({state,plan,currentCalc,renderAll,saveNow,saveSoon,syncProjectInputs,openDetail,closeDetail,clearDeleteUndo,handleFiles,basisGate,download,safeName,unloadPlan,openPlan,drawingIdentity,drawingBytesForTrace,planFitWidth,planRevealRoom,renderTable,ensureTableRoom,addRooms,stopImport,restored:hadStoredProject,homeDemo:HOME_DEMO,
  confirmed:p=>basisStats(savedBasis(p,basisClimate(p),{perType:BASIS_PER_TYPE})).complete});
