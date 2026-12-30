import {floodBuffer} from './flood-buffer.js';
import {pairedFaces} from './wall-faces.js';
import { pointInRegion, ringsOverlap } from './autotrace.js';
/**
 * js/trace.js — real room outlines read from a floor plan's own linework.
 *
 * WHY THIS EXISTS
 * A placed region used to be a rectangle sized back from the room's stated area, because only the
 * PDF's TEXT layer (room names + areas) was read. The walls are the PDF's VECTOR PATHS. This module
 * turns those paths into enclosed areas and hands back a real outline for the rooms whose outline can
 * be TRUSTED — and nothing at all for the rest, so a shape is never invented.
 *
 * CONTRACT
 * - Pure: no DOM, no canvas, no pdf.js. Everything is testable in Node.
 * - All coordinates are PDF user space (y up, points) — the same space room.at and room.rect use,
 *   so the overlay can draw the result with no extra conversion.
 * - A traced outline is ACCEPTED only when both hold:
 *     1. the enclosed region contains exactly ONE room label, and
 *     2. its area, converted at the drawing scale, agrees with the area the plan states for that room
 *        within TRACE_BAND.
 *   A region that swallows two rooms fails test 1; a leak through a door fails both. Everything that
 *   fails keeps its rectangle.
 * - The load is never touched: the outline is display + verification only. room.area stays the figure
 *   the plan (or the user) gave.
 *
 * MEASURED ON A REAL A1 SHEET (748 kB, 149 rooms): all 149 paths read in 0.4 s, raster 2-13 ms,
 * 149 flood fills in 17-230 ms. With every path stroked, 27% of labels sit ON a wall line and 8
 * regions held several rooms; isolating the plan's own line class took reached labels from 109 to 125
 * of 149 and rooms agreeing on one drawing scale from 34% to 57%. That is why the module refuses the
 * rooms it cannot verify, and why the caller runs it on a filtered class of lines and falls back.
 */

import { splitRegion } from './splitregion.js';
import { closeOpenings } from './portalclose.js';
import { isFittingName } from './labelclass.js';

// Curve flattening: how many straight pieces one Bezier is cut into. Walls are drawn as lines and
// rectangles in practice; curves (door swings, rounded corners) only need to be smooth enough that a
// 1-2 px stroke is continuous.
export const CURVE_STEPS = 8;

// How far the traced area may sit from the area the plan states. The traced region is bounded by wall
// CENTRELINES, so it is systematically a little larger than a net internal area: on the measured sheet
// the inflation was ~+9% (220 mm walls round a 6x5 m room), and the p25-p75 spread was 224.7-238.5
// against a median implied denominator of 229. Hence an asymmetric band, generous upwards.
export const TRACE_BAND = { lo: 0.8, hi: 1.35 };

// A region smaller than this many cells is noise (a pocket between two strokes), not a room.
export const MIN_REGION_CELLS = 24;

// ---------------------------------------------------------------------------------------------
// 1. Paths -> segments
// ---------------------------------------------------------------------------------------------

/** Apply a pdf.js-style 2-D matrix [a,b,c,d,e,f] to a point. */
export function applyMatrix(m, x, y) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** Compose two pdf.js matrices the way pdf.js's own Util.transform does (m1 then m2 = m1 x m2). */
export function mulMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/** Flatten one cubic Bezier into CURVE_STEPS straight segments. */
function flattenCurve(x0, y0, x1, y1, x2, y2, x3, y3, out, mx) {
  let px = x0, py = y0;
  for (let i = 1; i <= CURVE_STEPS; i += 1) {
    const t = i / CURVE_STEPS, u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    const x = a * x0 + b * x1 + c * x2 + d * x3;
    const y = a * y0 + b * y1 + c * y2 + d * y3;
    out.push({ x1: px, y1: py, x2: x, y2: y, ...mx });
    px = x; py = y;
  }
}

/**
 * Pull wall segments out of a pdf.js operator list.
 * @param {Array} fnArray   opList.fnArray
 * @param {Array} argsArray opList.argsArray
 * @param {object} OPS      the same module's OPS map (to identify constructPath etc.)
 * @param {number[]} ctm    matrix to apply to every point (see caller: required to land inside the page box)
 * @returns {{segments: Array, styled: number}} segments carry {x1,y1,x2,y2,width,color} where
 *   width/color are whatever the graphics state held when the path was constructed (they are how the
 *   plan's own line class is told apart from symbols, hatching and the title block).
 */
export function segmentsFromOperatorList(fnArray, argsArray, OPS, ctm) {
  let m = ctm || [1, 0, 0, 1, 0, 0];
  const segments = [];
  // Raw cubic curves (start + two controls + end), in page space, kept un-flattened. js/scalecal.js
  // reads these for its object-prior estimator: a door swing is one curveTo, and its control points
  // give the swing radius far more directly than the flattened polyline does. Additive: `segments`
  // and `styled` keep their exact meaning.
  const curves = [];
  const stack = [], fills=[];
  let fill=null;
  let width = 1, color = null;
  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === OPS.save) { fills.push(fill);stack.push(m); continue; }
    if (fn === OPS.restore) { fill=fills.pop();m = stack.pop() || (ctm || [1, 0, 0, 1, 0, 0]); continue; }
    // A CAD sheet places most of its content with a transform (and often a form XObject), so the
    // running matrix must be tracked per path — one fixed matrix for the whole list would put most
    // geometry in the wrong place.
    if (fn === OPS.transform) { m = mulMatrix(m, args); continue; }
    if (fn === OPS.paintFormXObjectBegin) { fills.push(fill);stack.push(m); if (args && args[0]) m = mulMatrix(m, args[0]); continue; }
    if (fn === OPS.paintFormXObjectEnd) { fill=fills.pop();m = stack.pop() || (ctm || [1, 0, 0, 1, 0, 0]); continue; }
    if (fn === OPS.setLineWidth) { width = args[0]; continue; }
    if (fn === OPS.setStrokeRGBColor) { color = args; continue; }
    if (fn === OPS.setStrokeGray) { color = [args[0], args[0], args[0]]; continue; }
    if(fn===OPS.setFillRGBColor){fill=args;continue;}
    if(fn===OPS.setFillGray){fill=null;continue;}
    if (fn !== OPS.constructPath) continue;
    // args: [pathOps, pathCoords] (pdf.js 4.x). Older/newer builds may nest them one level deeper.
    let ops = args[0], coords = args[1];
    if (ops && !Array.isArray(ops) && Array.isArray(ops[0])) { ops = args[0][0]; coords = args[0][1] != null ? args[0][1] : args[1]; }
    if (!Array.isArray(ops) || !Array.isArray(coords)) continue;
    const style = { width, color: color ? color.slice(0, 3) : null };
    // Space colour fills often preserve a closed perimeter even across doors.
    const paint=fnArray[i+1];
    if(fill && Math.max(...fill)-Math.min(...fill)>=8 &&
      [OPS.fill,OPS.eoFill,OPS.fillStroke,OPS.eoFillStroke].includes(paint))style.zone=true;
    let at = 0, startX = 0, startY = 0, curX = 0, curY = 0;
    for (const op of ops) {
      const p = (n) => { const x = coords[at]; const y = coords[at + 1];
        at += 2; const t = applyMatrix(m, x, y); return t; };
      if (op === OPS.moveTo) { const t = p(); curX = startX = t.x; curY = startY = t.y; continue; }
      if (op === OPS.lineTo) { const t = p(); segments.push({ x1: curX, y1: curY, x2: t.x, y2: t.y, ...style }); curX = t.x; curY = t.y; continue; }
      if (op === OPS.curveTo) {
        const c1 = p(), c2 = p(), to = p();
        curves.push({ x0: curX, y0: curY, x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x3: to.x, y3: to.y });
        flattenCurve(curX, curY, c1.x, c1.y, c2.x, c2.y, to.x, to.y, segments, style);
        curX = to.x; curY = to.y; continue;
      }
      if (op === OPS.curveTo2) {
        const c2 = p(), to = p();
        curves.push({ x0: curX, y0: curY, x1: curX, y1: curY, x2: c2.x, y2: c2.y, x3: to.x, y3: to.y });
        flattenCurve(curX, curY, curX, curY, c2.x, c2.y, to.x, to.y, segments, style);
        curX = to.x; curY = to.y; continue;
      }
      if (op === OPS.curveTo3) {
        const c1 = p(), to = p();
        curves.push({ x0: curX, y0: curY, x1: c1.x, y1: c1.y, x2: to.x, y2: to.y, x3: to.x, y3: to.y });
        flattenCurve(curX, curY, c1.x, c1.y, to.x, to.y, to.x, to.y, segments, style);
        curX = to.x; curY = to.y; continue;
      }
      // `re` linework. In the vendored pdf.js 4.10.38 the op is OPS.rectangle (=19); OPS.rect does
      // not exist there (the old branch was dead code, so every `re` wall was silently dropped). pdf.js
      // emits FOUR numbers for it (x, y, w, h), not the eight a naive rename would read — so expand
      // them into the same four corner points the historical form implied and emit one segment per
      // edge. `OPS.rect` is kept for older/synthetic op maps; either way the width and height are
      // validated first, so a malformed rect can never push a NaN segment (a NaN makes rasterizeWalls'
      // Bresenham loop spin to its 1e7 guard).
      if (op === OPS.rectangle || op === OPS.rect) {
        const rx = coords[at], ry = coords[at + 1], rw = coords[at + 2], rh = coords[at + 3];
        at += 4;
        if ([rx, ry, rw, rh].every(Number.isFinite)) {
          const pts = [
            applyMatrix(m, rx, ry),
            applyMatrix(m, rx + rw, ry),
            applyMatrix(m, rx + rw, ry + rh),
            applyMatrix(m, rx, ry + rh),
          ];
          for (let k = 0; k < 4; k += 1) {
            const a = pts[k], b = pts[(k + 1) % 4];
            segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...style });
          }
          curX = startX = pts[3].x; curY = startY = pts[3].y;
        }
        continue;
      }
      if (op === OPS.closePath) {
        if (curX !== startX || curY !== startY) segments.push({ x1: curX, y1: curY, x2: startX, y2: startY, ...style });
        curX = startX; curY = startY; continue;
      }
      // Any other path op (quadratic curves, etc.) is ignored: walls do not use them.
    }
  }
  return { segments, styled: segments.filter((s) => s.color).length, curves };
}

/** The most common (width, colour) class in a segment list — how the plan's own linework is picked
 *  out from hatching, symbols and the title block without knowing anything about the sheet. */
export function dominantStyle(segments) {
  const counts = new Map();
  for (const s of segments) {
    const key = `${s.width}|${s.color ? s.color.join(',') : 'none'}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let best = null, bestN = 0;
  for (const [key, n] of counts) if (n > bestN) { best = key; bestN = n; }
  return best;
}

/** Line classes in a segment list, most common first: `[[key, count], ...]`. */
export function styleCounts(segments) {
  const counts = new Map();
  for (const s of segments) {
    const key = `${s.width}|${s.color ? s.color.join(',') : 'none'}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

/** Keep only the segments of one (width, colour) class. */
export function filterByStyle(segments, key) {
  return segments.filter((s) => `${s.width}|${s.color ? s.color.join(',') : 'none'}` === key);
}

// ---------------------------------------------------------------------------------------------
// 2. Raster
// ---------------------------------------------------------------------------------------------

/**
 * Stroke the segments onto a grid of wall pixels.
 * @param {Array} segments
 * @param {{x0:number,y0:number,x1:number,y1:number}} box  PDF-space window (the page MediaBox)
 * @param {number} pxPerPt
 * @param {number} thickness pixels of wall stroke (a hairline needs >=1)
 * @returns {{w:number,h:number,grid:Uint8Array}} grid value 1 = wall, 0 = free
 */
export function rasterizeWalls(segments, box, pxPerPt, thickness = 1) {
  const w = Math.max(1, Math.ceil((box.x1 - box.x0) * pxPerPt));
  const h = Math.max(1, Math.ceil((box.y1 - box.y0) * pxPerPt));
  const grid = new Uint8Array(w * h);
  const cx = (x) => Math.round((x - box.x0) * pxPerPt);
  const cy = (y) => Math.round((y - box.y0) * pxPerPt);          // y up in PDF space == y up here
  const half = Math.max(0, Math.floor((thickness - 1) / 2));
  for (const s of segments) {
    let x0 = cx(s.x1), y0 = cy(s.y1), x1 = cx(s.x2), y1 = cy(s.y2);
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    for (let guard = 0; guard < 1e7; guard += 1) {
      for (let oy = -half; oy <= half; oy += 1) {
        for (let ox = -half; ox <= half; ox += 1) {
          const px = x0 + ox, py = y0 + oy;
          if (px >= 0 && py >= 0 && px < w && py < h) grid[py * w + px] = 1;
        }
      }
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x0 += sx; }
      if (e2 < dx) { err += dx; y0 += sy; }
    }
  }
  return { w, h, grid };
}

/** PDF-space point -> raster cell. */
export function pointToCell(x, y, box, pxPerPt) {
  return { cx: Math.round((x - box.x0) * pxPerPt), cy: Math.round((y - box.y0) * pxPerPt) };
}

/** Raster cell -> PDF-space point (cell centre). */
export function cellToPoint(cx, cy, box, pxPerPt) {
  return { x: box.x0 + (cx + 0.5) / pxPerPt, y: box.y0 + (cy + 0.5) / pxPerPt };
}

// ---------------------------------------------------------------------------------------------
// 2b. Small-gap closing (OPT-IN)
// ---------------------------------------------------------------------------------------------
// A door opening is a deliberate hole in the wall linework: free space leaks straight through it, so
// the flood fill that extracts one room's region walks out of the door and swallows the neighbour. A
// morphological CLOSE — grow the wall mask by r pixels, then shrink it back by r — bridges any gap up
// to ~2r wide and leaves every wall and every room the same size, except that the doorway is sealed.
// It is OPT-IN (closeGaps: <pixels>, default 0 = off) so nothing that exists today changes.

// Pack each row independently. Guard words prevent horizontal shifts
// from wrapping across rows. Unused bits are cleared before each pass.
export function morphClose(grid, w, h, radius) {
  const r = Math.round(Number(radius) || 0);
  if (r <= 0 || !w || !h) return grid;
  const words = Math.ceil(w / 32), stride = words + 2;
  const tail = 0xffffffff >>> (words * 32 - w);
  let src = new Uint32Array(stride * h), dst = new Uint32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * stride + 1, base = y * w;
    for (let x = 0; x < w; x++) {
      if (grid[base + x]) src[row + (x >>> 5)] |= 1 << (x & 31);
    }
  }
  // Grow walls, then grow the inverted mask to erode them. Each shift
  // covers up to another half window without leaving gaps.
  for (let pass = 0; pass < 2; pass++) {
    for (let reach = 0; reach < Math.min(r, w - 1);) {
      const shift = Math.min(31, reach + 1, r - reach, w - 1 - reach);
      for (let y = 0; y < h; y++) {
        const end = y * stride + words;
        for (let i = end - words + 1; i <= end; i++) {
          const v = src[i];
          dst[i] = v | (v << shift) | (v >>> shift) |
            (src[i-1] >>> (32-shift)) | (src[i+1] << (32-shift));
        }
        dst[end] &= tail;
      }
      [src,dst] = [dst,src];
      reach += shift;
    }
    for (let reach = 0; reach < Math.min(r, h - 1);) {
      const shift = Math.min(reach + 1, r - reach, h - 1 - reach);
      const offset = shift * stride;
      for (let y = 0; y < h; y++) {
        const row = y * stride;
        const above = y < shift ? row : row - offset;
        const below = y + shift >= h ? row : row + offset;
        for (let x = 1; x <= words; x++) {
          dst[row+x] = src[row+x] | src[above+x] | src[below+x];
        }
      }
      [src,dst] = [dst,src];
      reach += shift;
    }
    for (let y = 0; y < h; y++) {
      const row = y * stride;
      for (let x = 1; x <= words; x++) src[row+x] = ~src[row+x];
      src[row+words] &= tail;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * stride + 1, base = y * w;
    for (let x = 0; x < w; x++) out[base+x] = (src[row+(x >>> 5)] >>> (x & 31)) & 1;
  }
  return out;
}

/**
 * Measured, recommended opt-in radius for closeGaps. Swept 0,1,2,3,4,6 against both real sheets:
 * every radius in 1..6 leaves the LEVEL 11 name-only plan's auto-fill (21 of 56) and the 159-room
 * fixture's trace coverage (105 of 159 accepted, 40 L-shaped rings) EXACTLY unchanged, while still
 * bridging genuine hairline breaks up to ~2*6 px (6 pt ≈ 0.21 m at 1:100). Larger radii are needed to
 * bridge a full ~0.8 m door, but on the measured LEVEL 11 sheet those rooms are joined by openings
 * far wider than any door (the free space is one 3.0 M-cell component until r≈10), so no radius turns
 * the merges into single rooms — see the module report. The DEFAULT stays 0 (off).
 */
export const RECOMMENDED_CLOSE_GAPS = 6;

// ---------------------------------------------------------------------------------------------
// 3. Regions
// ---------------------------------------------------------------------------------------------

/**
 * Flood fill the free space (4-connected) around a cell.
 * 4-connected on purpose: free space joined only diagonally is joined through a wall joint, and
 * treating that as one room would merge two rooms across a corner.
 * @returns {{cells:number[], areaPx:number, bbox:{x0,y0,x1,y1}}|null} null if the cell is a wall or outside
 */
export function regionAt(grid, w, h, cx, cy, opts = {}) {
  if (cx < 0 || cy < 0 || cx >= w || cy >= h) return null;
  const start = cy * w + cx;
  if (grid[start]) return null;                       // the label sits ON a wall line
  // A caller tracing many labels MUST pass one shared `seen` array: a fresh 16-million-cell buffer per
  // label is what makes this slow on a real sheet (149 of them dwarf the actual flood filling).
  const seen = opts.seen || new Uint8Array(w * h);
  // Shared tracing storage grows from both ends. Each cell is seen once,
  // so queued and completed cells together always fit in one raster.
  const cells = opts.storage || [];
  const stack = opts.storage || [];
  const end = opts.storage ? cells.length : 0;
  const push = value => {
    if (opts.storage) stack[--top] = value;
    else stack.push(value);
  };
  let top = end, count = 0;
  push(start);
  const result = over => ({
    cells: opts.storage ? cells.subarray(0,count) : cells,
    areaPx: count, bbox: { x0, y0, x1, y1 }, over,
  });
  seen[start] = 1;

  let x0 = cx, y0 = cy, x1 = cx, y1 = cy;
  while (opts.storage ? top < end : stack.length) {
    const c = opts.storage ? stack[top++] : stack.pop();
    cells[count++] = c;
    const px = c % w, py = (c - px) / w;
    if (px < x0) x0 = px; if (px > x1) x1 = px;
    if (py < y0) y0 = py; if (py > y1) y1 = py;
    if (px > 0 && !seen[c - 1] && !grid[c - 1]) { seen[c - 1] = 1; push(c - 1); }
    if (px < w - 1 && !seen[c + 1] && !grid[c + 1]) { seen[c + 1] = 1; push(c + 1); }
    if (py > 0 && !seen[c - w] && !grid[c - w]) { seen[c - w] = 1; push(c - w); }
    if (py < h - 1 && !seen[c + w] && !grid[c + w]) { seen[c + w] = 1; push(c + w); }
    // A capped flood leaves queued cells marked seen. A later seed touching
    // that frontier belongs to the same oversized space, not a new room.
    const ids = opts.regionOf;
    if ((opts.maxCells && count > opts.maxCells) ||
        (ids && ((px > 0 && ids[c-1] === -2) || (px < w-1 && ids[c+1] === -2) ||
                 (py > 0 && ids[c-w] === -2) || (py < h-1 && ids[c+w] === -2)))) {
      if (ids) {
        if (opts.storage) while (top < end) ids[stack[top++]] = -2;
        else for (const queued of stack) ids[queued] = -2;
      }
      return result(true);
    }
  }
  return result(false);
}

/** Is a raster cell inside a region? */
export function regionHasCell(region, cx, cy, w) {
  if (!region) return false;
  const c = cy * w + cx;
  for (let i = 0; i < region.cells.length; i += 1) if (region.cells[i] === c) return true;
  return false;
}

// ---------------------------------------------------------------------------------------------
// 4. Outline
// ---------------------------------------------------------------------------------------------

/**
 * Trace the boundary of a region as polygons in PDF space, using the region's own cells against its
 * complement (marching squares on cell edges, so the outline follows the wall faces).
 * @returns {Array<Array<{x:number,y:number}>>} one or more closed rings, PDF space
 */
export function outlineFromRegion(region, w, box, pxPerPt, opts = {}) {
  if (!region || !region.cells || !region.cells.length) return [];
  // A one-cell border keeps every neighbour lookup inside the mask.
  const bw = region.bbox.x1 - region.bbox.x0 + 3;
  const bh = region.bbox.y1 - region.bbox.y0 + 3;
  const mask = new Uint8Array(bw * bh);
  for (let i = 0; i < region.cells.length; i++) {
    const c = region.cells[i];
    const px = (c % w) - region.bbox.x0 + 1;
    const py = ((c - (c % w)) / w) - region.bbox.y0 + 1;
    mask[py * bw + px] = 1;
  }
  // Every cell edge that separates inside from outside, emitted as a DIRECTED edge in a consistent
  // orientation (interior always on the left). Consistency is what makes stitching exact: from any
  // vertex there is exactly one outgoing boundary edge to follow.
  const edges = [];
  for (let y = 1; y < bh - 1; y += 1) {
    for (let x = 1; x < bw - 1; x += 1) {
      const i = y * bw + x;
      if (!mask[i]) continue;
      if (!mask[i + bw]) edges.push([x, y + 1, x + 1, y + 1]);   // top, left to right
      if (!mask[i + 1]) edges.push([x + 1, y + 1, x + 1, y]);   // right, top to bottom
      if (!mask[i - bw]) edges.push([x + 1, y, x, y]);           // bottom, right to left
      if (!mask[i - 1]) edges.push([x, y, x, y + 1]);           // left, bottom to top
    }
  }
  const outFrom = new Map();
  const key = (x, y) => y * bw + x;
  edges.forEach((e, i) => {
    const k = key(e[0], e[1]);
    if (!outFrom.has(k)) outFrom.set(k, []);
    outFrom.get(k).push(i);
  });
  const used = new Uint8Array(edges.length);
  const rings = [];
  for (let i = 0; i < edges.length; i += 1) {
    if (used[i]) continue;
    const ring = [];
    let cur = i;
    for (let guard = 0; guard <= edges.length && cur != null; guard += 1) {
      if (used[cur]) break;
      used[cur] = 1;
      const e = edges[cur];
      ring.push({ x: e[0], y: e[1] });
      const next = (outFrom.get(key(e[2], e[3])) || []).find((j) => !used[j]);
      cur = next == null ? null : next;
    }
    if (ring.length > 2) rings.push(ring);
  }
  // Drop collinear runs (a long wall becomes one segment), convert to PDF space, then simplify.
  const tolPt = opts.simplifyTolPt == null ? SIMPLIFY_TOL_PT : Number(opts.simplifyTolPt);
  const out = [];
  for (const ring of rings) {
    const simp = [];
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[(i - 1 + ring.length) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length];
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (cross !== 0) simp.push(b);
    }
    if (simp.length < 3) continue;
    const pts = simp.map((p) => cellToPoint(p.x - 1 + region.bbox.x0, p.y - 1 + region.bbox.y0, box, pxPerPt));
    out.push(simplifyRing(pts, tolPt));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// 4b. Ring simplification (OPT-OUT: on by default, tolerance 0 disables it)
// ---------------------------------------------------------------------------------------------
// A marching-squares boundary is a 1-cell staircase and a door swing is a flattened curve, so a ring
// arrives with hundreds of near-collinear points. Every point is one drag in the vertex editor and one
// entry in the saved project JSON, so the ring is reduced to its significant vertices with
// Ramer-Douglas-Peucker. The tolerance is in PDF points, which makes it independent of the raster
// resolution (pxPerPt): 1 pt = 0.0254*denom/72 m, i.e. 3.53 cm at 1:100. The DEFAULT 1.2 pt is
// ~4.2 cm at 1:100 — inside the 3-5 cm band that still reads as "the same room", large enough to erase
// the 0.5 pt staircase (pxPerPt=2) and to chord a door arc into a handful of segments, small enough
// that no wall line visibly moves. Its correctness is enforced by an AREA GUARD: if simplifying a ring
// would change its enclosed area by more than SIMPLIFY_AREA_GUARD (1%), the ORIGINAL ring is kept.
export const SIMPLIFY_TOL_PT = 1.2;          // ~4.2 cm at 1:100; 0 disables simplification
export const SIMPLIFY_AREA_GUARD = 0.01;     // a simplified ring may move its area by at most 1%
const MIN_RING_POINTS = 4;                   // a simplified ring must stay a polygon
const CORNER_MIN_TURN_DEG = 45;              // a turn sharper than this, on two real edges, is a corner

/** Perpendicular distance from p to the line a-b (0 when a and b coincide). */
function perpDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

/**
 * Iterative Ramer-Douglas-Peucker over one OPEN chain. Returns the ascending positions (into the
 * chain) that survive. Ties in the largest-deviation search are broken by LOWEST INDEX (strict `>`),
 * so the same chain always yields the same result — no randomness anywhere.
 */
function rdpPositions(chain, tol) {
  const n = chain.length;
  const keep = new Uint8Array(n);
  keep[0] = 1; keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    if (e <= s + 1) continue;
    let maxD = -1, maxI = -1;
    for (let i = s + 1; i < e; i += 1) {
      const d = perpDist(chain[i], chain[s], chain[e]);
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > tol) { keep[maxI] = 1; stack.push([s, maxI], [maxI, e]); }
  }
  const out = [];
  for (let i = 0; i < n; i += 1) if (keep[i]) out.push(i);
  return out;
}

/**
 * The set of ORIGINAL ring indices Ramer-Douglas-Peucker keeps for a CLOSED ring. The ring is split
 * into two open chains at vertex 0 and the vertex farthest from it, so the closing edge is simplified
 * too. Ties are broken by lowest index (strict `>` in rdpPositions), so the result is deterministic.
 * @returns {Set<number>} kept vertex indices (always includes 0 and k)
 */
function rdpClosedIndices(ring, tol) {
  const n = ring.length;
  let k = 1, bestD = -1;
  for (let i = 1; i < n; i += 1) {
    const d = Math.hypot(ring[i].x - ring[0].x, ring[i].y - ring[0].y);
    if (d > bestD) { bestD = d; k = i; }               // strict > -> lowest index wins ties
  }
  const kept = new Set([0]);
  // Chain A: ring[0..k] — positions ARE the original indices.
  for (const p of rdpPositions(ring.slice(0, k + 1), tol)) kept.add(p);
  // Chain B: ring[k..n-1] then ring[0] — map positions back to original indices.
  const chainB = ring.slice(k).concat([ring[0]]);
  for (const p of rdpPositions(chainB, tol)) kept.add(p <= n - 1 - k ? k + p : 0);
  return kept;
}

/**
 * Simplify one closed ring in PDF space. Keeps the ORIGINAL first vertex, preserves order and closure,
 * guards real corners, and refuses the simplification (returns the original ring) when it would move
 * the area by more than SIMPLIFY_AREA_GUARD, or drop the ring below MIN_RING_POINTS vertices.
 * @param {Array<{x:number,y:number}>} ring
 * @param {number} tolPt tolerance in PDF points; <= 0 or an already-short ring returns a copy
 * @returns {Array<{x:number,y:number}>}
 */
export function simplifyRing(ring, tolPt = SIMPLIFY_TOL_PT) {
  const n = ring ? ring.length : 0;
  if (n === 0) return [];
  if (!(tolPt > 0) || n <= MIN_RING_POINTS) return ring.map((p) => ({ x: p.x, y: p.y }));
  const tol = tolPt;
  const kept = rdpClosedIndices(ring, tol);
  // A CORNER GUARD (a pass that can only ADD vertices of the original ring, so it can never worsen the
  // fit): a vertex whose two ORIGINAL edges are both longer than the tolerance is not a marching-squares
  // step (those are ~one cell = 0.5 pt < tol), and a turn sharper than CORNER_MIN_TURN_DEG at it is a
  // real corner of the room. It is force-kept so a wall corner is never rounded away by RDP. A
  // near-collinear point on a long straight wall is NOT a corner and is still removed by RDP.
  const cosMin = Math.cos((CORNER_MIN_TURN_DEG * Math.PI) / 180);
  for (let i = 0; i < n; i += 1) {
    const a = ring[(i - 1 + n) % n], b = ring[i], c = ring[(i + 1) % n];
    const e1 = Math.hypot(b.x - a.x, b.y - a.y), e2 = Math.hypot(c.x - b.x, c.y - b.y);
    if (e1 <= tol || e2 <= tol) continue;
    const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
    const denom = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cosTurn = denom === 0 ? 1 : (ux * vx + uy * vy) / denom;
    if (cosTurn <= cosMin) kept.add(i);                 // turn is sharp -> a real corner
  }
  const idx = [...kept].sort((p, q) => p - q);          // ring[0] is index 0, so order starts there
  const result = idx.map((i) => ({ x: ring[i].x, y: ring[i].y }));
  // Length guard: a polygon must stay a polygon.
  if (result.length < MIN_RING_POINTS) return ring.map((p) => ({ x: p.x, y: p.y }));
  // Area guard: keep the original ring whenever simplification would move the enclosed area > 1%.
  const a0 = polygonAreaPt2(ring), a1 = polygonAreaPt2(result);
  if (!(a0 > 0)) return ring.map((p) => ({ x: p.x, y: p.y }));
  if (Math.abs(a1 - a0) / a0 > SIMPLIFY_AREA_GUARD) return ring.map((p) => ({ x: p.x, y: p.y }));
  return result;
}

// ---------------------------------------------------------------------------------------------
// 5. Area, scale and the accept rules
// ---------------------------------------------------------------------------------------------

/** Shoelace area of a closed ring, in square points. */
export function polygonAreaPt2(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** Signed shoelace area of a closed ring (positive or negative per winding). */
export function signedRingArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * Total area of a multi-ring outline — OUTER rings only. A region traced around a piece of drawn
 * furniture (a meeting-room table, a WC pan, a duct) comes back as an OUTER ring plus one HOLE ring
 * per enclosed shape, with the two windings opposite (outlineFromRegion always puts the interior on
 * the left). Summing the ABSOLUTE area of every ring adds each hole as if it were more room, which
 * inflated a real LEVEL 11 meeting room by ~19% (14.59 m² of room reported as 17.42 m²). So the
 * outer rings — the ones wound the same way as the largest ring — are summed and the holes are
 * ignored. (Matches this module's own contract: "outer rings only; holes are not used".)
 */
export function outlineAreaPt2(rings) {
  const list = rings || [];
  let biggest = 0;
  for (const r of list) {
    const a = signedRingArea(r);
    if (Math.abs(a) > Math.abs(biggest)) biggest = a;
  }
  if (biggest === 0) return 0;
  const sign = biggest > 0 ? 1 : -1;
  let total = 0;
  for (const r of list) {
    const a = signedRingArea(r);
    if (a !== 0 && (a > 0 ? 1 : -1) === sign) total += Math.abs(a);
  }
  return total;
}

/**
 * Square points -> square metres on the real building.
 * 1 pt = 1/72 inch of paper; at 1:denom one paper inch is denom real inches.
 */
export function pt2ToM2(areaPt2, denom) {
  const m = (0.0254 * denom) / 72;
  return areaPt2 * m * m;
}

/** Metres per PDF point at a drawing scale (used by the overlay for nothing, but handy in tests). */
export function metresPerPt(denom) {
  return (0.0254 * denom) / 72;
}

/**
 * The single decision this module exists to make: is this traced outline trustworthy for this room?
 * @param {number} tracedM2 area of the enclosed region at the drawing scale
 * @param {number} statedArea the area the plan states for the room
 * @param {number} labelsInRegion how many room labels fell inside this region
 * @param {{lo:number,hi:number}} band
 * @returns {{ok:boolean, code:string|null, ratio:number, reason:string}} `code` is a STABLE machine
 *   code ('shared' | 'no-area' | 'area-mismatch', or null when accepted) so callers categorise a
 *   refusal by code instead of regex-parsing the English `reason`.
 */
export function judgeTrace(tracedM2, statedArea, labelsInRegion, band = TRACE_BAND) {
  if (labelsInRegion > 1) {
    return { ok: false, code: 'shared', ratio: statedArea ? tracedM2 / statedArea : NaN,
      reason: `its area is shared with ${labelsInRegion - 1} other room(s)` };
  }
  if (!statedArea || !(statedArea > 0)) return { ok: false, code: 'no-area', ratio: NaN, reason: 'the room has no stated area' };
  const ratio = tracedM2 / statedArea;
  if (ratio < band.lo || ratio > band.hi) {
    return { ok: false, code: 'area-mismatch', ratio, reason: `traced area ${Math.round(ratio * 100)}% of the stated one` };
  }
  return { ok: true, code: null, ratio, reason: '' };
}

/**
 * The region-extraction core, shared by traceRooms() and traceRegions() so the two can never drift.
 * Rasterise the walls (optionally closing small gaps first), flood fill the free space once, and pair
 * every room label with the region it sits in.
 * @returns {{w,h,pxPerPt,denom,box,grid,closeGaps,regions,labelsPerRegion,regionByRoom,regionOf,seeds}}
 *   `regions` are raw internal regions ({cells, areaPx, bbox, index, key}); callers add rings/areas.
 */
/** Drain a progress generator, ignoring every yield. The synchronous API is built on this, so its
 *  maths stays byte-identical to before while the async API below can yield to the browser. */
function drainSync(gen) {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

/** Drive a progress generator, awaiting `onProgress(progress)` at every yield so a caller can let the
 *  browser paint between work units. Returns the generator's return value. The progress object is
 *  `{ done, total }` in ROOM labels — never a made-up figure. */
export async function driveGen(gen, onProgress) {
  let r = gen.next();
  while (!r.done) {
    if (onProgress) await onProgress(r.value);
    r = gen.next();
  }
  return r.value;
}

/**
 * Generator form of extractRegions: identical maths and thresholds, but it yields `{ done, total }`
 * once per room label processed, so an async driver can yield to the browser. `extractRegions` below
 * drains it synchronously, which is how every existing caller (and the module's own tests) still see
 * exactly the same result.
 */
function* extractRegionsGen(p, printedAreas = false) {
  const pxPerPt = p.pxPerPt || 2;
  const denom = p.denom || 100;
  const box = p.box;
  const rast = rasterizeWalls(p.segments, box, pxPerPt, p.thickness || 2);
  const { w, h } = rast;
  // OPT-IN gap closing: only when a caller asks (closeGaps > 0). Default 0 leaves the grid untouched,
  // so every existing caller and test keeps its exact behaviour.
  const gap = Math.round(Number(p.closeGaps) || 0);
  const grid = gap > 0 ? morphClose(rast.grid, w, h, gap) : rast.grid;
  // A region far larger than any room in the table is an open area or a leak, not a room. Capping the
  // flood fill at a few times the largest stated area also keeps a hopeless line class (symbols instead
  // of walls) from spending ten seconds wallowing across the whole sheet.
  const mPerCell = metresPerPt(denom) / pxPerPt;
  const biggest = p.rooms.reduce((m, r) => Math.max(m, Number(r.area) || 0), 0);
  const maxCells = p.maxCells
    || Math.max(MIN_REGION_CELLS * 4, Math.ceil((biggest * (p.overFactors || 3)) / (mPerCell * mPerCell)));
  // Seed every label once; a label on a wall line has no region.
  const seeds = p.rooms.map((r) => {
    const c = pointToCell(r.at.x, r.at.y, box, pxPerPt);
    return { room: r, cell: c.cx >= 0 && c.cy >= 0 && c.cx < w && c.cy < h ? c.cy * w + c.cx : -1, cx: c.cx, cy: c.cy };
  });
  const regionByRoom = new Map();
  const labelsPerRegion = new Map();
  // Flood each enclosed area ONCE (sharing one `seen` buffer) instead of once per label, and record
  // which region each cell belongs to, so the label-to-region assignment is exact.
  const n = w*h;
  const fast = printedAreas ? floodBuffer(grid, w, h, maxCells) : null;
  const seen = fast?.seen ?? new Uint8Array(n);
  const regionOf = (fast?.ids ?? new Int32Array(n)).fill(-1);
  let storage = fast?.cells ?? (n <= 10_000_000 ? new Int32Array(n) : null);
  const counts = [];
  const regions = [];
  let processed = 0;
  for (const s of seeds) {
    if (!(s.cell < 0 || grid[s.cell] || seen[s.cell])) {          // off-page, on a wall, or already flooded
      const region = fast ? fast.run(s.cell, storage) : regionAt(grid, w, h, s.cx, s.cy, { seen, maxCells, regionOf, storage });
      if (region && region.over) {
        // Too big to be a room: mark its cells so its labels get a clear reason, and keep nothing.
        for (let i = 0; i < region.cells.length; i++) regionOf[region.cells[i]] = -2;
      } else if (region && region.areaPx >= MIN_REGION_CELLS) {
        if (storage) storage = storage.subarray(region.areaPx);
        const index = counts.length;
        counts.push(0);
        for (let i = 0; i < region.cells.length; i++) regionOf[region.cells[i]] = index;
        region.index = index;
        region.key = index;                                           // canonical per area, not per label
        regions.push(region);
      }
    }
    processed += 1;
    yield { done: processed, total: seeds.length };                   // one room label processed
  }
  for (const s of seeds) {
    if (s.cell < 0) continue;
    const index = regionOf[s.cell];
    if (index < 0) continue;
    regionByRoom.set(s.room, regions[index]);
    counts[index] += 1;
    labelsPerRegion.set(index, counts[index]);
  }
  return { w, h, pxPerPt, denom, box, grid, closeGaps: gap, regions, labelsPerRegion, regionByRoom, regionOf, seeds };
}

/** The synchronous face of extractRegionsGen — unchanged behaviour for every existing caller. */
function extractRegions(p) {
  return drainSync(extractRegionsGen(p));
}

// OPT-IN `closePortals: true` — close the openings the drawing leaves between spaces, at the wall ends
// that frame them (js/portalclose.js), BEFORE the raster is built. Re-extracting then yields spaces
// closed along their own walls instead of one blob cut by a watershed line through open floor. The
// biggest opening closed is `portalMaxM` metres (default 4) - wider than that and the space is open
// floor, not a doorway. Off by default: the default output stays byte-identical.
function withPortals(p) {
  if (!p.closePortals || !p.segments || !p.segments.length) return { ...p, portals: 0 };
  const mPerPt = metresPerPt(p.denom || 100);
  const maxPt = (Number(p.portalMaxM) || 4) / mPerPt;
  const extra = closeOpenings(p.segments, {
    maxPt, mergeTol: 1.5, minPt: (Number(p.portalMinM) || 0.6) / mPerPt,
  });
  if (!extra.length) return { ...p, portals: 0 };
  return { ...p, segments: [...p.segments, ...extra], portals: extra.length };
}

// On a NAME-ONLY plan (the case this feature exists for) no room states an area, so traceRooms' cap —
// a few times the largest STATED area — collapses to noise size and would discard every real room.
// traceRegions() therefore caps at the whole raster instead: bounded, and it never invents a region.
export const REGION_MAX_CELLS = 20_000_000;

/**
 * The enclosed regions themselves — rings, area and cell count — with no per-room verdict. This is the
 * shape js/autotrace.js consumes directly: `{ id, rings, polygon, areaPt2, areaM2, closed, cells,
 * labels, bbox }`. `closed` is true when the outline came back as at least one ring.
 * @param {object} p  the same input as traceRooms (segments, box, rooms, denom, pxPerPt, thickness,
 *   maxCells, and the opt-in closeGaps). When `maxCells` is omitted it defaults to REGION_MAX_CELLS so
 *   a name-only plan (no stated areas) still yields its rooms.
 *   OPT-IN `splitShared: true` (default false): a region that contains several room names is split by
 *   a seeded watershed (js/splitregion.js) into one sub-region per name, but only where every cut is a
 *   narrow neck (js/splitregion.js NECK_MAX_M). Each accepted sub-region carries `source:'split'` and
 *   its `roomId`; a name whose sub-region fails the neck safety test is emitted with `openPlan:true`
 *   so js/autotrace.js can report it as `open-plan` instead of inventing a boundary. OFF by default:
 *   the default output is byte-identical to before.
 * @param {number} [p.neckMaxM]  max acceptable cut length in metres when splitShared (default 2.0)
 * @param {number} [p.splitMinAreaM2] [p.splitMaxAreaM2]  the sane band for a split sub-region
 * @returns {{regions: Array, stats: object}}
 */
export function traceRegions(p) {
  const pxPerPt = p.pxPerPt || 2;
  const bw = Math.max(1, Math.ceil((p.box.x1 - p.box.x0) * pxPerPt));
  const bh = Math.max(1, Math.ceil((p.box.y1 - p.box.y0) * pxPerPt));
  const pp = withPortals(p);
  const core = extractRegions({ ...pp, maxCells: pp.maxCells != null ? pp.maxCells : Math.min(REGION_MAX_CELLS, bw * bh) });
  const out = regionsFromCore(core, pp);
  if (out.stats) out.stats.portals = pp.portals || 0;
  return out;
}

/** The async face of traceRegions: identical maths, but `onProgress({done, total})` is awaited once
 *  per room label so the browser can paint the progress bar between work units. */
export async function traceRegionsAsync(p, onProgress, onOutline) {
  const pxPerPt = p.pxPerPt || 2;
  const bw = Math.max(1, Math.ceil((p.box.x1 - p.box.x0) * pxPerPt));
  const bh = Math.max(1, Math.ceil((p.box.y1 - p.box.y0) * pxPerPt));
  const pp = withPortals(p);
  const core = await driveGen(
    extractRegionsGen({ ...pp, maxCells: pp.maxCells != null ? pp.maxCells : Math.min(REGION_MAX_CELLS, bw * bh) }),
    onProgress,
  );
  const out = regionsFromCore(core, pp, onOutline);
  if (out.stats) out.stats.portals = pp.portals || 0;
  return out;
}

/** Everything traceRegions does after region extraction — shared, so the sync and async faces can
 *  never drift. */
function regionsFromCore(core, p, onOutline) {
  const { w, box, pxPerPt: px, denom, regions, labelsPerRegion } = core;
  const splitShared = !!p.splitShared;
  // The matcher uses exact cell membership even with splitting disabled.
  const regionRooms = new Map();
  for (const seed of core.seeds) {
    const index = core.regionOf[seed.cell];
    if (index < 0) continue;
    if (!regionRooms.has(index)) regionRooms.set(index, []);
    regionRooms.get(index).push(seed.room);
  }
  const out = [];
  let splitRegions = 0;
  // A shared space can contain most of the page. Weight work by cell count.
  const total = onOutline ? regions.reduce((sum,r)=>sum+r.areaPx,0) : 0;
  let outlined = 0;
  for (const region of regions) {
    const start = outlined;
    outlined += region.areaPx;
    onOutline?.({phase:'outline', done:start, total});
    if (splitShared) {
      const roomList = regionRooms.get(region.index) || [];
      // A sheet frame surrounds the disconnected space between many room
      // outlines. Do not split that background or award it to a single label.
      if (p.rejectSheetFrame && roomList.length>1 && region.areaPx > .55*w*core.h) continue;
      if (roomList.length > 1) {
        const split = splitRegion({
          cells: region.cells, w, h: core.h, box, pxPerPt: px, denom, rooms: roomList,
          onProgress: onOutline && (part => onOutline({phase:'outline', done:start+part*region.areaPx, total})),
          neckMaxM: p.neckMaxM, minAreaM2: p.splitMinAreaM2, maxAreaM2: p.splitMaxAreaM2,
        });
        if (split && split.parts.length) {
          splitRegions += 1;
          // A watershed does not hand out equal pieces: one seed usually takes almost the whole region
          // and the others come away with boundary SLIVERS (measured: 0.01-0.04 m² against a 48.7 m²
          // piece). A sliver is not a room's worth of floor, so only a piece holding at least a quarter
          // of the region is worth counting - and the slivers' names are not offered as owners either.
          const regionArea = split.parts.reduce((s, x) => s + (Number(x.areaM2) || 0), 0);
          // A fitting label (MONITOR, SEATING, ESCAPE ONLY, IN/OUT, WITNESS, ...) is an ANNOTATION
          // inside a room, never a room of its own. It must not decide whether a region is one open
          // space, and it must never be the name a whole open area is given to.
          const realParts = split.parts.filter((x) => !isFittingName(x.name));
          // EVERY piece refused: the region itself is the honest unit (a real measured outline, counted
          // once) - that is the owner's rule for a whole open area, e.g. the 305 m² gallery blob.
          // SEVERAL REAL ROOM NAMES, ALL refused: the drawing encloses none of them separately (they
          // are open to each other), so the region is ONE open space - the same rule applies, which is
          // what turns the centre LOBBY/SECURITY/LIFT zone from "one small piece + two refusals" into
          // its own measured whole. Some OTHER piece accepted: the region was mostly rooms and only the
          // substantial refused pieces are left, so each is given to its own name (this is what lets
          // the centre LOBBY be drawn at all). The rules are exclusive, so nothing is counted twice.
          const severalRealNames = realParts.length >= 2;
          const allRealRefused = realParts.length ? realParts.every((x) => !x.accepted) : false;
          if (split.parts.every((x) => !x.accepted) || (severalRealNames && allRealRefused)) {
            const wRings = outlineFromRegion(region, w, box, px, { simplifyTolPt: p.simplifyTolPt });
            const wAreaPt2 = outlineAreaPt2(wRings);
            const wAreaM2 = pt2ToM2(wAreaPt2, denom);
            if (wRings.length && wAreaM2 > 0) {
              const r2 = (v) => Math.round(v * 100) / 100;
              const byArea = [...split.parts].sort((a, b) => (b.areaM2 || 0) - (a.areaM2 || 0));
              // The area is given ONCE, to a REAL room name (the largest real piece), never to a
              // fitting. The other real names sharing the region are listed so the consumer can mark
              // them as open shared space rather than refusing the whole floor.
              const realByArea = [...realParts].sort((a, b) => (b.areaM2 || 0) - (a.areaM2 || 0));
              const head = realByArea[0] || byArea[0];
              const names = byArea.map((x) => ({ id: x.roomId, name: x.name || '', areaM2: r2(x.areaM2 || 0) }));
              out.push({
                id: `reg${region.index}open`,
                rings: wRings, polygon: wRings[0] || [], areaPt2: wAreaPt2,
                areaM2: r2(wAreaM2), closed: true,
                cells: region.areaPx, labels: names.length, bbox: region.bbox,
                source: 'open-area', roomId: head.roomId,
                memberIds: realParts.map((x) => x.roomId).filter((x) => x != null),
                openArea: { areaM2: r2(wAreaM2), roomId: head.roomId, inside: names },
              });
              continue;
            }
          }
          const bigPiece = (x) => (Number(x.areaM2) || 0) >= Math.max(2, regionArea * 0.25);
          const inside = split.parts.filter(bigPiece)
            .map((x) => ({ id: x.roomId, name: x.name || '', areaM2: Math.round((x.areaM2 || 0) * 100) / 100 }));
          for (let k = 0; k < split.parts.length; k += 1) {
            const part = split.parts[k];
            // ---- an open PIECE: given to ONE name, which the user can change -----------------------
            // A piece is refused when its face to a sibling is wider than a door: the drawing does not
            // enclose it. Its area is still MEASURED floor, so - the owner's call - it belongs in the
            // cooling load; only WHICH name owns it is uncertain, and the app offers to move it. This is
            // per PIECE, not per region: a region whose other pieces really are rooms must not lose them,
            // and giving each refused name its own piece is what lets a closed-but-open-plan space like
            // the centre LOBBY be drawn at all. The pieces tile the region, so nothing is counted twice,
            // and `source:'open-area'` + `openArea.inside` say exactly what was done.
            if (!part.accepted && part.code === 'open-plan' && part.roomId != null && bigPiece(part)) {
              const r2 = (v) => Math.round(v * 100) / 100;
              out.push({
                id: `reg${region.index}s${k}open`,
                rings: part.rings, polygon: part.rings[0] || [], areaPt2: part.areaPt2,
                areaM2: r2(part.areaM2), closed: part.rings.length > 0,
                cells: part.cells.length, labels: inside.length, bbox: part.bbox,
                source: 'open-area', roomId: part.roomId,
                openArea: { areaM2: r2(part.areaM2), roomId: part.roomId, inside },
                memberIds: part.memberIds,
              });
              continue;
            }
            out.push({
              id: `reg${region.index}s${k}`,
              rings: part.rings,
              polygon: part.rings[0] || [],
              areaPt2: part.areaPt2,
              areaM2: part.areaM2,
              closed: part.rings.length > 0,
              cells: part.cells.length,
              labels: 1,
              bbox: part.bbox,
              source: part.accepted ? 'split' : part.code,
              roomId: part.roomId,
              // Whose piece this is, EXACTLY - see js/splitregion.js `memberIds`. The consumer must never
              // have to infer it from the simplified outline.
              memberIds: part.memberIds,
              ...(part.accepted ? {} : { openPlan: true, refuseCode: part.code }),
            });
          }
          continue;
        }
      }
    }
    const rings = outlineFromRegion(region, w, box, px, { simplifyTolPt: p.simplifyTolPt });
    const areaPt2 = outlineAreaPt2(rings);
    out.push({
      id: `reg${region.index}`,
      rings,
      polygon: rings[0] || [],
      areaPt2,
      areaM2: pt2ToM2(areaPt2, denom),
      closed: rings.length > 0,
      cells: region.areaPx,
      labels: labelsPerRegion.get(region.key) || 0,
      // The names whose anchor cell really IS in this region (exact, from the seeding), so a consumer
      // never has to guess membership from the simplified outline.
      memberIds: (regionRooms.get(region.index) || []).map((r) => r && r.id).filter((x) => x != null),
      bbox: region.bbox,
    });
  }
  // The default stats object is byte-identical to before: the split fields appear only when the
  // opt-in splitShared is on, so no existing consumer or test sees a changed shape.
  const stats = {
    regions: out.length, labels: p.rooms.length, closeGaps: core.closeGaps,
    pxPerPt: px, denom, raster: `${core.w}x${core.h}`,
  };
  if (splitShared) { stats.splitShared = true; stats.splitRegions = splitRegions; }
  return { regions: out, stats };
}

/**
 * The whole job for one page: walls + rooms -> an outline per room, or a reason why not.
 * @param {object} p
 * @param {Array} p.segments wall segments (already filtered to the plan's line class if desired)
 * @param {{x0,y0,x1,y1}} p.box  page MediaBox in PDF space
 * @param {Array<{id:any, at:{x,y}, area:number, name?:string}>} p.rooms  rooms that have a position
 * @param {number} p.denom drawing scale denominator (100 for 1:100)
 * @param {number} [p.pxPerPt] raster resolution (2 keeps a 3 px wall at 1:250 visible)
 * @param {number} [p.thickness] wall stroke in pixels
 * @param {number} [p.closeGaps] OPT-IN: close wall gaps up to ~2x this many pixels (0 = off, the default)
 * @param {object} [p.band]
 * @returns {{results: Array, stats: object}}
 */
export function traceRooms(p) {
  return drainSync(traceRoomsGen(p));
}

function* traceRoomsGen(p) {
  const core = yield* extractRegionsGen(p, true);
  const { w, box, pxPerPt, denom, labelsPerRegion, regionByRoom, regionOf, seeds } = core;
  const results = [];
  const outlines = new Map();
  let outlined = 0;
  for (const s of seeds) {
    const region = regionByRoom.get(s.room);
    if (!region) {
      const index = s.cell < 0 ? -1 : regionOf[s.cell];
      const tooBig = index === -2;
      results.push({
        id: s.room.id, ok: false, rings: [], statedM2: s.room.area,
        code: tooBig ? 'too-big' : 'no-region',
        reason: tooBig
          ? 'the space around its name is far larger than any single room (open plan or a leak)'
          : 'no enclosed area around its name',
      });
    } else {
      const labels = labelsPerRegion.get(region.key) || 0;
      let rings = outlines.get(region);
      if (!rings) {
        rings = outlineFromRegion(region, w, box, pxPerPt, { simplifyTolPt: p.simplifyTolPt });
        if (labels > 1) outlines.set(region, rings);
      }
      const tracedM2 = pt2ToM2(outlineAreaPt2(rings), denom);
      const verdict = judgeTrace(tracedM2, s.room.area, labels, p.band);
      results.push({
        id: s.room.id, ok: verdict.ok, code: verdict.code || null, reason: verdict.reason, ratio: verdict.ratio,
        tracedM2, statedM2: s.room.area, rings: verdict.ok ? rings : [], cells: region.areaPx,
      });
    }
    outlined += 1;
    yield { done: outlined, total: seeds.length };                  // one room's outline finished
  }
  const accepted = results.filter((r) => r.ok).length;
  const scale = impliedDenom(results, denom);
  return { results, stats: {
    labels: p.rooms.length, reached: regionByRoom.size, accepted,
    refused: results.length - accepted, impliedDenom: scale.denom, impliedFrom: scale.n,
    raster: `${w}x${core.h}`, pxPerPt, denom,
  } };
}

/**
 * What drawing scale do the outlines imply? For every area that was reached, dividing the area the plan
 * states by the area traced gives (scale factor)^2, so each room implies a denominator. A consistent
 * trace gives a tight cluster — and if that cluster is far from the scale the app is using, the honest
 * answer is to tell the user their scale is wrong rather than to accept shapes against a bad one.
 */
export function impliedDenom(results, denom) {
  const implied = (results || [])
    .filter((r) => r.tracedM2 > 0 && r.statedM2 > 0)
    .map((r) => denom * Math.sqrt(r.statedM2 / r.tracedM2))
    .sort((a, b) => a - b);
  if (!implied.length) return { denom: null, n: 0 };
  const mid = implied[Math.floor(implied.length / 2)];
  return {
    denom: Math.round(mid), n: implied.length,
    p25: Math.round(implied[Math.floor(implied.length * 0.25)]),
    p75: Math.round(implied[Math.floor(implied.length * 0.75)]),
  };
}

/**
 * Choose which lines to treat as the plan, BY RESULT rather than by how common a class is. On a real
 * MEP sheet the symbol hatch outnumbered the walls on two of three pages, so "most common class" traced
 * symbols and merged rooms. Trying the few most common classes (and every line as a last resort) and
 * keeping whichever accepts the most rooms is sheet-agnostic.
 * @returns {{key:string, stats:object, results:Array, tried:Array<{key,n}>}}
 */

export function visibleStrokes(segments,box) {
  return segments.filter(s=>Math.min(s.x1,s.x2)>=box.x0 && Math.max(s.x1,s.x2)<=box.x1 &&
    Math.min(s.y1,s.y2)>=box.y0 && Math.max(s.y1,s.y2)<=box.y1);
}

function wallPasses(segments, opts) {
  const passes=styleCounts(segments).slice(0,opts.topN||3)
    .map(([key])=>({key,segs:filterByStyle(segments,key)}));
  // A single line style already covers the whole sheet. Repeating that
  // rasterization and flood fill cannot change the winner or add outlines.
  if(!passes.some(pass=>pass.segs.length===segments.length)){
    passes.push({key:'all lines',segs:segments});
  }
  if(!opts.recoverPrinted || !opts.rooms.some(r=>r.area>0))return passes;
  // On architectural sheets demolition markup, hatch and white masks can
  // outnumber wall strokes. Keep dark orthogonal runs across pen widths.
  const pt=1/metresPerPt(opts.denom);
  const walls=wallRuns(segments,opts.denom);
  if(walls.length>=4){
    for(const gap of [.12,.53]){
      passes.push({key:'wall runs '+gap,segs:walls,recovery:true,
        settings:{pxPerPt:1,closeGaps:Math.min(32,Math.max(1,Math.round(pt*gap))),band:{lo:.9,hi:1.1}}});
    }
  }
  const zones=segments.filter(s=>s.zone);
  if(zones.length>=8 && zones.length<segments.length)passes.push({key:'room fills',segs:zones,recovery:true,settings:{band:{lo:.9,hi:1.1}}});
  if(opts.imageLines?.length){
    for(const gap of [.25,.45,.6]){
      passes.push({key:'image walls',segs:opts.imageLines,
        settings:{pxPerPt:1,closeGaps:Math.max(1,Math.min(32,Math.round(pt*gap))),band:{lo:.9,hi:1.1}}});
    }
  }
  if(segments.length<150000){
    const faces=pairedFaces(segments,opts.denom);
    if(faces.length>=8)passes.push({key:'paired walls',segs:faces,recovery:true,
      settings:{pxPerPt:1,closeGaps:Math.min(32,Math.max(1,Math.round(pt*.54))),band:{lo:.9,hi:1.1}}});
  }
  return passes;
}

// Preserve close matches from the original winning pass. Replacements must independently
// contain just their own label, agree with the stated size and be disjoint.
function recoverPrinted(best, passes, opts) {
  if(!opts.recoverPrinted)return best;
  // A simplified polyline or a hole omitted by the overlay can overlap
  // a neighbour. Retain the better fit and allow other passes to retry.
  const accepted=[];
  const ordered=best.results.filter(r=>r.ok).sort((a,b)=>Math.abs(a.ratio-1)-Math.abs(b.ratio-1));
  for(const r of ordered){
    if(accepted.some(o=>ringsOverlap(o.rings,r.rings))){
      const i=best.results.indexOf(r);
      best.results[i]={...r,ok:false,code:'overlap',reason:'overlapping room outline',rings:[]};
    }else accepted.push(r);
  }
  const index=new Map(best.results.map((r,i)=>[r.id,i]));
  const candidates=passes.flatMap(p=>p.results).filter(r=>r.ok && Math.abs(r.ratio-1)<=.1)
    .sort((a,b)=>Math.abs(a.ratio-1)-Math.abs(b.ratio-1));
  const original=accepted.length;
  let refined=0;
  for(const r of candidates){
    const i=index.get(r.id);
    const previous=best.results[i];
    if(previous.ok && Math.abs(previous.ratio-1)<=.10)continue;
    if(r.rings.length!==1)continue;
    const room=opts.rooms[i];
    if(pointInRegion(room.at.x,room.at.y,r.rings)!=='in' ||
       opts.rooms.some(other=>other.id!==r.id && pointInRegion(other.at.x,other.at.y,r.rings)!=='out') ||
       accepted.some(other=>other.id!==r.id && ringsOverlap(other.rings,r.rings)))continue;
    best.results[i]=r;
    if(previous.ok){
      accepted[accepted.indexOf(previous)]=r;
      refined++;
    }else accepted.push(r);
  }
  if(accepted.length>original || refined || ordered.length!==original){
    const scale=impliedDenom(best.results,opts.denom);
    best.stats={...best.stats,accepted:accepted.length,refused:best.results.length-accepted.length,
      reached:best.results.filter(r=>r.tracedM2>0).length,impliedDenom:scale.denom,impliedFrom:scale.n,
      recovered:accepted.length-original,refined};
  }
  if(opts.imageLines?.length && accepted.length<.25*opts.rooms.length){
    // Count each room once per pass. Only offer a scale, never silently
    // change a project's measurements to make them fit the sheet.
    for(const pass of passes){
      const measured=pass.results.filter(r=>r.code!=='shared' && r.tracedM2>0 && r.statedM2>2);
      for(const seed of measured){
        const group=measured.filter(r=>Math.abs(Math.sqrt(r.ratio/seed.ratio)-1)<=.04);
        if(group.length<Math.max(5,Math.ceil(.25*opts.rooms.length),Math.ceil(.5*measured.length)) ||
          group.length<=(best.scaleHint?.n||0))continue;
        best.scaleHint=impliedDenom(group,opts.denom);
      }
    }
  }
  return best;
}

export function pickWallLines(segments, opts) {
  const candidates = wallPasses(segments,opts), passes=[];
  let best = null;
  const tried = [];
  for (const c of candidates) {
    const out = traceRooms({ ...opts, ...c.settings, segments: c.segs });
    tried.push({ key: c.key, accepted: out.stats.accepted, labels: out.stats.labels });
    if(opts.recoverPrinted)passes.push(out);
    if (!c.recovery && (!best || out.stats.accepted > best.stats.accepted)) best = { key: c.key, ...out };
  }
  return { ...recoverPrinted(best,passes,opts), tried };
}

/**
 * The async face of pickWallLines: the SAME candidates, the SAME by-result choice, so the winner and
 * its results are identical. It awaits `onProgress({ units, total, rooms })` between work units so the
 * caller can yield to the browser and paint a bar. `units` counts flood-fill and outline steps across
 * all candidates (two steps per room per candidate), `total` is the same count up front, and `rooms`
 * is the room-label total of this call — the honest denominator.
 */
export async function pickWallLinesAsync(segments, opts, onProgress) {
  const candidates = wallPasses(segments,opts), passes=[];
  const roomCount = (opts.rooms || []).length;
  const total = candidates.length * 2 * roomCount;      // a flood step + an outline step per room per class
  let units = 0;
  let best = null;
  const tried = [];
  for (const c of candidates) {
    const out = await driveGen(traceRoomsGen({ ...opts, ...c.settings, segments: c.segs }), onProgress ? async () => {
      units += 1;
      await onProgress({ units, total, rooms: roomCount });
    } : null);
    tried.push({ key: c.key, accepted: out.stats.accepted, labels: out.stats.labels });
    if(opts.recoverPrinted)passes.push(out);
    if (!c.recovery && (!best || out.stats.accepted > best.stats.accepted)) best = { key: c.key, ...out };
  }
  return { ...recoverPrinted(best,passes,opts), tried };
}


// ---------------------------------------------------------------------------------------------
// 6. Grow a rough outline to the walls ("bubble out and hit the walls")   [js/app.js: Fit to walls]
// ---------------------------------------------------------------------------------------------
// The user draws a ROUGH outline over a space; this floods the free space from every free cell inside
// that outline until the drawing's own walls stop it, drops thin lobes that escape through a doorway,
// and hands back the outline of what it found. The user says WHICH space; the drawing says where its
// edges are. Nothing is invented: the result never leaves the free space the flood ran through, and it
// never crosses a wall it could not pass.
//
// `bubbleM` is how far beyond the rough outline the flood may run (default 2 m) - a space the drawing
// leaves open needs a stop somewhere, and this is it. `pruneM` drops lobes thinner than that (default
// 0.5 m): a lobe squeezing through a doorway is thin compared with the space the user drew.

/** Free cells inside a rough outline, keeping only the LARGEST connected group (a rough outline that
 *  happens to straddle a wall would otherwise seed two spaces at once). */
function seedCellsInPoly(poly, grid, w, h, box, pxPerPt) {
  const inside = (x, y) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const a = poly[i], b = poly[j];
      if (((a.y > y) !== (b.y > y)) && (x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x)) hit = !hit;
    }
    return hit;
  };
  const xs = poly.map((q) => q.x), ys = poly.map((q) => q.y);
  const x0 = Math.max(0, Math.floor((Math.min(...xs) - box.x0) * pxPerPt) - 1);
  const x1 = Math.min(w - 1, Math.ceil((Math.max(...xs) - box.x0) * pxPerPt) + 1);
  const y0 = Math.max(0, Math.floor((Math.min(...ys) - box.y0) * pxPerPt) - 1);
  const y1 = Math.min(h - 1, Math.ceil((Math.max(...ys) - box.y0) * pxPerPt) + 1);
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let best = [];
  for (let cy = y0; cy <= y1; cy += 1) {
    for (let cx = x0; cx <= x1; cx += 1) {
      const i = cy * w + cx;
      if (grid[i] || seen[i]) continue;
      if (!inside(box.x0 + (cx + 0.5) / pxPerPt, box.y0 + (cy + 0.5) / pxPerPt)) continue;
      let n = 0;
      stack[n] = i; n += 1; seen[i] = 1;
      const comp = [];
      while (n > 0) {
        const u = stack[n - 1]; n -= 1;
        comp.push(u);
        const ux = u % w, uy = (u - ux) / w;
        for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = ux + ox, yy = uy + oy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const v = yy * w + xx;
          if (grid[v] || seen[v] || !inside(box.x0 + (xx + 0.5) / pxPerPt, box.y0 + (yy + 0.5) / pxPerPt)) continue;
          seen[v] = 1; stack[n] = v; n += 1;
        }
      }
      if (comp.length > best.length) best = comp;
    }
  }
  return best;
}

/**
 * Flood a rough outline out to the walls.
 * @param {object} p  segments, box, pxPerPt, thickness, denom, closeGaps, simplifyTolPt,
 *   poly (the user's rough outline, PDF points, [{x,y}...]), bubbleM, pruneM.
 * @returns {null|{rings, polygon, areaPt2, areaM2, cells, grewTo:'walls'|'bubble', seedCells}}
 */
export function growToWalls(p) {
  const pxPerPt = p.pxPerPt || 2;
  const denom = p.denom || 100;
  const box = p.box;
  const poly = (p.poly || []).filter((q) => Number.isFinite(q && q.x) && Number.isFinite(q && q.y));
  if (poly.length < 3 || !p.segments || !p.segments.length) return null;
  const rast = rasterizeWalls(p.segments, box, pxPerPt, p.thickness || 2);
  const gapR = Math.round(Number(p.closeGaps) || 0);
  const { w, h } = rast;
  const grid = gapR > 0 ? morphClose(rast.grid, w, h, gapR) : rast.grid;
  const n = w * h;
  const mPerCell = metresPerPt(denom) / pxPerPt;

  const seed = seedCellsInPoly(poly, grid, w, h, box, pxPerPt);
  if (!seed.length) return null;                       // the outline covers only walls/outside

  // Geodesic distance from the seed over FREE cells only, stopping at the bubble distance.
  const capCells = Math.max(1, Math.round((Number(p.bubbleM) || 2) / mPerCell));
  const dist = new Int32Array(n).fill(-1);
  const q = new Int32Array(n);
  let qt = 0, qh = 0;
  for (const i of seed) { if (dist[i] < 0) { dist[i] = 0; q[qt] = i; qt += 1; } }
  let grewTo = 'walls';
  while (qh < qt) {
    const u = q[qh]; qh += 1;
    const du = dist[u];
    if (du >= capCells) { grewTo = 'bubble'; continue; }
    const ux = u % w, uy = (u - ux) / w;
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = ux + ox, yy = uy + oy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const v = yy * w + xx;
      if (grid[v] || dist[v] >= 0) continue;
      dist[v] = du + 1;
      q[qt] = v; qt += 1;
    }
  }
  const flooded = q.subarray(0, qt);                   // every cell the flood reached, seed included

  // Prune thin lobes: erode the flood by pruneR, keep the group that still holds part of the seed, then
  // let that group flood back out through the flood again - so the final shape follows the walls exactly
  // but no longer sticks a tongue through a doorway.
  const pruneR = Math.max(1, Math.round((Number(p.pruneM) || 0.5) / mPerCell));
  const ero = new Uint8Array(n);
  for (const i of flooded) {
    const x = i % w, y = (i - x) / w;
    let ok = true;
    for (let oy = -pruneR; oy <= pruneR && ok; oy += 1) {
      for (let ox = -pruneR; ox <= pruneR; ox += 1) {
        const xx = x + ox, yy = y + oy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h || dist[yy * w + xx] < 0) { ok = false; break; }
      }
    }
    if (ok) ero[i] = 1;
  }
  // A seed smaller than the prune radius erodes away entirely: keep the unpruned flood then.
  let core = [];
  for (const i of seed) if (ero[i]) { core.push(i); }
  const usePrune = core.length > 0;
  const finalSeen = new Uint8Array(n);
  const fq = new Int32Array(n);
  let ft = 0, fh = 0;
  for (const i of (usePrune ? core : seed)) { if (!finalSeen[i]) { finalSeen[i] = 1; fq[ft] = i; ft += 1; } }
  while (fh < ft) {
    const u = fq[fh]; fh += 1;
    const ux = u % w, uy = (u - ux) / w;
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = ux + ox, yy = uy + oy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const v = yy * w + xx;
      if (finalSeen[v] || dist[v] < 0) continue;
      finalSeen[v] = 1; fq[ft] = v; ft += 1;
    }
  }
  // What the flood reached MINUS what survived the prune = the part that ran out through an opening and
  // was cut back. Reported so the app can say what really happened: on a room whose door leaks (gaps are
  // only closed up to `closeGaps` pixels) the flood still reaches the room's walls on every other side,
  // so "it did not find a wall" would be wrong - what happened is that some of it escaped.
  const leakedCells = Math.max(0, qt - ft);
  const cells = [];
  let bx0 = w, by0 = h, bx1 = 0, by1 = 0;
  for (let i = 0; i < n; i += 1) {
    if (!finalSeen[i]) continue;
    cells.push(i);
    const x = i % w, y = (i - x) / w;
    if (x < bx0) bx0 = x;
    if (y < by0) by0 = y;
    if (x > bx1) bx1 = x;
    if (y > by1) by1 = y;
  }
  const region = { cells, areaPx: cells.length, bbox: { x0: bx0, y0: by0, x1: bx1, y1: by1 } };
  const rings = outlineFromRegion(region, w, box, pxPerPt, { simplifyTolPt: p.simplifyTolPt });
  const areaPt2 = outlineAreaPt2(rings);
  return {
    rings,
    polygon: rings[0] || [],
    areaPt2,
    areaM2: pt2ToM2(areaPt2, denom),
    cells: cells.length,
    leakedM2: Math.round(leakedCells * mPerCell * mPerCell * 100) / 100,
    grewTo,
    seedCells: seed.length,
    pruned: usePrune,
  };
}

export function wallRuns(segments,denom){
  const pt=1/metresPerPt(denom);
  return segments.filter(s=> (!s.color || Math.max(...s.color)<180) &&
    Math.min(Math.abs(s.x2-s.x1),Math.abs(s.y2-s.y1))<.25 &&
    Math.hypot(s.x2-s.x1,s.y2-s.y1)>=.25*pt);
}
