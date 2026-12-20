import {recoverBlanks} from './boundary-consensus.js';
import { doorwayJoins } from './doorways.js';
import { round2 } from './planview.js';
import { isStairwellName } from './autotrace.js';

// Keep the viewer responsive during rasterization and shared-space splitting.
// Local files and restricted browsers can still use the original in-page tracer.
async function traceCandidate(trace, input, progress) {
  if (typeof Worker !== 'undefined') {
    let worker;
    try {
      worker = new Worker(new URL('./room-trace-worker.js', import.meta.url), {type:'module'});
      const result = await new Promise((resolve, reject) => {
        worker.onerror = worker.onmessageerror = () => reject(new Error('Worker unavailable'));
        worker.onmessage = ({data}) => {
          if (data.progress) progress(data.progress);
          else if (data.error) reject(new Error(data.error));
          else resolve(data.result);
        };
        worker.postMessage(input);
      });
      return result;
    } catch (error) {
      console.warn('Retrying room tracing in the viewer', error);
    } finally {
      worker?.terminate();
    }
  }
  return trace.traceRegionsAsync(input, async step => {
    progress(step);
    if (step.done % 6 === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }, progress);
}

// Area filling owns its undo snapshot and accepts live app callbacks from the plan coordinator.
export function createPlanFillTools(ctx) {
  const { state, el, plan, NON_AC_WORDS, setStatus, renderAll, saveNow, saveSoon, track,
    roomById, planRenderGeometry, planTraceBusy, planButtonWorking, planSyncFillButton: _unused,
    rehydratePositions, planScaleDenom, loadTraceModule, loadAutotraceModule, planMarkFittings,
    planProgressShow, planProgressIndeterminate, nextFrame, drawingBytesForTrace, pdfjs,
    lineSegmentsForPage, segmentsInBox, TRACE_PX_PER_PT, TRACE_THICKNESS,
    planProgressCount, planProgressHide, passLabel } = ctx;
function roomHasArea(r) {
  return Number.isFinite(Number(r && r.area)) && Number(r.area) > 0;
}

/** Named rooms that have no area yet and are not stairwells: the rooms this feature can fill.
 *  Stairwells are never conditioned (the owner's rule), so they are never even offered. */
function fillableRooms() {
  return state.rooms.filter((r) => r && r.name && !r.dimensionHint && !r.unconfirmedLabel && !roomHasArea(r) && !isStairwellName(r.name));
}

/** The words a building-services engineer reads for one autotrace skip code (js/autotrace.js CODES).
 *  Never a count — the count comes from the run itself, never from this table. */
const FILL_REASON_WORDS = {
  shared: 'one outline holds several room names',
  'bad-area': 'the traced shape did not look like a room',
  'no-outline': 'no traced outline contains the name',
  'no-position': 'the plan gives no position for the name',
  open: 'the outline is not closed',
  overlap: 'the outline overlaps another traced outline',
  'on-edge': 'the room name sits on the outline',
  already: 'the room already had an area',
  stairwell: 'a stairwell, which is never cooled',
  unused: 'no room name sits inside the outline',
  'open-plan': 'the room is open to the next space, so its edge is not on the drawing',
  'unnamed-space': 'the room joins a space with no name through a doorway',
  fitting: 'the name is a fitting inside a room, not a room',
};
function fillReasonWords(code) {
  return FILL_REASON_WORDS[code] || 'the outline could not be verified';
}

/** "33 because one outline holds several room names, 2 because the traced shape did not look like a
 *  room." — built from the run's OWN reason counts (never hardcoded), most common first, at most
 *  three named reasons. */
function fillReasonSummary(reasonCount) {
  const entries = [...reasonCount.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '';
  const parts = entries.slice(0, 3).map(([code, n]) => `${n} because ${fillReasonWords(code)}`);
  const rest = entries.slice(3).reduce((a, [, n]) => a + n, 0);
  let s = parts.join(', ');
  if (rest) s += `, ${rest} for other reasons`;
  return s + '.';
}

// The last fill run, for Undo: [{ id, area, include, areaUnknown }]. A single step is enough.
let lastFill = null;

/** Keep the fill buttons honest: offer the control when there are blank named rooms, and enable
 *  Undo only when a fill actually changed something. */
function planSyncFillButton() {
  const btn = el.planFillAreas;
  if (btn) {
    const n = fillableRooms().length;
    btn.dataset.nothingToFill = n ? '0' : '1';
    btn.setAttribute('aria-disabled', n ? 'false' : 'true');
    btn.title = n
      ? `Give ${n} named room${n === 1 ? '' : 's'} an area measured from the plan's own outlines`
      : 'No further rooms are eligible for automatic measurement. Check unresolved labels and dimensions in Rooms.';
  }
  if (el.planFillUndo) el.planFillUndo.disabled = !(lastFill && lastFill.length);
}

/** Undo the last "Fill areas from the drawing": put back exactly the areas (and Include flags) the
 *  fill replaced, and drop the "from the drawing" mark. */
function planUndoFill() {
  if (!lastFill || !lastFill.length) {
    setStatus('warn', 'There is nothing to undo: no areas have been filled from the drawing.', 'plan');
    return;
  }
  const n = lastFill.length;
  for (const s of lastFill) {
    const room = roomById(s.id);
    if (!room) continue;
    if (s.area === null || s.area === undefined) delete room.area; else room.area = s.area;
    if (s.include === undefined) delete room.include; else room.include = s.include;
    if (s.areaUnknown) room.areaUnknown = true; else delete room.areaUnknown;
    for(const [key,value] of Object.entries(s.geometry)){
      if(value===undefined)delete room[key];else room[key]=value;
    }
  }
  lastFill = null;
  renderAll();
  saveNow();
  planSyncFillButton();
  planRenderGeometry();
  setStatus('ok', `Undone: ${n} area${n === 1 ? '' : 's'} put back exactly as they were, ` +
    `and the load is back to what it was.`, 'plan');
}

/** Apply the confident assignments to the rooms, remember the previous values for Undo, and report
 *  honestly what was filled and what was left alone. */
function planApplyFill(assignments, reasonCount, info) {
  const toFill = info.fillable;
  const filled = [];
  for (const [id, a] of assignments) {
    const room = roomById(id);
    if (!room) continue;
    if (roomHasArea(room)) continue;      // paranoid re-check: never overwrite a real area
    filled.push({
      geometry:Object.fromEntries(['poly','polyPage','polyDrawing','polyArea','openArea','areaSource','areaFromDrawing','areaTyped','pendingMeasurement'].map(k=>[k,room[k]])),
      id,
      area: room.area === undefined ? null : room.area,
      include: room.include,
      areaUnknown: room.areaUnknown === true,
    });
    room.area = a.areaM2;
    delete room.areaUnknown;
    delete room.areaTyped;      // the area comes from the drawing now, so edits may follow the shape
    // Mark it so the table can say where the area came from, and so a later run/undo behave.
    room.areaFromDrawing = true;
    room.areaSource = 'drawing';
    // A room with no area was left out of the load. Now it has one, switch it on by the SAME rule the
    // parser uses for a room that HAS an area (so a toilet/stairwell stays out) — otherwise filling
    // areas would change no total at all, which is the whole point of the feature.
    room.include = !info.reviewOnly && !a.review && !NON_AC_WORDS.test(room.name || '');
    if(info.reviewOnly||a.review)room.pendingMeasurement=true;
    // An OPEN AREA: the whole region went to this one name because the drawing does not draw its edge.
    // Recorded on the room so the table can mark it and offer to move the area to another name inside.
    if (a.openArea) room.openArea = a.openArea; else delete room.openArea;
    // EVERY measured area carries the outline it was measured from - a closed room's traced ring as
    // much as an open area's grown boundary. This used to be gated to open areas alone, so an
    // ordinary room got a figure with no geometry behind it: nothing on the drawing to check it
    // against, `reconcile.js` would not count it as measured (it requires the ring), and the
    // bubble-out control had no outline to work from. Stored exactly like a traced outline, so the
    // overlay draws it and the row's shape behaves like any other.
    if (Array.isArray(a.rings) && a.rings.length) {
      const ring = Array.isArray(a.rings[0]) ? a.rings[0] : a.rings;
      if (ring.length > 2) {
        room.poly = ring.map((pt) => ({ x: round2(pt.x), y: round2(pt.y) }));
        room.polyPage = a.page != null ? a.page : (plan.page || 1);
        room.polyDrawing = plan.drawingId;
        room.polyArea = round2(Number(a.areaM2) || 0);
        room.source = room.source || 'label';
      }
    }
  }
  // Only a run that CHANGED something becomes the Undo step. A run that filled nothing must leave the
  // previous Undo intact — otherwise pressing Fill areas a second time (which changes nothing, and says
  // so) silently destroys the user's one chance to put the earlier fill back.
  if (filled.length) lastFill = filled;
  // Remember the state this run finished in, so a repeat press with nothing changed answers at once.
  state.ui.fillSig = planFillSignature();
  renderAll();
  saveNow();
  planSyncFillButton();
  planRenderGeometry();

  if (!filled.length) {
    const why = fillReasonSummary(reasonCount) || 'no blank room matched one closed outline of the plan.';
    track('fill_none');   // the fill ran but filled nothing — a coarse failure signal (js/usage.js)
    setStatus('warn', `No area could be filled from the drawing: ${why} Nothing was changed.`, 'plan');
    return;
  }
  const left = Math.max(0, toFill - filled.length);
  const tail = left > 0 ? ` ${left} left alone — ${fillReasonSummary(reasonCount)}` : '';
  const pages = info.pagesSkipped
    ? ` ${info.pagesSkipped} page(s) had no readable linework.` : '';
  const openNote = info.openAreas
    ? ` ${info.openAreas} of them had no edge drawn on the plan, so the whole area was given to ONE ` +
      `room - open that room's row to move the area to another name inside it.`
    : '';
  if(info.reviewOnly){
    setStatus('warn', `Found ${filled.length} possible room areas at 1:${info.denom}. Check the outlines in Rooms and tick Include in total for each confirmed space.`, 'plan');
    return;
  }
  const pending=[...assignments.values()].filter(a=>a.review).length;
  setStatus('ok', `Filled ${filled.length} area${filled.length === 1 ? '' : 's'} from the drawing ` +
    `(using ${info.passKey === 'mixed' ? 'the plan’s own wall lines' : passLabel([info.passKey])}).${tail}${pages} ` +
    `${pending ? pending+' additional outlines need review and remain excluded.' : 'They now count in the load, except unconditioned spaces.'}${openNote} Undo puts them back.`, 'plan');
}

/** Everything a fill result depends on: the drawing, the scale, and the rooms (name, whether they
 *  already have an area, and the outline/box they use). Two fills with the same signature MUST agree,
 *  so a repeat run with nothing changed cannot find a single new area. */
function planFillSignature() {
  const rooms = (state.rooms || []).map((r) => [
    r.id, r.name || '', Number(r.area) > 0 ? 'A' : '-',
    r.poly ? r.poly.length : 0, r.rect ? 1 : 0, r.include === false ? 0 : 1,
  ].join('|')).join('~');
  return `${plan.drawingId || ''}@${planScaleDenom()}#${rooms}`;
}

/** Read the plan's own linework and give the blank named rooms an area — but only where the match is
 *  unambiguous. Never overwrites an area, never touches a stairwell, never invents a number. */
async function planFillAreas(opts) {
  // A manual press while the automatic setup is running must be a no-op, not a second run.
  if (state.ui.autoSetupBusy && !(opts && opts.__auto)) return;
  if (state.ui.traceBusy) return;
  if (!state.rooms.length) {
    setStatus('warn', 'There are no rooms to fill yet. Load a drawing or add rooms first.', 'plan');
    return;
  }
  const fillable = fillableRooms();
  if (!fillable.length) {
    setStatus('warn', 'No further rooms are eligible for automatic measurement. Review missing areas in Rooms. ' +
      'An area is filled only when a single room name sits inside one closed outline the plan itself draws.', 'plan');
    return;
  }
  if (!plan.viewer || plan.unavailable) {
    setStatus('warn', 'Open a drawing in the plan view first, then fill the blank areas from its outlines.', 'plan');
    return;
  }
  // A fill is DETERMINISTIC for a given drawing, scale and set of rooms: re-running it with nothing
  // changed in between cannot find one new area. Saying so at once beats spending the same minutes to
  // learn the same thing — "a second press must say there is nothing left rather than pretend to work".
  if (state.ui.fillSig && state.ui.fillSig === planFillSignature()) {
    setStatus('warn', 'Nothing was changed since the last fill, so no new area could be measured from ' +
      'the drawing. Move a room, redraw its shape or change the scale first, then fill again.', 'plan');
    return;
  }

  planTraceBusy(true);
  const restoreFillBtn = planButtonWorking(el.planFillAreas, 'Filling…');
  try {
    // A project saved before the parser recorded WHERE the sheet names each room has no `at`; recover
    // the positions exactly like Place all rooms / Trace real outlines do.
    if (!state.rooms.some((r) => r.at && Number.isFinite(r.at.x) && Number.isFinite(r.at.y))) {
      const n = await rehydratePositions();
      if (n) saveSoon();
    }

    let denom = planScaleDenom();
    let trace, auto;
    try { trace = await loadTraceModule(); } catch (err) { setStatus('err', (err && err.message) || String(err), 'plan'); return; }
    try { auto = await loadAutotraceModule(); } catch (err) { setStatus('err', (err && err.message) || String(err), 'plan'); return; }

    // NOT planHideScaleFix() here: the banner is what the calibration READ OFF THE SHEET, and filling
    // areas has nothing to do with the scale. Hiding it erased the very message the user needs (a fill
    // runs right after the automatic trace, so the scale line vanished as soon as the app corrected a
    // wrong scale - a silent correction). It is cleared where it belongs: clearing the trace, and a
    // different drawing.
    setStatus(null, "Reading the plan's linework to fill the blank areas… this can take a few seconds on a big sheet.", 'plan');
    planProgressShow('Filling areas from the drawing');
    planProgressIndeterminate('Filling areas from the drawing - preparing…');
    await nextFrame();

    try {
      const rec = await drawingBytesForTrace();
      if (!rec) {
        setStatus('warn', 'The drawing is not kept in this browser any more, so its linework cannot be read. ' +
          'Upload it again and try.', 'plan');
        return;
      }
      const doc = await pdfjs.getDocument({ data: rec.bytes.slice(0), verbosity: 0 }).promise;
      try {
        const autoRun=!!opts?.__auto;
        const drawing=plan.drawingId;
        if(autoRun){
          const cal=await ctx.planCalibrateScale(pdfjs,doc,trace);
          if(!opts.current() || drawing!==plan.drawingId)return;
          if(!cal?.denom || ['none','conflict'].includes(cal.confidence)){
            setStatus('warn','Check the drawing scale before using Fill areas. No areas were changed.','plan');
            return;
          }
          const changed=denom!==cal.denom;
          if(changed)ctx.applyDetectedScale(cal.denom);
          denom=planScaleDenom();
          ctx.planShowScaleConfidence(cal,changed);
        }
        const fillIds = new Set(fillable.map((r) => r.id));
        const pages = [...new Set(fillable.map((r) => Number(r.page) || 1))].sort((a, b) => a - b);
        const assignments = new Map();     // roomId -> { areaM2, regionId }
        const reasonCount = new Map();
        let fittingIds = null;             // annotation labels this pass classified (own reason)
        let pagesRead = 0, pagesSkipped = 0, regionsTotal = 0, passKey = null;

        // Progress in ROOMS to fill, across pages; a skipped page still advances the count.
        const progTotal = fillable.length;
        let progDone = 0;
        const runTrace = (input, progress) => traceCandidate(trace, input, progress);
        const fillOnPage = (pno) => state.rooms.filter((r) => (Number(r.page) || 1) === pno && fillIds.has(r.id)).length;
        const tickFill = () => planProgressCount(progDone, progTotal,
          `Filling areas from the drawing - ${Math.min(progDone, progTotal)} of ${progTotal} rooms`);

        for (const p of pages) {
          if (p < 1 || p > doc.numPages) { pagesSkipped += 1; progDone += fillOnPage(p); tickFill(); continue; }
          if(autoRun && !opts.current())return;
          const pg = await doc.getPage(p);
          if(autoRun){
            const {scaleTextEstimate}=await import('./scalecal.js');
            const scales=scaleTextEstimate((await pg.getTextContent()).items).values;
            if(!scales.length || scales.some(n=>n!==denom)){pagesSkipped++;continue;}
          }
          const v = pg.view;
          const box = { x0: v[0], y0: v[1], x1: v[2], y1: v[3] };
          const opList = await pg.getOperatorList();
          let segs = lineSegmentsForPage(opList.fnArray, opList.argsArray, pdfjs.OPS, trace);
          if(trace.visibleStrokes && !segmentsInBox(segs,box,2)){
            const visible=trace.visibleStrokes(segs,box);
            if(visible.length>=segs.length*.75)segs=visible;
          }
          if (!segs.length || !segmentsInBox(segs, box, 2)) { pagesSkipped += 1; progDone += fillOnPage(p); tickFill(); continue; }

          // EVERY room on the page goes in, not only the blank ones: "exactly one name inside the
          // outline" must be judged against every name, so a region holding a blank room AND a named
          // room is refused (shared) rather than wrongly handed to the blank one.
          const pageRooms = state.rooms.filter((r) => (Number(r.page) || 1) === p);
          const pageFillCount = pageRooms.filter((r) => fillIds.has(r.id)).length;
          const roomInput = pageRooms.map((r) => ({
            id: r.id, name: r.name, at: r.at,
            area: roomHasArea(r) ? Number(r.area) : null,
            include: r.include,
          }));

          // Try the few most common line classes plus every line and keep whichever fills the most
          // blank rooms — the same by-result choice the outline tracer makes (on a real MEP sheet the
          // symbol hatch can outnumber the walls).
          const cands = trace.styleCounts(segs).slice(0, 3)
            .map(([key]) => ({ key, segs: trace.filterByStyle(segs, key) }));
          if(!cands.some(c=>c.segs.length===segs.length)) cands.push({ key: 'all lines', segs });
          // On colour-zoned drawings, furniture and lettering split the
          // all-lines flood into fragments. Test the filled space perimeters.
          const zones=segs.filter(s=>s.zone);
          if(zones.length>=12 && zones.length<segs.length)cands.push({key:'colour zones',segs:zones,zones:true});
          // Reserve a pass for door gaps and two independent boundary checks.
          // These are work estimates, never a count of successfully measured rooms.
          // The two lower-resolution checks skip splitting shared spaces.
          const checkWeight = .15;
          const mainPasses = cands.length + 1;
          const passBudget = mainPasses + 2*checkWeight;
          const report = (pass, step, checking=false) => {
            const fraction = step.total ? step.done / step.total : 0;
            const outline = step.phase === 'outline';
            const within = (outline ? .20 + .80*fraction : .20*fraction) * (checking ? checkWeight : 1);
            const done = progDone + pageFillCount*(pass+within)/passBudget;
            const task = checking ? 'Checking room boundaries' :
              outline ? 'Tracing room outlines' : 'Finding enclosed areas';
            const detail = checking ? 'Comparing possible walls around doorways.' :
              outline ? 'Separating connected spaces and measuring their areas.' :
              'Following wall lines around the room labels.';
            planProgressCount(done, progTotal, 'Page '+p+' · '+detail, task);
          };
          let best = null;
          for (let ci = 0; ci < cands.length; ci += 1) {
            const c = cands[ci];
            report(ci, {done:0, total:1});
            // Retry only the strongest style once. Keep the original result
            // unless additional assignments preserve already measured rooms.
            const regions = (await runTrace({
              segments: c.segs, box, rooms: roomInput, denom,
              pxPerPt: TRACE_PX_PER_PT, thickness: TRACE_THICKNESS,
              closeGaps: c.zones ? 0 : trace.RECOMMENDED_CLOSE_GAPS,
              rejectSheetFrame: true,
              splitShared: !c.zones,   // SPLITSHARED-ON: split a region holding several names at its door-width necks; unnamed halls go to nobody (js/splitregion.js)
            }, step => report(ci, step))).regions;
            // An ANNOTATION LABEL inside a room must not take the room's area: classify this pass's own
            // regions first (js/labelclass.js). subZoneIds belongs INSIDE `options` - a top-level key is
            // silently ignored by js/autotrace.js, which reads p.options.subZoneIds. Without this a
            // region holding a real room plus its fittings (MONITOR, SEATING, ESCAPE ONLY ...) is refused
            // as `shared` and the whole room is lost - the biggest single reason a real sheet comes back
            // with almost no areas.
            // An OPEN AREA (js/trace.js, source 'open-area') is a region whose edge the drawing does not
            // draw: ONE name holds the whole area, and the user can move it to another of the names
            // inside. It must NOT go through the matcher - the matcher decides by "exactly one name
            // inside", and such a region holds several by construction, so it would refuse the area AND
            // veto neighbours that really did trace (measured: 21 -> 18 areas, every loss refused as
            // `overlap`). It is applied directly below instead: counted once, under one name.
            const openAreaRegions = regions.filter((r) => r.source === 'open-area' && r.roomId != null);
            const matchRegions = openAreaRegions.length ? regions.filter((r) => r.source !== 'open-area') : regions;
            const subZoneIds = await planMarkFittings(matchRegions, pageRooms, 'fill');
            fittingIds = subZoneIds;
            const out = auto.matchRoomsToRegions({ rooms: roomInput, regions: matchRegions, options: { subZoneIds } });
            const n = out.assignments.filter((a) => fillIds.has(a.roomId)).length;
            const trial = { key:c.key, regions, out, n, segs:c.segs, subZoneIds };
            if(c.zones){
              if(n>=Math.max(4,pageFillCount*.5,best.n*.75)){
                best={...trial,review:true};
                continue;
              }
              const joins=doorwayJoins(best.segs,denom);
              if(joins.length && best.n<pageFillCount)cands.push({key:best.key,segs:best.segs.concat(joins),retry:true});
              continue;
            }
            if (c.retry) {
              const byRoom = new Map(out.assignments.map(a=>[a.roomId,a.areaM2]));
              const stable = best.out.assignments.every(a=>
                Math.abs(byRoom.get(a.roomId)/a.areaM2-1) <= .02);
              const preserved = best.regions.filter(r=>r.source==='open-area').every(r=>
                regions.some(q=>q.source==='open-area' && q.roomId===r.roomId &&
                  Math.abs(q.areaM2/r.areaM2-1)<=.02));
              if (stable && preserved && n>best.n) best=trial;
            } else {
              if (!best || n>best.n) best=trial;
              if (ci===cands.length-1 && best.n<pageFillCount) {
                const joins=doorwayJoins(best.segs,denom);
                if (joins.length) cands.push({key:best.key,segs:best.segs.concat(joins),retry:true});
              }
            }
          }
          fittingIds = best.subZoneIds;
          pagesRead += 1;
          regionsTotal += best.regions.length;
          if (!passKey) passKey = best.key;
          else if (passKey !== best.key) passKey = 'mixed';

          const assignBy = new Map(best.out.assignments.map((a) => [a.roomId, a]));
          const regionById = new Map((best.regions || []).map((rg) => [rg.id, rg]));
          const eligible=new Set(roomInput.filter(r=>fillIds.has(r.id)&&(!assignBy.has(r.id)||best.key==="all lines")&&!fittingIds?.has(r.id)).map(r=>r.id));
          const extra=eligible.size && trace.wallRuns ? await recoverBlanks({
            eligible,rooms:roomInput,box,denom,trace,auto,segments:segs,
            blocked:best.regions.filter(r=>r.source==='open-area')
              .concat(best.out.assignments.map(a=>({owner:a.roomId,rings:regionById.get(a.regionId)?.rings})))
              .concat(pageRooms.filter(r=>r.poly?.length).map(r=>({rings:[r.poly]}))),
            runTrace, tick:(step,index)=>report(mainPasses+index*checkWeight,step,true)
          }) : new Map();
          progDone += pageFillCount; tickFill();
          const skipBy = new Map(best.out.skipped.filter((s) => s.kind === 'room').map((s) => [s.id, s.code]));
          for (const r of pageRooms) {
            if (!fillIds.has(r.id)) continue;
            if(extra.has(r.id)){
              assignments.set(r.id,{...extra.get(r.id),regionId:'review-'+r.id,page:p,review:true});
              continue;
            }
            const a = assignBy.get(r.id);
            if (a) {
              // The matcher's assignment carries the figure and a region id but NOT the geometry; the
              // region itself does (js/trace.js gives every region `rings` + `polygon`). Carry it here
              // so the fill can store the boundary the figure came from, exactly as an open area does.
              const rg = regionById.get(a.regionId);
              assignments.set(r.id, {
                areaM2: a.areaM2, regionId: a.regionId, review:best.review,
                rings: rg && rg.rings, poly: (rg && rg.polygon) || null, page: p,
              });
              continue;
            }
            // An ANNOTATION LABEL is not a room that could not be measured - it is a fitting inside a
            // room (MONITOR, SEATING, IN/OUT, COMMISSIONERS' BENCH ...). Counting those as "could not
            // be verified" told the user nothing; they get their own words.
            if (fittingIds && fittingIds.has(r.id)) {
              reasonCount.set('fitting', (reasonCount.get('fitting') || 0) + 1);
              continue;
            }
            const code = skipBy.get(r.id) || 'no-outline';
            reasonCount.set(code, (reasonCount.get(code) || 0) + 1);
          }

          // ---- open areas: the whole area, counted ONCE, under one name the user can change --------
          // `best` is this PAGE's pass, so this must stay inside the page loop. A real measurement always
          // wins over the fallback (the `assignments.has` guard), and the names inside the area ride along
          // on the room so the table can offer to move the area to another of them.
          // The head must be a ROOM, never an annotation label: MONITOR/SEATING/BENCH are fittings, not
          // spaces that get cooled (they were the whole of fix #1). A fitting was chosen as the head of
          // one open area and got an area of its own that way - prefer the largest name inside the area
          // that is not a fitting, and ignore a region with no usable figure at all.
          const isFit = (id) => {
            const rr = roomById(id);
            return !!(rr && rr.subZone) || !!(fittingIds && fittingIds.has(id));
          };
          for (const r of (best.regions || [])) {
            if (r.source !== 'open-area' || !(Number(r.areaM2) > 0)) continue;
            const insideList = (r.openArea && r.openArea.inside) || [];
            const pick = insideList.filter((x) => x.id != null && !isFit(x.id))
              .sort((a, b) => (b.areaM2 || 0) - (a.areaM2 || 0))[0];
            const targetId = (r.roomId != null && !isFit(r.roomId)) ? r.roomId : (pick && pick.id);
            // A sheet frame can enclose an entire page of unrelated labels.
            // Never treat that background as one open-plan room.
            const pageArea = trace.pt2ToM2((box.x1-box.x0)*(box.y1-box.y0),denom);
            if (r.areaM2 > pageArea*.60 && insideList.length >= 4) continue;
            if (targetId == null || !fillIds.has(targetId) || assignments.has(targetId)) continue;
            assignments.set(targetId, {
              areaM2: round2(r.areaM2), regionId: r.id,
              // The OUTLINE travels with the area. Without it the row had a figure but nothing on the
              // drawing: the trace path is what stores outlines, and it drops these regions (their own
              // verdict is a refusal), so an open area was "detected" with no boundary drawn - reported
              // from real use ("the lobby is now detected but it's not tracing the actual boundaries").
              rings: r.rings, page: p,
              openArea: { ...(r.openArea || {}), areaM2: round2(r.areaM2), roomId: targetId },
            });
          }
        }

        const openAreas = [...assignments.values()].filter((a) => a.openArea).length;

        if(drawing!==plan.drawingId || denom!==planScaleDenom() || (autoRun && !opts.current()))return;
        planApplyFill(assignments, reasonCount, {
          reviewOnly:autoRun,
          fillable: fillable.length, pagesRead, pagesSkipped, regionsTotal, passKey, denom, openAreas,
        });
      } finally {
        try { await doc.destroy(); } catch (e) { /* ignore */ }
      }
    } catch (err) {
      console.warn('[fill] filling areas failed:', (err && err.message) || err);
      setStatus('err', `Filling the areas from the drawing failed (${(err && err.message) || err}). ` +
        `The rooms and the load are unchanged.`, 'plan');
    }
  } finally {
    planProgressHide();
    planTraceBusy(false);
    restoreFillBtn();
  }
}

/** A level for a room drawn on page N: the levels the parser found, in the order it found them,
 *  usually correspond to the pages in order. Best effort — the user can retype it in the editor. */
  return { roomHasArea, fillableRooms, FILL_REASON_WORDS, fillReasonWords, fillReasonSummary, planSyncFillButton,
    planUndoFill, planApplyFill, planFillSignature, planFillAreas,
    get lastFill() { return lastFill; },
    clearUndo: () => { lastFill = null; } };
}
