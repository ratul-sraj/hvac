import { areaFromRect, normalizeRect, rectIsUsable, rectToViewBox, viewPointToPdf } from './planview.js';

export function createPlanGestures({
  state, el, plan, setStatus, planScaleDenom, planSync,
  undoPlanEdit, planDrawRoom, reserveTotalsBar, clearPendingUndo
}) {
  /* ---- one drawing tool, two gestures (the merged 'Draw shape') ------------------------------------
   * The retired 'Draw room' mode (a bare press-move-release = a rectangle) is folded into 'Draw shape'.
   * The overlay still owns the polygon gestures (a click adds a corner; close on the first corner /
   * double-click / Enter; Backspace; Escape). The app adds the DRAG gesture on top.
   *
   * The overlay's <svg> is a descendant of #planView, so a capture-phase listener on #planView sees
   * every pointer event BEFORE the overlay's own listeners. That is what lets a drag be recognised and
   * taken over before it can leave a stray corner behind:
   *
   *   • a press-and-release that never leaves PLAN_DRAG_PX is left entirely to the overlay — a click,
   *     which adds one polygon corner exactly as before;
   *   • once the pointer travels further than that, the gesture is a RECTANGLE. The overlay's
   *     in-progress shape draft is dropped (setMode('shape') cancels it), the overlay is stopped from
   *     seeing this and every later move, and the app rubber-bands the box itself;
   *   • on release the finished rectangle goes to planDrawRoom() — the very path the old Draw room mode
   *     used, so the room, its area, its table row and the load are all unchanged.
   */
  const PLAN_DRAG_PX = 6;      // a press that travels beyond this (view px) is a drag, not a click
  // At 1:20/1:50 a 3×3 pt rectangle rounds to 0.00 m². Such a rectangle is not a room: it would add a
  // junk zero row (and a bogus outline), so it is refused with a status message instead.
  const MIN_ROOM_AREA_M2 = 0.01;
  let planGesture = null;      // { startView, startPdf, page, drag, pointerId, droppedDraft }
  let planSpaceHeld = false;   // Space is the pan modifier, exactly as it is in the overlay

  function planGestureSpaceKey(e) {
    return e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar';
  }

  // The same text-entry rule js/overlay.js uses (isTextEntry): Space must never start a pan, and must
  // never let the overlay start a polygon, while the user is typing — including while typing in the
  // room-name box. Holding Space there used to set the pan flag and made the app skip the gesture while
  // the overlay still started a polygon, so the two disagreed about the same keystroke.
  const PLAN_TEXT_INPUT_TYPES = new Set([
    'text', 'search', 'url', 'tel', 'email', 'password', 'number',
    'date', 'datetime-local', 'month', 'week', 'time',
  ]);
  function planIsTextEntry(node) {
    if (!node || node === document) return false;
    const tag = String(node.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (node.isContentEditable === true) return true;
    if (tag !== 'INPUT') return false;
    return PLAN_TEXT_INPUT_TYPES.has(String(node.getAttribute('type') || 'text').toLowerCase());
  }

  function planGestureViewport() {
    const vp = plan.viewer && typeof plan.viewer.getViewport === 'function' ? plan.viewer.getViewport() : null;
    return vp && typeof vp.convertToPdfPoint === 'function' ? vp : null;
  }

  function planGesturePoint(e) {
    const svg = plan.overlay && plan.overlay.el;
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** The rubber band + the live size/area readout, drawn straight onto the overlay <svg> (the overlay's
   *  own render() only replaces its <g> children, so these survive it). Mirrors what Draw room showed. */
  function planShowPreview(rect) {
    planClearPreview();
    const vp = planGestureViewport();
    const svg = plan.overlay && plan.overlay.el;
    if (!vp || !svg) return;
    const box = rectToViewBox(vp, rect);
    const band = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    band.setAttribute('class', 'plan-draft-box');
    band.setAttribute('x', box.x);
    band.setAttribute('y', box.y);
    band.setAttribute('width', box.w);
    band.setAttribute('height', box.h);
    band.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(band);

    const denom = planScaleDenom();
    const mPerPt = Math.sqrt(areaFromRect({ x: 0, y: 0, w: 1, h: 1 }, denom));
    const area = areaFromRect(rect, denom);
    const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    t.setAttribute('class', 'plan-overlay-readout');
    t.setAttribute('text-anchor', 'start');
    t.setAttribute('data-area-m2', String(Math.round(area * 100) / 100));
    t.textContent = `${(rect.w * mPerPt).toFixed(2)} × ${(rect.h * mPerPt).toFixed(2)} m · ${area.toFixed(2)} m²`;
    const w = Number(svg.getAttribute('width')) || 0;
    const h = Number(svg.getAttribute('height')) || 0;
    t.setAttribute('x', String(Math.max(2, Math.min(box.x + box.w + 12, w - 4))));
    t.setAttribute('y', String(Math.max(14, Math.min(box.y + box.h + 20, h - 4))));
    svg.appendChild(t);
    plan.preview = [band, t];
  }

  function planClearPreview() {
    if (!plan.preview) return;
    for (const node of plan.preview) if (node.parentNode) node.parentNode.removeChild(node);
    plan.preview = null;
  }

  function planGestureDown(e) {
    if (plan.unavailable || !plan.overlay) return;
    if (state.ui.planMode !== 'shape') return;
    if (planGesture) return;    // a press is already in flight: a second finger must not restart it
    if (e.pointerType === 'mouse' && e.button !== 0) return;   // middle-drag pans, owned by the overlay
    if (planSpaceHeld) return;                                 // Space + drag pans, owned by the overlay
    const vp = planGestureViewport();
    const p = planGesturePoint(e);
    if (!vp || !p) return;
    // Deliberately NOT stopped: the overlay still needs the press for the click (polygon) gesture.
    // Pointer capture is NOT taken here: capturing on the press would retarget the pointerup to
    // #planView and the overlay (a CHILD of it) would never see the click, so every polygon vertex
    // would be lost. Capture is taken the moment the press becomes a DRAG instead (see planGestureMove).
    // `draftBefore`: whether a polygon was ALREADY in progress when this press landed. This handler is
    // a CAPTURE-phase listener on an ancestor of the overlay, so it runs BEFORE the overlay's own
    // pointerdown — which starts a 1-vertex draft on EVERY press in Draw shape mode. Reading hasDraft()
    // here, and not later in the move, is what tells a real multi-corner shape from the throwaway
    // 1-vertex draft this very press just created.
    planGesture = {
      startView: p, startPdf: viewPointToPdf(vp, p), page: plan.page || 1,
      drag: false, pointerId: e.pointerId,
      draftBefore: !!(plan.overlay && typeof plan.overlay.hasDraft === 'function' && plan.overlay.hasDraft()),
    };
  }

  /** Release the pointer captured when the press became a drag (idempotent; safe with no capture). */
  function planReleaseCapture(id) {
    try { el.planView.releasePointerCapture(id); } catch (err) { /* never captured, or already gone */ }
  }

  function planGestureMove(e) {
    const g = planGesture;
    if (!g) return;
    // A SECOND finger (or pen) must not corrupt the rectangle: only the pointer that started the
    // gesture may move it.
    if (e.pointerId !== g.pointerId) return;
    // No button (or contact) is down any more: this is a stale gesture whose pointerup was missed,
    // not a drag. Ignoring it stops a phantom rubber band following later hovers.
    if (e.buttons === 0) return;
    const p = planGesturePoint(e);
    if (!p) return;
    if (!g.drag) {
      const far = Math.max(Math.abs(p.x - g.startView.x), Math.abs(p.y - g.startView.y));
      if (far <= PLAN_DRAG_PX) return;   // still a click: leave it to the overlay
      // A drag: it is a RECTANGLE. Drop the corner the overlay just placed at the press, take the
      // gesture over (so the overlay sees no more of it), and rubber-band the box ourselves.
      g.drag = true;
      // Switching the overlay's mode discards EVERY vertex of a polygon the user was drawing, so note
      // whether a real polygon was already in progress before the mode change wipes it, and warn when
      // the drag finishes. `draftBefore` (read at the press, before the overlay's own startShape) tells
      // a real shape from the throwaway 1-vertex draft every press in Draw shape mode creates.
      g.droppedDraft = !!g.draftBefore;
      if (typeof plan.overlay.setMode === 'function') plan.overlay.setMode('shape');
      // NOW capture the pointer. A drag that leaves the plan area would otherwise never deliver its
      // pointerup here: the rubber band would freeze, the gesture would never clear, and every later
      // hover would draw a phantom band. Capture is taken only once the press is a DRAG, so a plain
      // click still reaches the overlay and polygon drawing is unaffected. Best effort: a browser
      // without pointer capture keeps the old behaviour.
      try { el.planView.setPointerCapture(g.pointerId); } catch (err) { /* no capture available */ }
      e.stopPropagation();
    } else {
      e.stopPropagation();
    }
    const vp = planGestureViewport();
    if (!vp) return;
    planShowPreview(normalizeRect(g.startPdf, viewPointToPdf(vp, p)));
  }

  function planGestureUp(e) {
    const g = planGesture;
    if (!g) return;
    if (e.pointerId !== g.pointerId) return;   // another pointer lifting must not end this gesture
    planGesture = null;
    planReleaseCapture(e.pointerId);
    if (!g.drag) return;   // a click: the overlay has already turned it into a polygon corner
    e.stopPropagation();
    planClearPreview();
    const vp = planGestureViewport();
    const p = planGesturePoint(e);
    if (!vp || !p) return;
    const denom = planScaleDenom();
    const rect = normalizeRect(g.startPdf, viewPointToPdf(vp, p));
    const replaced = g.droppedDraft
      ? 'That drag replaced the shape you were drawing — its corners were dropped. '
      : '';
    if (rectIsUsable(rect) && areaFromRect(rect, denom) >= MIN_ROOM_AREA_M2) {
      planDrawRoom({ ...rect, page: g.page }, { page: g.page });
      if (replaced) setStatus('warn', replaced + 'A small rectangle was added in its place.', 'plan');
      return;
    }
    // Too small to be a room at this scale: say so rather than discarding silently (it would have
    // added a junk 0.00 m² row), and always say so when the drag also threw away a drawn shape.
    setStatus('warn', replaced +
      `That drag was too small to make a room (under ${MIN_ROOM_AREA_M2} m² at 1:${denom}). Nothing was added.`, 'plan');
  }

  function planGestureCancel(e) {
    if (planGesture && e && typeof e.pointerId === 'number' && e.pointerId !== planGesture.pointerId) return;
    if (planGesture) planReleaseCapture(planGesture.pointerId);
    planGesture = null;
    // An abandoned gesture is not an edit: drop the snapshot it had begun, or a later Ctrl+Z could reach
    // back past it and undo something else the reader changed in the meantime.
    clearPendingUndo();
    planClearPreview();
  }

  /** The merged drawing gestures. Wired once, with the rest of the plan panel. */
  function planWireGestures() {
    if (!el.planView) return;
    // capture:true — #planView is an ANCESTOR of the overlay <svg>, so these run before the overlay's
    // own handlers and can decide whether the press is a click (polygon) or a drag (rectangle).
    el.planView.addEventListener('pointerdown', planGestureDown, true);
    el.planView.addEventListener('pointermove', planGestureMove, true);
    el.planView.addEventListener('pointerup', planGestureUp, true);
    el.planView.addEventListener('pointercancel', planGestureCancel, true);
    // The overlay adds a corner on its own pointerdown and takes one back on Backspace, and in shape mode
    // it reports NOTHING to the app — so without these two listeners the corner count on screen would
    // stay stale and the shape would look like it was never started. Bubble phase: the overlay's own
    // handlers have already run by the time these fire.
    el.planView.addEventListener('click', () => { if (plan.overlay && plan.overlay.hasDraft && plan.overlay.hasDraft()) planSync(); });
    window.addEventListener('keyup', (e) => {
      // Refresh on the KEYSTROKE itself, not only while a draft still exists. Escape THROWS THE DRAFT
      // AWAY, so by the time this fires hasDraft() is false, the refresh was skipped, and the line under
      // the drawing went on telling the user to "press Enter to finish the shape" for a shape that no
      // longer existed. Reported from real use.
      if (e.key === 'Backspace' || e.key === 'Escape') planSync();
    });
    // The totals bar is FIXED to the bottom and body reserves its height (reserveTotalsBar below).
    // Wrapping on a narrow screen changes that height, so measure it again when the window changes shape.
    window.addEventListener('resize', reserveTotalsBar);
    window.addEventListener('keydown', (e) => {
      // Space is the pan modifier — but never while the user is typing (the room-name box, a table
      // cell). Without this guard, holding Space to type a space set the pan flag, so the app skipped
      // the press while the overlay still started a polygon: the two disagreed about one keystroke.
      if (planGestureSpaceKey(e) && !planIsTextEntry(document.activeElement) && !planIsTextEntry(e.target)) {
        planSpaceHeld = true;
      }
      if (e.key === 'Escape' && planGesture) planGestureCancel();
    });
    window.addEventListener('keydown', (e) => {
      // Ctrl+Z (Cmd+Z on a Mac) takes back the last edit made on the DRAWING: the shape the reader dragged
      // by mistake, the vertex they caught instead of the one they meant. Never while typing - inside a
      // text box Ctrl+Z belongs to the text.
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (String(e.key || '').toLowerCase() !== 'z') return;
      if (planIsTextEntry(document.activeElement) || planIsTextEntry(e.target)) return;
      if(document.body.classList.contains("studio-active"))return;
      if (undoPlanEdit()) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => { if (planGestureSpaceKey(e)) planSpaceHeld = false; });
    window.addEventListener('blur', () => { planSpaceHeld = false; });
  }

  return { planWireGestures, planClearPreview, gestureActive: () => Boolean(planGesture) };
}
