/** PDF-space polygon and room hit-test helpers shared by overlay rendering and gestures. */
import { isDrawnRoom, rectContainsPoint, pdfPointToView } from './planview.js';
import { polygonAreaPt2 } from './trace.js';

/** The ring a room carries, or null. Points must be finite; fewer than 3 points is not a ring. */
export function ringOfRoom(room) {
  if (!room || !Array.isArray(room.poly)) return null;
  const ring = room.poly.filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)));
  return ring.length >= 3 ? ring : null;
}

/** The page an outline belongs to: room.polyPage, falling back to the room's rect page. */
export function polyPageOf(room) {
  const n = Number(room.polyPage);
  if (Number.isFinite(n)) return n;
  const r = Number(room && room.rect && room.rect.page);
  return Number.isFinite(r) ? r : null;
}

/** Deep-enough copy of a ring (plain {x,y} objects). */
export function copyRing(ring) {
  return ring.map((p) => ({ x: p.x, y: p.y }));
}

/** The four corners of a PDF rect as a closed ring (bottom-left, bottom-right, top-right, top-left;
 *  y up) — the ring a rectangle STARTS from when one of its edge middles is dragged to make it a
 *  polygon (see onPointerDown / the 'convert' drag). */
export function rectRing(rect) {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
}

/** Translate EVERY point of a ring by the same delta — the shape is preserved exactly. */
export function translateRing(ring, dx, dy) {
  return ring.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** Even-odd ray cast: is a PDF-space point inside a closed ring? (Hit-testing only.) */
export function pointInRing(ring, pt) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (((a.y > pt.y) !== (b.y > pt.y))
      && (pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x)) inside = !inside;
  }
  return inside;
}

/** PDF ring -> view-pixel points through the same pdfPointToView adapter the rect path uses. */
export function ringToView(vp, ring) {
  return ring.map((p) => pdfPointToView(vp, p));
}

/* The polygon geometry (area, simplicity, vertex/edge edits) lives in js/polyshape.js — see the
 * import at the top of this file. Nothing here re-derives it. */

/** Bounding box of a list of view-pixel points, or null when empty. */
export function viewBoxOfPoints(pts) {
  if (!pts || !pts.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** The area of one render entry in square PDF points, for draw order and smallest-wins hit testing. */
export function shapeAreaPt2(entry) {
  if (entry.ring) return polygonAreaPt2(entry.ring);
  const r = entry.room.rect;
  return Math.abs(r.w * r.h);
}

/** Does a shape tagged with `tag` belong to the drawing now loaded (`drawingId`)? A tag that was never
 *  recorded (a project saved before drawing identity existed) belongs to every drawing, so an upgrade
 *  never makes a user's shape vanish; with no drawing id in play (the overlay harness) nothing is
 *  filtered either. A recorded tag that differs is geometry measured on an EARLIER drawing: it must
 *  not be painted on the sheet now loaded. */
export function belongsToDrawing(tag, drawingId) {
  if (tag == null || drawingId == null) return true;
  return String(tag) === String(drawingId);
}

/** Rooms of one page that can be drawn — outlines first-class, rectangles unchanged — biggest first
 *  so small rooms stay clickable and labels stay readable. THE single paint gate: a shape whose
 *  recorded drawing (room.polyDrawing / room.rectDrawing) is not the drawing now loaded is left out,
 *  so a previous drawing's outline or box is never painted on a new sheet. */
export function shapesOnPage(rooms, page, drawingId) {
  const out = [];
  for (const room of rooms || []) {
    if (!room) continue;
    const ring = ringOfRoom(room);
    if (ring) {
      // A traced outline belongs to its own page. A ring whose page is elsewhere is not this page's.
      if (polyPageOf(room) === page && belongsToDrawing(room.polyDrawing, drawingId)) out.push({ room, ring });
      continue;
    }
    if (isDrawnRoom(room) && room.rect.page === page
        && belongsToDrawing(room.rectDrawing, drawingId)) out.push({ room, ring: null });
  }
  out.sort((a, b) => shapeAreaPt2(b) - shapeAreaPt2(a));
  return out;
}

/** Smallest drawn shape (outline or rectangle) under a PDF point on a page. This is planview's
 *  roomAtPoint extended to outlines: a click INSIDE a traced ring picks that room, and a click in
 *  the notch of an L-shaped room's bounding box does NOT. */
export function roomAtPointShaped(rooms, page, pt) {
  let best = null;
  let bestArea = Infinity;
  for (const room of rooms || []) {
    if (!room) continue;
    const ring = ringOfRoom(room);
    if (ring) {
      if (polyPageOf(room) !== page || !pointInRing(ring, pt)) continue;
      const a = polygonAreaPt2(ring);
      if (a < bestArea) { bestArea = a; best = room; }
      continue;
    }
    if (!isDrawnRoom(room) || room.rect.page !== page) continue;
    if (!rectContainsPoint(room.rect, pt)) continue;
    const a = Math.abs(room.rect.w * room.rect.h);
    if (a < bestArea) { bestArea = a; best = room; }
  }
  return best;
}

