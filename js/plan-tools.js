import {wireBoundaryPick} from './boundary-pick.js';
import { areaFromRect, normalizeRect, rectIsUsable, rectToViewBox, viewPointToPdf, roomFromRect, dimsFromRect, round2, isDrawnRoom, rectFromLabel, isPlacedRoom, pdfPointToView, DRAWING_SCALES, DEFAULT_SCALE_DENOM } from './planview.js';
import { polyAreaM2, ringIsUsable, ringBBox, roundRing } from './polyshape.js';
import { createPlanFillTools } from './plan-fill.js';
import { createPlanShapeTools } from './plan-shape.js';
import { createPlanScaleTools } from './plan-scale.js';
import { createPlanTraceTools } from './plan-trace.js';

// Plan viewer, drawing edits, and geometry tools. App state and cross-feature
// operations are injected so the live plan and room table keep one source of truth.
export function createPlanTools({ state, el, $, setStatus, saveSoon, saveNow, renderAll, currentCalc,
  unitsSys, addRooms, closeDetail, deleteRoom, ensureTableRoom, ensureUndoDeleteButton, loadTraceModule,
  loadAutotraceModule, loadScaleCalModule, newId, normalizePlanMode, openDetail, pickerRooms, roomOptionLabel,
  planMarkFittings, parseOne, onTableInput, updateLive, pdfjs, createPlanGestures,
  fmt, fmtArea, areaUnit, esc, normalizeRoom, NON_AC_WORDS, track, drawingStoreKey = 'current' }) {
const plan = {
  mods: null, viewer: null, overlay: null, bytes: null, traceBytes: null,
  page: 1, pages: 1, wired: false, unavailable: false,
  // True once the drawing has finished loading into the viewer — the plan auto-setup (place then
  // trace) waits for this AND for the rooms to exist (see maybeAutoSetupPlan).
  loaded: false,
  // Identity of the drawing now loaded (see drawingIdentity). Every shape is tagged with the identity
  // of the drawing it was measured on, and the overlay paints only shapes that match this one.
  drawingId: null,
  // The area a ring-edit gesture started from, so Escape (which restores the original ring with no
  // `kind`) can put the figure back exactly — a traced room's own figure is the plan's, not its ring's.
  polyDrag: null,
};

/* ---- the one-click "trace again at the implied scale" -------------------------------------------
 * The trace can measure what scale a drawing's own outlines imply. When that disagrees with the
 * panel's scale, the fix is offered ONCE per drawing beside the plan buttons (planShowScaleFix). After
 * it has been used, a second trace that still disagrees only REPORTS the scale — it never offers the
 * button again, so the fix can never become a loop. Reset when a different drawing is opened. */
let scaleFixUsedDrawing;   // undefined = never used; otherwise the drawingId it was used for

/** Do two drawing identities name the same drawing? Both null (no identity in play) count as the same. */
function sameDrawingKey(a, b) {
  if (a == null && b == null) return true;
  return String(a) === String(b);
}

async function ensurePlanModules() {
  if (plan.mods || plan.unavailable) return plan.mods;
  try {
    const [viewerMod, overlayMod] = await Promise.all([import('./viewer.js'), import('./overlay.js')]);
    if (typeof viewerMod.createViewer !== 'function' || typeof overlayMod.createOverlay !== 'function') {
      throw new Error('createViewer/createOverlay missing');
    }
    plan.mods = { createViewer: viewerMod.createViewer, createOverlay: overlayMod.createOverlay };
  } catch (err) {
    // enhancement only — say nothing to the user, keep the calculator working
    plan.unavailable = true;
    return null;
  }
  return plan.mods;
}

function planScaleDenom() {
  const n = Number(state.project.planScale);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SCALE_DENOM;
}

/** The text of a room's AREA CHIP on the plan: the area in the CURRENT unit system, or exactly
 *  "no area" when the room has none. Never 0, never NaN, never a blank chip. Formatted with the same
 *  helpers the table uses, so the plan and the table can never disagree — the overlay only places it. */
function planRoomAreaText(room) {
  const n = Number(room && room.area);
  if (!room || room.areaUnknown || room.area == null || room.area === ''
      || !Number.isFinite(n) || n <= 0) {
    return 'no area';
  }
  const sys = unitsSys();
  return `${fmtArea(n, sys)} ${areaUnit(sys)}`;
}

function planHintText() {
  // An IN-PROGRESS shape comes first: the user is mid-gesture, and until now the hint kept describing
  // the tool in general. Clicking a corner changed nothing on screen, so the polygon tool looked
  // broken and only the drag (rectangle) felt like it worked.
  if (shapeTools.pendingShape) {
    return 'Shape drawn and still outlined on the drawing — choose which room it is above, then press ' +
      '"Set the shape". Leaving it on "(new room)" adds it as a new room; picking an existing row gives ' +
      'that room this shape and area, and its load changes with it.';
  }
  if (state.ui.planMode !== 'select' && plan.overlay && typeof plan.overlay.hasDraft === 'function'
      && plan.overlay.hasDraft()) {
    const n = (typeof plan.overlay.draftCount === 'function') ? plan.overlay.draftCount() : 0;
    const what = n <= 1 ? 'First corner placed' : `${n} corners placed`;
    const more = n < 3
      ? `Click at least ${3 - n} more corner(s) to make a room.`
      : 'Click the first corner again, double-click, or press Enter to finish the shape.';
    return `${what} — ${more} Backspace takes back the last corner, Escape throws the shape away. ` +
      `Areas are measured at 1:${planScaleDenom()}.`;
  }
  // A PLACED room (a locator box sized back from its own area, see planPlaceAllRooms) carries a rect
  // too, so isDrawnRoom() alone cannot tell it from a hand-drawn one — planview.isPlacedRoom() can.
  // A converted polygon carries NO rect, so the count uses the shared "has a shape" test.
  const drawn = state.rooms.filter((r) => roomHasShape(r) && !isPlacedRoom(r)).length;
  const placed = state.rooms.filter(isPlacedRoom).length;
  if (state.ui.planMode === 'select') {
    return `Click a room box to open its load breakdown. Drag a room to move it, drag a corner to ` +
      `resize, drag a shape's vertex to reshape it (drag an edge middle to add a point; hold Alt and ` +
      `drop a point on another edge to remove it), Delete to remove, Ctrl+Z takes back the last change ` +
      `you made here, middle-drag or hold Space to pan. ` +
      `Dragged the wrong shape or the wrong vertex? Ctrl+Z puts the last edit back. ` +
      `${drawn} hand-drawn and ${placed} placed room box(es) on the plan.`;
  }
  return `Drag over a room to add it as a rectangle, or click to add a corner of a room with any ` +
    `number of sides. Close a shape by clicking its first corner again (or double-click, or press ` +
    `Enter); Backspace takes back the last corner, Escape throws the shape away. When a shape closes ` +
    `you choose which room it is. Areas are measured at 1:${planScaleDenom()} — change the drawing ` +
    `scale above if the sheet differs. ${drawn} room(s) drawn so far, ${placed} placed. Switch to ` +
    `Select / edit to move, resize or delete a box.`;
}

function planSync() {
  if (!el.planCard) return;
  el.planPage.textContent = String(plan.page);
  el.planPages.textContent = String(plan.pages);
  if (el.planZoomPct && plan.viewer && typeof plan.viewer.getScale === 'function') {
    el.planZoomPct.textContent = String(Math.round((plan.viewer.getScale() || 1) * 100));
  }
  if (el.planPrev) el.planPrev.disabled = plan.page <= 1;
  if (el.planNext) el.planNext.disabled = plan.page >= plan.pages;
  if (el.planHint) el.planHint.textContent = planHintText();
  updateStaleShapesButton();   // keep the "old drawing's shapes" control in step with state.rooms
}

/** Any change to a room's poly/rect made from the APP side must repaint the overlay. The overlay draws
 *  straight from state.rooms, so a room whose outline was removed would otherwise keep its shape on
 *  the sheet until some unrelated redraw. renderAll() already calls overlay.render() — this is called
 *  by the geometry paths as well so a future change to renderAll can never leave a stale outline on
 *  the drawing (and the hint follows). Idempotent and safe when no drawing is loaded. */
function planRenderGeometry() {
  if (plan.overlay) plan.overlay.render();
  planSync();
}

/* ---- stale shapes from a PREVIOUS drawing --------------------------------------------------------
 * A room's outline or box belongs to the drawing it was measured on: room.polyDrawing for a traced
 * outline, room.rectDrawing for a placed or hand-drawn box (both are room-level fields, so a move that
 * rewrites room.rect never loses the tag). When a DIFFERENT drawing is loaded, the shape is simply not
 * painted (overlay.shapesOnPage) — but it is NEVER destroyed, because the room's AREA is the user's own
 * number, not a measurement. The stale shapes are counted, said out loud with their count, and offered
 * for removal with one control beside the plan's buttons; removing them deletes only the geometry
 * (poly/polyPage/polyDrawing, rect/rectDrawing) and leaves every area exactly as it was. */

/** A short, stable identity for a loaded drawing. A hash of the bytes (rather than a counter or a
 *  timestamp) is what makes it survive a page reload: the drawing this browser keeps is byte-identical,
 *  so a restored room's outline still matches. Only the head and tail are sampled, so it stays fast on
 *  a 40 MB CAD sheet. */
const DRAWING_ID_SAMPLE = 64 * 1024;
function drawingIdentity(bytes) {
  if (!bytes) return null;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const n = u8.length;
  if (!n) return null;
  let h = 0x811c9dc5;                                  // FNV-1a, 32-bit
  const step = (b) => { h ^= b; h = Math.imul(h, 0x01000193); };
  const head = Math.min(n, DRAWING_ID_SAMPLE);
  for (let i = 0; i < head; i++) step(u8[i]);
  for (let i = Math.max(head, n - DRAWING_ID_SAMPLE); i < n; i++) step(u8[i]);
  step(n & 0xff); step((n >>> 8) & 0xff); step((n >>> 16) & 0xff); step((n >>> 24) & 0xff);
  return 'd' + (h >>> 0).toString(36) + '-' + n.toString(36);
}

/** Is this room's poly a stale outline — one measured on a drawing other than the one now loaded? */
function polyIsStale(room) {
  return !!(room && Array.isArray(room.poly) && plan.drawingId != null
    && room.polyDrawing != null && String(room.polyDrawing) !== String(plan.drawingId));
}

/** Is this room's rect a stale box — one measured on a drawing other than the one now loaded? */
function rectIsStale(room) {
  return !!(room && room.rect && plan.drawingId != null
    && room.rectDrawing != null && String(room.rectDrawing) !== String(plan.drawingId));
}

/** Rooms still carrying geometry whose recorded drawing is not the one now loaded. A room with no
 *  recorded drawing is not counted: nothing proves its shape is stale (a project saved before drawing
 *  identity existed keeps working exactly as before). */
function staleShapeRooms() {
  return state.rooms.filter((r) => r && (polyIsStale(r) || rectIsStale(r)));
}

let btnStaleShapes = null;   // created lazily; app.html is not edited for this

/** Create the "remove the old drawing's shapes" button beside the plan's own buttons once, and wire it
 *  — the same pattern ensureUndoDeleteButton uses for the room table. */
function ensureStaleShapesButton() {
  if (btnStaleShapes) return btnStaleShapes;
  const anchor = el.planTraceClear || el.planPlaceAll;
  if (!anchor || !anchor.parentNode) return null;
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'planRemoveStaleShapes';
  b.className = 'btn btn-small btn-danger-ghost';
  b.hidden = true;
  b.disabled = true;
  b.textContent = 'Remove old shapes';
  b.addEventListener('click', removeStaleShapes);
  anchor.parentNode.insertBefore(b, anchor.nextSibling);
  btnStaleShapes = b;
  return b;
}

/** Reflect how many rooms still carry a shape from a previous drawing on the button: labelled with the
 *  count, hidden when there are none. */
function updateStaleShapesButton() {
  const b = ensureStaleShapesButton();
  if (!b) return;
  const rooms = staleShapeRooms();
  const n = rooms.length;
  if (!n) {
    b.hidden = true;
    b.disabled = true;
    b.textContent = 'Remove old shapes';
    b.removeAttribute('aria-label');
    b.title = '';
    return;
  }
  const outlines = rooms.filter(polyIsStale).length;
  const what = outlines === n ? `outline${n === 1 ? '' : 's'}` : `shape${n === 1 ? '' : 's'}`;
  b.hidden = false;
  b.disabled = false;
  b.textContent = `Remove ${n} ${what} from the old drawing`;
  b.setAttribute('aria-label', b.textContent);
  b.title = 'Delete the outline/box measured on the previous drawing. Every room KEEPS its area.';
}

/** Say out loud (once per load) that rooms still carry shapes from a previous drawing; the control
 *  beside the plan's buttons is the way to clear them. */
function planAnnounceStaleShapes() {
  updateStaleShapesButton();
  const rooms = staleShapeRooms();
  const n = rooms.length;
  if (!n) return;
  const outlines = rooms.filter(polyIsStale).length;
  const what = outlines === n ? `outline${n === 1 ? '' : 's'}` : `shape${n === 1 ? '' : 's'}`;
  const lead = n === 1
    ? `1 room still carries ${outlines === n ? 'an outline' : 'a shape'} measured on the previous drawing, so it is not shown on this sheet`
    : `${n} rooms still carry ${outlines === n ? 'outlines' : 'shapes'} measured on the previous drawing, so they are not shown on this sheet`;
  const areasWord = n === 1 ? 'Its area is untouched' : 'Their areas are untouched';
  setStatus('warn', `${lead}. ${areasWord} — press "Remove ${n} ${what} from the old drawing" ` +
    `beside the plan buttons if you want the old shape gone.`, 'plan');
}

/** Delete ONLY the geometry measured on a previous drawing (never the area, never a shape belonging to
 *  the drawing now loaded). Every room keeps the area the user can still see and use. */
function removeStaleShapes() {
  const rooms = staleShapeRooms();
  if (!rooms.length) {
    updateStaleShapesButton();
    setStatus('warn', 'There are no shapes left from an earlier drawing.', 'plan');
    return;
  }
  let n = 0;
  for (const room of rooms) {
    if (polyIsStale(room)) {
      delete room.poly;
      delete room.polyPage;
      delete room.polyArea;
      delete room.polyRatio;
      delete room.polyDrawing;
    }
    if (rectIsStale(room)) { delete room.rect; delete room.rectDrawing; }
    n += 1;
  }
  updateStaleShapesButton();
  renderAll();
  saveNow();
  setStatus('ok', `Removed the outline/box measured on an earlier drawing from ${n} room${n === 1 ? '' : 's'}. ` +
    `Every room kept its area — nothing about the load has changed.`, 'plan');
}

function planSelectRoom(room) {
  if(room)ensureTableRoom(state.rooms.indexOf(room));
  if (room) openDetail(room.id, { keepView: true }); else closeDetail();
  if (plan.overlay) plan.overlay.render();
  if (!room) return;
  // Drawing -> row: the selection was made ON the sheet, so give the matching table row the other
  // half of the link — bring it into view and flash it — otherwise on a 56-row table the user sees
  // nothing happen. If the current search / level filter hides that row, say so instead of silently
  // doing nothing. A schedule-only project, or any odd DOM, must never break selection.
  try {
    const tr = el.roomsBody ? el.roomsBody.querySelector(`tr[data-id="${room.id}"]`) : null;
    if (tr) {
      scrollRowIntoView(tr);
      flashTableRow(tr);
    } else {
      setStatus('', `Selected ${room.name || 'the room'} in the load, but the current filter hides its row.`, 'plan');
    }
  } catch (err) { /* never throw when no drawing is loaded */ }
}

/** Bring a table row into view WITHOUT moving the window. scrollIntoView scrolls every scrollable
 *  ancestor — including the page — which yanks the drawing out of view while the user is working on
 *  it (a fixed-coordinate click/drag on the plan then lands somewhere else). Scroll the table's own
 *  scroll container instead; the drawing stays exactly where it is. */
function scrollRowIntoView(tr) {
  if (!tr) return;
  const container = tr.closest ? tr.closest('.table-scroll') : null;
  if (!container) { try { tr.scrollIntoView({ block: 'nearest' }); } catch (err) { /* ignore */ } return; }
  const cr = container.getBoundingClientRect();
  const rr = tr.getBoundingClientRect();
  if (rr.top < cr.top) container.scrollTop += rr.top - cr.top;
  else if (rr.bottom > cr.bottom) container.scrollTop += rr.bottom - cr.bottom;
}

let rowFlashTimer = 0;
/** Briefly flash a table row so a selection made on the drawing is noticed in a long table. The CSS
 *  class is removed after ~1.2 s; @media (prefers-reduced-motion: reduce) shows a static ring. */
function flashTableRow(tr) {
  if (!tr || !tr.classList) return;
  tr.classList.remove('row-flash');
  void tr.offsetWidth;                 // reflow so re-picking the SAME row retriggers the animation
  tr.classList.add('row-flash');
  clearTimeout(rowFlashTimer);
  rowFlashTimer = setTimeout(() => { if (tr.classList) tr.classList.remove('row-flash'); }, 1200);
}

/* ---- Stage 2: the overlay reports, the app owns the state (see AGENTS.md) --------------------
 * The overlay moves/resizes the box and reports the new rectangle in PDF points. It never writes a
 * room. Each callback here puts the room back in step: the rectangle is the source of truth for a
 * drawn room, so its area and length/width are re-derived from THAT rectangle with the room's own
 * drawing scale (never the screen). Nothing is re-derived in the overlay. */

/** The drawing scale a room was measured at — its own `scaleDenom`, falling back to the panel's. */
function roomDenom(room) {
  const n = Number(room && room.scaleDenom);
  return Number.isFinite(n) && n > 0 ? n : planScaleDenom();
}

/** A room in state by id (the overlay reports ids, never the room object). */
function roomById(id) {
  const want = id && typeof id === 'object' ? id.id : id;
  return state.rooms.find((r) => r.id === want) || null;
}

/** Live, on every pointermove of a move/resize drag: write the reported rectangle into the room and
 *  redraw the boxes only. Deliberately NO recalculation and NO table rebuild here — this runs dozens
 *  of times a second, and the full project calc over a large table (159 sample rooms) is far too
 *  heavy to repeat per move. The row's area cell, the totals and the summary are refreshed once, in
 *  planRoomMoveEnd(). Keeping the live path this small is what makes the box follow the pointer. */
/* ---------------- Ctrl+Z: take back the last edit made ON the drawing ---------------- */
// The single correction the readers have actually asked for: "I dragged the wrong shape, or caught the
// wrong vertex." A drag writes itself LIVE, so the snapshot has to be taken before the gesture's first
// write and held aside until the release - what gets pushed is the state as it STOOD, not as it ended.
// A gesture that changed nothing (a click, a drag that ended where it began, an abandoned reshape)
// pushes nothing at all, so Ctrl+Z can never appear to do nothing.
//
// Scope, deliberately: this is for edits made on the sheet. "Fill areas" and "Undo delete" keep the
// single-step buttons they already have, and the automatic setup is not an edit the reader made.
const undoStack = [];
const UNDO_DEPTH = 25;      // deep enough for a run of corrections, bounded so memory cannot creep
let pendingUndo = null;     // { label, rooms } of the gesture in flight, or null

const cloneRooms = () => JSON.parse(JSON.stringify(state.rooms));

function undoBegin(label) {
  if (!pendingUndo) pendingUndo = { label: label, rooms: cloneRooms() };
}

/** The gesture is over: keep its "before" state only if it really changed something. */
function undoCommit() {
  const snap = pendingUndo;
  pendingUndo = null;
  if (!snap) return;
  if (JSON.stringify(snap.rooms) === JSON.stringify(state.rooms)) return;   // nothing moved: not an edit
  undoStack.push(snap);
  if (undoStack.length > UNDO_DEPTH) undoStack.shift();
}

/** An edit with no gesture behind it (a chooser, a button): the state now is the "before" state. */
function undoPush(label) {
  undoStack.push({ label: label, rooms: cloneRooms() });
  if (undoStack.length > UNDO_DEPTH) undoStack.shift();
}

function undoPlanEdit() {
  if (gestureActive()) return false;        // never step on a gesture that is still running
  const entry = undoStack.pop();
  if (!entry) {
    setStatus('warn', 'Nothing to undo on the drawing yet.', 'plan');
    return false;
  }
  pendingUndo = null;
  state.rooms = entry.rooms;
  // The table's row order is derived in renderAll(), so it is rebuilt with the restored rooms; the open
  // row is dropped only if the restored state no longer has it.
  if (state.ui.openId && !state.rooms.some((r) => r.id === state.ui.openId)) closeDetail();
  renderAll();
  saveNow();
  planRenderGeometry();                 // the sheet itself shows the restored shape
  // One second, not ten: the reader asked for the confirmation to get out of the way
  // ("the notification stays too long").
  setStatus('ok', `Undone: ${entry.label}. The drawing is back as it was.`, 'plan', { hideAfterMs: 1000 });
  return true;
}

function planRoomMoved(id, payload) {
  const room = roomById(id);
  if (!room || !payload) return;
  // The first write of a gesture takes the snapshot; later moves in the same drag reuse it.
  undoBegin(payload.kind === 'convert' ? 'turning that room box into a shape'
    : (Array.isArray(payload.poly) ? 'reshaping a room outline' : 'moving a room'));
  // An abandoned conversion: the app wrote a ring live but the box must stand — drop the ring and stop.
  if (payload.kind === 'convert-cancel') {
    delete room.poly;
    delete room.polyPage;
    delete room.polyDrawing;
    if (plan.overlay) plan.overlay.render();
    return;
  }
  // A polygon room (a traced outline, or a hand-drawn shape) reports { id, poly, page, kind }: write
  // the ring. For a HAND-DRAWN shape the row's area cell is refreshed live too (a vertex edit changes
  // the area, and the user should see it), but the TOTALS are deliberately left alone until the
  // release — exactly as for a rectangle move — so the load can never move mid-gesture.
  if (Array.isArray(payload.poly)) {
    // A BOX becoming a POLYGON (Select/edit: drag the middle of a rect edge). While the drag is live
    // the ring is written but the box is KEPT, so an abandoned drag (Escape) simply drops the ring and
    // the room is exactly as it was. The box leaves only on release (planRoomMoveEnd).
    if (payload.kind === 'convert') {
      planConvertRectToPoly(room, payload.poly, payload.page, false);
      // LIVE area preview while the conversion drag runs: on release the ring re-measures the area for a
      // room whose area came from a shape, so show that figure on the chip NOW, not only on release. A
      // TYPED area is never touched.
      if (!areaIsTyped(room) && (room.areaFromDrawing || room.source === 'drawn')) {
        room.area = round2(polyAreaM2(room.poly, roomDenom(room)));
      }
      return;
    }
    setRoomRing(room, payload.poly, payload.page);
    // Escape / pointercancel: the overlay puts the ORIGINAL ring back and reports it with NO `kind`.
    // Restore the figure the gesture started from, so an abandoned reshape can never leave a
    // re-measured area behind (a traced room's own figure is the plan's, not its ring's).
    if (payload.kind == null) {
      const snap = plan.polyDrag && plan.polyDrag.id === room.id ? plan.polyDrag : null;
      if (snap) {
        room.area = snap.area;
        if (snap.areaFromDrawing) room.areaFromDrawing = true; else delete room.areaFromDrawing;
        if (snap.areaUnknown) room.areaUnknown = true; else delete room.areaUnknown;
        const inp = el.roomsBody.querySelector(`tr[data-id="${room.id}"] input[data-field="area"]`);
        if (inp) inp.value = String(room.area);
      }
      plan.polyDrag = null;
      if (plan.overlay) plan.overlay.render();
      return;
    }
    // Remember the pre-drag figure ONCE per gesture, so Escape can put it back exactly.
    if (!plan.polyDrag || plan.polyDrag.id !== room.id) {
      plan.polyDrag = {
        id: room.id, area: room.area,
        areaFromDrawing: !!room.areaFromDrawing, areaUnknown: !!room.areaUnknown,
      };
    }
    // AREA follows the ring the user is drawing — for a HAND-DRAWN shape on any edit, and now for a
    // TRACED outline when its VERTICES are dragged (its printed/filled figure described the plan's
    // shape, not the one the user is now reshaping). A whole-ring MOVE (kind 'move') keeps the
    // figure: a translation leaves the shoelace unchanged, so re-measuring there would only swap the
    // plan's figure for a ring-derived one for no reason. A TYPED area is the owner's own measurement
    // and no geometry edit may replace it. The TOTALS still wait for the release.
    if (!areaIsTyped(room) && (room.source === 'drawn' || payload.kind === 'vertex')) {
      const next = ringAreaIfUsable(room);
      if (next != null) {
        room.area = next;
        room.areaFromDrawing = true;
        delete room.areaUnknown;
        const inp = el.roomsBody.querySelector(`tr[data-id="${room.id}"] input[data-field="area"]`);
        if (inp) inp.value = String(room.area);
      }
    }
    if (plan.overlay) plan.overlay.render();
    return;
  }
  room.rect = {
    page: payload.page != null ? payload.page : (room.rect && room.rect.page) || plan.page || 1,
    x: payload.x, y: payload.y, w: payload.w, h: payload.h,
  };
  // LIVE area preview for a resize/move, so the on-plan chip shows the figure on the way (the release
  // re-derives the same area from the box). A move keeps w/h, so the area is unchanged; a TYPED area is
  // never touched, so its chip keeps the owner's figure. The TOTALS are still untouched until release.
  if (!areaIsTyped(room)) room.area = round2(areaFromRect(room.rect, roomDenom(room)));
  if (plan.overlay) plan.overlay.render();
}

/** On release: the real update. Write the new rectangle into the room, re-derive its area and
 *  length/width from THAT rectangle at its own scale, refresh its row (the area cell the table still
 *  shows), recalculate, refresh the summary and the open description, redraw the map and persist.
 *  updateLive() is the same no-table-rebuild refresh the in-table edits use, so the table keeps the
 *  room's row and the user's focus instead of being thrown away and rebuilt. */
function planRoomMoveEnd(id, payload) {
  undoCommit();          // the gesture is over: keep its "before" state if it changed anything
  const room = roomById(id);
  if (!room || !payload) return;
  // A BOX became a POLYGON (the edge-middle drag converted it). Store the ring, DROP the box, tag it
  // like every other outline — then say so and hand the room back selected, ready to reshape. The AREA
  // rule is the one planDetachShape/commit use: it is re-measured from the new shape ONLY when the
  // room's area already came from a shape; a typed (or placed) area is never silently overwritten.
  if (payload.kind === 'convert' && Array.isArray(payload.poly)) {
    const typed = areaIsTyped(room);
    const wasFromDrawing = !areaIsTyped(room) && !!(room.areaFromDrawing || room.source === 'drawn');
    planConvertRectToPoly(room, payload.poly, payload.page, true);
    const inp = el.roomsBody.querySelector(`tr[data-id="${room.id}"] input[data-field="area"]`);
    if (inp) inp.value = String(room.area);
    updateLive();
    saveSoon();
    if (plan.overlay) plan.overlay.render();
    // The message must quote the area that ACTUALLY resulted. A typed area was left alone, so say so
    // rather than reading back a number the room still carries from somewhere else.
    setStatus('ok', `${room.name || 'The room'} is now a shape you can pull — drag its corners ` +
      `to match the drawing. ` +
      (typed
        ? `Your typed area ${fmt(room.area, 1)} m² is unchanged — a shape edit never replaces a figure you typed.`
        : wasFromDrawing
          ? `Its area is now ${fmt(room.area, 1)} m² and the load uses it.`
          : `It keeps the area you had (${fmt(room.area, 1)} m²), so the load is unchanged.`), 'plan');
    return;
  }
  // A polygon room: store the new ring. A hand-drawn shape OWNS its area through the ring, so it is
  // re-derived here (a translation leaves a shoelace area untouched, so a move reports the same area
  // and the load does not move; a VERTEX edit really does change it, so the load follows). A traced
  // outline keeps the stated area it already had — the load must never read `poly*` (AGENTS.md). A
  // TYPED area is the owner's own measurement, so it is left exactly as typed and the status says so.
  if (Array.isArray(payload.poly)) {
    const denom = roomDenom(room);
    const typed = areaIsTyped(room);
    const snap = plan.polyDrag && plan.polyDrag.id === room.id ? plan.polyDrag : null;
    setRoomRing(room, payload.poly, payload.page);
    if (!room.scaleDenom) room.scaleDenom = denom;
    plan.polyDrag = null;     // the gesture is over: no Escape restore can apply now
    // AREA follows the ring on a VERTEX drag — a hand-drawn shape and a traced outline alike; a MOVE
    // keeps the figure (a translation does not change the shoelace). A TYPED area is left alone.
    const followsRing = !typed && (room.source === 'drawn' || payload.kind === 'vertex');
    const measured = followsRing ? ringAreaIfUsable(room) : null;
    if (followsRing && measured != null) {
      room.area = measured;
      room.areaFromDrawing = true;
      delete room.areaUnknown;
      room.areaSource = 'drawing';
      // The tracer's verification numbers described the outline as it was traced; after the user
      // reshapes it they no longer describe anything, so drop them (the badge then just says the
      // shape is an outline traced from the drawing, which is still true).
      if (room.source !== 'drawn') { delete room.polyArea; delete room.polyRatio; }
      const inp = el.roomsBody.querySelector(`tr[data-id="${room.id}"] input[data-field="area"]`);
      if (inp) inp.value = String(room.area);
    } else if (followsRing && snap) {
      // The ring came back degenerate (empty, a speck, or self-crossing): it cannot describe a room,
      // so nothing may be measured from it — put back the figure the gesture started from (never 0 or
      // NaN from a broken ring) and say the shape is unusable.
      room.area = snap.area;
      if (snap.areaFromDrawing) room.areaFromDrawing = true; else delete room.areaFromDrawing;
      if (snap.areaUnknown) room.areaUnknown = true; else delete room.areaUnknown;
      const inp = el.roomsBody.querySelector(`tr[data-id="${room.id}"] input[data-field="area"]`);
      if (inp) inp.value = String(room.area);
    }
    updateLive();   // recalculates, refreshes computed cells, summary, description and the shapes
    saveSoon();
    // Only an edit that can CHANGE the area speaks about it: a vertex drag reshapes the room, a move
    // slides it (shoelace unchanged). The status must never quote a stale figure.
    if (payload.kind === 'vertex') {
      if (typed) {
        setStatus('ok', `${room.name || 'The room'} was reshaped, but your typed area ` +
          `${fmt(room.area, 1)} m² is unchanged — a geometry edit never replaces a figure you typed.`, 'plan');
      } else if (followsRing && measured != null) {
        setStatus('ok', `${room.name || 'The room'} was reshaped — its area now follows the outline ` +
          `you drew: ${fmt(room.area, 1)} m², and the load uses it.`, 'plan');
      } else if (followsRing) {
        setStatus('warn', `${room.name || 'The room'} was reshaped, but that outline is too small or ` +
          `crosses itself, so it cannot describe a room. Its area is left as it was ` +
          `(${fmt(room.area, 1)} m²) — drag the corners back into a real shape.`, 'plan');
      }
    }
    return;
  }
  const denom = roomDenom(room);
  // store the rectangle the same rounded way roomFromRect() does, so a move matches a fresh draw
  const next = {
    page: payload.page != null ? payload.page : (room.rect && room.rect.page) || plan.page || 1,
    x: round2(payload.x), y: round2(payload.y), w: round2(payload.w), h: round2(payload.h),
  };
  room.rect = next;
  room.scaleDenom = denom;
  if (!room.source) room.source = 'manual';
  const dims = dimsFromRect(next, denom);
  room.length = round2(dims.length);
  room.width = round2(dims.width);
  // AREA rule (the same one every geometry edit uses): a resize recomputes the area from the box ONLY
  // when the room did not carry a TYPED one. The owner's typed figure is his own measurement and must
  // never be replaced silently by a corner drag.
  const typed = areaIsTyped(room);
  if (!typed) room.area = round2(areaFromRect(next, denom));

  // the area cell shows room.area, so it has to be re-typed into the input as well (updateLive()
  // refreshes the computed cells and placeholders, but never overwrites a field's value) — unless the
  // area is the user's own typed value, which stays exactly as it is.
  const inp = el.roomsBody.querySelector(`tr[data-id="${room.id}"] input[data-field="area"]`);
  if (inp && !typed) inp.value = String(room.area);

  updateLive();   // recalculates, refreshes computed cells, summary, description and the boxes
  saveSoon();
  if (typed) {
    setStatus('ok', `${room.name || 'The room'} was resized, but your typed area ` +
      `${fmt(room.area, 1)} m² is unchanged — a geometry edit never replaces a figure you typed.`, 'plan');
  }
}

/** Delete/Backspace on a selection: drop the room from state and from the table, recalculate,
 *  refresh the summary and the description, redraw the boxes and persist. */
function planDeleteRoom(id) {
  const room = roomById(id);
  if (!room) return;
  const idx = state.rooms.indexOf(room);
  if (idx < 0) return;
  deleteRoom(idx);   // splices state, closes the description if it showed this room, renderAll + save
  planRenderGeometry();   // a deleted room's outline must leave the sheet too
}

/* ---- "Place all rooms on the plan": a locator box for every room the sheet names -----------------
 * The plan's text layer says where a room is NAMED ("CONFERENCE ROOM 24.5 M2") but nothing about
 * where its walls are, so a placed box is a LOCATOR, not a traced boundary: it is centred on that
 * point and sized BACK from the room's own area at the drawing scale (planview.rectFromLabel). The
 * area is the INPUT to the box, never an output of it — so placing rooms can never change a load
 * figure. A room the plan does not name has no point to sit on and stays in the table only; so does
 * a room with no usable area (nothing to size a box from). Both are counted and said out loud.
 * Rooms are placed on THEIR OWN page (room.page), not the page being viewed. */

/** Give every table room that the drawing names a clickable locator box on its own page. */
async function planPlaceAllRooms(opts) {
  // A manual press while the automatic setup is running must be a no-op, not a second run.
  if (state.ui.autoSetupBusy && !(opts && opts.__auto)) return;
  const gen = opts && opts.__gen != null ? opts.__gen : null;
  if (gen != null && gen !== planSetupGen) return;   // this drawing was cleared or replaced
  if (!state.rooms.length) {
    setStatus('warn', 'There are no rooms in the table to place yet. Load a drawing or add rooms first.', 'plan');
    return;
  }

  // The button that started this is disabled and says it is working until it ends, and the bar beside
  // the buttons counts the rooms as they are placed (the owner: "people shouldnt have ambiguity").
  const restorePlaceBtn = planButtonWorking(el.planPlaceAll, 'Placing…');
  planProgressShow('Placing rooms on the plan');
  planProgressIndeterminate('Placing rooms on the plan - preparing…');
  try {

  // A project saved before the parser recorded WHERE the sheet names each room has no `at`, so
  // nothing can be placed and the user is told the sheet does not name the rooms — even though it
  // does, and re-uploading the same drawing works. The drawing is still kept in this browser
  // (drawstore/IndexedDB), so when not one room has a position, read it again and recover them.
  let rehydrated = 0;
  if (!state.rooms.some((r) => r.at)) {
    rehydrated = await rehydratePositions();
    if (rehydrated) saveSoon();
    if (gen != null && gen !== planSetupGen) return;   // went away while the positions were recovered
  }
  const rehydrateNote = rehydrated
    ? 'Re-read the drawing to find where the rooms are named (this table was saved by an older version). '
    : '';

  const denom = planScaleDenom();
  const progressTotal = state.rooms.length;
  let placed = 0, noAt = 0, noArea = 0, already = 0, handDrawn = 0, seen = 0;
  for (const room of state.rooms) {
    seen += 1;
    if (seen % 10 === 0 || seen === progressTotal) {
      planProgressCount(seen, progressTotal, `Placing rooms on the plan - ${seen} of ${progressTotal} rooms`);
      await yieldToBrowser();
    }
    if (isPlacedRoom(room)) { already += 1; continue; }        // already has a locator box
    if (roomHasShape(room)) { handDrawn += 1; continue; }       // a hand-drawn box/outline already sits where it was traced
    if (!room.at) { noAt += 1; continue; }                      // the plan does not name this room
    const area = Number(room.area);
    if (!Number.isFinite(area) || area <= 0) { noArea += 1; continue; }
    const rect = rectFromLabel(room.at, area, denom, { length: room.length, width: room.width });
    if (!rect) { noArea += 1; continue; }
    // each room's box goes on ITS OWN page, not the page the user happens to be looking at
    if (gen != null && gen !== planSetupGen) return;   // the drawing went away: place nothing more
    room.rect = { ...rect, page: room.page || 1 };
    room.rectDrawing = plan.drawingId;   // the drawing this box was measured on
    placed += 1;
  }

  const notes = [];
  if (noAt) notes.push(`${noAt} ${noAt === 1 ? 'is' : 'are'} not named on the sheet, so ${noAt === 1 ? 'it stays' : 'they stay'} in the table only`);
  if (noArea) notes.push(`${noArea} ${noArea === 1 ? 'has' : 'have'} no usable area to size a box from, so ${noArea === 1 ? 'it stays' : 'they stay'} in the table only`);
  if (handDrawn) notes.push(`${handDrawn} hand-drawn box(es) were left where you traced them`);
  if (already) notes.push(`${already} ${already === 1 ? 'is' : 'are'} already on the plan`);

  if (!placed) {
    if (!notes.length) {
      setStatus('warn', 'No room to place — none of the rooms carries a usable area to size a box from.', 'plan');
      return;
    }
    // nothing new, but say WHY rather than a flat "done": rooms already placed, and rooms that have
    // nowhere to sit (the sheet does not name them) or nothing to size a box from.
    if (already && notes.length === 1) {
      setStatus('ok', rehydrateNote + `All ${already} room(s) the drawing names are already on the plan.`, 'plan');
      return;
    }
    setStatus('warn', rehydrateNote + `No room to place: ${notes.join('; ')}.`, 'plan');
    return;
  }

  planSync();     // refresh the hint (draw counts changed)
  renderAll();    // rebuild the table + summary and redraw the boxes (the table rows do not change)
  saveSoon();

  let msg = rehydrateNote + `Placed ${placed} room(s) on the plan. `;
  msg += notes.length ? `${notes.join('; ')}.` : 'Each box is a locator centred on the point that names the room, sized back from its own area — the load has not changed.';
  track('rooms_placed');
  setStatus('ok', msg, 'plan');
  } finally {
    planProgressHide();
    restorePlaceBtn();
  }
}

/** Remove ONLY the locator boxes made by "Place all rooms on the plan". Hand-drawn rooms and rooms
 *  that were never placed are untouched: their rectangle, area, name and include flag all stay. */
function planClearPlaced() {
  let removed = 0;
  for (const room of state.rooms) {
    if (!isPlacedRoom(room)) continue;
    delete room.rect;       // area, name, include and source are deliberately left alone
    delete room.rectDrawing;
    removed += 1;
  }
  if (!removed) {
    setStatus('warn', 'There are no placed rooms on the plan to remove.', 'plan');
    return;
  }
  planSync();
  renderAll();
  saveSoon();
  setStatus('ok', `Removed ${removed} placed room(s) from the plan. Hand-drawn boxes were left alone; ` +
    `the rooms and the load are unchanged.`, 'plan');
}

/* ---- "Trace real outlines": the plan's OWN wall linework -> a real shape per room -----------------
 * A placed box is a LOCATOR: it is centred on where the sheet NAMES a room and sized back from the
 * area the table already carries. The walls are the PDF's vector paths, and js/trace.js (pure, frozen
 * — see AGENTS.md "trace.js contract") turns those paths into enclosed regions and hands back an
 * outline ONLY for the rooms it can verify: exactly one room label inside the region AND a traced area
 * within TRACE_BAND of the stated one. Everything else keeps its box.
 *
 * This file does the part that needs a browser: read each page's operator list, transform every point
 * into the page MediaBox — the SAME PDF user space room.at uses — and assert it did. If the assertion
 * fails we skip that page and say so rather than store a shape in the wrong space.
 *
 * The load is untouched by construction: only room.poly / polyPage / polyArea / polyRatio are written,
 * and calc.js reads none of them. */

const traceTools = createPlanTraceTools({ state, el, plan, setStatus, renderAll, saveSoon,
  planScaleDenom, loadTraceModule, pdfjs, planCalibrateScale: (...a) => planCalibrateScale(...a),
  planShowScaleConfidence: (...a) => planShowScaleConfidence(...a),
  scaleBannerText: (...a) => scaleBannerText(...a), planShowScaleFix: (...a) => planShowScaleFix(...a),
  planHideScaleFix: (...a) => planHideScaleFix(...a), planOfferScale: (...a) => planOfferScale(...a),
  getScaleFixUsedDrawing: () => scaleFixUsedDrawing,
  setScaleFixUsedDrawing: (v) => { scaleFixUsedDrawing = v; }, fmt, roomById, normalizeRoom,
  planApplyScale, planMarkFittings, planSyncFillButton: (...a) => planSyncFillButton(...a),
  planPlaceAllRooms, passLabel, getPlanSetupGen: () => planSetupGen, rehydratePositions, track,
  sameDrawingKey, drawingStoreKey });
const { lineSegmentsForPage, segmentsInBox, ringFor, largestRing, traceReasonBucket, bump,
  positionedRooms, drawingBytesForTrace, nextFrame, planTraceBusy, placePlanProgress,
  planProgressShow, planProgressCount, planProgressIndeterminate, planProgressHide,
  planButtonWorking, yieldToBrowser, planTraceOutlines, TRACE_PX_PER_PT, TRACE_THICKNESS } = traceTools;

const planAutoSetupDone = new Set();   // drawingId -> automatic setup ran (or was skipped) for it
// Bumped whenever the drawing goes away: unloaded, cleared, or replaced by a new upload. A run captures
// it and stops the moment it changes, because an abandoned run must never touch the drawing that replaced
// it. Measured live: Clear all rooms while the setup is still tracing, re-upload the SAME file, and the
// old run's trace step picked up the NEW plan's 159 rooms (69 rings, no boxes) - and because that left
// geometry behind, the new plan was then refused a setup of its own. That is the whole of the owner's
// "the automation only runs once".
let planSetupGen = 0;
let planAutoSetupRunning = false;

/** Has any room already been given geometry — a traced ring (poly/polyPage) or a placed / hand-drawn
 *  box (rect)? If so the plan is already set up (this drawing, a restored project, or the user's own
 *  work) and the automatic run must not touch it. It also must not run when an OLDER drawing's rooms
 *  are still on the table: re-placing them on a new sheet would trample the "old drawing's shapes"
 *  behaviour (they are reported stale and offered for removal, never silently re-measured). */
function roomsHavePlanGeometry() {
  return state.rooms.some((r) => r && (
    (Array.isArray(r.poly) && r.poly.length > 2) || r.polyPage != null
    || (r.rect && typeof r.rect.x === 'number')));
}

/** Run the automatic setup once the drawing is loaded and the rooms exist. Called at the end of the
 *  drawing load AND after the rooms arrive (a load path reaches one before the other), so whichever
 *  call first finds BOTH ready does the work; every other call does nothing. */
function maybeAutoSetupPlan() {
  if (planAutoSetupRunning) return null;
  if (!plan.loaded || plan.drawingId == null || plan.unavailable || !plan.viewer) return null;
  if (!state.rooms.length) return null;
  if (planAutoSetupDone.has(plan.drawingId)) return null;
  if (roomsHavePlanGeometry()) { planAutoSetupDone.add(plan.drawingId); return null; }
  return planAutoSetup();
}

/** Place every room, then trace the real outlines, once — quietly, and never leaving a bad state. */
async function planAutoSetup() {
  if (planAutoSetupRunning) return;
  planAutoSetupRunning = true;
  state.ui.autoSetupBusy = true;           // manual presses during the run are no-ops (the guards)
  const gen = planSetupGen;                // the drawing THIS run belongs to
  planAutoSetupDone.add(plan.drawingId);   // never twice for the same drawing this session
  // The drawing's own message (a sample fill's line, say) is overwritten by each step's status below,
  // so keep it here and put the automatic line AFTER it — the fill's counts stay on screen.
  const prior = (el.planStatus && !el.planStatus.classList.contains('hidden'))
    ? el.planStatus.textContent.replace(/\s+/g, ' ').trim() : '';
  try {
    // One new upload only. Saved work, sample loads, mixed schedules and
    // unscaled drawings retain the manual workflow.
    if(plan.freshPlan && !state.rooms.some(roomHasArea) &&
       state.rooms.some(r=>r.at && !r.unconfirmedLabel && !r.dimensionHint)){
      plan.freshPlan=false;
      await planFillAreas({__auto:true, current:()=>gen===planSetupGen});
      return;
    }
    await planPlaceAllRooms({ __auto: true, __gen: gen });
    if (gen !== planSetupGen) return;      // superseded between the steps: touch nothing more
    const placed = state.rooms.filter(isPlacedRoom).length;
    await planTraceOutlines({ __auto: true, __gen: gen });
    if (gen !== planSetupGen) return;
    const traced = state.rooms.filter((r) => Array.isArray(r.poly) && r.poly.length > 2).length;
    planAutoSetupStatus(placed, traced, prior);
  } catch (err) {
    // Never leave a bad state: each step hid its own bar and restored its own button in a finally, and
    // the manual buttons stay usable. Say nothing extra — the drawing just did not need the help.
    console.warn('[plan] automatic setup failed:', (err && err.message) || err);
  } finally {
    state.ui.autoSetupBusy = false;
    planAutoSetupRunning = false;
    // A drawing that arrived WHILE this run was in flight had its own setup refused entry by the guard
    // above, and nothing else would ever ask again. Ask now that the way is clear: this is the other
    // half of "the automation only runs once".
    if (gen !== planSetupGen) setTimeout(() => { try { maybeAutoSetupPlan(); } catch (err) { /* noop */ } }, 0);
  }
}

/** One honest line when the automatic setup finishes: the REAL counts, and that it was automatic. It
 *  is appended to whatever the drawing's own message already said (`prior`, still one line), and never
 *  claims work that did not happen. */
function planAutoSetupStatus(placed, traced, prior) {
  const bits = [];
  if (placed) bits.push(`Placed ${placed} room locator${placed === 1 ? '' : 's'}`);
  if (traced) bits.push(`traced ${traced} outline${traced === 1 ? '' : 's'}`);
  let line;
  if (bits.length === 2) line = `${bits[0]} and ${bits[1]} straight from the drawing — automatically.`;
  else if (bits.length === 1) line = `${bits[0]} straight from the drawing — automatically.`;
  else line = 'Opened the drawing automatically, but no room could be placed or traced from it.';
  line += ' Use "Fill areas from the drawing" to measure the rest.';
  const existing = String(prior == null ? '' : prior).replace(/\s+/g, ' ').trim();
  if (existing && existing.indexOf('straight from the drawing — automatically') < 0) {
    line = `${existing} ${line}`;
  }
  setStatus('ok', line, 'plan');
}

/** The one-click scale fix, shown ON the plan panel (in #planScaleFix, above the drawing) when a
 *  trace reports the drawing scale is wrong. The offered list entry alone was easy to miss and the
 *  explanation sat far up the page (UX review, item 2). The button sets #planScale and re-runs the
 *  trace — for ANY offered scale, not only the sample's 1:101. */
const scaleTools = createPlanScaleTools({ state, el, plan, planScaleDenom, setStatus,
  loadScaleCalModule, loadAutotraceModule, TRACE_PX_PER_PT, TRACE_THICKNESS, planApplyScale,
  planTraceOutlines, esc, fmt, getScaleFixUsedDrawing: () => scaleFixUsedDrawing,
  setScaleFixUsedDrawing: (v) => { scaleFixUsedDrawing = v; } });
const { planShowScaleFix, planHideScaleFix, planCalibrateScale, scaleBannerText,
  planShowScaleConfidence, planOfferScale, isPresetScale, planRenderScaleOptions,
  planApplyCustomScale, planAskCustomScale, CUSTOM_SCALE_VALUE, CUSTOM_SCALE_MAX } = scaleTools;

function passLabel(keys) {
  const list = [...(keys || [])];
  const name = (k) => (k === 'all lines' ? 'all the linework' : `the wall-line class "${k}"`);
  if (!list.length) return 'all the linework';
  if (list.length === 1) return name(list[0]);
  return list.map(name).join(' and ');
}

/** Remove ONLY the traced outlines. The rooms, their boxes, areas and the load are all untouched.
 *  A shape the user DREW by hand (source 'drawn') is not a trace and is left alone. */
function planTraceClear() {
  let removed = 0;
  for (const room of state.rooms) {
    if (!room.poly) continue;
    if (room.source === 'drawn') continue;
    delete room.poly;
    delete room.polyPage;
    delete room.polyDrawing;
    delete room.polyArea;
    delete room.polyRatio;
    removed += 1;
  }
  if (!removed) {
    setStatus('warn', 'There are no traced outlines to remove.', 'plan');
    return;
  }
  planHideScaleFix();
  renderAll();
  saveSoon();
  setStatus('ok', `Removed ${removed} traced outline(s). Their boxes, if any, and the load are unchanged.`, 'plan');
}

/* ---- "Fill areas from the drawing" -------------------------------------------------------------
 * A sheet that prints room NAMES but no AREAS (the real LEVEL 11 sample) parses into rooms with
 * `area: null`. The plan's own linework still encloses those rooms, so js/trace.js turns the walls
 * into regions and js/autotrace.js matches them to the names — filling an area ONLY where a single
 * name sits inside a single closed, sane-sized outline. The app never guesses which of several names
 * owns an outline, never overwrites an area a room already had, and never touches a stairwell: a
 * skipped room stays blank. One Undo step restores exactly the areas it replaced. */

/** True when a room carries a usable area (the same test the filler uses). */
const fillTools = createPlanFillTools({ state, el, plan, NON_AC_WORDS, setStatus, renderAll, saveNow,
  saveSoon, track, roomById, planRenderGeometry, planTraceBusy, planButtonWorking, rehydratePositions,
  planScaleDenom, loadTraceModule, loadAutotraceModule, planMarkFittings, planProgressShow,
  planProgressIndeterminate, nextFrame, drawingBytesForTrace, pdfjs, lineSegmentsForPage,
  segmentsInBox, TRACE_PX_PER_PT, TRACE_THICKNESS, planProgressCount, yieldToBrowser,
  planProgressHide, passLabel, planCalibrateScale, planShowScaleConfidence,
  applyDetectedScale:n=>{planOfferScale(n); if(el.planScale)el.planScale.value=String(n);planApplyScale(n);} });
const { roomHasArea, fillableRooms, fillReasonWords, fillReasonSummary, planSyncFillButton,
  planUndoFill, planApplyFill, planFillSignature, planFillAreas } = fillTools;

function planLevelForPage(page) {
  const seen = [];
  for (const r of state.rooms) {
    const lv = (r.level || '').trim();
    if (lv && !seen.includes(lv)) seen.push(lv);
  }
  return seen[page - 1] || (seen.length ? seen[seen.length - 1] : '');
}

/* ---- "Draw shape": a hand-drawn polygon with any number of edges ---------------------------------
 * The overlay (js/overlay.js, mode 'shape') reports a CLOSED ring in PDF space — the same space
 * room.poly uses for a traced outline — so a hand-drawn shape is stored, drawn, hit-tested, moved and
 * exported exactly like a traced one. Two extra things happen here:
 *   • a ring that crosses itself, or encloses almost no area, is refused with one plain line and never
 *     becomes a room (polyshape.polygonIsSimple / the MIN area rule);
 *   • a usable ring is offered to the user: it can become its OWN new room, or REPLACE the shape and
 *     AREA of an existing table row. Assigning a shape changes that room's area, and therefore its
 *     load — that is the whole point of tracing a real boundary by hand — and the chooser says so.
 * The area is the ring's shoelace converted to m² through the SAME points→metres conversion the
 * placed rectangles use (planview.areaFromRect, wrapped by polyshape.polyAreaM2): there is no second
 * formula. */

/** True when the user TYPED this room's area himself (areaTyped, set in onTableInput). That figure is
 *  the owner's own measurement: no geometry edit may replace it silently. A path that recomputes an
 *  area checks this FIRST and leaves the room exactly as typed instead. */
const shapeTools = createPlanShapeTools({ state, plan, roomDenom, roomById, planScaleDenom, setStatus,
  renderAll, saveSoon, saveNow, normalizeRoom, undoBegin, undoCommit, undoPush, addRooms, newId,
  el, closeDetail, ensureTableRoom, ensureUndoDeleteButton, $, esc, pickerRooms, roomOptionLabel,
  openDetail, planHideScaleFix, fmt, drawingBytesForTrace, loadTraceModule, pdfjs, planTraceBusy,
  planButtonWorking, planProgressShow, planProgressIndeterminate, nextFrame, planProgressCount,
  planProgressHide, planSync, planRenderGeometry, planLevelForPage, lineSegmentsForPage,
  segmentsInBox, TRACE_PX_PER_PT, TRACE_THICKNESS, ringFor, passLabel, planSetMode, planSelectRoom,
  NON_AC_WORDS });
const { areaIsTyped, isDrawnPolyRoom, roomHasShape, shapeRing, shapePage, setRoomRing,
  drawnPolyArea, ringAreaIfUsable, planConvertRectToPoly, planFitShapeToWalls, planDrawShape,
  planShowShapeChooser, planHideShapeChooser, planCommitShape, planDetachShape, planMoveShapeTo,
  planDrawRoom, planCreateShapeRoom } = shapeTools;

function planApplyScale(denom) {
  const n = Number(denom) || DEFAULT_SCALE_DENOM;
  state.project.planScale = n;
  let changed = 0, keptTrace = 0;
  for (const r of state.rooms) {
    // A TYPED area is the user's own figure, independent of the drawing scale: changing the scale must
    // not silently replace it (the same rule every geometry edit follows).
    if (areaIsTyped(r)) continue;
    if (!roomHasShape(r) || isPlacedRoom(r)) continue;
    if (isDrawnPolyRoom(r)) {
      // a HAND-DRAWN SHAPE owns its area through the RING, not through the bounding box, so it is
      // re-measured from the ring at the new scale (a traced outline keeps the old rect behaviour)
      r.scaleDenom = n;
      r.area = round2(polyAreaM2(r.poly, n));
      changed += 1;
      continue;
    }
    // A TRACED OUTLINE also has a `poly`. Moving one in Select mode writes `room.rect` = the ring's
    // bounding box while leaving `source !== 'drawn'` (see setRoomRing), so this else-branch used to
    // treat that bbox as the room's own rectangle and OVERWRITE `room.area` with areaFromRect(bbox) —
    // silently changing an L-shaped traced room's area (and load) when the user only changed scale.
    // A traced room's area is the plan's own figure, so it is never re-measured from a box here.
    if (Array.isArray(r.poly) && r.poly.length > 2) { keptTrace += 1; continue; }
    const dims = dimsFromRect(r.rect, n);
    r.scaleDenom = n;
    r.area = round2(areaFromRect(r.rect, n));
    r.length = round2(dims.length);
    r.width = round2(dims.width);
    changed += 1;
  }
  renderAll();
  saveSoon();
  const keptNote = keptTrace
    ? ` ${keptTrace} traced outline(s) kept their own area.`
    : '';
  setStatus('ok', changed
    ? `Drawing scale 1:${n} — ${changed} drawn room(s) re-measured from their own shapes ` +
      `(a rectangle from its box, a drawn shape from its ring).${keptNote}`
    : `Drawing scale set to 1:${n}. Rooms you draw are measured at this scale.${keptNote}`, 'plan');
}

/* ------------------------------------------------------------------ */
/* the drawing, remembered in this browser                             */
/* ------------------------------------------------------------------ */

/** Keep the drawing in this browser so a refresh does not lose it. Never fatal: a browser without
 *  IndexedDB, or a full quota, costs the user nothing beyond the drawing not coming back — the rooms,
 *  the table and the load are all saved separately and are unaffected. */
async function storeDrawing(bytes, name) {
  try {
    const mod = await import('./drawstore.js');
    // owned: true — this buffer is our own private copy, so it need not be copied again
    const res = await mod.putDrawing({ name: name || 'drawing.pdf', bytes, page: plan.page, owned: true }, drawingStoreKey);
    if (res.ok) {
      plan.stored = true;
    } else if (res.reason === 'too-big') {
      setStatus('warn', `This drawing is ${Math.round((res.size || 0) / 1048576)} MB — too large to keep in this ` +
        `browser, so it will be gone after a refresh. Your rooms, the table and the load are still saved.`);
    } else if (res.reason === 'quota') {
      setStatus('warn', 'This browser has no room to keep the drawing, so it will be gone after a refresh. ' +
        'Your rooms, the table and the load are still saved.');
    }
  } catch (err) {
    console.warn('[plan] could not keep the drawing for next time:', (err && err.message) || err);
  }
}

/** Put the drawing back on screen after a reload: the rooms come from the saved project, the sheet
 *  itself from this browser's storage. */
async function restoreDrawing() {
  if (!el.planCard) return;
  try {
    const mod = await import('./drawstore.js');
    const rec = await mod.getDrawing(drawingStoreKey);
    if (!rec) return;
    // magic bytes: never hand pdf.js something that is not a PDF, and never keep a bad one (a stored
    // HTML error page once reached this path and surfaced as "Invalid PDF structure")
    const head = new Uint8Array(rec.bytes.slice(0, 5));
    const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2d;
    if (!isPdf) { await mod.clearDrawing(drawingStoreKey); return; }
    await openPlan(rec.bytes, {
      name: rec.name,
      page: rec.page || state.project.planPage,
      restoring: true,
      skipStore: true,
    });
    plan.stored = true;
  } catch (err) {
    console.warn('[plan] could not restore the drawing:', (err && err.message) || err);
  }
}

/** Put the plan panel back to its empty (no drawing) state and forget the stored drawing, so a reload
 *  cannot bring back a sheet the table no longer describes. Called by Clear all rooms. Idempotent and
 *  safe when no drawing is open. */
async function unloadPlan() {
  resetBoundaryPick?.();
  planClearPreview();
  if (plan.overlay) { try { plan.overlay.destroy(); } catch (err) { /* ignore */ } }
  if (plan.viewer) { try { plan.viewer.destroy(); } catch (err) { /* ignore */ } }
  plan.overlay = null;
  plan.viewer = null;
  plan.bytes = null;
  plan.traceBytes = null;
  plan.stored = false;
  plan.loaded = false;
  plan.page = 1;
  plan.pages = 1;
  plan.revealed = false;
  shapeTools.pendingShape = null;
  fillTools.clearUndo();          // the fill's Undo belonged to the drawing that is going away
  planAutoSetupDone.clear();       // nothing is set up on a drawing that is no longer loaded
  planSetupGen++;                  // and a run still working on it stops where it stands
  if (el.planPage) el.planPage.textContent = '1';
  if (el.planPages) el.planPages.textContent = '1';
  if (el.planCard) el.planCard.classList.add('hidden');   // the panel's empty/upload state
  if (typeof planTraceBusy === 'function') planTraceBusy(false);   // fill/undo/trace back to their empty state
  // With no drawing there is nothing to fill or trace: leave those buttons off rather than enabled-but-inert.
  if (el.planFillAreas) el.planFillAreas.disabled = true;
  if (el.planFillUndo) el.planFillUndo.disabled = true;
  // Drop the copy this browser kept, so a reload cannot restore a drawing that no longer matches the
  // (now empty) table. Never fatal: a browser without IndexedDB costs nothing here.
  try {
    const mod = await import('./drawstore.js');
    await mod.clearDrawing(drawingStoreKey);
  } catch (err) { /* nothing stored, or no store */ }
}

/** A normalised room name for matching: trimmed, inner whitespace collapsed, case-insensitive. */
function normalizeRoomName(name) {
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Recover the positions of rooms in a project saved before the parser recorded where the sheet names
 * them. The drawing is still in this browser (drawstore/IndexedDB), so parse it again with the same
 * browser-side call an upload uses, and hand each existing room that is missing `at` the point the
 * fresh parse found for it. ONLY `at` is copied: the user's name, area, size, type, include flag,
 * editing and any rectangle are left exactly as they were.
 * @returns {Promise<number>} how many rooms gained a position (0 when there is no stored drawing or
 *                            nothing matched).
 */
async function rehydratePositions() {
  const missing = state.rooms.filter((r) => r && typeof r === 'object' && !r.at);
  if (!missing.length) return 0;

  let rec = null;
  try {
    const mod = await import('./drawstore.js');
    rec = await mod.getDrawing(drawingStoreKey);
  } catch (err) {
    rec = null;
  }
  if (!rec || !rec.bytes) return 0;

  let out = null;
  try {
    // pdf.js DETACHES the buffer it is handed, so parse a private copy and leave the record usable.
    const buf = rec.bytes.slice(0);
    out = await parseOne(buf, rec.name || 'drawing.pdf', 0, 1);
  } catch (err) {
    console.warn('[plan] could not re-read the drawing to find room positions:', (err && err.message) || err);
    return 0;
  }

  // Match a fresh room to an existing one by page + area + normalised name — the three things a
  // saved room and the drawing must agree on. Keep the first match per key.
  const atKey = (room) => `${Number(room.page) || 1}|${Number(room.area)}|${normalizeRoomName(room.name)}`;
  const byKey = new Map();
  for (const r of (out && out.rooms) || []) {
    if (!r || !r.at || !Number.isFinite(r.at.x) || !Number.isFinite(r.at.y)) continue;
    const k = atKey(r);
    if (!byKey.has(k)) byKey.set(k, r.at);
  }

  let found = 0;
  for (const room of missing) {
    const at = byKey.get(atKey(room));
    if (!at) continue;
    room.at = { x: at.x, y: at.y };   // ONLY the position — every other field is the user's
    found += 1;
  }
  return found;
}

async function planGoTo(n) {
  if (!plan.viewer || plan.unavailable) return;
  const target = Math.max(1, Math.min(plan.pages, n));
  if (target === plan.page) return;
  plan.page = target;
  planSync();
  // remember which page the user is on: a refresh should hand the sheet back where they left it
  state.project.planPage = target;
  saveSoon();
  try {
    await plan.viewer.showPage(target);
    if (plan.overlay) { plan.overlay.resize(); plan.overlay.render(); }
  } catch (err) {
    setStatus('warn', `Could not show page ${target} (${(err && err.message) || err}).`, 'plan');
  }
  planSync();
}

let zoomBusy = false;
let zoomFactor = 1;

/** Zoom by a factor, coalescing clicks that land faster than a repaint — without losing any of them.
 *  Each setScale cancels the render in flight and paints the page again (half a second on a real CAD
 *  sheet), so one repaint per click queues work that is immediately thrown away and leaves the drawing
 *  showing an intermediate state. Here the counts are accumulated instead: every click multiplies
 *  zoomFactor, and the accumulated factor is applied once to the scale actually in effect. Reading the
 *  factor rather than a target scale is deliberate — several clicks can arrive in the same tick, when
 *  they would all read the same committed scale and the extra steps would be silently lost. */
async function planZoomBy(factor) {
  if (!plan.viewer || plan.unavailable) return;
  zoomFactor *= factor;
  if (zoomBusy) return;
  zoomBusy = true;
  try {
    while (zoomFactor !== 1) {
      const f = zoomFactor;
      zoomFactor = 1;
      await plan.viewer.setScale((plan.viewer.getScale() || 1) * f);
      if (plan.overlay) { plan.overlay.resize(); plan.overlay.render(); }
      planSync();
    }
  } catch (err) {
    setStatus('warn', `Could not zoom (${(err && err.message) || err}).`, 'plan');
  } finally {
    zoomBusy = false;
  }
}

async function planFitWidth() {
  if (!plan.viewer || plan.unavailable) return;
  try {
    await plan.viewer.fitWidth();
    if (plan.overlay) { plan.overlay.resize(); plan.overlay.render(); }
    planSync();
  } catch (err) {
    setStatus('warn', `Could not fit the drawing (${(err && err.message) || err}).`, 'plan');
  }
}

function planSetMode(mode) {
  // Two modes only: 'shape' (the drawing tool, default) and 'select' (Select / edit). The retired
  // 'draw' mode — and anything else a saved project might carry — migrates silently to 'shape'.
  state.ui.planMode = normalizePlanMode(mode);
  // keep the radio buttons in step with the state: the mode can also be changed from code (a closed
  // shape hands over to Select / edit), and a stale radio would then swallow the next click on it.
  if (el.planModeShape) el.planModeShape.checked = state.ui.planMode === 'shape';
  if (el.planModeSelect) el.planModeSelect.checked = state.ui.planMode === 'select';
  if (plan.overlay) { plan.overlay.setMode(state.ui.planMode); plan.overlay.render(); }
  planSync();
  saveSoon();
}

const { planWireGestures, planClearPreview, gestureActive } = createPlanGestures({
  state, el, plan, setStatus, planScaleDenom, planSync,
  undoPlanEdit, planDrawRoom, reserveTotalsBar, clearPendingUndo: () => { pendingUndo = null; }
});

/** Body reserves exactly the totals bar's own height, MEASURED — the fixed 50 px in the stylesheet was
 *  not enough once the bar wraps. On a phone (390 px) the bar is two lines tall, so the last controls on
 *  the page — the plan toolbar buttons "Remove placed rooms", "Trace real outlines", "Remove outlines" —
 *  ended up behind it and could not be tapped. Reported from real use. */
function reserveTotalsBar() {
  if (!el.totalsBar) return;
  const h = el.totalsBar.hidden ? 0 : Math.ceil(el.totalsBar.getBoundingClientRect().height);
  document.body.style.paddingBottom = `${Math.max(h, 8)}px`;
}

let resetBoundaryPick;
function planWire() {
  if (plan.wired) return;
  plan.wired = true;
  resetBoundaryPick = wireBoundaryPick({el,plan,state,planScaleDenom,planSetMode,planDrawShape,
    shapeTools,drawingBytesForTrace,pdfjs,loadTraceModule,lineSegmentsForPage});
  if (el.planScale) {
    planRenderScaleOptions();
    el.planScale.addEventListener('change', () => {
      const opt = el.planScale.options[el.planScale.selectedIndex];
      // The `Custom…` sentinel asks for a denominator; it is never applied as a scale itself.
      if (opt && opt.value === CUSTOM_SCALE_VALUE) { planAskCustomScale(); return; }
      const fromDrawing = !!(opt && opt.dataset && opt.dataset.fromDrawing);
      planApplyScale(el.planScale.value);
      // Choosing the scale the outlines imply re-runs the trace straight away — that is the whole point
      // of offering it. Any other scale change keeps its old behaviour exactly. Either way the old
      // one-click fix is stale now, so it goes.
      resetBoundaryPick?.();
    if (fromDrawing) planTraceOutlines(); else planHideScaleFix();
    });
  }
  if (el.planPrev) el.planPrev.addEventListener('click', () => planGoTo(plan.page - 1));
  if (el.planNext) el.planNext.addEventListener('click', () => planGoTo(plan.page + 1));
  if (el.planZoomIn) el.planZoomIn.addEventListener('click', () => planZoomBy(1.25));
  if (el.planZoomOut) el.planZoomOut.addEventListener('click', () => planZoomBy(1 / 1.25));
  if (el.planFit) el.planFit.addEventListener('click', planFitWidth);
  if (el.planModeShape) el.planModeShape.addEventListener('change', () => planSetMode('shape'));
  if (el.planModeSelect) el.planModeSelect.addEventListener('change', () => planSetMode('select'));
  if (el.planShapeAssignGo) el.planShapeAssignGo.addEventListener('click', () => {
    planCommitShape(el.planShapeAssignRoom ? el.planShapeAssignRoom.value : '');
  });
  if (el.planShapeAssignClose) el.planShapeAssignClose.addEventListener('click', () => planCommitShape(null));
  if (el.planPlaceAll) el.planPlaceAll.addEventListener('click', planPlaceAllRooms);
  if (el.planPlaceClear) el.planPlaceClear.addEventListener('click', planClearPlaced);
  if (el.planTraceOutlines) el.planTraceOutlines.addEventListener('click', planTraceOutlines);
  if (el.planTraceClear) el.planTraceClear.addEventListener('click', planTraceClear);
  if (el.planFillAreas) el.planFillAreas.addEventListener('click', planFillAreas);
  if (el.planFillUndo) el.planFillUndo.addEventListener('click', planUndoFill);
  planWireGestures();
}

/** Open a drawing in the plan panel. Safe to call for every upload: the panel is an enhancement. */
async function openPlan(bytes, opts) {
  if (!bytes || !el.planCard) return;
  const o = opts || {};
  // Give this drawing an identity BEFORE anything can detach or copy the bytes: every shape measured
  // from it is tagged with it, and the overlay paints only shapes that match the drawing now loaded.
  resetBoundaryPick?.();
  if(shapeTools.pendingShape?.picked)planCommitShape(null);
  // Mixed imports can contain labels in unrelated coordinate systems.
  plan.useScanLabels = !o.scanUpload || !!o.freshPlan;
  plan.freshPlan = !!o.freshPlan;
  plan.drawingId = drawingIdentity(bytes);
  plan.loaded = false;               // until the viewer has really shown it (set at the end of the try)
  scaleFixUsedDrawing = undefined;   // a different drawing has its own one-click scale fix
  // pdf.js DETACHES the ArrayBuffer it is handed — it transfers it to its worker — so a buffer shared
  // with the parser is already dead for whoever asks second ("ArrayBuffer at index 0 is already
  // detached"). The plan view therefore gets its own copy, taken synchronously here, before any await,
  // because the parse is running concurrently and may detach the original at any moment.
  const own = (bytes instanceof Uint8Array) ? bytes.slice().buffer : bytes.slice(0);
  // a second copy for the browser store: pdf.js will detach `own` during load, and the saved drawing
  // has to outlive that (this is what makes the drawing still be here after a refresh)
  const keep = o.skipStore ? null : own.slice(0);
  // The outline tracer needs the bytes too. Keep this copy in memory so tracing does not depend on the
  // IndexedDB write having finished (a user can click Trace the moment the rooms appear); putDrawing
  // stores it with `owned: true` and a plain structured clone, which copies rather than detaches, so
  // this same buffer stays alive. On a restore there is no `keep` and the tracer reads the stored copy.
  plan.traceBytes = keep;            // null on a restore: the store certainly has the drawing there
  const mods = await ensurePlanModules();
  if (!mods) return;
  plan.bytes = own;
  el.planCard.classList.remove('hidden');
  window.dispatchEvent(new Event('ll-render'));
  try {
    if (!plan.viewer) {
      plan.viewer = mods.createViewer(el.planView, {
        pdfjsUrl: new URL('../vendor/pdf.min.mjs', import.meta.url).href,
        workerUrl: pdfjs.GlobalWorkerOptions.workerSrc,
      });
      if (typeof plan.viewer.on === 'function') {
        plan.viewer.on('pagechange', (e) => { if (e && e.page) { resetBoundaryPick?.(); plan.page = e.page; planSync(); } });
        plan.viewer.on('rendered', () => {
          plan.page = (typeof plan.viewer.getCurrentPage === 'function') ? plan.viewer.getCurrentPage() : plan.page;
          if (plan.overlay) { plan.overlay.resize(); plan.overlay.render(); }
          planSync();
        });
      }
      plan.overlay = mods.createOverlay(el.planView, {
        getViewport: () => plan.viewer.getViewport(),
        getRooms: () => state.rooms,
        getPage: () => plan.page,
        getSelectedId: () => state.ui.openId || null,
        getScaleDenom: planScaleDenom,
        getDrawingId: () => plan.drawingId,
        getMode: () => state.ui.planMode,
        getAreaText: planRoomAreaText,   // the on-drawing area chip (formatted here, not in the overlay)
        onPaint: () => window.dispatchEvent(new Event('ll-overlay')),
        onDraw: planDrawRoom,
        onDrawShape: planDrawShape,
        onSelect: planSelectRoom,
        onRoomMoved: planRoomMoved,
        onRoomMoveEnd: planRoomMoveEnd,
        onDelete: planDeleteRoom,
      });
      if (plan.overlay.setMode) planSetMode(state.ui.planMode);   // also syncs the mode radios
  if (el.planLinkMove) {
    el.planLinkMove.addEventListener('click', () => {
      if (el.planLinkTarget && el.planLinkTarget.value) {
        planMoveShapeTo(state.ui.openId, el.planLinkTarget.value);
      } else {
        setStatus('warn', 'Choose the room to move this shape to first — the list starts on "Choose a room…", '
          + 'so pressing Move without picking one cannot move a shape onto a room you never chose.', 'plan');
      }
    });
  }
  // Same handler as the breakdown's button (#bdShapeFit), so bubbling out behaves identically
  // whether you reach it under the drawing or inside the room's breakdown.
  if (el.planShapeFit) {
    el.planShapeFit.addEventListener('click', () => planFitShapeToWalls(state.ui.openId));
  }
  if (el.planLinkDetach) {
    el.planLinkDetach.addEventListener('click', () => planDetachShape(state.ui.openId));
  }
      planWire();
    }
    const info = await plan.viewer.load(own);
    plan.pages = (info && info.pages) || 1;
    if (typeof plan.viewer.fitWidth === 'function') await plan.viewer.fitWidth();
    else await plan.viewer.showPage(1);
    // land on the page the user was last looking at (a reload should hand the sheet back as it was).
    // state.project.planPage WINS: it is updated on every page change, while the stored record's page
    // is only whatever it was when the drawing was saved — preferring that sent the reader back to
    // page 1 after a reload.
    const want = Number(state.project.planPage || o.page) || 1;
    if (want > 1 && want <= plan.pages && typeof plan.viewer.showPage === 'function') {
      await plan.viewer.showPage(want);
    }
    plan.page = (typeof plan.viewer.getCurrentPage === 'function') ? plan.viewer.getCurrentPage() : 1;
    if (plan.overlay) { plan.overlay.resize(); plan.overlay.render(); }
    planSync();
    plan.loaded = true;window.dispatchEvent(new Event('ll-render'));   // on screen now — the auto-setup waits for this AND for the rooms to exist
    if (keep) storeDrawing(keep, o.name);
    if(o.scanUpload)resetBoundaryPick?.automatic();
    // A drawing just loaded: if rooms still carry shapes measured on an EARLIER drawing, say so (with
    // the count) and keep the one-click removal control in step. A restore of the SAME drawing finds
    // no stale shapes, so nothing is said and nothing changes.
    planAnnounceStaleShapes();
    // bring the drawing into view the first time one loads: the panel is below the upload box, and
    // 'nearest' only scrolls when it is actually off-screen, so it never yanks a visible page around.
    // Never on a restore: reloading a page should leave the reader where they are.
    if (!plan.revealed && !o.restoring) {
      plan.revealed = true;
      try { el.planCard.scrollIntoView({ block: 'nearest' }); } catch (err) { /* older browsers */ }
    }
    // The drawing is up: place its rooms and trace their outlines by itself, if the rooms are here and
    // the drawing does not already carry geometry (a re-load or a restored project is left alone).
    maybeAutoSetupPlan();
  } catch (err) {
    // Say it out loud as well as on screen: a silent catch here once hid a broken plan view, and
    // the message was then overwritten by the next status update from the parse.
    console.warn('[plan] could not open the drawing:', (err && err.message) || err);
    setStatus('warn', `The drawing could not be shown in the plan view (${(err && err.message) || err}). ` +
      `The rooms, the table and the load are unaffected.`, 'plan');
  }
}


  const planDebugSnapshot = () => ({ gen: planSetupGen, running: planAutoSetupRunning });
  const hasPendingShape = () => !!shapeTools.pendingShape;
  const invalidatePlanSetup = () => ++planSetupGen;
  return { sameDrawingKey, ensurePlanModules, planScaleDenom, planRoomAreaText, planHintText, planSync, planRenderGeometry, drawingIdentity, polyIsStale, rectIsStale, staleShapeRooms, ensureStaleShapesButton, updateStaleShapesButton, planAnnounceStaleShapes, removeStaleShapes, planSelectRoom, scrollRowIntoView, flashTableRow, roomDenom, roomById, undoBegin, undoCommit, undoPush, undoPlanEdit, planRoomMoved, planRoomMoveEnd, planDeleteRoom, planPlaceAllRooms, planClearPlaced, lineSegmentsForPage, segmentsInBox, ringFor, largestRing, traceReasonBucket, bump, positionedRooms, drawingBytesForTrace, nextFrame, planTraceBusy, placePlanProgress, planProgressShow, planProgressCount, planProgressIndeterminate, planProgressHide, planButtonWorking, yieldToBrowser, planTraceOutlines, roomsHavePlanGeometry, maybeAutoSetupPlan, planAutoSetup, planAutoSetupStatus, planShowScaleFix, planHideScaleFix, planCalibrateScale, scaleBannerText, planShowScaleConfidence, planOfferScale, isPresetScale, planRenderScaleOptions, planApplyCustomScale, planAskCustomScale, passLabel, planTraceClear, roomHasArea, fillableRooms, fillReasonWords, fillReasonSummary, planSyncFillButton, planUndoFill, planApplyFill, planFillSignature, planFillAreas, planLevelForPage, areaIsTyped, isDrawnPolyRoom, roomHasShape, shapeRing, shapePage, setRoomRing, drawnPolyArea, ringAreaIfUsable, planConvertRectToPoly, planFitShapeToWalls, planDrawShape, planShowShapeChooser, planHideShapeChooser, planCommitShape, planDetachShape, planMoveShapeTo, planDrawRoom, planCreateShapeRoom, planApplyScale, storeDrawing, restoreDrawing, unloadPlan, normalizeRoomName, rehydratePositions, planGoTo, planZoomBy, planFitWidth, planSetMode, reserveTotalsBar, planWire, openPlan, plan, scaleFixUsedDrawing, DRAWING_ID_SAMPLE, btnStaleShapes, rowFlashTimer, undoStack, UNDO_DEPTH, pendingUndo, cloneRooms, TRACE_PX_PER_PT, TRACE_THICKNESS, yieldChannel: traceTools.yieldChannel, get yieldResolvers() { return traceTools.yieldResolvers; }, planAutoSetupDone, planSetupGen, planAutoSetupRunning, CUSTOM_SCALE_VALUE, CUSTOM_SCALE_MAX, FILL_REASON_WORDS: fillTools.FILL_REASON_WORDS, get lastFill() { return fillTools.lastFill; }, get pendingShape() { return shapeTools.pendingShape; }, FIT_BUBBLE_M: shapeTools.FIT_BUBBLE_M, FIT_PRUNE_M: shapeTools.FIT_PRUNE_M, zoomBusy, zoomFactor, planDebugSnapshot, hasPendingShape, invalidatePlanSetup };
}



