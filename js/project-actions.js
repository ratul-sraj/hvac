import { buildReportHtml, toCsv } from './report.js';
import { basisGaps, savedBasis } from './basis.js';
import { monteCarlo } from './uncertainty.js';
import { crossCheck, peakLoadHour } from './crosscheck.js';
import { DESIGN_DAY_EPW } from './weather.js';
import { track } from './usage.js';
import { enrichReport } from './studio.js';

export function createProjectActions({
  state, el, plan, setStatus, currentCalc, saveNow, mergeProject, syncProjectInputs,
  clearDeleteUndo, BASIS_PER_TYPE, basisClimate, closeDetail, renderAll, unloadPlan, markExported
}) {
  function download(name, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function safeName() {
    return String(state.project.name || 'loadlens').replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '') || 'loadlens';
  }

  function exportCsv() {
    if (!state.rooms.length) { setStatus('warn', 'There are no rooms to export yet.'); return; }
    download(safeName() + '-cooling-load.csv', toCsv(state.project, currentCalc()), 'text/csv;charset=utf-8');
    track('export_csv');
    markExported();   // the furthest stage for the left_page signal
    setStatus('ok', 'CSV downloaded.');
  }

  /** The tool's own address, shown once in the report foot and in the CSV, and copied by the share
   *  button so a user can hand the calculator to a colleague in one click. */
  const LOADLENS_URL = 'https://loadlens.net/';

  /** Copy LOADLENS_URL to the clipboard. Plain words, no pop-ups: the confirmation and the failure
   *  both go through the normal status line, so the app's behaviour is unchanged where they are not
   *  wanted. If clipboard access is unavailable or refused (older browser, denied permission) it
   *  degrades quietly to a warning that names the address instead of throwing. */
  function copyLoadLensLink() {
    const done = () => { track('share_link_copied'); setStatus('ok', 'LoadLens link copied. Paste it to a colleague who needs a quick load check.'); };
    const fail = () => setStatus('warn', `Could not copy automatically. The address is ${LOADLENS_URL} — type it in the address bar or copy it from there.`);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(LOADLENS_URL).then(done).catch(fail);
      } else {
        fail();
      }
    } catch (e) {
      fail();
    }
  }

  /** Open the loading report in the page, and print it from there.
   *  It used to be written into a window from window.open(), which a pop-up blocker refuses — and which
   *  an embedded preview pane blocks outright, where "allow pop-ups for this page" cannot help because
   *  there is no browser chrome to allow it in. The report is self-contained (inline styles, no external
   *  files), so an inline frame renders it identically: same document, own styles, its own printing, and
   *  nothing to allow. */
  function printReport() {
    if (!state.rooms.length) { setStatus('warn', 'There are no rooms to report yet.'); return; }
    const calc = currentCalc();
    // ---- the evidence the report carries -----------------------------------------------------------
    // The basis as it stands, the band, and the second method. Computed here, once, on the user's click
    // (about a second for 10,000 draws), and never invented: anything that cannot be computed is left
    // out of the report and named as missing there.
    const climate = basisClimate();
    const basis = savedBasis(state.project, climate, { perType: BASIS_PER_TYPE });
    const gaps = basisGaps(basis);
    let html;
    if (gaps.length) {
      // buildReportHtml returns the refusal document: no tonnage is printed when the basis is incomplete.
      html = buildReportHtml(state.project, calc, { climate, basis });
      setStatus('warn', `The report is NOT issued: ${gaps.length} figure(s) in the design basis are ` +
        'unconfirmed. The report lists them and prints no load.');
    } else {
      const rooms = state.rooms.filter((r) => r && r.include !== false && Number(r.area) > 0);
      let uncertainty = null;
      let crosscheck = null;
      try { uncertainty = monteCarlo(rooms, state.project, { n: 10000 }); } catch (e) { uncertainty = null; }
      try {
        const day = peakLoadHour(DESIGN_DAY_EPW, rooms, state.project);
        if (day) crosscheck = crossCheck(rooms, state.project, day);
      } catch (e) { crosscheck = null; }
      html = buildReportHtml(state.project, calc, { climate, basis, uncertainty, crosscheck });
    }
    if(!gaps.length&&document.body.classList.contains("studio-active"))html=enrichReport(html,state,calc,plan);
    const view = el.reportView;
    const frame = el.reportFrame;
    if (!view || !frame) {
      // last resort: the old behaviour, for a page that has no report view
      const w = window.open('', '_blank');
      if (!w) {
        setStatus('err', 'The report could not be shown. Please allow pop-ups for this page and try again.');
        return;
      }
      w.document.open(); w.document.write(html); w.document.close();
      track('report_opened');
      markExported();   // the furthest stage for the left_page signal
      setTimeout(() => { try { w.focus(); w.print(); } catch (e) { /* the user can press the button */ } }, 500);
      setStatus('ok', 'Report opened in a new window.');
      return;
    }
    frame.setAttribute('srcdoc', html);
    view.classList.remove('hidden');
    document.body.classList.add('reporting');
    el.reportClose.focus();
    track('report_opened');
    markExported();   // the furthest stage for the left_page signal
    setStatus(null);
  }

  function closeReport() {
    const view = el.reportView;
    if (!view || view.classList.contains('hidden')) return false;
    view.classList.add('hidden');
    document.body.classList.remove('reporting');
    // drop the document too: a stale report must not still be printable after new rooms are added
    if (el.reportFrame) el.reportFrame.removeAttribute('srcdoc');
    return true;
  }

  function printReportFrame() {
    const frame = el.reportFrame;
    if (!frame || !frame.contentWindow) { setStatus('warn', 'The report is not open yet.'); return; }
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch (err) {
      setStatus('warn', `Could not open the print dialog (${(err && err.message) || err}). ` +
        `Use the browser's own Print (Ctrl+P) — the report is on screen.`);
    }
  }

  function saveProjectFile() {
    download(safeName() + '.json',
      JSON.stringify({ app: 'LoadLens', v: 1, savedAt: new Date().toISOString(), project: state.project, rooms: state.rooms }, null, 2),
      'application/json');
    setStatus('ok', 'Project file saved.');
  }

  function openProjectFile(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = JSON.parse(String(reader.result));
        const rooms = Array.isArray(data.rooms) ? data.rooms : (Array.isArray(data) ? data : null);
        if (!rooms) throw new Error('no rooms list in this file');
        if(document.body.classList.contains('studio-active')&&(state.rooms.length||plan.loaded)&&
            !confirm('Replace the current draft and disconnect its working copy? Save a version in Projects first if you need to keep it.'))return;
        window.dispatchEvent(new Event('ll-replace'));
        if(plan.loaded)await unloadPlan();
        state.project = mergeProject(data.project);
        state.rooms = rooms.filter((r) => r && typeof r === 'object');
        clearDeleteUndo();
        state.ui.sort = { key: null, dir: 1 };
        state.ui.level = 'all';
        state.ui.q = '';
        el.filterName.value = '';
        closeDetail();
        syncProjectInputs();
        renderAll();
        saveNow();
        window.dispatchEvent(new Event('ll-opened'));
        setStatus('ok', `Project opened: ${state.rooms.length} room(s).`);
      } catch (err) {
        setStatus('err', `Could not open this file as a LoadLens project (${(err && err.message) || err}).`);
      }
    };
    reader.onerror = () => setStatus('err', 'Could not read the file.');
    reader.readAsText(file);
  }

  return { download, safeName, exportCsv, copyLoadLensLink, printReport, closeReport,
  printReportFrame, saveProjectFile, openProjectFile, LOADLENS_URL };
}
