import { areaFromRect, roomFromRect, round2, isDrawnRoom, isPlacedRoom } from './planview.js';
import { polyAreaM2, ringIsUsable, ringBBox, roundRing } from './polyshape.js';

// Hand-drawn and attached shapes share the same live plan state and app callbacks.
export function createPlanShapeTools(ctx) {
  const { state, plan, roomDenom, roomById, planScaleDenom, setStatus, renderAll, saveSoon, saveNow,
    normalizeRoom, undoBegin, undoCommit, undoPush, addRooms, newId, el, closeDetail,
    ensureTableRoom, ensureUndoDeleteButton, $, esc, pickerRooms, roomOptionLabel, openDetail,
    planHideScaleFix, fmt, drawingBytesForTrace, loadTraceModule, pdfjs, planTraceBusy,
    planButtonWorking, planProgressShow, planProgressIndeterminate, nextFrame,
    planProgressCount, planProgressHide, planSync, planRenderGeometry, planLevelForPage,
    lineSegmentsForPage, segmentsInBox, TRACE_PX_PER_PT, TRACE_THICKNESS, ringFor, passLabel,
    planSetMode, planSelectRoom, NON_AC_WORDS, isDrawnRoom, isPlacedRoom } = ctx;
function areaIsTyped(room) {
  return !!(room && room.areaTyped);
}

/** A room the user drew by hand: source 'drawn' plus a poly ring. */
function isDrawnPolyRoom(room) {
  return !!(room && room.source === 'drawn' && Array.isArray(room.poly) && room.poly.length > 2);
}

/** Does this room carry geometry on the plan — a ring (traced, drawn, or a converted polygon) or a
 *  box (placed or hand-drawn)? A converted polygon owns its shape through the RING and carries no
 *  `rect`, so planview.isDrawnRoom() alone would miss it; this is the single "has a shape on the plan"
 *  test the box-based paths use. */
function roomHasShape(room) {
  if (!room) return false;
  if (Array.isArray(room.poly) && room.poly.length > 2) return true;
  return !!(room.rect && typeof room.rect.x === 'number');
}

/** A room's shape as a closed ring, whichever kind it carries: a traced/drawn OUTLINE (room.poly) or a
 *  PLACED BOX (room.rect - the locator "Place all rooms" centres on the point that names the room and
 *  sizes back from its own area). The shape link tested room.poly only, so a room carrying a box showed
 *  no link at all, and both of the link's actions returned early on `!room.poly` - reporting "no row"
 *  for a room that has a row AND a shape on the sheet. */
function shapeRing(room) {
  if (room && Array.isArray(room.poly) && room.poly.length > 2) {
    const ring = room.poly.filter((q) => q && Number.isFinite(Number(q.x)) && Number.isFinite(Number(q.y)));
    return ring.length > 2 ? ring.map((q) => ({ x: Number(q.x), y: Number(q.y) })) : null;
  }
  const rc = room && room.rect;
  if (rc && Number.isFinite(Number(rc.x)) && Number.isFinite(Number(rc.y))
      && Number.isFinite(Number(rc.w)) && Number.isFinite(Number(rc.h))) {
    const x = Number(rc.x), y = Number(rc.y), w = Number(rc.w), h = Number(rc.h);
    return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  }
  return null;
}

/** The page a room's shape sits on, for either kind of shape. */
function shapePage(room) {
  if (!room) return plan.page || 1;
  if (Array.isArray(room.poly) && room.poly.length > 2) {
    return room.polyPage != null ? room.polyPage : (plan.page || 1);
  }
  if (room.rect && room.rect.page != null) return room.rect.page;
  return plan.page || 1;
}

/** Write a ring onto a room: the ring, its page, and a bounding-box rect — so every existing "this
 *  room has geometry on the plan" path (hints, place-all, the table badge) keeps working. The ring is
 *  what the overlay draws and hit-tests; the rect is only its box. NEVER touches `source`: a traced
 *  outline stays traced. */
function setRoomRing(room, ring, page) {
  const hadRing = Array.isArray(room.poly) && room.poly.length > 2;
  const pts = roundRing(ring);
  room.poly = pts;
  room.polyPage = page != null ? page : (room.polyPage || plan.page || 1);
  room.polyDrawing = plan.drawingId;   // this ring is measured on the drawing now loaded
  // A room whose shape is a RING owns it through the ring: it must not ALSO grow a `rect`. A bounding
  // box on a polygon is a lie about the shape, and rewriting it on every vertex drag would resurrect a
  // rectangle behind the polygon that a later corner gesture could act on. So the box is written only
  // when this call GIVES the room its first ring (a trace, a hand-drawn shape, a shape moved onto it) —
  // the box-based paths (isDrawnRoom, place-all) still recognise that room. A room that already had a
  // ring (a converted polygon's vertex/edge edit) keeps whatever box state it has: none, for a
  // conversion, which drops the box on release (planConvertRectToPoly).
  if (hadRing) return;
  const bbox = ringBBox(pts);
  if (bbox) {
    room.rect = {
      page: room.polyPage, x: round2(bbox.x), y: round2(bbox.y),
      w: round2(bbox.w), h: round2(bbox.h),
    };
    room.rectDrawing = plan.drawingId;
  }
}

/** The area (m²) a hand-drawn room's own ring represents at its own drawing scale. */
function drawnPolyArea(room) {
  return round2(polyAreaM2(room.poly, roomDenom(room)));
}

/** The area (m²) a room's ring represents, but ONLY when that ring is a usable room shape — 3+ points,
 *  simple (non-self-intersecting) and more than a speck of paper, the same rule the shape tool refuses
 *  a nonsense draw with (polyshape.ringIsUsable). A degenerate ring returns null so that NO path can
 *  write an area of 0 or NaN from it: the caller keeps the room's previous area and says the shape is
 *  unusable. Traced outlines and hand-drawn shapes go through the ONE shoelace (polyshape.polyAreaM2). */
function ringAreaIfUsable(room) {
  const ring = room && room.poly;
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const denom = roomDenom(room);
  if (!ringIsUsable(ring, denom)) return null;
  const area = polyAreaM2(ring, denom);
  return Number.isFinite(area) && area > 0 ? round2(area) : null;
}

/** A BOX becoming a POLYGON. The overlay reports the ring (the four corners plus the vertex inserted
 *  when an edge middle was dragged) in PDF space; this writes it the way every other outline is
 *  stored: `poly` + `polyPage` + `polyDrawing`, so the overlay draws/hit-tests/moves it as a polygon
 *  and the drawing tag keeps it on the sheet it was measured on. `final` is false while the drag is
 *  live — then the box is KEPT, so Escape leaves the room untouched; on release the box is dropped.
 *  AREA (the rule planDetachShape/planCommitShape use): the new shape's area replaces the room's ONLY
 *  when that area already came FROM a shape (areaFromDrawing, or a room the user drew); a typed or
 *  placed area is never overwritten. */
function planConvertRectToPoly(room, ring, page, final) {
  const denom = roomDenom(room);
  room.poly = roundRing(ring);
  room.polyPage = page != null
    ? page
    : (room.polyPage || (room.rect && room.rect.page) || plan.page || 1);
  room.polyDrawing = plan.drawingId;
  if (!final) return;                 // live drag: the box stays, so an abandoned drag changes nothing
  delete room.rect;
  delete room.rectDrawing;
  // AREA rule: the new shape's area replaces the room's ONLY when that area came FROM a shape
  // (areaFromDrawing, or a room the user drew) AND the user did not type it. A typed area is the
  // owner's own measurement and is NEVER silently replaced by a geometry edit — the opposite direction
  // from a row that GIVES its shape away, which blanks the area that shape was providing.
  if (!areaIsTyped(room) && (room.areaFromDrawing || room.source === 'drawn')) {
    room.source = 'drawn';            // it now owns its area through the ring (vertex edits follow)
    room.scaleDenom = denom;
    room.area = round2(polyAreaM2(room.poly, denom));
    room.areaFromDrawing = true;
    delete room.areaUnknown;
  }
}

/** The ring is stored, pending the user's choice in the chooser. */
let pendingShape = null;   // { ring:[{x,y}], page }

/** A shape closed in the overlay: refuse a nonsense one, otherwise ask what room it belongs to. */
/**
 * BUBBLE IT OUT TO THE WALLS. The user draws a rough outline of a space; this floods the free space from
 * inside that outline until the drawing's own walls stop it (js/trace.js growToWalls) and keeps the
 * result as the room's outline and area. The user says WHICH space, the drawing says where its edges are.
 *
 * The same line classes the tracer tries are tried here, so a fit agrees with the rest of the app: a
 * class that reached a wall beats one that only ran out of bubble distance, and then area wins. A space
 * the drawing leaves OPEN cannot reach a wall in every direction: the flood stops at FIT_BUBBLE_M from
 * the user's own outline, and the message says so plainly rather than pretending it found the edge.
 */
const FIT_BUBBLE_M = 2.5;     // how far beyond the user's rough outline the flood may run
const FIT_PRUNE_M = 0.5;      // a lobe thinner than this (a tongue through a doorway) is dropped

async function planFitShapeToWalls(roomId) {
  const room = roomById(roomId);
  if (!room) return;
  if (!Array.isArray(room.poly) || room.poly.length < 3) {
    setStatus('warn', 'This row has no outline to start from. Draw one roughly over the space first — ' +
      'then bubble it out to the walls.', 'plan');
    return;
  }
  const rec = await drawingBytesForTrace();
  if (!rec) {
    setStatus('warn', 'The drawing is not kept in this browser any more, so its linework cannot be read. ' +
      'Upload it again and try.', 'plan');
    return;
  }
  // js/trace.js is loaded on demand (a build without it still runs the calculator), so take it here
  // rather than assuming a module-level name: without this the handler threw "trace is not defined".
  const trace = await loadTraceModule();
  const denom = roomDenom(room);
  const page = Number(room.polyPage) || 1;
  const jx = room.poly.reduce((s, q) => s + q.x, 0) / room.poly.length;
  const jy = room.poly.reduce((s, q) => s + q.y, 0) / room.poly.length;
  const before = Number(normalizeRoom(room, state.project).area) || 0;
  setStatus('info', `Bubbling ${room.name || 'the shape'} out to the walls…`, 'plan');
  const doc = await pdfjs.getDocument({ data: rec.bytes.slice(0), verbosity: 0 }).promise;
  let best = null;
  try {
    if (page < 1 || page > doc.numPages) {
      setStatus('warn', `That outline is on page ${page}, which this drawing does not have.`, 'plan');
      return;
    }
    const pg = await doc.getPage(page);
    const v = pg.view;
    const box = { x0: v[0], y0: v[1], x1: v[2], y1: v[3] };
    const opList = await pg.getOperatorList();
    const segs = lineSegmentsForPage(opList.fnArray, opList.argsArray, pdfjs.OPS, trace);
    if (!segs.length) {
      setStatus('warn', 'This page has no wall lines, so there is nothing to bubble out to.', 'plan');
      return;
    }
    const keys = trace.styleCounts(segs).slice(0, 3).map(([key]) => key);
    keys.push('all lines');
    for (const key of keys) {
      const list = key === 'all lines' ? segs : trace.filterByStyle(segs, key);
      if (!list.length) continue;
      const out = trace.growToWalls({
        segments: list, box, pxPerPt: TRACE_PX_PER_PT, thickness: TRACE_THICKNESS, denom,
        closeGaps: 6, poly: room.poly.map((q) => ({ x: q.x, y: q.y })),
        bubbleM: FIT_BUBBLE_M, pruneM: FIT_PRUNE_M,
      });
      if (!out || !Array.isArray(out.rings) || !out.rings.length) continue;
      const score = (out.grewTo === 'walls' ? 1e9 : 0) + out.areaM2;
      if (!best || score > best.score) best = { key, out, score };
    }
  } finally {
    if (doc && typeof doc.destroy === 'function') doc.destroy();
  }
  if (!best) {
    setStatus('warn', 'There is no free space inside that outline to bubble out into — it is sitting on ' +
      'the drawing\'s walls. Draw it a little inside the room and try again.', 'plan');
    return;
  }
  const raw = best.out.rings;
  const ring = ringFor(raw, { x: jx, y: jy }, trace);
  if (!Array.isArray(ring) || ring.length < 3) {
    setStatus('warn', 'The flood found only walls around that outline, so there is no shape to keep.', 'plan');
    return;
  }
  const areaM2 = round2(trace.pt2ToM2(trace.outlineAreaPt2(raw), denom));
  const islands = Math.max(0, raw.length - 1);
  undoPush('Bubbled the shape out to the walls');
  planSync();
  room.source = 'traced';
  setRoomRing(room, ring, page);
  room.area = areaM2;
  room.scaleDenom = planScaleDenom();
  delete room.areaTyped;          // the traced shape provides the area from now on
  delete room.areaUnknown;
  delete room.openArea;           // it has an edge of its own now, so it is no longer an open area
  delete room.polyRatio;
  renderAll();
  saveNow();
  planRenderGeometry();
  const delta = round2(areaM2 - before);
  // Say what actually happened. `grewTo: 'walls'` means the flood was stopped by a wall on every side.
  // Otherwise some of it ran out - through a door the gap-closer did not seal, or through an opening the
  // drawing really leaves open - and the prune cut that escaped part back (leakedM2 says how much).
  const leaked = Number(best.out.leakedM2) || 0;
  const hit = best.out.grewTo === 'walls'
    ? 'it reached the walls on every side'
    : `it reached its walls, and the part that ran out through an opening was trimmed ` +
      `(${fmt(leaked, 2)} m² trimmed, at most ${fmt(FIT_BUBBLE_M, 1)} m past your outline)`;
  setStatus(before > 0 ? 'ok' : 'info',
    `${room.name || 'Room'}: bubbled out to the walls — ${fmt(areaM2, 2)} m² ` +
    `(${delta >= 0 ? '+' : ''}${fmt(delta, 2)} m² vs before), ${hit}. ` +
    `Traced from ${passLabel([best.key])}` +
    (islands ? `, and ${islands} island${islands === 1 ? '' : 's'} inside it (shafts, courtyards) ` +
      'are kept out of the area' : '') +
    '. Undo puts the outline you drew back.', 'plan');
}

function planDrawShape(ring, info) {
  const page = (info && info.page) || plan.page || 1;
  const denom = planScaleDenom();
  if (!ringIsUsable(ring, denom)) {
    setStatus('warn', 'That shape cannot be used: its lines cross each other, or it encloses almost ' +
      'no area. Please draw it again.', 'plan');
    return;
  }
  // A previous shape still waiting for a choice is kept as a new room (the tool's normal behaviour)
  // before the new one takes the chooser.
  if (pendingShape) planCommitShape(null);
  pendingShape = { ring: roundRing(ring), page };
  // The overlay threw its draft away when the shape closed, so hand it back as a PENDING ring: the user
  // has to pick which room this shape belongs to, and choosing blind is how the wrong room gets sized.
  if (plan.overlay && typeof plan.overlay.setPendingRing === 'function') {
    plan.overlay.setPendingRing(pendingShape.ring, pendingShape.page);
  }
  planShowShapeChooser();
  planSync();   // the hint must describe the CHOICE now, not the drawing tool
}

/** Fill and show the "This shape is room:" chooser near the plan. */
function planShowShapeChooser() {
  if (!el.planShapeAssign || !pendingShape) return;
  el.planShapeAssignRoom.innerHTML = '<option value="">(new room)</option>' +
    pickerRooms(null)
      .map((r) => `<option value="${esc(r.id)}">${esc(roomOptionLabel(r, { areaFallback: false }))}</option>`)
      .join('');
  if(el.planShapeAssignClose)el.planShapeAssignClose.title='Keep as a new room';
  el.planShapeAssignRoom.value = '';
  el.planShapeAssign.classList.remove('hidden');
  if (plan.overlay) plan.overlay.render();
  try { el.planShapeAssign.scrollIntoView({ block: 'nearest' }); } catch (err) { /* older browsers */ }
}

function planHideShapeChooser() {
  if (el.planShapeAssign) el.planShapeAssign.classList.add('hidden');
}

/**
 * Apply the pending shape. `roomId` = an existing row to give the shape to; empty/null = make a NEW
 * room (also what a dismiss does, exactly like the plain tool). Assigning sets the room's area to the
 * ring's shoelace area, so the table, the totals, the CSV and the report all move with it.
 */
function planCommitShape(roomId) {
  if (!pendingShape) return;
  if(pendingShape.picked){
    if(roomId==='__pending__'){
      setStatus('warn','Choose an existing room or explicitly select a new room.','plan');
      el.planShapeAssignRoom.focus();
      return;
    }
    if(roomId==null || pendingShape.page!==plan.page || pendingShape.denom!==planScaleDenom()){
      pendingShape=null;
      planHideShapeChooser();
      plan.overlay?.clearPendingRing?.();
      plan.overlay?.render();
      planSync();
      setStatus('warn','Boundary discarded. No area changed.','plan');
      return;
    }
    if(roomId && !roomById(roomId))return;
    if(roomId && Number(roomById(roomId).area)>0 &&
      !window.confirm('Replace the existing area and outline for this room?'))return;
  }
  undoPush(roomId ? 'drawing that shape onto a row' : 'drawing a new room');
  const shape = pendingShape;
  pendingShape = null;
  planHideShapeChooser();
  // The choice is made: the ring is now the room's own geometry (drawn as a normal room) or it is gone,
  // so the pending preview must not linger.
  if (plan.overlay && typeof plan.overlay.clearPendingRing === 'function') plan.overlay.clearPendingRing();
  planSync();
  const room = roomId ? roomById(roomId) : null;
  if (room) {
    const before = Number(normalizeRoom(room, state.project).area) || 0;
    room.source = 'drawn';
    room.scaleDenom = planScaleDenom();
    setRoomRing(room, shape.ring, shape.page);
    if(shape.picked){
      room.include=false;
      room.pendingMeasurement=true;
      room.areaSource=shape.scan?'scan':'picked';
    }
    room.area = drawnPolyArea(room);
    delete room.areaTyped;      // the drawn shape now provides the area: edits follow the shape again
    delete room.areaUnknown;
    renderAll();
    saveNow();
    planRenderGeometry();
    const delta = round2(room.area - before);
    if(shape.picked)setStatus('warn','Check the proposed area in Rooms before including it in the load.','plan');
    else setStatus('ok', `${room.name || 'Room'} was given the drawn shape: its area is now ` +
      `${fmt(room.area, 1)} m² (${delta >= 0 ? '+' : ''}${fmt(delta, 1)} m²), and the load has ` +
      `changed with it. Its shape now comes from the drawing.`, 'plan');
    planSetMode('select');       // hand the user the new geometry, ready to reshape
    planSelectRoom(room);
    return;
  }
  planCreateShapeRoom(shape);
}

/**
 * Take the shape off a row, leaving the room as a plain typed one. The area cannot stay as if the shape
 * were still there: an area that came from the drawing goes back to "unknown" so the load stops counting
 * a figure nothing supports.
 */
function planDetachShape(roomId) {
  const room = roomById(roomId);
  if (!room || !roomHasShape(room)) return;        // a placed box is a shape too, not only an outline
  undoPush('removing a shape from its row');
  // Was the AREA measured FROM this shape? A ring is the area's own source, so losing it makes the area
  // unknown. A PLACED box is the reverse - the placement sized the box BACK from the area the sheet
  // printed - so removing the box must leave that measured area alone, which is what planClearPlaced()
  // does too when it drops locator boxes. Only the ring case rewrites the area and its provenance.
  const hadRing = Array.isArray(room.poly) && room.poly.length > 2;
  const wasFromDrawing = hadRing && !!(room.areaFromDrawing || room.source === 'drawn');
  const oldArea = Number(room.area);
  delete room.poly;
  delete room.polyPage;
  delete room.polyDrawing;
  delete room.rect;
  delete room.rectDrawing;
  if (hadRing) {
    delete room.areaFromDrawing;
    delete room.areaSource;
    room.source = 'manual';
  }
  if (wasFromDrawing) { room.area = null; room.areaUnknown = true; }
  renderAll();
  saveNow();
  planRenderGeometry();     // the outline must leave the sheet the moment the row stops claiming it
  // The shape that was being edited is gone, so drop the selection too: the row keeps its data in the
  // table, but nothing of it is left on the drawing (no outline, and no lingering focus pointer).
  closeDetail();
  setStatus('ok', `The shape was removed from ${room.name || 'the room'}. ` +
    (wasFromDrawing
      ? `Its area was the drawn shape, so it now counts as unknown and is left out of the load until you type one.`
      : `It keeps the area you typed (${fmt(oldArea, 1)} m²).`) +
    ` Choose Draw shape to draw it again if that was a mistake.`, 'plan');
}

/**
 * Move a row's shape onto another row - the correction for picking the wrong room when the shape closed.
 * The receiving row gets the shape, its area and its load; the giving row keeps its own data but stops
 * claiming an area the shape was providing.
 */
function planMoveShapeTo(fromId, toId) {
  const from = roomById(fromId);
  const to = toId ? roomById(toId) : null;
  if (!from || !to) return;
  if (from.id === to.id) return;
  undoPush('moving a shape to another row');
  const ring = shapeRing(from);      // a traced outline OR the placed box, as a ring
  if (!ring) return;
  const page = shapePage(from);
  const denom = roomDenom(from);
  const wasFromDrawing = !!(from.areaFromDrawing || from.source === 'drawn');
  const toHadShape = !!((to.poly && to.poly.length > 2) || to.rect);
  const toOldArea = Number(normalizeRoom(to, state.project).area);

  planDetachShape(fromId);          // the giving row stops claiming the shape (and says nothing yet)
  // A giving row whose area CAME FROM THE DRAWING must not keep it while the shape's area travels to the
  // other row: that would count the same measured area on two rows. planDetachShape deliberately keeps
  // the area for a PLACED BOX (the box was sized back FROM that area, so the room still owns it) - which
  // is right for "Remove the shape from this row", and wrong here, where the shape is really leaving.
  if (wasFromDrawing && from.area != null) {
    from.area = null;
    from.areaUnknown = true;
    delete from.areaFromDrawing;
    delete from.areaSource;
  }
  to.source = 'drawn';
  to.scaleDenom = denom;
  setRoomRing(to, ring, page);
  to.area = drawnPolyArea(to);
  to.areaFromDrawing = true;
  delete to.areaTyped;        // the shape now provides the area: edits on it follow the shape again
  delete to.areaUnknown;
  // An OPEN AREA travels with its shape: the list of names inside is what makes it reassignable, and the
  // area must stay in the load, so the new row inherits both (and the rule that a name meaning an uncooled
  // space stays out). The giving row forgets it - one owner at a time, so the total cannot double-count.
  if (from.openArea) {
    to.openArea = { ...from.openArea, roomId: to.id };
    to.include = !NON_AC_WORDS.test(to.name || '');
    delete from.openArea;
    from.include = false;
  }
  renderAll();
  saveNow();
  planRenderGeometry();     // the outline moved from one box to another on the sheet
  setStatus('ok', `The drawn shape now belongs to ${to.name || 'the room'}` +
    `${to.level ? ` (${to.level})` : ''}: its area is ${fmt(to.area, 1)} m² and the load uses it. ` +
    (toHadShape ? `Its previous shape was replaced. ` : '') +
    `${from.name || 'The other room'} ` +
    (wasFromDrawing ? 'had its area from this shape, so its area is now unknown and it is out of the load.'
                    : `keeps the area you typed (${fmt(toOldArea, 1)} m²).`), 'plan');
  planSelectRoom(to);
  openDetail(to.id, { keepView: true });
}

/** Create a new room from a ring — the tool's normal behaviour. */
function planDrawRoom(rect, info) {
  const page = (info && info.page) || plan.page || 1;
  const denom = planScaleDenom();
  const n = state.rooms.filter((r) => isDrawnRoom(r) && !isPlacedRoom(r)).length + 1;
  const room = roomFromRect(rect, {
    id: newId(),
    name: `Drawn room ${n}`,
    level: planLevelForPage(page),
    page,
    denom,
    include: true,
  });
  const res = addRooms([room]);
  renderAll();
  saveSoon();
  planRenderGeometry();
  if (res.added) {
    setStatus('ok', `${room.name} added — ${room.length} × ${room.width} m, ${room.area} m² at 1:${denom}. ` +
      `Set its name, orientation and glazing below; the load already uses it.`, 'plan');
    planSelectRoom(room);
  } else if (res.skipped) {
    // addRooms de-duplicates on name + level + area, so a draw that lands on an existing room used to
    // vanish with no message. Say it plainly, and point at the shape tool (which can REPLACE a room's
    // area) instead of drawing the same rectangle twice.
    setStatus('warn', `That rectangle was not added: a room with the same name, level and area ` +
      `(${room.area} m²) is already in the table. Draw a different size, or give the shape to that ` +
      `room with "Set the shape" to replace its area.`, 'plan');
  } else {
    setStatus('warn', 'That rectangle was not added. Draw it again, or add the room by hand.', 'plan');
  }
}

function planCreateShapeRoom(shape) {
  const page = shape.page;
  const denom = planScaleDenom();
  const n = state.rooms.filter((r) => isDrawnRoom(r) && !isPlacedRoom(r)).length + 1;
  const room = {
    id: newId(),
    name: `Drawn room ${n}`,
    level: planLevelForPage(page),
    scaleDenom: denom,
    source: 'drawn',
    include: true,
  };
  if(shape.picked){
    room.include=false;
    room.pendingMeasurement=true;
    room.areaSource=shape.scan?'scan':'picked';
  }
  setRoomRing(room, shape.ring, page);
  room.area = drawnPolyArea(room);
  const res = addRooms([room]);
  renderAll();
  saveNow();
  planRenderGeometry();
  if (res.added) {
    if(shape.picked)setStatus('warn','Proposed room added. Check its area and scale before including it in the load.','plan');
    else setStatus('ok', `${room.name} added — ${fmt(room.area, 1)} m² drawn on the plan at 1:${denom}. ` +
      `Set its name, orientation and glazing below; the load already uses it. ` +
      `The tool is now on Select / edit so you can reshape it — pick Draw shape to draw the next room.`, 'plan');
    planSetMode('select');       // hand the user the new geometry, ready to reshape
    planSelectRoom(room);
  } else if (res.skipped) {
    setStatus('warn', `That drawn shape was not added as a new room: a room with the same name, level ` +
      `and area (${fmt(room.area, 1)} m²) is already in the table. Pick that room in the chooser and ` +
      `press "Set the shape" to replace its area instead.`, 'plan');
  }
}

/** The drawing scale is the one input the whole panel depends on, so changing it re-measures every
 *  room that was drawn (their areas are derived from the rectangle, not typed). PLACED rooms are
 *  deliberately skipped: their box was computed BACK from the room's own area, so their area is the
 *  input, not the output — re-measuring them from the box at a new scale would silently change the
 *  load. Only hand-drawn rooms (a real traced boundary) own their area through their rectangle. */
  return { areaIsTyped, isDrawnPolyRoom, roomHasShape, shapeRing, shapePage, setRoomRing,
    drawnPolyArea, ringAreaIfUsable, planConvertRectToPoly, planFitShapeToWalls, planDrawShape,
    planShowShapeChooser, planHideShapeChooser, planCommitShape, planDetachShape, planMoveShapeTo,
    planDrawRoom, planCreateShapeRoom, FIT_BUBBLE_M, FIT_PRUNE_M,
    get pendingShape() { return pendingShape; }, set pendingShape(value) { pendingShape = value; } };
}
