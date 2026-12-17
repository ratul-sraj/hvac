import {CLIMATE_TABLE} from './climates.js';
// Design basis panel and confirmation controller. State remains owned by app.js;
// this module groups the basis UI and its state transitions.
export function createDesignBasis({ state, el, CLIMATES, SPACE_TYPES, fmtValue, esc, BASIS_PER_TYPE,
  BASIS_FIELDS, basisStats, basisGaps, basisLine, savedBasis, basisStatements, openStatements,
  setExportEnabled, setStatus, saveSoon, afterProjectChange }) {
/* ------------------------------------------------------------------ */
/* THE DESIGN BASIS (js/basis.js) — what the load actually stands on   */
/* ------------------------------------------------------------------ */
// The engine multiplies areas by about twenty constants. Until now none of them said where it came
// from and the app totalled the load regardless. Now every one of them is an entry with a source, and
// the summary REFUSES TO TOTAL while a figure the result depends on is unconfirmed — because a number
// built on unconfirmed practice looks precise and means nothing. One click resolves the whole set, and
// the report then states exactly which figures are cited and which a human confirmed.

// The internal-gain and outdoor-air figures live per room TYPE in the engine (js/calc.js SPACE_TYPES),
// so they have no single project value to show: the row shows the office row as the reference and says
// the rest are per row in the table and the report.

/** The climate row the app used, with its provenance — a station row is sourced, an estimate is not. */
function basisClimate(project=state.project) {
  if(project?.worldWeather)return project.worldWeather;
  const station=CLIMATE_TABLE[project?.country]?.cities?.[project?.city];
  if(station && station.db===project.outDb && station.wb===project.outWb)return station;
  const row = project?.city ? CLIMATES[project.city] : null;
  if (!row) return null;
  return {
    db: row.db, wb: row.wb, station: row.station || '', src: row.src || '',
    indicative: !!row.indicative, why: row.why || '',
  };
}

/** The basis as it stands now: values from the engine's own settings, statuses from what the user saved. */
function currentBasis() {
  if (!state.project.basis || typeof state.project.basis !== 'object') state.project.basis = {};
  // js/basis.js owns this merge: the panel, the totals and the printed report must never disagree.
  return savedBasis(state.project, basisClimate(), { perType: BASIS_PER_TYPE });
}

function basisGate() {
  const b = currentBasis();
  return { ok: basisStats(b).complete, gaps: basisGaps(b), stats: basisStats(b), basis: b };
}

const BASIS_STATE_LABEL = {
  cited: 'from a published source', confirmed: 'confirmed', typed: 'hand-entered',
  unconfirmed: 'unconfirmed', missing: 'no value',
};

function basisRowHtml(f, e, gap, stats) {
  const perType = BASIS_PER_TYPE.has(f.id);
  let valueText;
  if (perType) {
    const ref = SPACE_TYPES.office || {};
    valueText = `office: ${fmtValue(ref[f.id] != null ? ref[f.id] : 0, 2)} ${esc(f.unit)} <span class="basis-sub">per room type</span>`;
  } else if (e.value == null) {
    valueText = '<span class="basis-sub">not set</span>';
  } else {
    valueText = `${fmtValue(e.value, 2)} ${esc(f.unit)}`;
  }
  // A value above the code's own limit is the one thing this panel must shout about.
  const over = !perType && f.limit && e.value != null && Number(e.value) > Number(f.limit.value)
    ? `<span class="pill pill-warn" title="${esc(f.limit.cite)}">above ${f.limit.value} ${esc(f.unit)}</span>` : '';
  const state = gap ? (e.status === 'missing' ? 'missing' : 'unconfirmed') : e.status;
  const pill = `<span class="pill pill-${state}" title="${esc(e.note || '')}">${esc(BASIS_STATE_LABEL[state] || state)}</span>`;
  const btn = (e.status === 'confirmed') ? ''
    : `<button type="button" class="btn btn-small btn-ghost" data-basis-confirm="${esc(f.id)}">Confirm</button>`;
  return `<div class="basis-row${gap ? ' is-gap' : ''}" data-basis="${esc(f.id)}">
      <div class="basis-main"><span class="basis-label">${esc(f.label)}</span><span class="basis-value">${valueText}${over}</span></div>
      <div class="basis-src">${e.cite ? esc(e.cite) : (f.cite ? esc(f.cite) : '')}</div>
      <div class="basis-actions">${pill}${btn}</div>
    </div>`;
}

/** What the user is asked to stand behind: a sentence per subject, not a number per constant. */
function statementHtml(st) {
  const ref = SPACE_TYPES.office || {};
  const vals = st.fields.map((f) => {
    const e = f.entry;
    const unit = f.def ? esc(f.def.unit || '') : '';
    // A figure that lives per room type has no single value; show the office row, which is what the
    // reader will recognise, and say it is the reference.
    const v = BASIS_PER_TYPE.has(f.id)
      ? `${fmtValue(ref[f.id] != null ? ref[f.id] : 0, 2)} ${unit} <span class="basis-sub">office; varies by use</span>`
      : (e.value == null ? '<em>not set</em>' : `${fmtValue(e.value, 2)} ${unit}`);
    return `<span class="basis-kv"><b>${esc(f.def ? f.def.label : f.id)}</b> ${v}</span>`;
  }).join('');
  const pill = st.settled
    ? '<span class="pill pill-confirmed">settled</span>'
    : `<span class="pill pill-unconfirmed">needs your OK${st.needs.length > 1 ? ` (${st.needs.length} figures)` : ''}</span>`;
  const btn = st.settled ? ''
    : `<button type="button" class="btn btn-small" data-basis-accept="${esc(st.id)}">These are right</button>`;
  return `<div class="basis-statement${st.settled ? ' is-ok' : ''}" data-statement="${esc(st.id)}">
      <div class="basis-statement-head"><h4>${esc(st.label)}</h4>${pill}</div>
      <p>${esc(st.plain)}</p>
      <div class="basis-values">${vals}</div>
      <div class="basis-statement-actions">${btn}</div>
    </div>`;
}

function wireBasisAcceptButtons(root) {
  root.querySelectorAll('button[data-basis-accept]').forEach((btn) => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => confirmStatement(btn.getAttribute('data-basis-accept')));
  });
}

/** One statement accepted = the figures behind it confirmed, in one write and one record. */
function confirmStatement(id) {
  const b = currentBasis();
  const st = basisStatements(b).find((x) => x.id === id);
  if (!st || !st.needs.length) return;
  for (const fid of st.needs) {
    const e = b.entries[fid];
    if (!e) continue;
    state.project.basis[fid] = {
      status: 'confirmed', confirmedAt: basisWhen(), value: e.value,
      note: `Confirmed as-is by ${basisWho()} on ${basisWhen()}.`,
    };
  }
  saveSoon();
  afterProjectChange();
  setStatus('ok', `Accepted: ${st.label.toLowerCase()}.`);
}

function renderBasisPanel() {
  const wrap = document.getElementById('basisRows');
  if (!wrap) return;
  const b = currentBasis();
  const s = basisStats(b);
  const gaps = basisGaps(b);
  const sts = basisStatements(b);
  const open = sts.filter((x) => !x.settled);
  const grade = document.getElementById('basisGrade');
  if (grade) {
    grade.textContent = s.complete
      ? `complete — ${s.cited} from a standard, ${s.confirmed} confirmed by you, ${s.typed} hand-entered`
      : `needs your OK — ${open.length} of ${sts.length}`;
    grade.className = `basis-grade ${s.complete ? 'is-ok' : 'is-bad'}`;
  }
  const sumLine = document.getElementById('basisSummaryLine');
  if (sumLine) {
    sumLine.textContent = s.complete ? '(all settled — the load is totalled)' : '(what this load stands on)';
  }
  const hint = document.getElementById('basisHint');
  if (hint) {
    hint.textContent = s.complete
      ? basisLine(b) + ' The load is shown and can be printed.'
      : 'Six sentences, not twenty-one constants. Accept the ones you can answer and the load is totalled. ' +
        'Every figure behind them is listed underneath with where it came from, and the printable report ' +
        'prints all of it.';
  }
  const groups = document.getElementById('basisGroups');
  if (groups) {
    groups.innerHTML = sts.map(statementHtml).join('');
    wireBasisAcceptButtons(groups);
  }
  let html = '', group = '';
  for (const f of BASIS_FIELDS) {
    if (f.group !== group) { group = f.group; html += `<h4 class="basis-group">${esc(group)}</h4>`; }
    html += basisRowHtml(f, b.entries[f.id], gaps.find((g) => g.id === f.id), s);
  }
  wrap.innerHTML = html;
  wireBasisConfirmButton(wrap);
  const all = document.getElementById('btnBasisConfirmAll');
  if (all && !all.dataset.wired) {
    all.dataset.wired = '1';
    all.addEventListener('click', confirmAllPractice);
  }
}

function wireBasisConfirmButton(root) {
  root.querySelectorAll('button[data-basis-confirm]').forEach((btn) => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => confirmOnePractice(btn.getAttribute('data-basis-confirm')));
  });
}

/** The programmatic form of the "Confirm all practice values" button — same code path, same record.
 *  Tests use it so they exercise the real gate instead of a bypass; a visitor uses the button. */
function confirmBasisAll() { confirmAllPractice(); return basisStats(currentBasis()); }

function basisWhen() { return new Date().toISOString().slice(0, 10); }
function basisWho() { return (state.project.name || '').trim() || 'the user'; }

function confirmOnePractice(id) {
  const b = currentBasis();
  const e = b.entries[id];
  if (!e) return;
  state.project.basis[id] = {
    status: 'confirmed', confirmedAt: basisWhen(), value: e.value,
    note: `Confirmed as-is by ${basisWho()} on ${basisWhen()}.`,
  };
  saveSoon();
  afterProjectChange();
}

function confirmAllPractice() {
  const b = currentBasis();
  const gaps = basisGaps(b);
  for (const g of gaps) {
    const e = b.entries[g.id];
    state.project.basis[g.id] = {
      status: 'confirmed', confirmedAt: basisWhen(), value: e.value,
      note: `Confirmed as-is by ${basisWho()} on ${basisWhen()}.`,
    };
  }
  saveSoon();
  afterProjectChange();
  const hint = document.getElementById('basisHint');
  if (hint) hint.textContent = `Confirmed ${gaps.length} figure${gaps.length === 1 ? '' : 's'}. ` + basisLine(currentBasis());
}

/** The refusal. Not a warning on top of a number — there is no number. */
function renderBasisRefusal(gate) {
  // The user is asked about SUBJECTS, not constants: "how much fresh air each space gets", not
  // "outdoor air per person 2.5 L/s". A refusal nobody understands is not a gate, it is a wall.
  const openSts = openStatements(gate.basis);
  const n = openSts.length;
  const names = openSts.map((s) => esc(s.label)).join(' · ');
  el.summaryCards.innerHTML = `<div class="basis-refusal">
      <h3>Not totalled — ${n} thing${n === 1 ? '' : 's'} still need your OK</h3>
      <p class="basis-refusal-body">This load is multiplied by figures that come from engineering practice,
      not from a standard, and nobody has stood behind ${n === 1 ? 'this one' : 'these ' + n} yet. A tonnage
      built on numbers nobody chose would look precise and mean nothing, so it is not shown.</p>
      <p class="basis-refusal-list">${names}</p>
      <p class="basis-refusal-actions">
        <button type="button" class="btn btn-primary" id="btnBasisConfirmAll2">Yes, these are right</button>
        <button type="button" class="btn btn-ghost" id="btnBasisOpen">Show me them one by one</button>
      </p>
      <p class="hint">Accepting them records the date against each figure; the printable report then states
      plainly which figures came from a standard, which you accepted, and which you typed by hand. Change a
      value in Design and the relevant confirmations reopen.</p>
    </div>`;
  const c2 = document.getElementById('btnBasisConfirmAll2');
  if (c2) c2.addEventListener('click', confirmAllPractice);
  const open = document.getElementById('btnBasisOpen');
  if (open) open.addEventListener('click', () => {
    window.dispatchEvent(new Event('ll-basis'));
    const block = document.getElementById('basisBlock');
    if(block)block.open=true;
    if (block) block.scrollIntoView({ block: 'center' });
    const btn = document.getElementById('btnBasisConfirmAll');
    if (btn) btn.focus();
  });
  if (el.levelBody) el.levelBody.innerHTML = '<tr><td class="l" colspan="8">Not totalled: the design basis is incomplete.</td></tr>';
  if (el.totalsBar) el.totalsBar.hidden = true;
  setExportEnabled(false, 'Confirm the design basis first');
}

  return { basisClimate, currentBasis, basisGate, renderBasisPanel, confirmBasisAll, renderBasisRefusal };
}
