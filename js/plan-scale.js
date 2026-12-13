import { DRAWING_SCALES } from './planview.js';

// Scale evidence and the scale selector share drawing state with the coordinator through callbacks.
export function createPlanScaleTools(ctx) {
  const { state, el, plan, planScaleDenom, setStatus, loadScaleCalModule, loadAutotraceModule,
    TRACE_PX_PER_PT, TRACE_THICKNESS, planApplyScale, planTraceOutlines, esc, fmt,
    getScaleFixUsedDrawing, setScaleFixUsedDrawing } = ctx;
function planShowScaleFix(info) {
  const box = el.planScaleFix;
  if (!box || !info || !(Number(info.implied) > 0)) return;
  const right = String(Math.round(info.implied));
  const what = info.accepted === 0
    ? 'finds no rooms'
    : `finds only ${info.accepted} of ${info.attempted} room(s)`;
  box.replaceChildren();
  const text = document.createElement('span');
  text.className = 'plan-scalefix-text';
  text.textContent = `This scale ${what}: the outlines point to about 1:${right}, not 1:${info.denom}.`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-small';
  btn.id = 'planScaleFixBtn';
  btn.textContent = `Use 1:${right} and trace again`;
  btn.addEventListener('click', () => {
    planOfferScale(info.implied);                       // make sure the option exists before selecting it
    setScaleFixUsedDrawing(plan.drawingId);               // the fix is single-use per drawing — never re-offered
    planHideScaleFix();                                 // hide it at once, before the trace it starts
    if (el.planScale) el.planScale.value = right;
    planApplyScale(right);
    planTraceOutlines();
  });
  box.append(text, btn);
  box.classList.remove('hidden');
}

/** Hide the one-click scale fix (a new trace, or a manual scale change, supersedes it). */
function planHideScaleFix() {
  if (!el.planScaleFix) return;
  el.planScaleFix.classList.add('hidden');
  el.planScaleFix.classList.remove('plan-scalefix-amber');
  el.planScaleFix.replaceChildren();
}

/* ---- the scale READ OFF THE SHEET (spec steps 1-2) ---------------------------------------------
 * The scale is the one input every area depends on, and a wrong one passes silently: every area is
 * then wrong by (N_wrong/N_true)^2. So before tracing, the sheet is asked for its own scale from
 * three independent pieces of evidence and the answer is applied automatically:
 *   E1  a "1:N" scale note in the PDF text layer            (js/scalecal.js scaleTextEstimate);
 *   E2  the sheet's own printed room areas vs the traced pt^2 (areaScaleEstimate) — this is the one
 *       that can veto a wrong note, and it is only needed when E1 and E3 disagree;
 *   E3  drawn door-leaf / swing arcs, which are a known real-world size (objectScaleEstimate).
 * A high- or medium-confidence answer is written into the SAME #planScale control the user has, so
 * the existing manual dropdown and its Custom… path keep working as an override. A conflict (E1 and
 * E3 far apart and E2 too thin to call) is never guessed at: it is shown as an amber line and the
 * user's current scale is left in place. Nothing here throws into the trace: it is best-effort. */
async function planCalibrateScale(pdfjs, doc, trace) {
  const cal = await loadScaleCalModule();
  let E1 = null, E3 = null, box = null, page = 1, segments = null;
  for (let p = 1; p <= Math.min(doc.numPages, 4); p += 1) {
    const pg = await doc.getPage(p);
    const v = pg.view;
    const opList = await pg.getOperatorList();
    const got = trace.segmentsFromOperatorList(opList.fnArray, opList.argsArray, pdfjs.OPS, [1, 0, 0, 1, 0, 0]);
    const tc = await pg.getTextContent();
    const e1 = cal.scaleTextEstimate(tc.items);
    const e3 = cal.objectScaleEstimate(got.curves);
    if (e1.values.length || e3.denom) {
      E1 = e1; E3 = e3; page = p; segments = got.segments;
      box = { x0: v[0], y0: v[1], x1: v[2], y1: v[3] };
      break;
    }
  }
  if (!E1 && !E3) return null;

  // Only when the note and the arcs disagree is the expensive raster pass worth it — and it is the
  // sheet's own printed areas that then decide. Printed areas are read here, before any filling.
  const noted = E1 && E1.values.length ? E1.values[0] : null;
  const disagree = noted && E3 && E3.denom && !cal.agrees(noted, E3.denom);
  let E2 = null;
  if (disagree && segments) {
    const roomsIn = state.rooms
      .filter((r) => (Number(r.page) || 1) === page && r.at && Number(r.area) > 0)
      .map((r) => ({ id: r.id, name: r.name, at: { x: r.at.x, y: r.at.y }, area: Number(r.area), include: r.include }));
    if (roomsIn.length) {
      const at = await loadAutotraceModule();
      const found = trace.traceRegions({
        segments, box, rooms: roomsIn, denom: planScaleDenom(),
        pxPerPt: TRACE_PX_PER_PT, thickness: TRACE_THICKNESS, closeGaps: 6, splitShared: true,
      }).regions;
      const withRooms = found.map((g) => {
        const rings = at.regionRings(g);
        return { ...g, rooms: roomsIn.filter((r) => at.pointInRegion(r.at.x, r.at.y, rings) !== 'out') };
      });
      E2 = cal.areaScaleEstimate(withRooms);
    }
  }
  return cal.calibrateScale({ E1, E2, E3, box });
}

/** The one line the scale banner shows, as a plain string (pure, so a probe can print it verbatim).
 *  `applied` = the calibration applied a scale; `currentDenom` = the scale the box shows now (used
 *  only when nothing could be applied). A conflict stays LOUD and, when a scale IS used, the line
 *  names THAT number, what it rests on, and — computed from the denominators via `area ∝ denom²`,
 *  never hardcoded — what following the other estimate would do to every area. */
function scaleBannerText(cal, applied, currentDenom) {
  if (!cal) return '';
  const E1 = cal.estimates ? cal.estimates.E1 : null;
  const E2 = cal.estimates ? cal.estimates.E2 : null;
  const note = E1 && E1.denom != null ? E1.denom : null;
  const how = cal.source === 'E2' ? "the sheet's own printed room areas"
    : cal.source === 'E1' ? 'the scale note on the sheet'
      : cal.source === 'E3' ? 'the drawn door swings' : 'the sheet';

  // Nothing usable: the app kept the user's scale. Unchanged amber line.
  if (cal.denom == null) {
    return `Scale not applied - the sheet disagrees with itself${cal.conflict ? ': ' + cal.conflict.note : ''}. ` +
      `Keeping 1:${currentDenom}; set the drawing scale yourself if that is wrong.`;
  }
  // A scale is used and nothing disagrees: name it, its basis and the confidence. Unchanged.
  if (!cal.conflict) {
    return `${applied ? 'Scale read from the sheet' : 'Scale confirmed'}: 1:${cal.denom} ` +
      `(from ${how}, ${cal.confidence} confidence). Change it in the Drawing scale box if that is wrong.`;
  }
  // A scale IS used but another estimate disagrees — the case the owner hit: the sheet's own printed
  // room areas beat the title-block note, while the old line named only the loser (the door swings)
  // and never said what the number used was based on. Name the winner and what the note would do.
  if (cal.source === 'E2') {
    const checked = E2 && E2.n ? ` (${E2.n} of the ${E2.total} that could be checked)` : '';
    const line = `Areas use 1:${cal.denom}, taken from ${how}${checked}.`;
    if (note != null && note !== cal.denom) {
      const factor = Math.pow(Math.max(note, cal.denom) / Math.min(note, cal.denom), 2).toFixed(2);
      const word = note < cal.denom ? 'smaller' : 'larger';   // area scales with denom²: a smaller note shrinks areas
      return `${line} The scale note says 1:${note}, which would make every area ${factor}x ${word} - ` +
        `this PDF looks re-plotted. Set the drawing scale yourself if 1:${note} is right.`;
    }
    return `${line} Set the drawing scale yourself if 1:${cal.denom} is right.`;
  }
  // An E1/E3 winner against a disagreeing estimate: loud and plain, and it still names the number used.
  return `${applied ? 'Scale read from the sheet' : 'Scale confirmed'}: 1:${cal.denom} (from ${how}), ` +
    `but the sheet disagrees with itself: ${cal.conflict ? cal.conflict.note : 'the estimates conflict'}. ` +
    `Check the title block before you rely on it.`;
}

/** Show what the sheet said about its own scale, on the plan panel. Amber when the evidence
 *  CONFLICTS (kept LOUD), whether the app applied a scale anyway or kept the user's current one. The
 *  ONE-CLICK FIX BUTTON is the override: when the drawing's own evidence disagrees with the scale the
 *  panel is showing, the banner also carries `#planScaleFixBtn` ("Use 1:N and trace again") so a user
 *  who knows better can re-assert it in one click. It is single-use per drawing (scaleFixUsedDrawing),
 *  so a re-trace after the button has been used does not re-offer it. */
function planShowScaleConfidence(cal, applied) {
  const box = el.planScaleFix;
  if (!box || !cal) return;
  // The override has already been used on this drawing: say nothing more about the scale until the
  // drawing changes, so the panel is left clean (the suite asserts the banner hides after the fix).
  if (getScaleFixUsedDrawing() === plan.drawingId) { planHideScaleFix(); return; }
  const conflicting = !!(cal.conflict || cal.denom == null);
  const offer = !conflicting && applied && (Number(cal.denom) > 0);
  box.replaceChildren();
  const text = document.createElement('span');
  text.className = 'plan-scalefix-text';
  text.textContent = scaleBannerText(cal, applied, planScaleDenom());
  box.append(text);
  if (offer) {
    const right = String(Math.round(cal.denom));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small';
    btn.id = 'planScaleFixBtn';
    btn.textContent = `Use 1:${right} and trace again`;
    btn.addEventListener('click', () => {
      planOfferScale(cal.denom);
      setScaleFixUsedDrawing(plan.drawingId);    // single-use per drawing — never re-offered
      planHideScaleFix();
      if (el.planScale) el.planScale.value = right;
      planApplyScale(right);
      planTraceOutlines();
    });
    box.append(btn);
  }
  box.classList.toggle('plan-scalefix-amber', conflicting);
  box.classList.toggle('plan-scalefix-info', !conflicting);
  box.classList.remove('hidden');
}

/** Offer the scale the outlines imply, as "1:225 (from the drawing)", at the end of the drawing-scale
 *  list — so the fix is one click. It is only OFFERED: nothing is stored until the user picks it, and
 *  picking it re-runs the trace (see planWire). Returns true when the option is in the list. */
function planOfferScale(implied) {
  const sel = el.planScale;
  if (!sel || !(implied > 0)) return false;
  const v = String(Math.round(implied));
  let opt = [...sel.options].find((o) => o.value === v);
  if (!opt) { opt = document.createElement('option'); opt.value = v; sel.appendChild(opt); }
  opt.textContent = `1:${v} (from the drawing)`;
  opt.dataset.fromDrawing = '1';
  return true;
}

/* ---- the drawing-scale list, including a user-typed CUSTOM scale --------------------------------
 * `#planScale` is filled from DRAWING_SCALES by planRenderScaleOptions(). On top of the presets it can
 * hold: a `1:N (from the drawing)` entry a trace offered (planOfferScale, marked data-from-drawing), a
 * `1:N (custom)` entry for a denominator the user typed (marked data-custom), and always a final
 * `Custom…` sentinel. The list is rebuilt from state.project.planScale every time it is shown, so a
 * project RESTORED from this browser shows its custom scale again instead of snapping to the nearest
 * preset — which would silently change EVERY area. The only place a scale is ever applied is
 * planApplyScale(); a custom value goes through it exactly like a preset. */
const CUSTOM_SCALE_VALUE = '__custom__';   // the sentinel option value; never a real scale
const CUSTOM_SCALE_MAX = 5000;             // above this a "scale" is almost certainly a typo

/** Is this denominator one of the presets (so it needs no `(custom)` entry of its own)? */
function isPresetScale(n) {
  return DRAWING_SCALES.some((s) => Number(s.denom) === Number(n));
}

/** (Re)build the drawing-scale <option> list from the current project scale. Preserves any
 *  `(from the drawing)` entry across rebuilds, adds a `(custom)` entry when the current scale is not a
 *  preset, and always ends with `Custom…`. */
function planRenderScaleOptions() {
  const sel = el.planScale;
  if (!sel) return;
  const cur = planScaleDenom();
  const draw = [...sel.options]
    .filter((o) => o.dataset && o.dataset.fromDrawing)
    .map((o) => ({ value: String(o.value), label: o.textContent }));
  const drawByVal = new Map(draw.map((d) => [d.value, d.label]));
  const html = DRAWING_SCALES.map((s) => {
    const v = String(s.denom);
    const over = drawByVal.get(v);
    return over
      ? `<option value="${v}" data-from-drawing="1">${esc(over)}</option>`
      : `<option value="${v}">${esc(s.label)}</option>`;
  });
  for (const d of draw) {
    if (isPresetScale(d.value)) continue;          // a preset already covers 1:N
    html.push(`<option value="${esc(d.value)}" data-from-drawing="1">${esc(d.label)}</option>`);
  }
  if (!isPresetScale(cur)) {
    html.push(`<option value="${cur}" data-custom="1">1:${cur} (custom)</option>`);
  }
  html.push(`<option value="${CUSTOM_SCALE_VALUE}">Custom…</option>`);
  sel.innerHTML = html.join('');
  sel.value = String(cur);
}

/** Select a custom denominator and apply it through the ONE scale path (planApplyScale). */
function planApplyCustomScale(n) {
  const sel = el.planScale;
  if (!sel) return;
  const v = String(n);
  [...sel.options].forEach((o) => { if (o.dataset.custom && o.value !== v) o.remove(); });
  let opt = [...sel.options].find((o) => o.value === v && o.dataset.custom);
  if (!opt) {
    opt = [...sel.options].find((o) => o.value === v);   // a preset with the same value: relabel it
    if (opt) opt.dataset.custom = '1';
  }
  if (!opt) {
    opt = document.createElement('option');
    opt.value = v;
    opt.dataset.custom = '1';
    sel.appendChild(opt);
  }
  opt.textContent = `1:${v} (custom)`;
  sel.value = v;
  planApplyScale(v);
}

/** Ask for the denominator behind `Custom…`. A cancel, or anything that is not a positive number in
 *  1..CUSTOM_SCALE_MAX, leaves the select exactly where it was and SAYS so — a silent no-op reads as
 *  broken, and a wrong scale silently changes every area, so a value is never guessed. */
function planAskCustomScale() {
  const sel = el.planScale;
  if (!sel) return;
  const prev = String(planScaleDenom());
  sel.value = prev;                      // the sentinel is never a real selection
  const raw = window.prompt('Drawing scale — type the N in 1:N (for example 175 for 1:175):', prev);
  if (raw == null) {
    sel.value = prev;
    setStatus('warn', `No scale was entered, so the drawing scale is unchanged (1:${prev}).`, 'plan');
    return;
  }
  const txt = String(raw).trim();
  const n = Number(txt);
  if (!Number.isFinite(n) || n <= 0) {
    sel.value = prev;
    setStatus('warn', `“${txt || '(blank)'}” is not a positive number, so the drawing scale is ` +
      `unchanged (1:${prev}). Type the N in 1:N, for example 175.`, 'plan');
    return;
  }
  if (n > CUSTOM_SCALE_MAX) {
    sel.value = prev;
    setStatus('warn', `1:${n} is beyond the range this tool accepts (1 to ${CUSTOM_SCALE_MAX}), so the ` +
      `drawing scale is unchanged (1:${prev}).`, 'plan');
    return;
  }
  planApplyCustomScale(n);
}

/** Which line class(es) the trace used, in words (one class, or a different winner per page). */
  return { planShowScaleFix, planHideScaleFix, planCalibrateScale, scaleBannerText,
    planShowScaleConfidence, planOfferScale, isPresetScale, planRenderScaleOptions,
    planApplyCustomScale, planAskCustomScale, CUSTOM_SCALE_VALUE, CUSTOM_SCALE_MAX,
    clearScaleFix: () => setScaleFixUsedDrawing(undefined) };
}
