import assert from 'node:assert/strict';
import { shapesOnPage, roomAtPointShaped, ringOfRoom, translateRing } from '../js/overlay-geometry.js';
import { createOverlayLabels } from '../js/overlay-labels.js';
import { createOverlayShapes } from '../js/overlay-shapes.js';
import { createOverlay, MIN_POLY_AREA_PT2 } from '../js/overlay.js';
assert.equal(typeof createOverlay, 'function');
assert.equal(MIN_POLY_AREA_PT2, 4);

function createNode(tag) {
  return {
    tagName: tag, attrs: {}, children: [], textContent: '',
    setAttribute(name, value) { this.attrs[name] = String(value); },
    appendChild(child) { this.children.push(child); return child; },
  };
}
const documentRef = { createElementNS: (_ns, tag) => createNode(tag) };
const numberText = n => Number.isFinite(Number(n)) ? String(Math.round(Number(n) * 100) / 100) : '0';
const rect = { id: 'r1', name: 'Office', include: true, rect: { x: 0, y: 0, w: 40, h: 30, page: 1 } };
const poly = {
  id: 'p1', name: 'L room', source: 'drawn', include: false, polyPage: 1,
  poly: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 30 }, { x: 0, y: 30 }],
};
const stale = { id: 'old', rect: { x: 80, y: 0, w: 10, h: 10, page: 1 }, rectDrawing: 'old-drawing' };
assert.deepEqual(shapesOnPage([rect, poly, stale], 1, 'current').map(x => x.room.id), ['r1', 'p1']);
assert.equal(roomAtPointShaped([poly], 1, { x: 5, y: 25 }).id, 'p1');
assert.equal(roomAtPointShaped([poly], 1, { x: 25, y: 25 }), null, 'polygon notch is not a hit');
assert.equal(ringOfRoom(poly).length, 6);
assert.deepEqual(translateRing(poly.poly, 2, 3)[0], { x: 2, y: 3 });

const labels = createOverlayLabels({ documentRef, numberText, viewBoxOfPoints: pts => {
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}, svgNamespace: 'svg' });
const shapes = createOverlayShapes({
  documentRef, numberText, svgNamespace: 'svg', isPlacedRoom: () => false, roomLabel: labels.roomLabel,
  handleDrawPx: 9, handleNames: ['nw', 'ne', 'se', 'sw'], vertexDrawPx: 8, edgeDrawPx: 7,
  markerPx: 9, focusRingPx: 9, focusCrossPx: 13,
});
const rectSvg = shapes.roomShape(rect, { x: 0, y: 0, w: 40, h: 30 }, null, true, false);
assert.equal(rectSvg.attrs['data-shape'], 'rect');
assert.equal(rectSvg.children[0].tagName, 'rect');
assert.equal(rectSvg.children.at(-1).attrs.class, 'plan-handles');
const polySvg = shapes.roomShape(poly, { x: 0, y: 0, w: 40, h: 30 }, poly.poly, true, false);
assert.equal(polySvg.attrs['data-source'], 'drawn');
assert.equal(polySvg.attrs['data-include'], 'false');
assert.equal(polySvg.children[0].tagName, 'polygon');
assert.equal(polySvg.children.at(-1).children.filter(x => x.attrs.class === 'plan-vertex-handle').length, 6);
assert.equal(shapes.markerShape(rect, { x: 5, y: 6 }, true, false).attrs['data-shape'], 'marker');
assert.equal(shapes.focusShape(rect, { x: 5, y: 6 }, 1).attrs['data-shape'], 'focus');
assert.equal(shapes.focusRoomOnPage([{ ...rect, at: { x: 2, y: 3 }, page: 1 }], 'r1', 1).id, 'r1');
console.log('overlay modules regression checks passed');
