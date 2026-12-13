/** SVG room and interaction-handle builders. All DOM and presentation dependencies are injected. */
export function createOverlayShapes({
  documentRef, numberText, svgNamespace, isPlacedRoom, roomLabel,
  handleDrawPx, handleNames, vertexDrawPx, edgeDrawPx, markerPx, focusRingPx, focusCrossPx,
}) {
  const document = documentRef, num = numberText, SVG_NS = svgNamespace;
  const HANDLE_DRAW_PX = handleDrawPx, HANDLE_NAMES = handleNames;
  const VERTEX_DRAW_PX = vertexDrawPx, EDGE_DRAW_PX = edgeDrawPx;
  const MARKER_PX = markerPx, FOCUS_RING_PX = focusRingPx, FOCUS_CROSS_PX = focusCrossPx;
  /** One room's <g class="plan-room">. `ring`, when given, is the traced outline in VIEW pixels and
   *  the shape is a <polygon>; otherwise the rect view `box` is drawn as a <rect>. Everything else —
   *  classes, data attributes, label, and whether grips are added — is identical for both, except
   *  that ONLY a rectangle gets the four resize grips (an outline has no box to resize). */
  function roomShape(room, box, ring, selected, dragging) {
    const g = document.createElementNS(SVG_NS, 'g');
    const excluded = room.include === false;
    const isPoly = !!ring;
    g.setAttribute('class',
      'plan-room' + (excluded ? ' is-excluded' : ' is-included')
      + (selected ? ' is-selected' : '') + (dragging ? ' is-dragging' : ''));
    g.setAttribute('data-room-id', room.id == null ? '' : String(room.id));
    g.setAttribute('data-include', excluded ? 'false' : 'true');
    // data-shape tells a traced outline from an ordinary rectangle (tests + CSS).
    g.setAttribute('data-shape', isPoly ? 'poly' : 'rect');
    // A HAND-DRAWN polygon is marked so CSS can give it a distinct look from a traced outline.
    if (isPoly && room.source === 'drawn') g.setAttribute('data-source', 'drawn');
    if (isPlacedRoom(room)) g.setAttribute('data-placed', 'true');
    if (selected) g.setAttribute('data-selected', 'true');

    const shape = document.createElementNS(SVG_NS, isPoly ? 'polygon' : 'rect');
    shape.setAttribute('class', 'plan-room-box');
    if (isPoly) {
      shape.setAttribute('points', ring.map((p) => `${num(p.x)},${num(p.y)}`).join(' '));
    } else {
      shape.setAttribute('x', num(box.x));
      shape.setAttribute('y', num(box.y));
      shape.setAttribute('width', num(box.w));
      shape.setAttribute('height', num(box.h));
    }
    shape.setAttribute('vector-effect', 'non-scaling-stroke');
    g.appendChild(shape);

    const label = roomLabel(room, box, ring);
    if (label) g.appendChild(label);
    // The four corner grips, only on the selected RECTANGLE — the room the resize gesture can act on.
    // They are drawn from the SAME view box as the outline, and are presentational only: the grab
    // test is geometric (handleAtPoint on PDF points), never a hit on this DOM. An OUTLINE gets its
    // own VERTEX + EDGE-MIDPOINT grips instead (see polyHandleShape): it has no box to drag, and
    // silently turning it into a rectangle would be a lie about its shape.
    if (selected && !isPoly) g.appendChild(handleShape(box));
    else if (selected && isPoly) g.appendChild(polyHandleShape(ring));
    return g;
  }

  /** The vertex squares (+ edge-midpoint diamonds) of a SELECTED polygon room, as a
   *  <g class="plan-handles">. Presentational only: pointer-events:none, because the grab test is
   *  geometric (ringVertexAt / ringMidpointAt on PDF points), exactly like the rect corner grips. */
  function polyHandleShape(ringView) {
    const wrap = document.createElementNS(SVG_NS, 'g');
    wrap.setAttribute('class', 'plan-handles');
    const halfV = VERTEX_DRAW_PX / 2;
    const halfE = EDGE_DRAW_PX / 2;
    // edge midpoints first, so a vertex square always draws on top of a midpoint diamond
    for (let i = 0; i < ringView.length; i += 1) {
      const a = ringView[i], b = ringView[(i + 1) % ringView.length];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const d = document.createElementNS(SVG_NS, 'path');
      d.setAttribute('class', 'plan-edge-handle');
      d.setAttribute('d',
        `M ${num(mx)},${num(my - halfE)} L ${num(mx + halfE)},${num(my)} ` +
        `L ${num(mx)},${num(my + halfE)} L ${num(mx - halfE)},${num(my)} Z`);
      wrap.appendChild(d);
    }
    for (const p of ringView) {
      const h = document.createElementNS(SVG_NS, 'rect');
      h.setAttribute('class', 'plan-vertex-handle');
      h.setAttribute('x', num(p.x - halfV));
      h.setAttribute('y', num(p.y - halfV));
      h.setAttribute('width', num(VERTEX_DRAW_PX));
      h.setAttribute('height', num(VERTEX_DRAW_PX));
      wrap.appendChild(h);
    }
    return wrap;
  }

  /** The four corner grips of a room's view box, as a <g class="plan-handles">. A rectangle also gets
   *  a small diamond at the MIDDLE of each edge: dragging one of those is how a locator box becomes a
   *  real polygon (see the 'convert' drag in onPointerDown). They carry the same class the polygon
   *  edge handles use and are presentational only — the grab test is geometric, in PDF points. */
  function handleShape(box) {
    const wrap = document.createElementNS(SVG_NS, 'g');
    wrap.setAttribute('class', 'plan-handles');
    const half = HANDLE_DRAW_PX / 2;
    const corners = {
      nw: { x: box.x, y: box.y },
      ne: { x: box.x + box.w, y: box.y },
      se: { x: box.x + box.w, y: box.y + box.h },
      sw: { x: box.x, y: box.y + box.h },
    };
    for (const name of HANDLE_NAMES) {
      const c = corners[name];
      const h = document.createElementNS(SVG_NS, 'rect');
      h.setAttribute('class', `plan-room-handle is-${name}`);
      h.setAttribute('x', num(c.x - half));
      h.setAttribute('y', num(c.y - half));
      h.setAttribute('width', num(HANDLE_DRAW_PX));
      h.setAttribute('height', num(HANDLE_DRAW_PX));
      wrap.appendChild(h);
    }
    const halfE = EDGE_DRAW_PX / 2;
    const mids = [
      { x: box.x + box.w / 2, y: box.y },
      { x: box.x + box.w, y: box.y + box.h / 2 },
      { x: box.x + box.w / 2, y: box.y + box.h },
      { x: box.x, y: box.y + box.h / 2 },
    ];
    for (const m of mids) {
      const d = document.createElementNS(SVG_NS, 'path');
      d.setAttribute('class', 'plan-edge-handle');
      d.setAttribute('d',
        `M ${num(m.x)},${num(m.y - halfE)} L ${num(m.x + halfE)},${num(m.y)} ` +
        `L ${num(m.x)},${num(m.y + halfE)} L ${num(m.x - halfE)},${num(m.y)} Z`);
      wrap.appendChild(d);
    }
    return wrap;
  }

  /** Where a room's NAME sits on the plan (view px) and how big it is drawn — or null when the box is
   *  too small to carry a legible name. ONE source for the label and for the area chip below it: the
   *  owner reported that dragging an outline moved the name (drawn at the box centre) while the area
   *  stayed at the sheet's printed name position, so the two visibly parted company. */
  /** A PLACED locator whose page is crowded, drawn as a small fixed-size diamond at the room's own
   *  `at` point (the place the sheet names it) instead of a full-area rectangle people mistake for a
   *  real boundary. Same <g class="plan-room">, same data-room-id / include / selected state and the
   *  same click-to-open behaviour; the name is shown only when the room is selected, because the
   *  drawing's own text already names every room and 50 labels would clash. */
  function markerShape(room, pt, selected, dragging) {
    const g = document.createElementNS(SVG_NS, 'g');
    const excluded = room.include === false;
    g.setAttribute('class',
      'plan-room' + (excluded ? ' is-excluded' : ' is-included')
      + (selected ? ' is-selected' : '') + (dragging ? ' is-dragging' : ''));
    g.setAttribute('data-room-id', room.id == null ? '' : String(room.id));
    g.setAttribute('data-include', excluded ? 'false' : 'true');
    g.setAttribute('data-shape', 'marker');
    g.setAttribute('data-placed', 'true');
    if (selected) g.setAttribute('data-selected', 'true');

    const h = MARKER_PX;
    const poly = document.createElementNS(SVG_NS, 'polygon');
    poly.setAttribute('class', 'plan-room-box');
    poly.setAttribute('points',
      `${num(pt.x)},${num(pt.y - h)} ${num(pt.x + h)},${num(pt.y)} ${num(pt.x)},${num(pt.y + h)} ${num(pt.x - h)},${num(pt.y)}`);
    poly.setAttribute('vector-effect', 'non-scaling-stroke');
    g.appendChild(poly);

    const name = String(room.name == null ? '' : room.name).trim();
    if (selected && name) {
      const t = document.createElementNS(SVG_NS, 'text');
      t.setAttribute('class', 'plan-room-label');
      t.setAttribute('x', num(pt.x));
      t.setAttribute('y', num(pt.y - h - 3));
      t.setAttribute('text-anchor', 'middle');
      t.textContent = name;
      g.appendChild(t);
    }
    return g;
  }

  /** The SELECTED room when it is NOT one the shapes loop drew: a room that carries a label position
   *  (`at`, PDF space, y up) on the CURRENT page — the case that needs the focus pointer because there
   *  is no ring or rect to outline. Null when the room is not on this page or has no usable `at`. */
  function focusRoomOnPage(rooms, selectedId, page) {
    for (const room of rooms || []) {
      if (!room || String(room.id) !== String(selectedId)) continue;
      const at = room.at;
      if (!at || !Number.isFinite(Number(at.x)) || !Number.isFinite(Number(at.y))) return null;
      // room.page, then at.page, defaulting to 1 — the same page rule the app stores the room on.
      const n = Number(room.page != null ? room.page : (at.page != null ? at.page : 1));
      return (Number.isFinite(n) ? n : 1) === page ? room : null;
    }
    return null;
  }

  /** The FOCUS POINTER <g class="plan-room plan-focus">: a dashed ring, a small crosshair and the room
   *  name, at `pt` (the view-pixel point the sheet names the room). Presentational only — CSS gives it
   *  pointer-events:none — so it is never a drawing target, and it is deliberately NOT part of
   *  shapesOnPage()/roomAtPointShaped(), so no existing shape or gesture is affected. Its shape reads
   *  as a pointer (a dashed ring + crosshair), not as a measured boundary. */
  function focusShape(room, pt, page) {
    const g = document.createElementNS(SVG_NS, 'g');
    const excluded = room.include === false;
    g.setAttribute('class', 'plan-room plan-focus' + (excluded ? ' is-excluded' : ' is-included'));
    g.setAttribute('data-shape', 'focus');
    g.setAttribute('data-room-id', room.id == null ? '' : String(room.id));
    g.setAttribute('data-page', String(page));
    g.setAttribute('data-selected', 'true');

    // A soft halo circle (pulses in CSS) behind the crisp dashed ring.
    const halo = document.createElementNS(SVG_NS, 'circle');
    halo.setAttribute('class', 'plan-focus-halo');
    halo.setAttribute('cx', num(pt.x));
    halo.setAttribute('cy', num(pt.y));
    halo.setAttribute('r', num(FOCUS_RING_PX));
    g.appendChild(halo);

    const ring = document.createElementNS(SVG_NS, 'circle');
    ring.setAttribute('class', 'plan-focus-ring');
    ring.setAttribute('cx', num(pt.x));
    ring.setAttribute('cy', num(pt.y));
    ring.setAttribute('r', num(FOCUS_RING_PX));
    ring.setAttribute('vector-effect', 'non-scaling-stroke');
    g.appendChild(ring);

    const a = FOCUS_CROSS_PX;
    const cross = document.createElementNS(SVG_NS, 'path');
    cross.setAttribute('class', 'plan-focus-cross');
    cross.setAttribute('d',
      `M ${num(pt.x - a)},${num(pt.y)} L ${num(pt.x + a)},${num(pt.y)} ` +
      `M ${num(pt.x)},${num(pt.y - a)} L ${num(pt.x)},${num(pt.y + a)}`);
    cross.setAttribute('vector-effect', 'non-scaling-stroke');
    g.appendChild(cross);

    const name = String(room.name == null ? '' : room.name).trim();
    if (name) {
      const t = document.createElementNS(SVG_NS, 'text');
      t.setAttribute('class', 'plan-room-label');
      t.setAttribute('x', num(pt.x));
      t.setAttribute('y', num(pt.y - FOCUS_RING_PX - 4));
      t.setAttribute('text-anchor', 'middle');
      t.textContent = name;
      g.appendChild(t);
    }
    return g;
  }

  return { roomShape, polyHandleShape, handleShape, markerShape, focusRoomOnPage, focusShape };
}
