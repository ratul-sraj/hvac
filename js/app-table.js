// Room-table rendering and its room/shape labels. The factory keeps the app's single live state
// object and uses injected callbacks for calculations and units, so paging and sorting stay in sync.
export function createTableModule(api) {
  const { state, el, fmtArea, unitsSys, areaUnit, esc, roomHasShape, areaSourceOf, normalizeRoom, fmt,
    SPACE_TYPES, ORIENTS, fmtPower, fmtAir, areaPerTr, m2PerTr, fmtValue, sortedIndices, currentCalc } = api;
/* ------------------------------------------------------------------ */
/* table rendering                                                    */
/* ------------------------------------------------------------------ */

// Where a row came from, in plain words. Anything unknown shows nothing.
const SOURCE_LABEL = {
  schedule: 'CSV/Excel',
  ocr: 'OCR',
  label: 'PDF',
  table: 'PDF',
  pdf: 'PDF',
  manual: 'manual',
  drawn: 'drawn',       // a shape the user drew on the plan by hand (not traced, not placed)
};

function sourceLabel(src) {
  return SOURCE_LABEL[String(src || '').toLowerCase()] || '';
}

/** The badge that says this room's AREA was filled from the drawing's own outlines (the "Fill areas
 *  from the drawing" control), not typed by the user or printed on the sheet. It disappears the
 *  moment the user edits the area by hand. */
function areaBadge(raw) {
  if (!raw || !raw.areaFromDrawing) return '';
  const a = Number(raw.area);
  const title = Number.isFinite(a) && a > 0
    ? `area filled from the drawing's own outline: ${fmtArea(a, unitsSys())} ${areaUnit(unitsSys())} — check it against the plan`
    : "area filled from the drawing's own outline";
  return ` <span class="row-badge is-autofill" title="${esc(title)}">area from drawing</span>`;
}

/** The chip rendered next to the Area input for the cases areaSourceOf() recognises. */
function areaSourceBadge(raw) {
  const s = areaSourceOf(raw);
  if (!s) return '';
  return ` <span class="row-badge is-source" title="${esc(s.title)}">${esc(s.label)}</span>`;
}

/** The little badge that says what shape this room has on the plan: a real outline traced from the
 *  drawing's own linework, or a box (placed locator or hand-drawn). Nothing when it has neither.
 *  The title spells out traced-vs-stated, because that difference is the whole point of the trace. */
function shapeBadge(raw) {
  const hasPoly = !!(raw && Array.isArray(raw.poly) && raw.poly.length > 2);
  const hasRect = !!(raw && raw.rect);
  if (hasPoly) {
    if (raw.source === 'drawn') {
      const a = Number(raw.area);
      const title = Number.isFinite(a) && a > 0
        ? `shape drawn on the plan by hand; its area, ${fmtArea(a, unitsSys())} ${areaUnit(unitsSys())}, is the drawn shape's own area`
        : 'shape drawn on the plan by hand';
      return ` <span class="row-badge is-outline" title="${esc(title)}">drawn</span>`;
    }
    const traced = Number(raw.polyArea), stated = Number(raw.area);
    const title = Number.isFinite(traced) && traced > 0 && Number.isFinite(stated) && stated > 0
      ? `outline traced from the drawing: ${fmtArea(traced, unitsSys())} ${areaUnit(unitsSys())} traced against ${fmtArea(stated, unitsSys())} ${areaUnit(unitsSys())} stated`
      : 'outline traced from the drawing';
    return ` <span class="row-badge is-outline" title="${esc(title)}">outline</span>`;
  }
  // A placed/drawn BOX gets no badge: it is a locator square sized back from the stated area, so it
  // tells the user nothing about the area or the load, and owners read the pill as clutter.
  return '';
}

/** One plain line for the detail panel saying where this room's shape comes from — the drawn shape's
 *  own area, or the plan's stated area for a traced outline. Empty when the room has no polygon. */
function shapeNote(raw) {
  if (!raw || !roomHasShape(raw)) return '';
  // A PLACED box is neither a drawn shape nor a traced outline: it is a locator the placement centred on
  // the point that names the room and sized back from the area the sheet printed, so say exactly that.
  if (!(Array.isArray(raw.poly) && raw.poly.length > 2)) {
    return "&middot; room box placed on the plan (sized back from the plan's stated area)";
  }
  return raw.source === 'drawn'
    ? '&middot; shape drawn on the plan (the area is the drawn shape)'
    : "&middot; outline traced from the drawing (the area is the plan's stated area)";
}

/**
 * The shape's LINK, shown in a room's load breakdown when that room carries geometry from the plan.
 * The link is otherwise invisible: a drawn room simply IS a table row, so if the wrong row was picked
 * when the shape was closed, nothing on screen says so and there is no way back. This names the row the
 * shape belongs to and offers the two corrections people actually need - move the shape to another row,
 * or take the shape off this row and keep the room as a typed one.
 */
/** Rooms in the order EVERY picker must list them: alphabetically by room name, then room number, then
 *  level — case-insensitive and numeric-aware, so "Office 2" comes before "Office 10". One shared sort
 *  so the chooser after a shape is drawn and the two shape-link lists cannot drift apart. `exclude`
 *  drops a single row (the shape's current owner) where a list must not offer it. */
function pickerRooms(exclude) {
  const keyed = state.rooms
    .filter((r) => !exclude || r.id !== exclude.id)
    .map((r) => {
      const n = normalizeRoom(r, state.project);
      return {
        r,
        name: String(n.name || ''),
        number: String(n.number == null ? '' : n.number),
        level: String(n.level || ''),
      };
    });
  const cmp = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  keyed.sort((a, b) => cmp(a.name, b.name) || cmp(a.number, b.number) || cmp(a.level, b.level));
  return keyed.map((k) => k.r);
}

/** The rows a shape could be linked to, as <option> markup. Shared by the bar under the drawing and the
 *  block in the load breakdown so the two lists cannot drift apart, and listed ALPHABETICALLY (see
 *  pickerRooms) so a long table is not a hunt through sheet order. */
function shapeTargetOptions(raw) {
  // A leading "Choose a room…" row, deliberately with an empty value: the list used to start on the first
  // room ALPHABETICALLY, which reads as a suggestion ("Move it to ANNEXE · no area") and let a stray
  // press move a shape onto a room nobody picked. Empty value = neither Move handler will act.
  return `<option value="">Choose a room&hellip;</option>`
    + pickerRooms(raw)
      .map((x) => `<option value="${esc(x.id)}">${esc(roomOptionLabel(x))}</option>`).join('');
}

/**
 * ONE label for a room row, shared by every picker that asks the user to name a row (the chooser that
 * opens after a shape is drawn, the shape-link bar under the drawing and the link block in the load
 * breakdown). Built in one place so the three lists cannot drift apart.
 *
 * The room NUMBER comes first when the sheet prints one: a plan often carries several rows with the
 * same name (the office sample has four MEETING ROOMs), and when the user has to pick "which room is
 * this shape", the number and the level are the only things that tell those rows apart. { areaFallback:
 * false } drops the "no area" tail for the one-line sentence that names the row a shape belongs to.
 */
function roomOptionLabel(raw, opts) {
  const showNoArea = !(opts && opts.areaFallback === false);
  const n = normalizeRoom(raw, state.project);
  const lv = (n.level || '').trim();
  const no = String(n.number == null ? '' : n.number).trim();
  const a = Number(n.area);
  const areaOk = Number.isFinite(a) && a > 0;
  return `${no ? `${no} \u00b7 ` : ''}${n.name || 'Room'}${lv ? ` (${lv})` : ''}`
    + (areaOk ? ` \u00b7 ${fmt(a, 1)} m\u00b2` : (showNoArea ? ' \u00b7 no area' : ''));
}

/** The one short sentence naming the row a shape belongs to. */
function shapeOwnerLabel(raw) {
  return roomOptionLabel(raw, { areaFallback: false });
}

/**
 * The shape's link, mirrored UNDER THE DRAWING for the selected room. The same control exists in the
 * room's load breakdown, but that sits far below the plan, and the moment the link matters is the moment
 * the user is looking at the shape - they should not have to scroll away from it and back.
 */
function renderPlanShapeLink() {
  if (!el.planShapeLink) return;
  const raw = state.rooms.find((r) => r.id === state.ui.openId) || null;
  const hasShape = roomHasShape(raw);   // a traced outline OR a placed box - both are shapes on the sheet
  if (!hasShape) { el.planShapeLink.classList.add('hidden'); return; }
  const others = state.rooms.filter((x) => x.id !== raw.id);
  el.planShapeLinkName.textContent = shapeOwnerLabel(raw);
  el.planLinkTarget.innerHTML = others.length ? shapeTargetOptions(raw) : '<option value="">(no other room)</option>';
  el.planLinkTarget.disabled = !others.length;
  if (el.planLinkMove) el.planLinkMove.disabled = !others.length;
  el.planShapeLink.classList.remove('hidden');
}

function shapeLinkBlock(raw) {
  if (!raw || !roomHasShape(raw)) return '';
  const others = state.rooms.filter((x) => x.id !== raw.id);
  const where = `this row ("${esc(shapeOwnerLabel(raw))}")`;
  if (!others.length) {
    return `<div class="bd-link"><h3>Shape on the drawing</h3>` +
      `<p>This shape is linked to ${where}. There is no other room to link it to yet.</p></div>`;
  }
  return `<div class="bd-link">
      <h3>Shape on the drawing</h3>
      <p>This shape belongs to ${where}. If that is the wrong room, move it &mdash; the shape and its
        area go to the row you choose.</p>
      <div class="bd-link-controls">
        <label class="muted small" for="bdShapeTarget">Link the shape to</label>
        <select id="bdShapeTarget">${shapeTargetOptions(raw)}</select>
        <button type="button" class="btn btn-small" id="bdShapeMove">Move the shape</button>
        <button type="button" class="btn btn-small" id="bdShapeFit">Bubble it out to the walls</button>
        <button type="button" class="btn btn-small btn-ghost" id="bdShapeDetach">Remove the shape from this row</button>
      </div>
      <p class="muted small">Moving the shape gives the other row this shape and its area, and the load
        changes with it. Removing it leaves this row with the area you can type yourself.
        <strong>Bubble it out</strong> floods the drawing from inside this outline until the walls stop
        it, and keeps the result as this room's shape and area — so you only have to draw the space
        roughly, and the drawing decides where its edges are.</p>
    </div>`;
}

/**
 * An OPEN AREA: the drawing does not draw this row's edge, so its whole measured area was given to ONE
 * name and the load counts it once (js/trace.js source 'open-area'). The names inside it are the rows it
 * could sensibly belong to, and moving it reuses the shape machinery (outline and area travel together,
 * so the total cannot change - only which row owns it).
 */
function openAreaBlock(raw) {
  if (!raw || !raw.openArea) return '';
  const inside = (raw.openArea.inside || []).filter((x) => x.id && x.id !== raw.id);
  const area = Number(raw.area) > 0 ? raw.area : Number(raw.openArea.areaM2) || 0;
  const head = `<div class="bd-link">
      <h3>Open area</h3>
      <p>This row holds a whole <strong>open area of ${fmt(area, 2)} m&sup2;</strong>. The plan does not
        draw its edge, so it could not be cut into rooms and the whole area went to this one name. It is
        counted <strong>once</strong> in the load.</p>`;
  if (!inside.length) {
    return head + `<p class="muted small">No other room name sits inside it, so there is nowhere to
      move it to.</p></div>`;
  }
  return head + `
      <div class="bd-link-controls">
        <label class="muted small" for="bdOpenAreaTarget">Give this area to</label>
        <select id="bdOpenAreaTarget">
          ${inside.map((x) => `<option value="${esc(x.id)}">${esc(x.name || 'room')} &mdash; inside this area${Number(x.areaM2) > 0 ? ` (${fmt(x.areaM2, 1)} m&sup2; of it)` : ''}</option>`).join('')}
          ${shapeTargetOptions(raw)}
        </select>
        <button type="button" class="btn btn-small" id="bdOpenAreaMove">Move the area</button>
      </div>
      <p class="muted small">The outline and the area move together, so the total load is unchanged &mdash;
        only which row owns it. Ctrl+Z puts it back.</p>
    </div>`;
}

function defaultText(key, rn) {
  switch (key) {
    case 'area': return rn.area ? fmt(rn.area, 2) : '';
    case 'height': return fmt(rn.height, 2);
    case 'people': return String(rn.people);
    case 'light': return String(rn.light);
    case 'equip': return String(rn.equip);
    case 'extWall': return fmt(rn.extWall, 2);
    case 'glass': return fmt(rn.glass, 2);
    case 'partition': return '0';
    default: return '';
  }
}

function numInput(room, field, rn, label) {
  const v = room[field];
  const val = v === undefined || v === null ? '' : String(v);
  return `<input type="text" inputmode="decimal" data-field="${field}" value="${esc(val)}"
    placeholder="${esc(defaultText(field, rn))}" aria-label="${esc(label)}">`;
}

function rowHtml(idx, calc) {
  const r = calc.results[idx];
  const room = r.room;            // normalised values (defaults filled in)
  const raw = state.rooms[idx];   // only what the user / parser set
  const inc = room.include !== false;
  const nm = room.name || 'room';
  const sys = unitsSys();         // the chosen results system for this row's computed cells
  // `fitting` is set HERE, where the row is built: the toggle in updateLive() reads a field the
  // normalised room does not carry, and the row is usually built after the classifier has marked it, so
  // a fitting (MONITOR, SEATING, COMMISSIONERS' BENCH) came out looking like an ordinary room that
  // simply failed - the row never said what it really was.
  return `<tr data-idx="${idx}" data-id="${esc(raw.id)}" class="clickable${inc ? '' : ' excluded'}${raw.subZone ? ' fitting' : ''}">
    <td class="c-include col-in"><input type="checkbox" data-field="include" ${inc ? 'checked' : ''}
          aria-label="Include ${esc(nm)} in the load"></td>
    <td class="l c-lv"><input type="text" data-field="level" value="${esc(raw.level || '')}"
      placeholder="-" aria-label="Level of ${esc(nm)}"></td>
    <td class="c-num"><input type="text" data-field="number" value="${esc(raw.number || '')}"
      placeholder="-" aria-label="Room number of ${esc(nm)}"></td>
    <td class="l c-name col-name"><input type="text" data-field="name" value="${esc(raw.name || '')}"
          placeholder="Room name" aria-label="Room name">${areaBadge(raw)}${shapeBadge(raw)}</td>
    <td class="c-type"><select data-field="type" aria-label="Space type of ${esc(nm)}">
      ${Object.keys(SPACE_TYPES).map((k) =>
        `<option value="${k}"${room.type === k ? ' selected' : ''}>${esc(SPACE_TYPES[k].label)}</option>`).join('')}
    </select></td>
    <td class="c-num">${numInput(raw, 'area', room, 'Area m2 of ' + nm)}${areaSourceBadge(raw)}</td>
    <td class="c-num">${numInput(raw, 'height', room, 'Height m of ' + nm)}</td>
    <td class="c-num">${numInput(raw, 'people', room, 'People in ' + nm)}</td>
    <td class="c-num">${numInput(raw, 'light', room, 'Lighting W/m2 of ' + nm)}</td>
    <td class="c-num">${numInput(raw, 'equip', room, 'Equipment W/m2 of ' + nm)}</td>
    <td><select data-field="orient" aria-label="Orientation of ${esc(nm)}">
      ${ORIENTS.map((o) => `<option value="${o}"${room.orient === o ? ' selected' : ''}>${o}</option>`).join('')}
    </select></td>
    <td class="c-num">${numInput(raw, 'extWall', room, 'External wall m2 of ' + nm)}</td>
    <td class="c-num">${numInput(raw, 'glass', room, 'Glass m2 of ' + nm)}</td>
    <td class="c-include"><input type="checkbox" data-field="roof" ${room.roof ? 'checked' : ''}
      aria-label="${esc(nm)} has an exposed roof"></td>
    <td class="c-num">${numInput(raw, 'partition', room, 'Partition m2 of ' + nm)}</td>
    <td class="res v-sensible">${fmtPower(r.rsh, sys)}</td>
    <td class="res v-latent">${fmtPower(r.rlh, sys)}</td>
    <td class="res hi v-total">${fmtPower(r.totalW, sys)}</td>
    <td class="res hi v-tr col-tr">${fmt(r.tr, 2)}</td>
    <td class="res v-ls">${r.supplyOk === false ? '-' : fmtAir(r.supplyLs, sys)}</td>
    <td class="res v-sqftPerTr">${fmtValue(areaPerTr(m2PerTr(room.area, r.tr), sys), 0)}</td>
    <td class="c-src" title="Where this room came from">${esc(sourceLabel(raw.source))}</td>
    <td class="c-del"><button type="button" class="btn-del" data-act="del"
      title="Delete ${esc(nm)}" aria-label="Delete ${esc(nm)}">&times;</button></td>
  </tr>`;
}

const studioPageSize=80;
function ensureTableRoom(index,resetFilters=false){
  if(!document.body.classList.contains('studio-active'))return;
  if(resetFilters&&!state.ui.order.includes(index)){
    state.ui.q='';state.ui.level='all';
    el.filterName.value='';el.filterLevel.value='all';
    renderTable();
  }
  const n=state.ui.order.indexOf(index);
  if(n<0)return;
  const page=Math.floor(n/studioPageSize);
  if(page!==(state.ui.tablePage||0)){
    state.ui.tablePage=page;
    renderTable();
  }
}
function renderTable(calc = currentCalc()) {
  state.ui.order = sortedIndices(calc);
  const paged=!new URLSearchParams(location.search).has('classic')&&state.ui.order.length>studioPageSize;
  const pages=Math.ceil(state.ui.order.length/studioPageSize);
  const page=state.ui.tablePage=paged?Math.min(pages-1,state.ui.tablePage||0):0;
  const first=page*studioPageSize;
  const subset=paged?state.ui.order.slice(first,first+studioPageSize):state.ui.order;
  let pager=document.getElementById('roomPager');
  if(!pager&&paged){
    pager=document.createElement('div');
    pager.id='roomPager';pager.className='line';
    el.roomsBody.closest('table').parentElement.before(pager);
    pager.onclick=e=>{
      if(!e.target.dataset.shift)return;
      state.ui.tablePage+=Number(e.target.dataset.shift);
      renderTable();
      el.roomsBody.closest('table').parentElement.scrollTop=0;
    };
  }
  if(pager){
    pager.hidden=!paged;
    pager.innerHTML='<button type="button" class="action" data-shift="-1" '+(page?'':'disabled')+'>Previous</button><span>Rows '+(first+1)+'–'+(first+subset.length)+' · Bulk edits affect all '+state.ui.order.length+' filtered rooms</span><button type="button" class="action" data-shift="1" '+(page+1>=pages?'disabled':'')+'>Next</button>';
  }
  // Quick start strip: the first-run entry point, shown only while the table is empty.
  if (el.quickStart) el.quickStart.hidden = state.rooms.length > 0;
  if (!state.rooms.length) {
    el.roomsBody.innerHTML = '';
    el.roomsEmpty.classList.remove('hidden');
    el.roomsCount.textContent = '';
    return;
  }
  el.roomsEmpty.classList.add('hidden');
  if (!state.ui.order.length) {
    // Rooms exist but the search box or the level filter hides every one of them: an empty table with no
    // words reads as a broken app (the only clue was the small "0 shown of 3 room(s)" line). Say what
    // happened and how to get back. Reported from real use.
    const n = state.rooms.length;
    el.roomsBody.innerHTML = '<tr class="rooms-none"><td class="l" colspan="99">' +
      `No rooms match the search or the level you set. Clear the search box, or set Level back to ` +
      `“All levels”, to see all ${n} room${n === 1 ? '' : 's'}.</td></tr>`;
  } else {
    el.roomsBody.innerHTML = subset.map((i) => rowHtml(i, calc)).join('');
  }

  const inc = state.rooms.filter((r) => normalizeRoom(r, state.project).include !== false).length;
  const shown = state.ui.order.length;
  el.roomsCount.textContent =
    `${shown} shown of ${state.rooms.length} room(s) | ${inc} included in the load`;
}

function renderSortHeaders() {
  el.roomsTable.querySelectorAll('th[data-sort]').forEach((th) => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (th.dataset.sort === state.ui.sort.key) {
      th.classList.add(state.ui.sort.dir === 1 ? 'sort-asc' : 'sort-desc');
    }
  });
}


  return { sourceLabel, areaBadge, areaSourceOf, areaSourceBadge, shapeBadge, shapeNote,
    pickerRooms, shapeTargetOptions, roomOptionLabel, shapeOwnerLabel, renderPlanShapeLink,
    shapeLinkBlock, openAreaBlock, defaultText, numInput, rowHtml, ensureTableRoom, renderTable,
    renderSortHeaders, studioPageSize };
}
