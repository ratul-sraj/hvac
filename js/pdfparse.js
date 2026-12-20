// js/pdfparse.js — extract rooms from architectural / MEP PDF drawings.
//
//   export async function parsePdf(arrayBuffer, { pdfjs, onProgress }) -> { rooms, pages, text, warnings, skipped }
//   export function parseText(items) -> { rooms, warnings, skipped }   // pure + testable
//
// `skipped` lists NAME-ONLY lines refused as obvious non-room notes ({page, name, reason}) — a
// drawing note, license/title-page prose or a sentence fragment; printed-area labels are untouched.
//
// `items` are in DISPLAY coordinates: x to the right, y DOWN, page coordinates at scale 1
// (exactly what pdfjs.Util.transform(viewport.transform, item.transform) gives us). Each item also
// carries `atPdf` — the same point in PDF user space (y UP), which is what a room's `rect` uses.
// parsePdf never imports pdf.js itself — the caller passes the module in (`{ pdfjs }`).
// Room objects follow the shared contract in AGENTS.md.

import { guessSpaceType, NON_AC_WORDS } from "./calc.js";

const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const clampStr = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- area labels

// One area figure with its unit. Feet-based units are converted to m².
const AREA_TOKEN =
  /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(m²|m\^2|m2|sq\.?\s*met(?:re|er)s?|sqm|sq\.?\s*m|ft²|ft\^2|ft2|sft|sq\.?\s*ft|sq\.?\s*feet)/i;

/** @returns {{value:number, ft:boolean, start:number, end:number, raw:string}|null} */
export function parseAreaToken(str) {
  const s = clampStr(str);
  const m = s.match(AREA_TOKEN);
  if (!m) return null;
  // "sq m" without the dot must not be read out of a word like "squash"
  const after = s.charAt(m.index + m[0].length);
  if (/[a-z]/i.test(after)) return null;
  const v = parseFloat(m[1].replace(/,/g, ""));
  if (!Number.isFinite(v) || v <= 0) return null;
  const u = m[2].toLowerCase();
  const ft = /ft|sft/.test(u);
  return { value: ft ? +(v * 0.092903).toFixed(3) : v, ft, start: m.index, end: m.index + m[0].length, raw: m[0] };
}

// Duct / airflow / size annotations — never room names.
const DUCT_RE =
  /(?:\d\s*mm\b)|(?:\bmm\s*[x×])|(?:\bmm\b)|ø|L\s*\/\s*S\b|SLSD|SCD\b|\bCFM\b|\bNOS\b|\bWIDTH\b|\bSLOT\b|\bGRILLE\b|\bDIFFUSER\b|\bVD\b|\bFD\b|\bBD\b/i;
// Title-block / sheet annotation words — never room names.
const SHEET_RE =
  /\b(SHEET|DRAWING|DWG|SCALE|LAYOUT|PLAN|DATE|PROJECT|CHECKED|DRAWN|REVISION|REV|SCHEMATIC|DESIGN|LEGEND|LEGENDS|NOTES?|STAMP|OF)\b/i;
const NOT_ENCLOSED_RE = /not\s*enclosed/i;
// Pure room-number tokens: "24", "05", "S01", "S03", "27", "A1".
const NUMBER_TOKEN_RE = /^[A-Za-z]{0,3}[0-9]{1,4}[A-Za-z]?$/;
// Titles we must never treat as a room name.
const JUNK_NAME_RE = /^[?.,:;*\-\u2013\u2014|/\\]+$/;

// ---------------------------------------------------------------- level titles

const FLOOR_WORDS = {
  ground: "Ground", first: "First", second: "Second", third: "Third", fourth: "Fourth",
  fifth: "Fifth", sixth: "Sixth", seventh: "Seventh", eighth: "Eighth", ninth: "Ninth",
  tenth: "Tenth", eleventh: "Eleventh", twelfth: "Twelfth", basement: "Basement",
  mezzanine: "Mezzanine", mezz: "Mezzanine", penthouse: "Penthouse", terrace: "Terrace",
  roof: "Roof", lowerground: "Lower Ground", upperground: "Upper Ground",
};
const SHORT_LEVEL = { gf: "Ground", ff: "First", sf: "Second", tf: "Third", bf: "Basement" };

/** Read a floor/level title out of one text string. Higher score = more trustworthy. */
export function detectLevelTitle(str) {
  const s = clampStr(str);
  if (!s || s.length > 90) return null;
  let title = null, score = 0;

  // "GROUND FLOOR", "FIRST FLOOR LAYOUT", "LOWER GROUND LEVEL", "3RD FLOOR PLAN"
  let m = s.match(
    /\b(lower\s+ground|upper\s+ground|ground|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|basement|mezzanine|penthouse|terrace|roof)\s+(floor|level|storey|story)\b/i
  );
  if (m) {
    const key = m[1].toLowerCase().replace(/\s+/g, "");
    title = (FLOOR_WORDS[key] || m[1]) + " Floor";
    score = 100;
  }
  if (!title) {
    m = s.match(/\b([0-9]{1,2})(?:st|nd|rd|th)\s+(floor|level|storey|story)\b/i);
    if (m) { title = ordinate(parseInt(m[1], 10)) + " Floor"; score = 95; }
  }
  if (!title) {
    // "L1 FLOOR LAYOUT", "LEVEL 02", "L01"
    m = s.match(/\b(?:L|LVL|LEVEL)[\s.\-]?([0-9]{1,2})\b/i);
    if (m) { title = "L" + parseInt(m[1], 10) + " Floor"; score = 80; }
  }
  if (!title) {
    m = s.match(/^(GF|FF|SF|TF|BF)$/i);
    if (m) { title = (SHORT_LEVEL[m[1].toLowerCase()] || m[1]) + " Floor"; score = 45; }
  }
  if (!title) return null;

  // A sheet title ("GF Sheet Ducting Layout") is a weak hint, not a floor plan title.
  if (/\b(DUCT|DUCTING|SHEET|DRAWING|DETAIL|SECTION|SCHEDULE|VIEW|TITLE)\b/i.test(s)) score -= 60;
  if (/\b(LAYOUT|PLAN)\b/i.test(s)) score += 10;
  if (s.length > 40) score -= 10;
  return score >= 60 ? { title, score } : null;
}

function ordinate(n) {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function detectLevels(items) {
  const best = new Map(); // page -> {title, score}
  for (const it of items) {
    const hit = detectLevelTitle(it.str);
    if (!hit) continue;
    const cur = best.get(it.page);
    if (!cur || hit.score > cur.score) best.set(it.page, hit);
  }
  const out = new Map();
  for (const [page, hit] of best) out.set(page, hit.title);
  return out;
}

// ---------------------------------------------------------------- dimensions

// The two dimension patterns, kept as named regexes so the unit detector reads the SAME runs the
// parser accepts (it must never form its own opinion of what a dimension looks like).
//   feet+inches:  12'-0" x 10'-6"
//   metric:       4.5 x 3.6    4500x3600 (mm)
const FEET_INCHES_DIM_RE =
  /([0-9]+)\s*'\s*[-–]?\s*([0-9]+(?:\.[0-9]+)?)?\s*"?\s*[x×]\s*([0-9]+)\s*'\s*[-–]?\s*([0-9]+(?:\.[0-9]+)?)?\s*"?/i;
const METRIC_DIM_RE =
  /([0-9]+(?:\.[0-9]+)?)\s*(?:m|mm)?\s*[x×]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:m|mm)?/i;

/**
 * One dimension run -> { length, width, format } in metres. `format` is 'feet' for a feet+inches
 * run ("12'-0\" x 10'-6\"") and 'metric' for mm / plain numbers ("4500x3600", "4.5 x 3.6").
 * Additive companion to parseDims for the unit detector; same regexes, never a second opinion.
 * @returns {{length:number, width:number, format:'feet'|'metric'}|null}
 */
export function parseDimRun(str) {
  const s = clampStr(str);
  if (!s) return null;
  // duct / airflow annotations are sizes, not room dimensions
  if (/ø|\bmm\b|L\s*\/\s*S/i.test(s)) return null;
  let m = s.match(FEET_INCHES_DIM_RE);
  if (m) {
    // feet + inches -> metres
    const a = (parseInt(m[1], 10) + (m[2] ? parseFloat(m[2]) : 0) / 12) * 0.3048;
    const b = (parseInt(m[3], 10) + (m[4] ? parseFloat(m[4]) : 0) / 12) * 0.3048;
    if (a > 0 && b > 0) return { length: +a.toFixed(3), width: +b.toFixed(3), format: "feet" };
  }
  m = s.match(METRIC_DIM_RE);
  if (m) {
    let a = parseFloat(m[1]), b = parseFloat(m[2]);
    if (a > 100 && b > 100) { a /= 1000; b /= 1000; } // millimetres
    if (a > 0 && b > 0 && a < 500 && b < 500) return { length: +a.toFixed(3), width: +b.toFixed(3), format: "metric" };
  }
  return null;
}

/** "4.5 x 3.6", "4500x3600" (mm), "12'-0\" x 10'-6\"" -> {length, width} in metres. */
export function parseDims(str) {
  const r = parseDimRun(str);
  return r ? { length: r.length, width: r.width } : null;
}

// ---------------------------------------------------------------- scale notes

// A scale note says the same thing as the areas/dimensions: "SCALE 1:100" is metric,
// `1/4" = 1'-0"` is imperial. Same idea as the dimension regexes above — one place has the pattern.
const METRIC_SCALE_RE = /\b1\s*:\s*\d{1,5}\b/;
const IMPERIAL_SCALE_RE =
  /\b\d{1,3}\s*\/\s*\d{1,3}\s*(?:"|”|\u2033|in)?\s*=\s*\d{1,3}\s*'\s*[-–]?\s*\d{0,2}\s*(?:"|”|\u2033)?/;

/** Classify a scale note: 'metric' for "SCALE 1:100", 'imperial' for `1/4" = 1'-0"`. */
export function detectScaleText(str) {
  const s = clampStr(str);
  if (!s) return null;
  if (IMPERIAL_SCALE_RE.test(s)) return "imperial";
  if (METRIC_SCALE_RE.test(s)) return "metric";
  return null;
}

/**
 * Parse the DENOMINATOR N out of a scale note — the number `detectScaleText` classifies but never
 * reads. "SCALE 1:100" -> 100; "1 :200" -> 200; `1/4" = 1'-0"` -> 48 (a quarter inch to a foot).
 * This is the single place the N is read, so js/scalecal.js never re-invents the pattern.
 * @returns {{denom:number, kind:'metric'|'imperial', raw:string}|null}
 */
export function parseScaleDenom(str) {
  const s = clampStr(str);
  if (!s) return null;
  const im = s.match(IMPERIAL_SCALE_RE);
  if (im) {
    const inch = s.match(/\b([0-9]{1,3})\s*\/\s*([0-9]{1,3})\s*(?:"|”|\u2033)?\s*=\s*([0-9]{1,3})\s*'/);
    if (inch) {
      const frac = parseInt(inch[1], 10) / parseInt(inch[2], 10);
      const feet = parseInt(inch[3], 10);
      if (frac > 0 && feet > 0) {
        const denom = Math.round((feet * 12) / frac);
        if (denom >= 2 && denom <= 5000) return { denom, kind: "imperial", raw: s };
      }
    }
    return null;
  }
  const m = s.match(/\b1\s*:\s*([0-9]{1,5})\b/);
  if (m) {
    const denom = parseInt(m[1], 10);
    if (denom >= 2 && denom <= 5000) return { denom, kind: "metric", raw: s };
  }
  return null;
}

// ---------------------------------------------------------------- unit evidence

/** An all-zero evidence record — the shape js/unitdetect.js reads. */
export function emptyEvidence() {
  return {
    areaUnits: { m2: 0, ft2: 0 },
    dims: { metric: 0, feet: 0 },
    scaleText: { metric: 0, imperial: 0 },
    samples: [],
  };
}

/**
 * Raw unit evidence from text items — the SAME regexes the parser accepts with, so detection can
 * never disagree with what the parser actually read. Counts one area figure per item, one dimension
 * run per item, one scale note per item; keeps up to 5 readable samples for the UI to quote.
 * @returns {{areaUnits:{m2:number,ft2:number}, dims:{metric:number,feet:number},
 *            scaleText:{metric:number,imperial:number}, samples:string[]}}
 */
export function unitEvidence(items) {
  const ev = emptyEvidence();
  const addSample = (s) => {
    const t = clampStr(s);
    if (t && ev.samples.length < 5 && !ev.samples.includes(t)) ev.samples.push(t);
  };
  for (const raw of Array.isArray(items) ? items : []) {
    const s = clampStr(raw && raw.str);
    if (!s) continue;
    const at = parseAreaToken(s);
    if (at) { if (at.ft) ev.areaUnits.ft2++; else ev.areaUnits.m2++; addSample(s); continue; }
    const dim = parseDimRun(s);
    if (dim) { if (dim.format === "feet") ev.dims.feet++; else ev.dims.metric++; addSample(s); continue; }
    const scale = detectScaleText(s);
    if (scale === "imperial") { ev.scaleText.imperial++; addSample(s); }
    else if (scale === "metric") { ev.scaleText.metric++; addSample(s); }
  }
  return ev;
}

// ---------------------------------------------------------------- include rules

const NON_AC_EXTRA =
  /(?:^|[^a-z0-9])(?:PL \d|FHC|VOID|ATRIUM VOID|ST\.? ?\d+|IDF|ELEC\.? ?C|TEL\.? ?C|J\. ?C|ABLUTION|F\. ?TL|M\. ?TL|ADA|KIT\.?)(?![a-z0-9])/i;

function includeRoom(name, area, source) {
  const n = clampStr(name);
  if (!n || JUNK_NAME_RE.test(n)) return false;
  if (NON_AC_EXTRA.test(n)) return false;
  if (NON_AC_WORDS.test(n)) return false;
  if (!(num(area) > 2)) return false;
  if (/^(void|pl|fhc|shaft)$/i.test(n.replace(/[.\s]+$/, ""))) return false;
  return true;
}

// ---------------------------------------------------------------- geometry

function itemSpan(it) {
  const h = it.h || 8;
  const w = Number.isFinite(it.w) && it.w > 0 ? it.w : Math.max(h * 0.5, it.str.length * h * 0.5);
  return { x0: it.x, x1: it.x + w, h };
}
const itemCenterX = (it) => { const s = itemSpan(it); return (s.x0 + s.x1) / 2; };

// ---------------------------------------------------------------- row grouping (schedules)

function groupRows(items) {
  const rows = [];
  for (const it of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let row = null;
    for (const r of rows) {
      const tol = Math.max(2, Math.min(it.h || 8, r.h || 8) / 2);
      if (Math.abs(r.y - it.y) <= tol) { row = r; break; }
    }
    if (!row) { row = { y: it.y, h: it.h || 8, items: [] }; rows.push(row); }
    row.items.push(it);
  }
  for (const r of rows) {
    r.items.sort((a, b) => a.x - b.x);
    // glue together glyph runs that pdf.js emitted separately ("4.5" "x" "3.6")
    const glued = [];
    for (const it of r.items) {
      const last = glued[glued.length - 1];
      if (last) {
        const sp = itemSpan(last);
        if (it.x - sp.x1 < 0.3 * (it.h || 8) && it.x >= sp.x0 - 1) {
          last.str = clampStr(last.str + it.str);
          last.w = Number.isFinite(it.w) ? sp.x1 - sp.x0 + it.w : last.w;
          continue;
        }
      }
      glued.push({ ...it });
    }
    r.items = glued;
    r.text = r.items.map((i) => i.str).join("  ");
  }
  return rows.sort((a, b) => a.y - b.y);
}

const HEAD_NAME = /\b(ROOM|ROOM NAME|NAME|SPACE|SPACE NAME|AREA NAME|DESCRIPTION|FUNCTION|ROOM TYPE)\b/i;
const HEAD_AREA = /\b(AREA|AREA M2|M2|M²|SQ\.?\s?M|SQFT|SQ\.?\s?FT|FT2)\b/i;
const HEAD_DIM = /\b(LENGTH|WIDTH|L\s*[x/]\s*W|W\s*[x/]\s*L|DIMENSIONS?|DIMENSIONS|DIMNS?|SIZE\s*MM)\b/i;

/** Try to read a room schedule table on one page. */
function parseSchedule(items, levelByPage, warnings) {
  const rows = groupRows(items);
  let head = -1;
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i].text;
    if (HEAD_NAME.test(t) && (HEAD_AREA.test(t) || HEAD_DIM.test(t))) { head = i; break; }
  }
  if (head < 0) return null;

  const header = rows[head];
  const textOfCol = (col) => (header.items[col] ? header.items[col].str : "");
  let nameCol = -1, areaCol = -1, lCol = -1, wCol = -1, numCol = -1;
  header.items.forEach((it, c) => {
    const s = it.str;
    if (nameCol < 0 && HEAD_NAME.test(s)) nameCol = c;
    else if (areaCol < 0 && HEAD_AREA.test(s)) areaCol = c;
    else if (lCol < 0 && /\b(LENGTH|L)\b/i.test(s) && !HEAD_NAME.test(s)) lCol = c;
    else if (wCol < 0 && /\b(WIDTH|W)\b/i.test(s) && !HEAD_NAME.test(s)) wCol = c;
    else if (numCol < 0 && /\b(NO\.?|NUMBER|RM NO\.?|SR\.?|S\.?\s?NO)\b/i.test(s)) numCol = c;
  });
  if (nameCol < 0) nameCol = 0;

  const rooms = [];
  for (let i = head + 1; i < rows.length; i++) {
    const row = rows[i];
    const cells = row.items.map((it) => it.str);
    if (!cells.length) continue;
    const plain = row.text;
    // Skip a REPEATED HEADER row only when it really looks like a header: at least two
    // header-ish cells and nothing that parses as a number/area. A data row such as
    // "Meeting Room  27.0 m2" also contains a name word and "m2" and must NOT be dropped.
    const headerCells = cells.filter((c) => HEAD_NAME.test(c) || HEAD_AREA.test(c) || HEAD_DIM.test(c)).length;
    const looksNumeric = cells.some((c) => parseAreaToken(c) || /^\s*\d+([.,]\d+)?\s*$/.test(c));
    if (headerCells >= 2 && !looksNumeric) continue;             // repeated header
    if (!/[A-Za-z]{2}/.test(plain)) continue;                    // no name text at all

    let name = "", number = "", area = 0, length = 0, width = 0;
    const numerics = [];
    const rest = [];
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      const at = parseAreaToken(cell);
      const dims = parseDims(cell);
      if (at && cell.replace(AREA_TOKEN, "").replace(/[\s.,;:()]/g, "") === "") {
        if (!area) area = at.value;
        continue;
      }
      if (dims) { if (!length) { length = dims.length; width = dims.width; } continue; }
      if (NUMBER_TOKEN_RE.test(cell.replace(/[\s.]/g, ""))) {
        if (numCol >= 0 && c === numCol) number = cell.replace(/[\s.]/g, "");
        else numerics.push(cell);
        continue;
      }
      // "101 Lobby 45.5 m2" in one cell: split the leading number / trailing area
      let text = cell;
      const lead = text.match(/^([0-9]{1,4}[A-Za-z]?)[\s.\-]+(.+)$/);
      if (lead && !number && /[A-Za-z]{2}/.test(lead[2])) { number = lead[1]; text = lead[2]; }
      const trail = parseAreaToken(text);
      if (trail && text.slice(0, trail.start).replace(/[\s.,;:()]/g, "").length > 0) {
        area = area || trail.value;
        text = text.slice(0, trail.start);
      }
      rest.push({ c, text: clampStr(text) });
    }

    // numbers with no unit: a leading integer is the room number, then L, W, area
    const pool = numerics.map((s) => ({ s, v: parseFloat(s) }));
    const plainInt = (x) => /^[0-9]{1,4}[A-Za-z]?$/.test(x.s) && x.v > 0;
    if (!number && pool.length && plainInt(pool[0]) && (pool.length >= 3 || (pool.length === 2 && !length)))
      number = pool.shift().s;
    if (!area && pool.length >= 3) {
      length = length || pool[0].v;
      width = width || pool[1].v;
      area = pool[pool.length - 1].v;
    }
    if (!length && !width && pool.length >= 2) { length = pool[0].v; width = pool[1].v; }
    if (!area && pool.length === 2) {
      const [a, b] = pool;
      if (plainInt(a) && !plainInt(b)) { number = number || a.s; area = b.v; }
      else area = b.v >= 2 ? b.v : a.v;
    }
    if (!area && pool.length === 1 && pool[0].v >= 2) area = pool[0].v;
    if (!area && length && width) area = +(length * width).toFixed(2);

    for (const r of rest) if (r.text && !name) name = r.text;
    if (!name) name = rest.map((r) => r.text).filter(Boolean).join(" ");
    name = clampStr(name);
    if (!name || !/[A-Za-z]{2}/.test(name)) continue;
    if (!(area > 0) && !(length && width)) continue;

    rooms.push(makeRoom({ name, number, area: area || +(length * width).toFixed(2), length, width, level: levelByPage.get(row.items[0].page) || "", source: "table", page: row.items[0].page }));
  }

  if (!rooms.length) return null;
  if (rooms.length < 2) warnings.push(`Page ${rooms[0].page}: room schedule table looked incomplete (only 1 row)`);
  return { rooms, page: rooms[0].page };
}

// ---------------------------------------------------------------- label tags

/** Group leftover name-only lines into printed room names.
 *  A line continues the name above it only when it is a SINGLE word sitting within a line-height
 *  below and centred on that line — exactly how a wrapped room name reads ("ROOM" under
 *  "COMMUNICATION", "STORE" under "SECURE"). A whole name ("BLACK SATURDAY GALLERY") starts its own
 *  tag: it is multi-word, so it can never be swallowed as a continuation of a neighbour. */
function clusterNameTags(candidates) {
  const list = [...candidates].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const used = new Set();
  const tags = [];
  for (const c of list) {
    if (used.has(c)) continue;
    used.add(c);
    const lines = [c];
    let anchor = c;
    for (;;) {
      const ah = anchor.h || 8;
      const acx = itemCenterX(anchor);
      let next = null, bestDy = Infinity;
      for (const o of list) {
        if (used.has(o) || o.page !== anchor.page) continue;
        const dy = o.y - anchor.y;
        if (dy <= 0.5 || dy > 1.5 * ah) continue;
        if (/\s/.test(clampStr(o.str))) continue;                 // only a single short word continues
        if (Math.abs(itemCenterX(o) - acx) > Math.max(1.2 * ah, 8)) continue;
        if (dy < bestDy) { bestDy = dy; next = o; }
      }
      if (!next) break;
      used.add(next);
      lines.push(next);
      anchor = next;
    }
    tags.push(lines);
  }
  return tags;
}

// ---------------------------------------------------------------- non-room notes
// A sheet that prints no area figures gives a label nothing to be checked against, so the name-only
// fallback must judge a leftover line by WHAT IT SAYS. Only a line with EXPLICIT note evidence is
// refused: license / title-page furniture, an instruction aimed at the reader ("needs to be
// reserved", "cannot", "must not"), a specific note heading ("Keys:", "Points to note:",
// "Buildings:"), a date stamp, or a line that OPENS with a bare copula ("be blocked" - a sentence
// continuation, not a name). Everything else is only SUSPECT: a single colon, one leading dash,
// six words, an article or a generic verb proves nothing by itself (MEETING ROOM: EAST, - STORE,
// THE LOUNGE, NO BREAK UPS ROOM, HOT AND COLD WATER PUMP ROOM, SPECIAL NEEDS CLASSROOM,
// SALA DO PROFESSOR all stay), and two INDEPENDENT weak clues are required before a line may be
// dropped. There is still no English room-word list (see the controls in
// tests/test-label-hygiene.mjs): an unusual, foreign or short genuine name is never touched, and a
// line with no obvious note evidence is KEPT, because hiding an uncertain label is worse than
// showing it.
const NOTE_META_RE =
  /[\u00a9\u00ae\u2122]|\bhttps?:\/\/|\b(attribution|share[-\s]?alike|creative\s+commons|copyright|all\s+rights\s+reserved|public\s+domain|cover\s+page|title\s+page|disclaimer)\b/i;
// An explicit instruction aimed at whoever reads the sheet. A lone generic verb (do / needs /
// should) is deliberately NOT enough - a real name may contain one (SALA DO PROFESSOR,
// SPECIAL NEEDS CLASSROOM).
const NOTE_INSTRUCTION_RE =
  /\b(?:cannot|can\u2019?t|must\s+(?:not|be|have)|shall\s+(?:not|be|have)|should\s+(?:not|be)|would\s+be|needs?\s+to|do(?:es)?\s+not|are\s+to\s+be)\b/i;
// A line that OPENS with a bare copula continues a sentence ("be blocked"); a one-word line is
// left alone.
const NOTE_COPULA_RE = /^(?:be|been|being|is|are|was|were)\b/i;
// Heading evidence is SPECIFIC: the colon is trailing and the stem before it is one of the sheet's
// field / note words. A colon anywhere else proves nothing ("MEETING ROOM: EAST").
const NOTE_HEADING_RE =
  /^(?:keys?|notes?|legend|index|abbreviations|revisions?|buildings?|contents|references?|disclaimer|general\s+notes?|points?\s+(?:to|of)\s+note)$/i;
// A wrapped note or sentence piece often OPENS with a function word ("be blocked", "FOR ALL
// DIMENSIONS ..."). Weak on its own. Deliberately excludes prepositions that can start a real
// space name (IN / OUT / ON / AT / BY), so "IN PATIENT WARD" is not caught.
const NOTE_LEAD_WORDS = new Set([
  "be", "been", "being", "is", "are", "was", "were", "and", "or", "but", "the", "a", "an", "of",
  "to", "for", "from", "with", "not", "no", "if", "as", "than", "which", "when", "where",
]);
const NOTE_MARK_RE = /^[-\u2013\u2014\u2022\u00b7*]/;           // leading list dash / bullet (weak)
const NOTE_DATE_RE =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i;
const NOTE_WEAK_VERB_RE = /\b(?:do|does|did|needs?|should|would|could|might|shall|must)\b/i;
const NOTE_PUNCT_RE = /[.;,()]/;                                 // sentence punctuation (weak)
const NOTE_UNIT_RE =
  /\b\d+(?:[.,]\d+)?\s*[-\u2013]?\s*(?:mm|cm|km|ft|feet|foot|inch(?:es)?|in|metre(?:s)?|meter(?:s)?|m\u00b2|m2|sqm|m)\b/i;
const NOTE_WORD_RE = /[A-Za-z\u2019']+/g;

/**
 * Why a leftover NAME-ONLY line is not a room name, as a stable code - or null when it might be one.
 * Codes: 'metadata' (license / title-page furniture, \u00a9 or a URL), 'instruction' (an explicit
 * "needs to" / "cannot" / "must not" phrasing), 'heading' (a specific trailing-colon note heading
 * such as "Keys:" or "Points to note:"), 'sentence' (six or more words, sentence punctuation or a
 * printed dimension - only together with a second weak clue), 'date' (a date stamp), 'fragment'
 * (a line opening with a bare copula, or two independent weak clues such as a leading bullet plus a
 * generic verb). One weak clue alone - a single colon, a dash, an article, six words, "do"/"needs" -
 * never refuses a line.
 * @returns {'metadata'|'instruction'|'heading'|'sentence'|'date'|'fragment'|null}
 */
function nonRoomNoteReason(str) {
  const s = clampStr(str);
  if (!s) return null;
  if (/^(?:boundary line|ridge line|neighbouring context|rain water pipe|soil vent pipe|existing (?:walls?|removed|beam)|proposed (?:walls?|rooflight)|RWP|SVP|MH|electric meter|gas meter|manhole|GIA:|PROGRAMME:|DESCRIPTION:|floorplans|(?:ground|first|second|third) floor|\d+ bedroom semi-detached)$/i.test(s)) return "metadata";
  if (NOTE_META_RE.test(s)) return "metadata";
  if (NOTE_INSTRUCTION_RE.test(s)) return "instruction";
  const words = s.match(NOTE_WORD_RE) || [];
  if (words.length >= 2 && NOTE_COPULA_RE.test(s)) return "fragment";
  const colon = s.indexOf(":");
  if (colon > 0 && NOTE_HEADING_RE.test(clampStr(s.slice(0, colon)).replace(/[.\s]+$/, "")))
    return "heading";
  if (NOTE_DATE_RE.test(s)) return "date";
  // Weak, non-proving clues. A line is refused only when TWO INDEPENDENT ones agree, and the
  // winning code keeps the refusal auditable (word count, sentence punctuation and a printed
  // dimension are separate clues - any two of them refuse a line).
  const weak = [];
  if (colon >= 0) weak.push("heading");
  if (words.length >= 6) weak.push("sentence");
  if (NOTE_PUNCT_RE.test(s)) weak.push("sentence");
  if (NOTE_UNIT_RE.test(s)) weak.push("sentence");
  if (NOTE_WEAK_VERB_RE.test(s)) weak.push("fragment");
  if (NOTE_MARK_RE.test(s)) weak.push("fragment");
  if (words.length > 0 && NOTE_LEAD_WORDS.has(words[0].toLowerCase())) weak.push("fragment");
  if (weak.length < 2) return null;
  return weak.includes("heading") ? "heading" : weak.includes("sentence") ? "sentence" : "fragment";
}

/** Rooms from drawing room tags: NAME line(s), NUMBER, AREA stacked top-to-bottom. */
// A dimension in a sales schedule can be a maximum. Keep it separate from
// measured area, drawing coordinates and the calculation until reviewed.
function stackedDimensions(items) {
  const byPage = new Map(), pairs = new Map();
  const roomName = /^(?:bed(?:room)?|bath(?:room)?|en[ -]?suite|lounge|kitchen|dining|living|utility|wc|study|office|garage|hall|store|dressing|family|reception|meeting|conference|guest|playroom|pantry)\b/i;
  const run = /^(\d+(?:\.\d+)?)\s*(mm|m)\s*[x×]\s*(\d+(?:\.\d+)?)\s*\2(?:\s*\([\d\s'″′"’.x×-]+\))?$/i;
  for (const it of items) {
    if (!byPage.has(it.page)) byPage.set(it.page, []);
    if (roomName.test(it.str) && it.str.length <= 42) byPage.get(it.page).push(it);
  }
  for (const it of items) {
    const m = run.exec(it.str);
    if (!m) continue;
    const scale = m[2].toLowerCase() === 'mm' ? 1000 : 1;
    const length = +m[1] / scale, width = +m[3] / scale;
    if (Math.min(length,width) < 0.6 || Math.max(length,width) > 40) continue;
    const near = byPage.get(it.page).filter(n => Math.abs(n.x-it.x) <= it.h*0.55 &&
      it.y-n.y >= it.h*0.7 && it.y-n.y <= it.h*1.9);
    if (near.length !== 1) continue;
    const label = near[0];
    pairs.set(label, pairs.has(label) ? null : { length, width, area: +(length*width).toFixed(2) });
  }
  return pairs;
}

function parseLabels(items, levelByPage, warnings, usedSet) {
  const hints = stackedDimensions(items);
  const areas = [];
  const candidates = [];
  for (const it of items) {
    if (NOT_ENCLOSED_RE.test(it.str)) continue;
    if (it.drawingTags && (/^(?:area|up|down|\(approx\.|0\s*m[2²])$/i.test(it.str)
        || /\b(?:GIA|GFA|NIA|gross floor area|total floor area)\b/i.test(it.str))) continue;
    const at = parseAreaToken(it.str);
    if(at && it.drawingTags && (at.start>50 || it.str.length>80 || (at.start>10 && nonRoomNoteReason(it.str.slice(0,at.start))))) continue;
    const stripped = it.str.replace(AREA_TOKEN, "").replace(/[\s.,;:()|]/g, "");
    if (at && stripped === "") { areas.push({ it, value: at.value, embedded: "" }); continue; }
    if (at && stripped.length > 0) {
      areas.push({ it, value: at.value, embedded: clampStr(it.str.slice(0, at.start)) });
      continue;
    }
    if (DUCT_RE.test(it.str) || SHEET_RE.test(it.str) || JUNK_NAME_RE.test(it.str)) continue;
    candidates.push(it);
  }
  const notEnclosedItems = items.filter((it) => NOT_ENCLOSED_RE.test(it.str));

  // A text line belongs to the ONE area label it sits closest to
  // (tags of neighbouring rooms can be as little as 40 pt apart).
  const slackX = (h) => Math.max(26, 2.2 * h);
  const upLimit = (h) => Math.min(42, 3.6 * h);
  const dist = (a, c, h) => Math.hypot(Math.abs(c.x - a.it.x) / slackX(h), Math.abs(a.it.y - c.y) / upLimit(h));

  const owner = new Map(); // candidate -> area
  for (const c of candidates) {
    if (usedSet.has(c)) continue;
    const h = c.h || 8;
    let best = null, bestD = Infinity;
    for (const a of areas) {
      if (a.it.page !== c.page) continue;
      const dy = a.it.y - c.y;
      if (dy <= 0.5 || dy > upLimit(h)) continue;
      const centered = a.it.joinedUnit && Math.abs(c.x+c.w/2-a.it.x-a.it.w/2)<h;
      if (!centered && Math.abs(c.x - a.it.x) > slackX(h)) continue;
      const d = dist(a, c, h);
      if (d < bestD) { bestD = d; best = a; }
    }
    if (best) owner.set(c, best);
  }

  const mine = new Map(); // area -> candidates
  for (const [c, a] of owner) {
    if (!mine.has(a)) mine.set(a, []);
    mine.get(a).push(c);
  }

  const rooms = [];
  const orphan = new Map(); // page -> count of area labels without any name
  for (const a of [...areas].sort((x, y) => x.it.page - y.it.page || x.it.y - y.it.y || x.it.x - y.it.x)) {
    const page = a.it.page;
    const h = a.it.h || 8;
    const near = (mine.get(a) || []).sort((p, q) => (a.it.y - p.y) - (a.it.y - q.y) || Math.abs(p.x - a.it.x) - Math.abs(q.x - a.it.x));

    // Nearest lines first; stop at a vertical gap (whatever is higher belongs elsewhere).
    const picked = [];
    let prevDy = 0;
    for (const c of near) {
      const dy = a.it.y - c.y;
      if (prevDy && dy - prevDy > 2.4 * h) break;
      picked.push(c);
      prevDy = dy;
    }

    let number = "";
    const nameLines = [];
    for (const c of picked) {
      // room number: a short alpha-numeric token with no space ("24", "05", "S01", "27")
      if (!number && c.str.length <= 5 && NUMBER_TOKEN_RE.test(c.str)) {
        number = c.str;
        usedSet.add(c);
        continue;
      }
      nameLines.push(c);
    }
    if (a.embedded) nameLines.push({ str: a.embedded, x: a.it.x, y: a.it.y + h, h, page });

    nameLines.sort((p, q) => p.y - q.y || p.x - q.x);
    const parts = [];
    for (const c of nameLines) {
      const t = clampStr(c.str);
      if (/^(?:UP|DOWN|\(APPROX\.)$/i.test(t) || !t || DUCT_RE.test(t) || SHEET_RE.test(t) || JUNK_NAME_RE.test(t)) continue;
      // a fragment already contained in the name we built ("PL 3" + "PL") is not a new line
      const norm = t.toLowerCase().replace(/[^a-z0-9]/g, "");
      const joined = parts.join(" ").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (norm && joined && joined.includes(norm)) { usedSet.add(c); continue; }
      parts.push(t);
      usedSet.add(c);
    }
    const name = clampStr(parts.join(" "));

    if (!name) { orphan.set(page, (orphan.get(page) || 0) + 1); continue; }
    usedSet.add(a.it);
    rooms.push(makeRoom({
      name, number, area: a.value, level: levelByPage.get(page) || "", source: "label", page,
      // where on the sheet this room is named, in PDF user space (y up). Lets the app place every
      // room of the table on the plan instead of only the ones the user drew by hand.
      at: a.it && a.it.atPdf ? { x: +a.it.atPdf.x.toFixed(2), y: +a.it.atPdf.y.toFixed(2) } : undefined,
    }));
  }

  // ---- name-only rooms ----------------------------------------------------
  // A sheet that prints room NAMES but no AREA figures used to come back empty: every candidate
  // line needs an area label under it to become a room. Real drawings often print names only (and a
  // scan's small area text may not survive), so when a page has (almost) no areas its leftover name
  // candidates are clustered into rooms of their own. Such a room's area is explicitly UNKNOWN:
  // `area: null` plus `areaUnknown: true`. null can never be misread as a measured 0, and js/calc.js
  // reads a null area as "no area" (areaOk = false), so an unknown area contributes no load at all.
  const areasOnPage = new Map();
  for (const a of areas) areasOnPage.set(a.it.page, (areasOnPage.get(a.it.page) || 0) + 1);
  const candsOnPage = new Map();
  for (const c of candidates) candsOnPage.set(c.page, (candsOnPage.get(c.page) || 0) + 1);
  const fewAreas = (page) => {
    const na = areasOnPage.get(page) || 0, nc = candsOnPage.get(page) || 0;
    return nc > 0 && na < Math.max(1, Math.floor(nc * 0.2));
  };
  // Judge each leftover line by what it says (nonRoomNoteReason) before it can become a room, and
  // keep every skip with a reason so an exclusion is auditable (a plain per-page warning follows).
  // A line with no obvious note evidence stays a candidate, however unusual its wording.
  const leftovers = [];
  const skipped = [];
  for (const c of candidates) {
    if (usedSet.has(c) || !fewAreas(c.page)) continue;
    // Dense annotated sheets often mix specification paragraphs with a few
    // unlabeled spaces. Keep only plausible space names in this fallback.
    if(c.drawingTags && (c.str.length>44 || !/\b(?:room|bedroom|bathroom|office|wc|hall(?:way)?|lobby|living|kitchen|dining|store|storage|utility|classroom|corridor|study|garage|ensuite|stairwell|reception|closet|lounge|pantry|shower|toilet|workshop|laundry)\b/i.test(c.str))){
      skipped.push({page:c.page,name:c.str,reason:'unverified drawing annotation'});
      continue;
    }
    const reason = nonRoomNoteReason(c.str);
    if (reason) { skipped.push({ page: c.page, name: clampStr(c.str), reason }); continue; }
    leftovers.push(c);
  }
  for (const lines of clusterNameTags(leftovers)) {
    let number = "";
    const parts = [];
    lines.forEach((c, i) => {
      const t = clampStr(c.str);
      if (!t || DUCT_RE.test(t) || SHEET_RE.test(t) || JUNK_NAME_RE.test(t)) return;
      // a bare number below the name is the room number, never part of the name
      if (!number && i > 0 && NUMBER_TOKEN_RE.test(t.replace(/[\s.]/g, ""))) {
        number = t.replace(/[\s.]/g, "");
        return;
      }
      const norm = t.toLowerCase().replace(/[^a-z0-9]/g, "");
      const joined = parts.join(" ").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (norm && joined && joined.includes(norm)) return;
      parts.push(t);
    });
    const name = clampStr(parts.join(" "));
    if (!name || !/[A-Za-z]{2}/.test(name)) continue;   // a lone number / dimension is not a room
    const top = lines[0];
    const hint = lines.length === 1 && hints.get(top);
    for (const c of lines) usedSet.add(c);
    rooms.push(makeRoom({
      name, number, areaUnknown: true, level: levelByPage.get(top.page) || "", source: "label", page: top.page,
      at: !hint && top.atPdf ? { x: +top.atPdf.x.toFixed(2), y: +top.atPdf.y.toFixed(2) } : undefined,
    }));
    const room = rooms[rooms.length - 1];
    if (hint) room.dimensionHint = hint;
    // On mixed sheets, short drawing references and construction notes
    // must not become automatic flood-fill seeds. Keep them reviewable.
    if ((areasOnPage.get(top.page) || 0) >= 3 && !hint &&
        /^(?:(?!WC$|IT$|HR$|AC$|ST$)[A-Z]{1,2}$|(?:existing|proposed|all dimensions|all work|contractor|specified by|steel|boundary|boiler|skylights?|client:|svp|rwp|exact svp|position to|determined on|location is|changed to|facilitate)\b)/i.test(name)) {
      room.unconfirmedLabel = true;
    }
  }

  // Exclusions are auditable: one plain warning per page saying how many note lines were skipped
  // and why (the same counts are returned structurally as `skipped`).
  const skippedByPage = new Map();
  for (const s of skipped) {
    const m = skippedByPage.get(s.page) || { n: 0, by: new Map() };
    m.n += 1;
    m.by.set(s.reason, (m.by.get(s.reason) || 0) + 1);
    skippedByPage.set(s.page, m);
  }
  for (const [page, m] of [...skippedByPage].sort((a, b) => a[0] - b[0])) {
    const by = [...m.by].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
      .map(([r, n]) => `${r} ${n}`).join(", ");
    warnings.push(`Page ${page}: ${m.n} note line${m.n > 1 ? "s" : ""} skipped as non-room text (${by})`);
  }

  for (const [page, n] of [...orphan].sort((x, y) => x[0] - y[0]))
    warnings.push(`Page ${page}: ${n} area label${n > 1 ? "s" : ""} without a room name`);
  const nePages = [...new Set(notEnclosedItems.map((it) => it.page))].sort();
  for (const p of nePages)
    warnings.push(`Page ${p}: ${notEnclosedItems.filter((it) => it.page === p).length} "Not Enclosed" label(s) skipped (no area)`);
  return { rooms, skipped };
}

// ---------------------------------------------------------------- assembly

function makeRoom({ name, number, area, length, width, level, source, page, at, areaUnknown }) {
  const a = num(area) || (num(length) && num(width) ? +(num(length) * num(width)).toFixed(2) : 0);
  const room = {
    id: "",
    name,
    level: level || "",
    // An unknown area is `null` (never a fabricated 0 that could read as measured): the app shows a
    // blank cell, js/calc.js treats it as "no area" and adds no load, and `areaUnknown` marks it.
    area: areaUnknown ? null : +a.toFixed(2),
    type: guessSpaceType(name),
    include: areaUnknown ? false : includeRoom(name, a, source),
    source,
    page,
  };
  if (areaUnknown) room.areaUnknown = true;
  if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) room.at = { x: at.x, y: at.y };
  if (number) room.number = String(number);
  if (num(length)) room.length = num(length);
  if (num(width)) room.width = num(width);
  return room;
}

function finalize(rooms, warnings) {
  // Distinct positioned tags may share a name and area. Without coordinates fall back
  // to name and area. The same label drawn
  // in two different places stays two rooms.
  const seen = new Set();
  const out = [];
  for (const r of rooms) {
    const where = r.area == null || (r.source==='label' && r.at)
      ? (r.at ? `@${r.at.x.toFixed(1)},${r.at.y.toFixed(1)}` : "")
      : r.area.toFixed(2);
    const key = `${r.page}|${r.name.toLowerCase()}|${where}`;
    if (seen.has(key)) {
      warnings.push(`Page ${r.page}: duplicate room label ignored ("${r.name}" ${r.area == null ? "(area unknown)" : r.area + " m\u00b2"})`);
      continue;
    }
    seen.add(key);
    out.push(r);
  }
  out.forEach((r, i) => { r.id = "r" + (i + 1); });
  return out;
}

/**
 * Pure text -> rooms. `items`: [{str, x, y, page, h, w}] in display coordinates (y down).
 */
// CAD exporters often emit the raised 2 as a separate text run. Require
// physical adjacency and a raised baseline to avoid joining a dimension to a room number.
function joinSquaredUnits(items) {
  const result=[];
  for(const it of items){
    const last=result.at(-1);
    if(last && last.page===it.page && last.w>0 && /^\d+(?:\.\d+)?\s*(?:m|ft)$/i.test(last.str)
      && /^[2²]$/.test(it.str) && Math.abs(it.x-last.x-last.w)<last.h*.45
      && last.y-it.y>last.h*.12 && last.y-it.y<last.h*.8 && it.h<=last.h){
      last.str+='²';
      last.w=it.x+it.w-last.x;
      last.joinedUnit=true;
    }else result.push(it);
  }
  return result;
}

export function parseText(items) {
  const warnings = [];
  const list = (items || [])
    .map((raw, k) => ({
      str: clampStr(raw && raw.str),
      x: num(raw && raw.x),
      y: num(raw && raw.y),
      page: num(raw && raw.page, 1) || 1,
      h: num(raw && raw.h) || 8,
      w: num(raw && raw.w),
      // carried through: the item's position in PDF user space (y up), used to place a room on the plan
      atPdf: raw && raw.atPdf && Number.isFinite(raw.atPdf.x) && Number.isFinite(raw.atPdf.y)
        ? { x: raw.atPdf.x, y: raw.atPdf.y } : null,
      _k: k,
    }))
    .filter((it) => it.str);
  if (!list.length) return { rooms: [], warnings: ["no text items"], evidence: emptyEvidence() };

  const levelByPage = detectLevels(list);
  const pages = [...new Set(list.map((i) => i.page))].sort((a, b) => a - b);

  const rooms = [];
  const labelItems = [];
  for (const page of pages) {
    const pageItems = joinSquaredUnits(list.filter((i) => i.page === page));
    // Repeated room tags at different horizontal positions can resemble a table
    // when the drawing title and a room name happen to share a baseline.
    const tags=pageItems.filter(i=>i.w>0 && i.atPdf && parseAreaToken(i.str)
      && /^(?:\(?approx\.?\s*)?\d/i.test(i.str));
    for(const tag of tags){
      tag.str=tag.str.replace(/^\(?approx\.?\s*(?=\d)/i,'');
    }
    const scattered=tags.length>=4 && new Set(tags.map(i=>Math.round(i.x/(4*i.h)))).size>=3;
    if(scattered)for(const item of pageItems)item.drawingTags=true;
    const table = scattered ? null : parseSchedule(pageItems, levelByPage, warnings);
    if (table && table.rooms.length >= 2) {
      rooms.push(...table.rooms);
      continue; // schedule wins over drawing tags on this page
    }
    labelItems.push(...pageItems);
  }

  const usedSet = new Set();
  const labels = parseLabels(labelItems, levelByPage, warnings, usedSet);
  rooms.push(...labels.rooms);

  const finalized = finalize(rooms, warnings);
  // Say plainly how many rooms came from names alone with no printed area, and what to do about it.
  // Same warnings channel the rest of the parser uses, so the app surfaces it with no new plumbing.
  const hintsCount = finalized.filter(r => r.dimensionHint).length;
  if (hintsCount) warnings.push(`${hintsCount} room dimensions found. Review the rectangular estimates before including them in the load.`);
  const unknownByPage = new Map();
  for (const r of finalized) if (r.areaUnknown) unknownByPage.set(r.page, (unknownByPage.get(r.page) || 0) + 1);
  for (const [page, n] of [...unknownByPage].sort((a, b) => a[0] - b[0]))
    warnings.push(
      (finalized.some(r => r.page === page && r.area > 0)
        ? `Page ${page}: area missing for ${n} labels. `
        : `Page ${page}: no printed areas found - ${n} room name${n > 1 ? "s" : ""} detected. `) +
      `Their areas are unknown, so they are left out of the load; set each area by tracing the plan ` +
      `or typing it in the table, then tick its Include box.`
    );
  if (!finalized.length) warnings.push("no rooms found in this PDF");
  // The raw unit evidence travels with the rooms so js/unitdetect.js can say what system the sheet
  // speaks without re-reading the PDF. Additive: every existing field keeps its name and meaning.
  // `skipped` lists the name-only lines refused as non-room notes ({page, name, reason}), so an
  // exclusion can be audited without re-running the parser.
  return { rooms: finalized, warnings, evidence: unitEvidence(list), skipped: labels.skipped };
}

/**
 * PDF -> rooms. `pdfjs` is the imported pdf.js module (never imported here).
 */
export async function parsePdf(arrayBuffer, { pdfjs, onProgress } = {}) {
  if (!pdfjs || typeof pdfjs.getDocument !== "function")
    throw new Error("parsePdf: pass the pdf.js module as { pdfjs }");
  if (!arrayBuffer) throw new Error("parsePdf: arrayBuffer is required");

  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const doc = await pdfjs.getDocument({ data: bytes, verbosity: 0 }).promise;
  const total = doc.numPages;
  const items = [];
  const textParts = [];

  for (let p = 1; p <= total; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 1 }); // undo sheet rotation/offset
    const tc = await page.getTextContent();
    const lines = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const m = pdfjs.Util.transform(viewport.transform, it.transform);
      // Where this text sits in PDF USER SPACE (points, origin bottom-left, y UP) — the same
      // convention a drawn room's `rect` uses, so a room can later be placed where the plan names
      // it. pdf.js's own inverse transform does the work, so a /Rotate page needs no special case.
      let atPdf = null;
      try {
        const [px, py] = viewport.convertToPdfPoint(m[4], m[5]);
        if (Number.isFinite(px) && Number.isFinite(py)) atPdf = { x: px, y: py };
      } catch { atPdf = null; }
      items.push({
        str: it.str,
        x: m[4],
        y: m[5],                                  // y down, like reading the page
        h: Math.hypot(m[2], m[3]),                // font size after un-rotation
        w: Number.isFinite(it.width) ? it.width : 0,
        page: p,
        atPdf,
      });
      lines.push("[" + m[4].toFixed(1) + "," + m[5].toFixed(1) + "] " + it.str);
    }
    textParts.push(`----- page ${p} -----\n` + lines.join("\n"));
    if (typeof onProgress === "function") onProgress(p, total);
  }

  const { rooms, warnings, evidence, skipped } = parseText(items);
  return { rooms, pages: total, text: textParts.join("\n"), warnings, evidence, skipped };
}