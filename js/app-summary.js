import {envelopeReview} from './envelope-view.js';
// Summary cards, unit labels and room breakdown panel. The injected app references are the live
// render and action functions; wrappers in app.js defer their lookup until after all modules start.
export function createSummaryModule(api) {
  const { state, el, esc, fmt, fmtPower, fmtAir, powerUnit, airUnit, fmtArea, areaUnit, fmtValue,
    areaPerTrUnit, areaPerTr, m2PerTr, unitsSys, groupByLevel, renderBasisPanel, basisGate,
    renderBasisRefusal, setExportEnabled, reserveTotalsBar, header, breakdown, typeLabel, length,
    lengthUnit, shapeNote, shapeLinkBlock, openAreaBlock, renderPlanShapeLink, planMoveShapeTo,
    planFitShapeToWalls, planDetachShape, setStatus, currentCalc, planRevealRoom, plan } = api;
  const card = api.card;
function renderSummary(calc) {
  window.dispatchEvent(new Event("ll-render"));
  const t = calc.totals;
  const sys = unitsSys();
  renderBasisPanel();                       // the panel always shows the engine's own figures
  const gate = basisGate();
  // The refusal is about a LOAD: with no tonnage on screen there is nothing to refuse yet, so an empty
  // project still reads as an empty project (and its buttons still say "Add rooms first").
  if (t.tr > 0 && !gate.ok) { renderBasisRefusal(gate); return; }   // no basis, no tonnage
  el.summaryCards.innerHTML = [
    card('Total cooling load', fmt(t.tr, 2), 'TR', true),
    card('Total heat', fmtPower(t.totalW, sys), powerUnit(sys), true),
    card('Supply air', t.supplyOk === false ? '-' : fmtAir(t.ls, sys), airUnit(sys)),
    card('Fresh / outdoor air', fmtAir(t.oaLs, sys), airUnit(sys)),
    // ONE area card in the chosen system. It used to be shown twice - m² and ft² side by side -
    // which is exactly the metric/imperial pair the contract says must not appear twice.
    card('Conditioned area', fmtArea(t.area, sys), areaUnit(sys)),
    card('Area per tonne', fmtValue(areaPerTr(m2PerTr(t.area, t.tr), sys), 0), areaPerTrUnit(sys)),
    card('Rooms included', String(t.rooms), ''),
    card('Room sensible heat', fmtPower(t.rsh, sys), powerUnit(sys)),
    card('Room latent heat', fmtPower(t.rlh, sys), powerUnit(sys)),
    // the safety factor has always been applied to the room heat; this shows what it is worth, so it
    // is visible at a glance instead of only living in the project settings
    card(`Safety allowance (+${fmt(t.safetyPct, 0)}%)`, fmtPower(t.safetyW, sys), powerUnit(sys)),
  ].join('');

  // The level table's two AREA columns stay the deliberate m²/ft² pair (each column is one unit, and
  // the existing suite reads the fresh-air column by position); the single-unit RESULT columns follow
  // the setting - supply air, fresh air and area per ton are converted through js/units.js.
  const levels = groupByLevel(calc.results);
  el.levelBody.innerHTML = levels.length
    ? levels.map((g) => `<tr>
        <td class="l">${esc(g.level)}</td>
        <td>${g.rooms}</td>
        <td>${fmt(g.area, 1)}</td>
        <td>${fmt(g.areaSqft, 0)}</td>
        <td>${fmt(g.tr, 2)}</td>
        <td>${g.supplyOk === false ? '-' : fmtAir(g.ls, sys)}</td>
        <td>${fmtAir(g.oaLs, sys)}</td>
        <td>${fmtValue(areaPerTr(m2PerTr(g.area, g.tr), sys), 0)}</td>
      </tr>`).join('') +
      `<tr class="total-row">
        <td class="l">Total</td><td>${t.rooms}</td><td>${fmt(t.area, 1)}</td><td>${fmt(t.areaSqft, 0)}</td>
        <td>${fmt(t.tr, 2)}</td><td>${t.supplyOk === false ? '-' : fmtAir(t.ls, sys)}</td><td>${fmtAir(t.oaLs, sys)}</td>
        <td>${fmtValue(areaPerTr(m2PerTr(t.area, t.tr), sys), 0)}</td>
      </tr>`
    : '<tr><td class="l" colspan="8">No rooms included yet.</td></tr>';

      // Sticky totals bar (UX pass): it repeats the headline numbers so they stay on screen while the
      // user is editing further down the page. It is hidden entirely when there is nothing included in
      // the load or the total is 0, so a first-time visitor never sees a hollow "0.00 TR" banner. The TR
      // text is built from the SAME fmt()/fmtAir()/airUnit() calls as the summary card above, so the two
      // can never disagree. Marker used to verify the deploy: UXPASS-TOTALSBAR
      const hasLoad = t.rooms > 0 && t.tr > 0;
      if (el.totalsBar) {
        el.totalsBar.hidden = !hasLoad;
        if (hasLoad) {
          if (el.tbTr) el.tbTr.textContent = `${fmt(t.tr, 2)} TR`;
          if (el.tbAir) el.tbAir.textContent = `${t.supplyOk === false ? '-' : fmtAir(t.ls, sys)} ${airUnit(sys)}`;
          if (el.tbRooms) el.tbRooms.textContent = `${t.rooms} rooms included`;
        }
        reserveTotalsBar();          // its height depends on how it wrapped, so measure it here
      }
      // Nothing to print or export while no room is included in the load.
      setExportEnabled(t.rooms > 0);
    }

    /** Enable or disable the print / CSV controls. With no room included in the load there is nothing to
     *  export, so the buttons are disabled and say why, rather than producing an empty file. Driven from
     *  renderSummary(), i.e. the same render path as everything else. */


/** Set the unit in every table header that follows the setting (rooms table + level subtotals).
 *  Every label comes from js/units.js (header()/…Unit()), never a literal in this file. */
function applyUnitLabels(sys) {
  const th = (id, text) => { const n = document.getElementById(id); if (n) n.textContent = text; };
  // rooms table result columns
  th('thSensible', header('Sensible', powerUnit(sys)));
  th('thLatent', header('Latent', powerUnit(sys)));
  th('thTotal', header('Total', powerUnit(sys)));
  th('thLs', header('Supply air', airUnit(sys)));
  th('thApt', header('Area/tonne', areaPerTrUnit(sys)));
  // level-wise subtotal columns
  th('levelThSupply', header('Supply air', airUnit(sys)));
  th('levelThFresh', header('Fresh air', airUnit(sys)));
  th('levelThApt', header('Area/tonne', areaPerTrUnit(sys)));
}

/* ------------------------------------------------------------------ */
/* detail breakdown                                                   */
/* ------------------------------------------------------------------ */

function renderDetail(calc) {
  const idx = state.rooms.findIndex((r) => r.id === state.ui.openId);
  if (idx < 0) { closeDetail(); return; }
  const r = calc.results[idx];
  const room = r.room;
  const area = window.parseFloat(room.area) || 0;
  const sys = unitsSys();
  const base = r.totalW || 1;
  const rows = breakdown(r);
  const max = Math.max(...rows.map((x) => Math.abs(x.w)), 1);

  const groups = ['Sensible', 'Latent', 'Safety', 'Fresh air'];
  let body = '';
  for (const g of groups) {
    const list = rows.filter((x) => x.group === g);
    if (!list.length) continue;
    body += `<div class="bd-group"><h3>${esc(g)}</h3>` + list.map((x) => {
      const pct = (x.w / base) * 100;
      const width = Math.abs(x.w) / max * 100;
      return `<div class="bd-row">
        <div class="lbl">${esc(x.label)}</div>
        <div class="w">${fmtPower(x.w, sys)} ${powerUnit(sys)}</div>
        <div class="bd-bar"><div class="s-${g.replace(' ', '')}" style="width:${width.toFixed(1)}%"></div></div>
        <div class="pct">${fmt(pct, 1)}%</div>
      </div>`;
    }).join('') + '</div>';
  }

  el.detailBody.innerHTML = `
    <div class="bd-head">
      <div class="bd-title">${esc(room.name || 'Room')}</div>
      <div class="bd-meta">
        ${esc((room.level || 'Unspecified'))} &middot; ${esc(typeLabel(room.type))} &middot;
        ${fmtArea(area, sys)} ${areaUnit(sys)} &middot;
        height ${fmtValue(length(room.height, sys), 2)} ${lengthUnit(sys)} &middot;
        ${fmt(room.people, 0)} people &middot; ${esc(room.orient)} facing &middot;
        glass ${fmtArea(room.glass, sys)} ${areaUnit(sys)} ${room.roof ? '&middot; roof exposed' : ''}
        ${shapeNote(state.rooms[idx])}
        ${room.subZone ? '&middot; <strong>a fitting inside a room, not a room</strong> &mdash; no area, not in the load'
          : room.include === false ? '&middot; <strong>excluded from totals</strong>' : ''}
      </div>
    </div>
    <div class="bd-total">
      <div><div class="k">Cooling load</div><div class="v">${fmt(r.tr, 2)} TR</div></div>
      <div><div class="k">Total heat</div><div class="v">${fmtPower(r.totalW, sys)} ${powerUnit(sys)}</div></div>
      <div><div class="k">Supply air</div><div class="v">${r.supplyOk === false ? '-' : fmtAir(r.supplyLs, sys)} ${airUnit(sys)}</div></div>
      <div><div class="k">Fresh air</div><div class="v">${fmtAir(r.oaLs, sys)} ${airUnit(sys)}</div></div>
      <div><div class="k">SHF</div><div class="v">${fmt(r.shf, 2)}</div></div>
      <div><div class="k">Area / tonne</div><div class="v">${fmtValue(areaPerTr(m2PerTr(room.area, r.tr), sys), 0)} ${areaPerTrUnit(sys)}</div></div>
    </div>
    ${shapeLinkBlock(state.rooms[idx])}
    ${openAreaBlock(state.rooms[idx])}
    ${body}
    <div class="bd-row bd-total-row">
      <div class="lbl">Total cooling load</div>
      <div class="w">${fmtPower(r.totalW, sys)} ${powerUnit(sys)}</div>
      <div></div>
      <div class="pct">100%</div>
    </div>
    <p class="bd-note">
      Bar length is scaled to the biggest component; the percentage is the share of the total load.
      "Safety factor" is the extra allowance on the room sensible and latent heat
      (${fmt(state.project.safety, 0)}% in the project settings).
    </p>`;

  envelopeReview(el.detailBody.querySelector(".bd-total"), state, state.rooms[idx], plan, room.height, sys);
  const moveBtn = el.detailBody.querySelector('#bdShapeMove');
  if (moveBtn) {
    moveBtn.dataset.wired = '1';
    moveBtn.addEventListener('click', () => {
      const sel = el.detailBody.querySelector('#bdShapeTarget');
      if (sel && sel.value) {
        planMoveShapeTo(state.ui.openId, sel.value);
      } else {
        setStatus('warn', 'Choose the room to move this shape to first — the list starts on "Choose a room…".', 'plan');
      }
    });
  }
  const fitBtn = el.detailBody.querySelector('#bdShapeFit');
  if (fitBtn) fitBtn.addEventListener('click', () => planFitShapeToWalls(state.ui.openId));
  const detachBtn = el.detailBody.querySelector('#bdShapeDetach');
  if (detachBtn) detachBtn.addEventListener('click', () => planDetachShape(state.ui.openId));
  const oaBtn = el.detailBody.querySelector('#bdOpenAreaMove');
  if (oaBtn) {
    oaBtn.addEventListener('click', () => {
      const sel = el.detailBody.querySelector('#bdOpenAreaTarget');
      if (sel && sel.value) planMoveShapeTo(state.ui.openId, sel.value);
      else setStatus('warn', 'Choose the row that should own this open area first.', 'plan');
    });
  }

  // The bar under the drawing mirrors this room's link, so it is updated in the same place the breakdown
  // is - there is no second source of truth for which room is "open".
  renderPlanShapeLink();
}

/** Open a room's load breakdown.
 *  keepView: leave the page where it is. Set by the plan panel — the user is looking at the DRAWING,
 *  and scrolling down to the breakdown there would yank the sheet out of view after every room they
 *  draw (it looked like the drawing only worked near the top of the page). Clicking a table row still
 *  scrolls to the breakdown, because there the breakdown IS what was asked for. */
async function openDetail(id, opts) {
  state.ui.openId = id;
  window.dispatchEvent(new CustomEvent('ll-select',{detail:id}));
  el.detailPanel.classList.remove('hidden');
  el.roomsBody.querySelectorAll('tr').forEach((tr) =>
    tr.classList.toggle('selected', tr.dataset.id === id));
  renderDetail(currentCalc());
  // The overlay draws the selection straight from getSelectedId() (= state.ui.openId), so it has to be
  // re-rendered here: this is what shows the room's outline, or — for a room that has none on the
  // sheet — the focus mark at the point that names it.
  if (plan.overlay) plan.overlay.render();
  if (!(opts && opts.keepView)) el.detailPanel.scrollIntoView({ block: 'nearest' });
  // A table row click ASKS to see the room, so switch to its page and bring it into view. Never for a
  // selection made ON the drawing (keepView) — it is already on screen and must not jump. A
  // schedule-only project (no drawing) is a safe no-op.
  if (!(opts && opts.keepView)&&!el.planCard.hidden) await planRevealRoom(id);
}

function closeDetail() {
  state.ui.openId = null;
  window.dispatchEvent(new CustomEvent('ll-select',{detail:null}));
  if (typeof renderPlanShapeLink === 'function') renderPlanShapeLink();   // hide the bar under the plan
  el.detailPanel.classList.add('hidden');
  el.roomsBody.querySelectorAll('tr').forEach((tr) => tr.classList.remove('selected'));
  // Re-render so the overlay drops the selected outline / focus mark with the selection itself —
  // closing must leave nothing behind on the plan.
  if (plan.overlay) plan.overlay.render();
}


  return { renderSummary, applyUnitLabels, renderDetail, openDetail, closeDetail };
}
