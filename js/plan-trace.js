import {imageWalls,rasterPlan} from './boundary-pick.js';
import { round2 } from './planview.js';

// Browser facing tracing and progress controls, coordinated through live app callbacks.
export function createPlanTraceTools(ctx) {
  const { state, el, plan, setStatus, renderAll, saveSoon, planScaleDenom, loadTraceModule,
    pdfjs, planCalibrateScale, planShowScaleConfidence, scaleBannerText, planShowScaleFix,
    planHideScaleFix, planOfferScale, getScaleFixUsedDrawing, setScaleFixUsedDrawing,
    fmt, roomById, normalizeRoom, planApplyScale, planMarkFittings, planSyncFillButton,
    planPlaceAllRooms, passLabel, getPlanSetupGen, rehydratePositions, track, sameDrawingKey,
    drawingStoreKey = 'current' } = ctx;
const TRACE_PX_PER_PT = 2;      // raster resolution the module was measured at (see trace.js)
const TRACE_THICKNESS = 2;      // wall stroke, in raster pixels

/** Every line segment of one page, in PDF user space, tagged with its line width and stroke colour.
 *  trace.js tracks the page's own save/restore/transform (and form XObjects) from a base matrix, so
 *  the base is the identity: the page content stream starts in the page's user space, which is the
 *  space room.at lives in. */
function lineSegmentsForPage(fnArray, argsArray, OPS, trace) {
  const out = trace.segmentsFromOperatorList(fnArray, argsArray, OPS, [1, 0, 0, 1, 0, 0]);
  return out.segments;
}

/** Do ALL of these segment endpoints lie inside the page box (with a small tolerance)? If not, the
 *  transform we used is not the one that lands points in the MediaBox and the page must be skipped. */
function segmentsInBox(segments, box, tol) {
  const t = Number.isFinite(tol) ? tol : 2;
  for (const s of segments) {
    if (!(s.x1 >= box.x0 - t && s.x1 <= box.x1 + t && s.y1 >= box.y0 - t && s.y1 <= box.y1 + t)) return false;
    if (!(s.x2 >= box.x0 - t && s.x2 <= box.x1 + t && s.y2 >= box.y0 - t && s.y2 <= box.y1 + t)) return false;
  }
  return true;
}

/** The ring the room's own name sits inside (falling back to the biggest ring). A region can return
 *  more than one ring — the outer boundary plus any holes — and the label is inside the outer one. */
function ringFor(rings, at, trace) {
  if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) {
    for (const r of rings) {
      let inside = false;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const xi = r[i].x, yi = r[i].y, xj = r[j].x, yj = r[j].y;
        if (((yi > at.y) !== (yj > at.y)) && (at.x < ((xj - xi) * (at.y - yi)) / (yj - yi) + xi)) inside = !inside;
      }
      if (inside) return r;
    }
  }
  return largestRing(rings, trace);
}

/** The biggest ring of an outline (the module can return more than one; holes are never used). */
function largestRing(rings, trace) {
  let best = rings[0], bestA = -1;
  for (const r of rings) {
    const a = trace.polygonAreaPt2(r);
    if (a > bestA) { bestA = a; best = r; }
  }
  return best;
}

/** A plain-language bucket for a REFUSAL CODE from js/trace.js, so the status line can count
 *  categories, not rooms. The code is a stable machine value the tracer returns alongside its human
 *  sentence ('shared' | 'too-big' | 'no-region' | 'area-mismatch' | 'no-area'), so the app
 *  categorises by code and never regex-parses the English `reason` any more. */
function traceReasonBucket(code) {
  switch (code) {
    case 'too-big': return 'had no enclosed space around the name (open plan or a gap in the walls)';
    case 'no-region': return 'had their name on a wall line';
    case 'overlap': return 'overlap another room outline';
    case 'shared': return 'share their area with another room';
    case 'area-mismatch': return 'did not match their stated area';
    case 'no-area': return 'have no stated area to check the outline against';
    default: return 'the tracer could not verify them';
  }
}

function bump(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

/** Rooms that can be traced at all: a position on the sheet and an area to check the outline against. */
function positionedRooms() {
  return state.rooms.filter((r) => r && r.at && Number.isFinite(r.at.x) && Number.isFinite(r.at.y) && Number(r.area) > 0);
}

/** The drawing's bytes: the copy held in memory, or the one this browser keeps (drawstore/IndexedDB). */
async function drawingBytesForTrace() {
  const mem = plan.traceBytes;
  if (mem && mem.byteLength) return { bytes: mem };
  try {
    const mod = await import('./drawstore.js');
    const rec = await mod.getDrawing(drawingStoreKey);
    if (rec && rec.bytes && rec.bytes.byteLength) return rec;
  } catch (err) { /* no store: fall through to null */ }
  return null;
}

/** Let the browser paint the "tracing…" status before the (synchronous, heavy) trace begins. */
function nextFrame() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
    else setTimeout(resolve, 30);
  });
}

/** Disable the plan buttons while a trace runs (it blocks the main thread for a second or two). */
function planTraceBusy(on) {
  state.ui.traceBusy = !!on;
  for (const b of [el.planPlaceAll, el.planPlaceClear, el.planTraceOutlines, el.planTraceClear,
    el.planFillAreas, el.planFillUndo]) {
    if (b) b.disabled = !!on;
  }
  // A finished fill/undo restores the Undo button's own enabled state (disabled == "nothing to undo").
  if (!on) planSyncFillButton();
}

/** Keep the fixed plan-progress bar beside the buttons: pin it just under the plan toolbar, clamped
 *  into the viewport, re-measured on scroll/resize. It is OUT OF FLOW, so it can never move #planView
 *  — an in-flow strip did move it, and the plan-gesture checks then failed because their targets had
 *  shifted off-screen. */
function placePlanProgress() {
  const t = el.planProgress;
  if (!t || t.dataset.active !== '1') return;
  const vh = window.innerHeight || 0;
  const h = t.offsetHeight || 0;
  const tb = document.querySelector('.plan-toolbar');
  let top = 64;
  if (tb) top = tb.getBoundingClientRect().bottom + 6;
  if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
  t.style.top = Math.round(top) + 'px';
}

/* ---- The plan panel's own progress bar ---------------------------------------------------------
 * A long plan operation must say what it is doing and how far it has got, and never invent a number
 * (the owner, twice: "people shouldnt have ambiguity"). The bar lives beside the buttons; while the
 * total is KNOWN it is a real ARIA progressbar counting ROOMS (aria-valuenow/valuemin/valuemax); when
 * the total is genuinely unknown it is INDETERMINATE — no aria-valuenow, no fake percentage, just
 * "Working...". */
function planProgressShow(label) {
  if (typeof window !== 'undefined' && typeof window.__homeDemoProgress === 'function') {
    const stage = /fill|area/i.test(label || '') ? 'Measuring room areas…'
      : /trac/i.test(label || '') ? 'Tracing room outlines…' : 'Setting up the sample plan…';
    window.__homeDemoProgress(stage, null, label || 'Working with the drawing…');
  }
  const b = el.planProgress;
  if (!b) return;
  b.dataset.active = '1';
  b.removeAttribute('aria-hidden');
  b.classList.remove('indeterminate');
  b.removeAttribute('aria-valuenow');
  b.setAttribute('aria-valuemin', '0');
  b.setAttribute('aria-valuemax', '100');
  if (el.planProgressText) el.planProgressText.textContent = label || 'Working...';
  if (el.planProgressFill) el.planProgressFill.style.width = '0%';
  placePlanProgress();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(placePlanProgress);
}

/** Show progress against a KNOWN total: the aria-* values carry the real counts and the fill width is
 *  the same fraction. `label` is the plain sentence naming the operation and the count. */
function planProgressCount(done, total, label, task) {
  if (typeof window !== 'undefined' && typeof window.__homeDemoProgress === 'function') {
    const t = Math.max(1, Number(total) || 0);
    const n = Math.max(0, Math.min(t, Number(done) || 0));
    const text = String(label || 'Working with the drawing…');
    const stage = /fill|area/i.test(text) ? 'Measuring room areas…'
      : /trac/i.test(text) ? 'Tracing room outlines…' : 'Setting up the sample plan…';
    window.__homeDemoProgress(stage, 100 * n / t, text, task);
  }
  const b = el.planProgress;
  if (!b || b.dataset.active !== '1') return;
  const t = Math.max(1, Number(total) || 0);
  const n = Math.max(0, Math.min(t, Number(done) || 0));
  b.classList.remove('indeterminate');
  b.setAttribute('aria-valuemin', '0');
  b.setAttribute('aria-valuemax', String(t));
  b.setAttribute('aria-valuenow', String(n));
  if (el.planProgressFill) el.planProgressFill.style.width = (100 * n / t).toFixed(2) + '%';
  if (el.planProgressText && label != null) el.planProgressText.textContent = label;
}

/** The total is genuinely unknown: an INDETERMINATE bar. No aria-valuenow, no made-up percentage. */
function planProgressIndeterminate(label) {
  if (typeof window !== 'undefined' && typeof window.__homeDemoProgress === 'function') {
    const text = String(label || 'Working with the drawing…');
    const stage = /fill|area/i.test(text) ? 'Measuring room areas…'
      : /trac/i.test(text) ? 'Tracing room outlines…' : 'Setting up the sample plan…';
    window.__homeDemoProgress(stage, null, text);
  }
  const b = el.planProgress;
  if (!b || b.dataset.active !== '1') return;
  b.classList.add('indeterminate');
  b.removeAttribute('aria-valuenow');
  b.setAttribute('aria-valuemin', '0');
  b.setAttribute('aria-valuemax', '100');
  if (el.planProgressFill) el.planProgressFill.style.width = '';
  if (el.planProgressText && label != null) el.planProgressText.textContent = label || 'Working...';
}

function planProgressHide() {
  const b = el.planProgress;
  if (!b) return;
  b.dataset.active = '0';
  b.setAttribute('aria-hidden', 'true');
  b.classList.remove('indeterminate');
  b.removeAttribute('aria-valuenow');
  if (el.planProgressFill) el.planProgressFill.style.width = '0%';
  // Reset the wording too. A hidden bar that still reads "Tracing outlines - 149 of 149 rooms" is
  // invisible to a user but reads as a live (or just-finished) job to anything inspecting the DOM.
  if (el.planProgressText) el.planProgressText.textContent = 'Working...';
}

/** Mark the button that started a long job as working — disabled, its label saying so — and return a
 *  function that restores its idle label and enabled state. */
function planButtonWorking(btn, busyLabel) {
  if (!btn) return () => {};
  if (btn.dataset.idleLabel == null) btn.dataset.idleLabel = btn.textContent;
  btn.textContent = busyLabel;
  btn.disabled = true;
  return () => {
    if (btn.dataset.idleLabel != null) { btn.textContent = btn.dataset.idleLabel; delete btn.dataset.idleLabel; }
    btn.disabled = false;
  };
}

/** Let the browser paint: one macrotask hop, awaited between work units so the bar actually repaints
 *  while a synchronous-but-chunked job runs. A MessageChannel task is used rather than setTimeout(0)
 *  because DOM timers are clamped to ~1 s on a hidden/inactive tab (and in headless), which would turn
 *  a 20 s trace into minutes; a MessageChannel macrotask is never clamped and still lets the browser
 *  run its rendering steps between units. */
const yieldChannel = (typeof globalThis.MessageChannel === 'function') ? new globalThis.MessageChannel() : null;
let yieldResolvers = [];
if (yieldChannel) yieldChannel.port1.onmessage = () => { const r = yieldResolvers.shift(); if (r) r(); };
// Node's MessagePorts keep the process alive when a plan factory is used outside a browser.
// They remain fully usable for awaited work; unref only prevents an idle plan from blocking exit.
if (yieldChannel && typeof yieldChannel.port1.unref === 'function') yieldChannel.port1.unref();
if (yieldChannel && typeof yieldChannel.port2.unref === 'function') yieldChannel.port2.unref();
function yieldToBrowser() {
  if (!yieldChannel) return new Promise((resolve) => setTimeout(resolve, 0));
  return new Promise((resolve) => { yieldResolvers.push(resolve); yieldChannel.port2.postMessage(0); });
}

/** Read the plan's own linework and give every room it can verify a real outline. */
async function planTraceOutlines(opts) {
  // A manual press while the automatic setup is running must be a no-op, not a second run.
  if (state.ui.autoSetupBusy && !(opts && opts.__auto)) return;
  if (state.ui.traceBusy) return;
  const gen = opts && opts.__gen != null ? opts.__gen : null;
  if (gen != null && gen !== getPlanSetupGen()) return;   // this drawing was cleared or replaced
  if (!state.rooms.length) {
    setStatus('warn', 'There are no rooms to trace yet. Load a drawing or add rooms first.', 'plan');
    return;
  }
  if (!plan.viewer || plan.unavailable) {
    setStatus('warn', 'Open a drawing in the plan view first, then trace its outlines.', 'plan');
    return;
  }

  // Hold the busy flag for the WHOLE job, including the awaits that recover positions and load the
  // tracer: it used to be set only after those (≈1 s in on a live sheet), so a second click in that
  // window re-entered the trace — double work, a doubled status. Cleared in the finally on every path.
  planTraceBusy(true);
  const restoreTraceBtn = planButtonWorking(el.planTraceOutlines, 'Tracing…');
  try {

  // A project saved before the parser recorded WHERE the sheet names each room has no `at`; recover
  // the positions exactly like Place all rooms does, so tracing works on such a project too.
  // A room the user drew BY HAND is left out on purpose: its shape is their own work, not a stale
  // outline from an earlier trace, and tracing must not overwrite or drop it.
  const traceable = () => positionedRooms().filter((r) => r.source !== 'drawn');
  let withPos = traceable();
  if (!withPos.length) {
    const n = await rehydratePositions();
    if (n) saveSoon();
    withPos = traceable();
  }
  // The list above is read from state.rooms: if the drawing was replaced while the tracer loaded, it
  // now holds the NEXT plan's rooms and tracing them would wreck that plan's fresh state.
  if (gen != null && gen !== getPlanSetupGen()) return;
  if (!withPos.length) {
    setStatus('warn', 'No room carries both a position on the sheet and an area, so there is nothing to trace. ' +
      'Upload the drawing again if the rooms have no position.', 'plan');
    return;
  }
  const noAt = state.rooms.filter((r) => !r.at || !Number.isFinite(r.at.x) || !Number.isFinite(r.at.y)).length;

  let denom = planScaleDenom();
  let trace;
  try { trace = await loadTraceModule(); } catch (err) { setStatus('err', (err && err.message) || String(err), 'plan'); return; }

  planHideScaleFix();   // a stale one-click fix must not survive the trace that replaces it
  setStatus(null, "Tracing the plan's linework… this can take a second or two on a big sheet.", 'plan');
  // A real progress bar beside the buttons: it starts INDETERMINATE (the room total is known, but no
  // room has been processed yet) and switches to a count as the tracer reports work done.
  planProgressShow('Tracing outlines');
  planProgressIndeterminate('Tracing outlines - preparing…');
  await nextFrame();

  try {
    const rec = await drawingBytesForTrace();
    if (!rec) {
      setStatus('warn', 'The drawing is not kept in this browser any more, so its linework cannot be read. ' +
        'Upload it again and try.', 'plan');
      return;
    }

    const doc = await pdfjs.getDocument({ data: rec.bytes.slice(0), verbosity: 0 }).promise;
    // ---- scale calibration pre-pass: ask the SHEET for its scale before trusting the dropdown ----
    // Did the calibration put something on screen? If it did, the older implied-scale block further
    // down must NOT hide it: after a correction there is no mismatch left, so that block's own test is
    // false and its `else planHideScaleFix()` wiped the very message the user needed - a corrected
    // scale the app never mentioned.
    let calReported = false;
    try {
      const cal = await planCalibrateScale(pdfjs, doc, trace);
      if (cal && cal.denom != null && cal.confidence !== 'none') {
        const applied = Number(cal.denom) !== denom;
        if (applied) {
          planOfferScale(cal.denom);                        // make the option exist, then select it
          if (el.planScale) el.planScale.value = String(Math.round(cal.denom));
          planApplyScale(cal.denom);                        // the same path a preset or custom scale takes
          denom = planScaleDenom();
        }
        planShowScaleConfidence(cal, applied);
        calReported = true;
      } else if (cal) {
        planShowScaleConfidence(cal, false);                // conflict / too little evidence: amber line
        calReported = true;
      }
    } catch (err) {
      console.warn('[scale] calibration skipped:', (err && err.message) || err);
    }
    try {
      // Every room we are about to re-check loses any outline from an EARLIER trace: a shape that this
      // run refuses must not survive as a stale outline from the last one. Boxes are never touched.
      for (const r of withPos) { delete r.poly; delete r.polyPage; delete r.polyDrawing; delete r.polyArea; delete r.polyRatio; }

      const byPage = new Map();
      for (const r of withPos) {
        const p = Number(r.page) || 1;
        if (!byPage.has(p)) byPage.set(p, []);
        byPage.get(p).push(r);
      }

      const winKeys = new Set();
      let rasterUsed=false, scaleHint=null;
      const allResults = [];
      const reasonCount = new Map();
      const ratios = [];
      let accepted = 0, refused = 0, refusedWithRect = 0, emptyPages = 0, badPages = 0;
      let fittings = 0;   // annotation labels the tracer reached: never sized, never in the load

      // Progress, in ROOMS across every page: the honest denominator is the number of rooms being
      // traced. `progressDone` counts rooms a page's trace has fully finished (or skipped outright).
      const progressTotal = withPos.length;
      let progressDone = 0;
      let uiTick = 0;    // DOM text is refreshed every unit, but the paint hop is throttled (see below)
      const tickProgress = (label) => planProgressCount(progressDone, progressTotal, label);

      for (const p of [...byPage.keys()].sort((a, b) => a - b)) {
        if (gen != null && gen !== getPlanSetupGen()) return;   // the drawing went away: stop between pages
        const list = byPage.get(p);
        if (p < 1 || p > doc.numPages) {
          refused += list.length;
          refusedWithRect += list.filter((r) => r.rect).length;
          list.forEach(() => bump(reasonCount, 'are on a page the drawing does not have'));
          progressDone += list.length; tickProgress(`Tracing outlines - ${Math.min(progressDone, progressTotal)} of ${progressTotal} rooms`);
          continue;
        }
        const pg = await doc.getPage(p);
        const v = pg.view;
        const box = { x0: v[0], y0: v[1], x1: v[2], y1: v[3] };
        const opList = await pg.getOperatorList();
        let segs = lineSegmentsForPage(opList.fnArray, opList.argsArray, pdfjs.OPS, trace);
        let imageLines=[];
        if(rasterPlan(opList,pdfjs.OPS,segs.length)){
          try{
            imageLines=await imageWalls(pg,box);
            if(imageLines.length)rasterUsed=true;
          }catch{ /* keep the vector pass if rendering fails */ }
        }
        // A cropped CAD viewport can retain off-sheet geometry. Only discard
        // strokes that leave the sheet, never invent a wall along the crop.
        if(!segmentsInBox(segs,box,2)){
          const inside=trace.visibleStrokes(segs,box);
          if(inside.length>=segs.length*.75)segs=inside;
        }
        if (!segs.length && imageLines.length)segs=imageLines;
        if (!segs.length) {
          emptyPages += 1;
          refused += list.length;
          refusedWithRect += list.filter((r) => r.rect).length;
          list.forEach(() => bump(reasonCount, 'are on a page with no wall lines'));
          progressDone += list.length; tickProgress(`Tracing outlines - ${Math.min(progressDone, progressTotal)} of ${progressTotal} rooms`);
          continue;
        }
        if (!segmentsInBox(segs, box, 2)) {
          badPages += 1;
          refused += list.length;
          refusedWithRect += list.filter((r) => r.rect).length;
          list.forEach(() => bump(reasonCount, 'could not be placed in the sheet’s own space'));
          console.warn(`[trace] skipped page ${p}: the linework falls outside the page MediaBox — ` +
            `the app and the tracer disagree on the page space, so no shape is stored for it.`);
          progressDone += list.length; tickProgress(`Tracing outlines - ${Math.min(progressDone, progressTotal)} of ${progressTotal} rooms`);
          continue;
        }

        const roomsIn = list.map((r) => ({ id: r.id, at: { x: r.at.x, y: r.at.y }, area: Number(r.area) }));
        // Which lines are the plan's WALLS is decided by result, not by how common a class is: on a real
        // MEP sheet the symbol hatch outnumbered the walls, so "most common class" traced symbols and
        // merged rooms. pickWallLines tries the few most common classes plus every line and keeps
        // whichever verifies the most rooms; the winner's class is named in the status line.
        // The ASYNC tracer does the same maths but yields to the browser between rooms, so this bar
        // actually repaints while a big sheet is being traced.
        const out = await trace.pickWallLinesAsync(segs, {
          box, rooms: roomsIn, denom, imageLines, recoverPrinted: true, pxPerPt: TRACE_PX_PER_PT, thickness: TRACE_THICKNESS, topN: 3,
        }, async (prog) => {
          const frac = prog.total ? Math.min(1, prog.units / prog.total) : 1;
          const shown = Math.min(progressTotal, progressDone + Math.round(frac * (prog.rooms || list.length)));
          planProgressCount(shown, progressTotal, `Tracing outlines - ${shown} of ${progressTotal} rooms`);
          // The text/aria update above is cheap; a full macrotask hop per update is not (hundreds of
          // them add seconds), so the browser is only handed the loop every few updates — still visibly
          // live, and the trace stays close to its un-chunked wall-clock time.
          uiTick += 1;
          if (uiTick % 6 === 0) await yieldToBrowser();
        });
        progressDone += list.length; tickProgress(`Tracing outlines - ${Math.min(progressDone, progressTotal)} of ${progressTotal} rooms`);
        if(byPage.size===1 && out.scaleHint)scaleHint=out.scaleHint;
        winKeys.add(out.key);

        // Before a single outline is written: which of this page's names are ANNOTATION LABELS, not
        // rooms? (js/labelclass.js, decided on this page's own traced regions.) A fitting is never
        // sized and never enters the load, and a fitting that already held an area from an earlier run
        // has it taken back. See planMarkFittings.
        const pageRegions = out.results
          .filter((r) => r && r.ok && Array.isArray(r.rings) && r.rings.length)
          .map((r) => ({ id: r.id, rings: r.rings, closed: true }));
        // EVERY label on this page, not just the rooms being traced: the classifier needs a room's own
        // name to see that a fitting sits inside it, and those rooms are already traced or skipped.
        const allPageRooms = state.rooms.filter((r) => (Number(r.page) || 1) === p
          && r.at && Number.isFinite(r.at.x) && Number.isFinite(r.at.y));
        const fittingIds = await planMarkFittings(pageRegions, allPageRooms, 'trace');

        for (const res of out.results) {
          // The generation is checked at the WRITE, not only at the step's start: byPage's rooms are
          // looked up by id, and the same file hashes to the same ids, so an abandoned run would
          // otherwise write this page's outlines straight onto the drawing that replaced it.
          if (gen != null && gen !== getPlanSetupGen()) return;
          const room = roomById(res.id);
          if (!room) continue;
          allResults.push(res);
          if (fittingIds.has(res.id)) { fittings += 1; continue; }   // a label inside a room is not a room
          if (res.ok && Array.isArray(res.rings) && res.rings.length) {
            const ring = ringFor(res.rings, room.at, trace);
            room.poly = ring.map((pt) => ({ x: round2(pt.x), y: round2(pt.y) }));
            room.polyPage = p;
            room.polyDrawing = plan.drawingId;   // the drawing this outline was traced from
            // the module's own verdict numbers: the traced area the accept rule was judged on
            room.polyArea = round2(Number(res.tracedM2) || 0);
            room.polyRatio = Number((Number(res.ratio) || 0).toFixed(3));
            ratios.push(room.polyRatio);
            accepted += 1;
          } else {
            refused += 1;
            if (room.rect) refusedWithRect += 1;
            bump(reasonCount, traceReasonBucket(res.code));
          }
        }
      }

      planTraceBusy(false);
      renderAll();
      saveSoon();
      if (accepted) track('trace_run');   // an outline was actually stored

      // The implied scale only means something for a region that held exactly ONE label: a region that
      // merged several rooms, or one far larger than any single room, says nothing about the scale.
      // Filtering those out first is what makes the hint point at the real scale instead of at the junk.
      // Categorised by the tracer's stable CODE, never by regex-matching its English sentence.
      const scaleSet = allResults.filter((r) => r
        && !['shared', 'no-region', 'too-big'].includes(r.code));
      const implied = scaleHint || trace.impliedDenom(scaleSet.length >= 5 ? scaleSet : allResults, denom);
      // a small debug handle (same spirit as the viewer's exposed canvas): what the last trace found
      plan.lastTrace = {
        accepted, attempted: withPos.length, denom, implied, keys: [...winKeys],
        reasons: [...reasonCount.entries()],
      };
      const parts = [...reasonCount.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`);
      const few = accepted < Math.max(1, Math.ceil(withPos.length * 0.5));
      const scaleOff = !!(implied && implied.denom && implied.n >= 5
        && Math.abs(implied.denom - denom) / denom > 0.15);
      // Offer the implied scale in the list, so fixing it is one click. Nothing is stored until chosen.
      // Once the button has been used for THIS drawing, never offer it again — a second trace that
      // still disagrees only reports the scale (planShowScaleFix), so the fix cannot loop.
      const fixUsedHere = getScaleFixUsedDrawing() !== undefined
        && sameDrawingKey(getScaleFixUsedDrawing(), plan.drawingId);
      const offered = (scaleOff && !fixUsedHere) ? planOfferScale(implied.denom) : false;
      // ...and put the fix ON the plan panel, next to the button that produced it: the scale list entry
      // alone was easy to miss, and the explanation sat in the upload section (UX review, item 2).
      if (offered) planShowScaleFix({ implied: implied.denom, denom, accepted, attempted: withPos.length });
      else if (!calReported) planHideScaleFix();            // never wipe what the calibration just said

      let msg;
      const noLinework = byPage.size > 0 && emptyPages === byPage.size;
      if (noLinework) {
        msg = 'This drawing has no wall lines for the tracer to read (a scan, or a plan that is text ' +
          'only), so no outline could be stored. ';
      } else if (scaleOff && few) {
        // The honest answer when almost nothing agrees: say what scale the outlines imply and let the
        // user set it. Never quietly retry at another scale — a wrong scale silently changes every area.
        msg = `Only ${accepted} of ${withPos.length} room(s) traced: this drawing's outlines point to about ` +
          `1:${implied.denom} (the middle of ${implied.n} room${implied.n === 1 ? '' : 's'}), but the drawing ` +
          `scale is set to 1:${denom}. Set the drawing scale to 1:${implied.denom} and trace again. ` +
          (offered
            ? `(1:${implied.denom} is now in the drawing-scale list.) `
            : `(The one-click fix was already used for this drawing, so it is not offered again.) `);
      } else {
        msg = `Real outlines for ${accepted} of ${withPos.length} room(s) (traced from the plan's own linework, ` +
          `using ${passLabel(winKeys)}). `;
      }
      if (!scaleOff && few && implied && implied.n >= 5) {
        // Almost nothing was accepted and the rooms that did trace do not agree on one scale either.
        // Say so plainly and point at the scale first — never quietly retry at another one.
        msg += `Almost nothing was accepted, so check the drawing scale first: the rooms that did trace ` +
          `imply a scale between about 1:${implied.p25} and 1:${implied.p75}, against the 1:${denom} in use. `;
      }
      if (refused) {
        // Read forwards, always: "Of the 54 room(s) that got no outline, 0 kept their box (33 share
        // their area with another room, 10 had their name on a wall line)." The old "0 of the 54 kept
        // their box" read backwards and contradicted itself (UX review, item 4).
        const kept = refusedWithRect === refused
          ? `all ${refused} kept their box`
          : `${refusedWithRect} of ${refused} kept their box`;
        msg += `Of the ${refused} room(s) that got no outline, ${kept}` +
          `${parts.length ? ` (${parts.join(', ')})` : ''}. `;
      }
      if (noAt) msg += `${noAt} room(s) the sheet does not name ${noAt === 1 ? 'was' : 'were'} left alone. `;
      if (fittings) {
        // Say it out loud: these got NO area because they are fittings inside a room (MONITOR, SEATING,
        // IN/OUT, COMMISSIONERS' BENCH, WITNESS ...), which is a different thing from a room the tracer
        // could not measure - and an area on one of them would be a wrong area in the load.
        msg += `${fittings} name${fittings === 1 ? '' : 's'} that ${fittings === 1 ? 'is a fitting' : 'are fittings'} ` +
          `inside a room (not a room) ${fittings === 1 ? 'was' : 'were'} left out of the load. `;
      }
      if (emptyPages) msg += `The drawing has no wall lines on ${emptyPages} page(s). `;
      if (badPages) msg += `${badPages} page(s) were skipped: their lines did not sit inside the sheet. `;
      if (accepted) {
        const r = ratios.slice().sort((a, b) => a - b);
        msg += `Traced area against stated: ${fmt(r[0], 2)}× to ${fmt(r[r.length - 1], 2)}× ` +
          `(middle ${fmt(r[Math.floor(r.length / 2)], 2)}×). The load is unchanged.`;
      } else {
        msg += 'No outline was stored, so nothing on the plan changed and the load is unchanged.';
      }
      if(rasterUsed)msg+=' Experimental image tracing used. Check the scale and each outline.';
      setStatus(accepted ? 'ok' : 'warn', msg.replace(/\s+$/, ''), 'plan');
    } finally {
      try { await doc.destroy(); } catch (e) { /* ignore */ }
    }
  } catch (err) {
    console.warn('[trace] tracing failed:', (err && err.message) || err);
    setStatus('err', `Tracing the plan's linework failed (${(err && err.message) || err}). ` +
      `The rooms and the load are unchanged.`, 'plan');
  }
  } finally {
    planProgressHide();
    planTraceBusy(false);
    restoreTraceBtn();
  }
}

/* ---- automatic setup of a freshly opened plan ---------------------------------------------------
 * A first-time visitor should not have to discover "Place all rooms" and "Trace real outlines": once
 * a drawing is loaded AND its rooms exist, the app runs those two steps itself — place first, then
 * trace, then stop. It never runs the area fill (that stays a manual button), never runs before the
 * rooms exist, and never runs when there is no drawing. A drawing whose rooms already carry geometry
 * (a re-load, a restored project, or the user's own work) is left exactly as it is, and a drawing is
 * set up at most once per session. Each step reuses the buttons' own progress bar, busy labels and
 * yielding; on any failure the run simply stops, the manual buttons stay usable and the bar is hidden
 * (every step hides it in its own finally). */

  return { lineSegmentsForPage, segmentsInBox, ringFor, largestRing, traceReasonBucket, bump,
    positionedRooms, drawingBytesForTrace, nextFrame, planTraceBusy, placePlanProgress,
    planProgressShow, planProgressCount, planProgressIndeterminate, planProgressHide,
    planButtonWorking, yieldToBrowser, planTraceOutlines, TRACE_PX_PER_PT, TRACE_THICKNESS,
    yieldChannel, get yieldResolvers() { return yieldResolvers; } };
}

