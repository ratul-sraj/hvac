// Import pipeline for PDF drawings and room schedules. State remains owned by app.js;
// this module receives the live objects and callbacks it needs at startup.
export function createUploadModule(api) {
  const { state, el, setProgress, setStatus, loadScheduleModule, loadOcrModule, OCR_VENDOR,
    pdfjs, addRooms, pushWarnings, noteDetectedUnits, parseOne, openPlan, renderAll, saveSoon,
    noteCalcEmpty, planAutoSetupDone, invalidatePlanSetup, maybeAutoSetupPlan,
    track, bucketBytes, bucketPages, bucketRooms, NO_FILES_MSG, SCANNED_MSG, READER_LABEL } = api;
  let parseFailedSent = false;
  let uploadFailReason = '';
  function noteParseFailed(reason) {
    if (parseFailedSent) return;
    parseFailedSent = true;
    track('parse_failed', { reason });
  }
// Exactly one clear line, shown when OCR ran, the page(s) were read, and 0 rooms came out.
// Simple English, no jargon: say what OCR could not do and what to do instead.
const OCR_NO_ROOMS_MSG = "OCR read the page but could not recover the room names and areas " +
  "(the small area labels on a scanned drawing are usually unreadable). " +
  "For a scanned sheet, importing an Excel or CSV room schedule gives a much better result.";

// ".csv" / ".tsv" / ".xlsx" -> the room-schedule reader; ".pdf" -> pdf.js or OCR.
const isScheduleUpload = (f) => /\.(csv|tsv|xlsx)$/i.test(f.name || '');
const isPdfUpload = (f) => /\.pdf$/i.test(f.name || '') || f.type === 'application/pdf';

// Keep the source a reader already set ("label", "table", "schedule", "ocr", …)
// and only fill it in when it is missing, so the table can show where a row came from.
function withSource(rooms, source) {
  return (rooms || [])
    .filter((r) => r && typeof r === 'object')
    .map((r) => (r.source ? r : { ...r, source }));
}

function joinWords(list) {
  if (list.length < 2) return list[0] || '';
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
}

// Short reason for the status line (the full text stays in the warnings box).
function shortReason(msg) {
  const s = String(msg == null ? '' : msg).replace(/\s+/g, ' ').trim();
  return s.length > 140 ? s.slice(0, 137) + '...' : s;
}

/* --- one .csv / .tsv / .xlsx room schedule, always here in the browser ---- */

// The worker accepts a string or an ArrayBuffer. Try the natural one for the
// file type first (.xlsx is binary, .csv / .tsv is text) and the other one if
// that throws, so either shape of parseSchedule() works.
async function parseScheduleFile(file) {
  const mod = await loadScheduleModule();
  const buf = await file.arrayBuffer();
  const text = new window.TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, '');
  const binary = /\.xlsx$/i.test(file.name || '');
  const opts = { filename: file.name };
  try {
    return await mod.parseSchedule(binary ? buf : text, opts);
  } catch (err) {
    try { return await mod.parseSchedule(binary ? text : buf, opts); } catch (e2) { throw err; }
  }
}

/* --- OCR, only when the user ticks the box ------------------------ */

// onProgress({ phase: 'render'|'ocr'|'rotate', page, pages, progress }) from js/ocr.js
const OCR_PHASE = {
  render: 'making the page image of',
  ocr: 'reading with OCR',
  rotate: 'checking the rotation of',
};

function onOcrProgress(info, fileName, fileIdx, fileCount) {
  const i = (info && typeof info === 'object') ? info : {};
  const phase = OCR_PHASE[i.phase] || 'reading with OCR';
  const page = i.page || 0;
  const pages = i.pages || 0;
  const inner = typeof i.progress === 'number' ? Math.max(0, Math.min(1, i.progress)) : 0;
  const part = pages ? ((page ? page - 1 : 0) + inner) / pages : inner;
  // Only a percentage when the share is really known (a page count, or a real inner fraction);
  // otherwise an INDETERMINATE bar — never a made-up number.
  const known = pages > 0 || typeof i.progress === 'number';
  setProgress(
    `File ${fileIdx + 1} of ${fileCount}: ${fileName} — ${phase}${page ? ` page ${page}${pages ? ` of ${pages}` : ''}` : ''}`.replace(/\s+/g, ' '),
    known ? part * 100 : null,
  );
}

// The tesseract worker, its wasm core and eng.traineddata.gz are served from the
// repo under vendor/tesseract/ (see js/ocr.js), so nothing comes from a CDN.
// This runs at most once, and only after the user asked for OCR.
let ocrConfigured = false;
async function configureOcrOnce(mod) {
  if (ocrConfigured) return;
  ocrConfigured = true;
  const opts = {
    workerPath: OCR_VENDOR + 'worker.min.js',
    corePath: OCR_VENDOR,   // folder: the OCR worker picks the wasm core inside it
    langPath: OCR_VENDOR,   // folder holding eng.traineddata.gz
    // js/ocr.js does `import(cfg.moduleURL)` in the browser, and that value is
    // only set when the caller names the file, so we pass the vendored bundle.
    tesseractModuleURL: OCR_VENDOR + 'tesseract.esm.min.js',
  };
  // That bundle exports tesseract.js as a *default* export (it is the CommonJS
  // build), while js/ocr.js looks for named exports such as createWorker. Load it
  // here as well — still only now, never for a user who leaves the box off — and
  // hand the module in, so the first OCR run does not fail with
  // "createWorker is not a function". Harmless once js/ocr.js unwraps .default.
  try {
    const bundle = await import(/* webpackIgnore: true */ opts.tesseractModuleURL);
    const tess = bundle && (typeof bundle.createWorker === 'function' ? bundle : bundle.default);
    if (tess && typeof tess.createWorker === 'function') opts.tesseract = tess;
  } catch (e) {
    /* js/ocr.js tries its own import; a failure is reported by the upload path */
  }
  if (typeof mod.configureOcr === 'function') mod.configureOcr(opts);
}

async function parseOneWithOcr(arrayBuffer, fileName, fileIdx, fileCount, force) {
  const mod = await loadOcrModule();
  await configureOcrOnce(mod);
  return mod.ocrPdf(arrayBuffer, { force,
    pdfjs,
    onProgress: (info) => onOcrProgress(info, fileName, fileIdx, fileCount),
  });
}

// A PDF with no text layer is a scan (or an image-only export). The browser
// path has the whole text, the server path only its warnings. Used only to
// decide about the one clear OCR line — the OCR run itself always comes from
// isProbablyScanned() inside js/ocr.js.
async function pdfLooksScanned(out) {
  if (!out) return false;
  const empty = typeof out.text === 'string'
    ? out.text.trim().length === 0
    : (out.warnings || []).some((w) => /no text items/i.test(String(w)));
  if (!empty) return false;
  let mod = null;
  try { mod = await loadOcrModule(); } catch (e) { mod = null; }
  if (mod && typeof mod.isProbablyScanned === 'function') {
    // no text layer at all -> the item list for the check is empty
    const items = String(out.text || '').trim()
      ? String(out.text).trim().split(/\s+/).map((str) => ({ str }))
      : [];
    return mod.isProbablyScanned(items) === true;
  }
  return true;   // nothing was read from the page: it is a scan or an image-only PDF
}

/* --- the Express server (server.js) is used only when it answers ---------- */

// One GET /api/health on load, with a short timeout. A static host answers 404
// or HTML: then we simply stay local. Nothing here may break the page, so every
// failure (no server, timeout, wrong answer) is swallowed.
const HEALTH_TIMEOUT_MS = 1500;

async function probeServer() {
  let answer = { available: false, version: null, checked: true };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
  try {
    // relative URL, so it also works when the app is served from a sub-path
    const res = await fetch('api/health', { signal: ctrl.signal, cache: 'no-store' });
    const type = res.headers.get('content-type') || '';
    if (res.ok && /json/i.test(type)) {
      const data = await res.json();
      if (data && data.ok === true && data.serverSideParse === true) {
        answer = { available: true, version: data.version || null, checked: true };
      }
    }
  } catch (e) {
    /* no server / timeout / not JSON: keep reading the PDFs in the browser */
  } finally {
    clearTimeout(timer);
  }
  state.server = answer;
  updateParseWhere();
}

// The short honest line in the upload panel saying where a file is read.
// The Express server parses text-layer PDFs only; room schedules and OCR
// always run here in the browser.
function updateParseWhere() {
  if (!el.parseWhere) return;
  const ocrOn = !!(el.ocrCheck && el.ocrCheck.checked);
  if (ocrOn) {
    el.parseWhere.textContent = 'PDF drawings: OCR in your browser (slow). ' +
      'CSV / TSV / Excel room schedules: in your browser.';
    return;
  }
  el.parseWhere.textContent = state.server.available
    ? 'PDF drawings: on the server (faster). CSV / TSV / Excel room schedules: in your browser.'
    : 'PDF drawings and CSV / TSV / Excel room schedules: in your browser.';
}

// The server takes at most 10 files per request, so a bigger selection is split.
const SERVER_FILES_PER_REQUEST = 10;
// How long to wait for one POST /api/parse batch before giving up and reading in the browser.
const SERVER_PARSE_TIMEOUT_MS = 60000;

// POST the files as multipart/form-data, one field named "files" per file, and
// merge the answer of every batch into one { rooms, warnings, files }.
// Errors (400 bad PDF, 413 too big, network, bad answer) throw with a short message.
async function parseFilesOnServer(files) {
  const rooms = [], warnings = [], fileInfos = [];
  // What the sheets said about their own units, so the detection line works on this path too
  // (js/unitdetect.js reads it via noteDetectedUnits). First file that reports evidence wins.
  let evidence = null;
  for (let i = 0; i < files.length; i += SERVER_FILES_PER_REQUEST) {
    const batch = files.slice(i, i + SERVER_FILES_PER_REQUEST);
    const body = new FormData();
    for (const f of batch) body.append('files', f, f.name);
    // A generous ceiling so a hung server cannot leave the upload spinning forever; the abort is the
    // only way the 'timeout' reason can be reached. The reason code rides on the Error and is mapped
    // to one coarse allowlisted word by the caller — the message itself is never counted.
    const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), SERVER_PARSE_TIMEOUT_MS) : null;
    let res;
    try {
      readingController=ctrl;
      res = await fetch('api/parse', { method: 'POST', body, signal: ctrl ? ctrl.signal : undefined });
    } catch (e) {
      const err = new Error(e && e.name === 'AbortError'
        ? 'the server took too long to read the file'
        : 'the server could not be reached');
      err.reason = (e && e.name === 'AbortError') ? 'timeout' : 'server_error';
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      // 400 and 413 come back as { error: "..." } — show the server's own words
      const err = new Error((data && data.error) ? data.error : `the server answered HTTP ${res.status}`);
      err.reason = res.status === 413 ? 'too_big' : (res.status === 400 ? 'bad_file' : 'server_error');
      throw err;
    }
    if (!data || typeof data !== 'object') {
      const err = new Error('the server sent an unexpected answer');
      err.reason = 'server_error';
      throw err;
    }
    if (Array.isArray(data.rooms)) rooms.push(...data.rooms);
    if (Array.isArray(data.warnings)) warnings.push(...data.warnings);
    if (Array.isArray(data.files)) {
      for (const info of data.files) {
        if (!evidence && info && info.evidence) evidence = info.evidence;
        fileInfos.push(info);
      }
    }
    if (!evidence && data.evidence) evidence = data.evidence;
  }
  return { rooms, warnings, files: fileInfos, evidence };
}

// Same ending for all readers, so the status wording stays the same.
// `readers` = who read the files (server / browser / OCR / room schedule),
// `scanned` = a PDF came back with 0 rooms and no text layer while OCR was off,
// `ocrEmpty` = OCR ran, the page(s) were read, and 0 rooms came out of them.
/* ONE line per upload, saying only how big the drawing was and how much came out of it:
 *   * sizeBucket -- which size band the file fell in. Never the exact byte count: a precise size
 *     plus a timestamp is close to a fingerprint, and the band answers the only question we have.
 *   * pages / rooms -- which band the page and room counts fell in.
 *   * reader -- which reader actually produced the rooms.
 * The file itself, its name, its contents and anything derived from them are NEVER sent: whatever
 * may travel is limited to the coarse vocabularies in js/usage.js, and anything else is dropped
 * before it leaves the browser. Called by BOTH exits of handleFiles() — the server path returns
 * early, so this cannot live at the end of the function alone. */
function trackPlanUpload(pdfs, pagesRead, added, readers) {
  try {
    track('plan_upload', {
      source: 'upload',
      reader: readers.has('server') ? 'server' : (readers.has('ocr') ? 'ocr' : 'browser'),
      sizeBucket: bucketBytes(pdfs.reduce((s, f) => s + ((f && f.size) || 0), 0)),
      pages: bucketPages(pagesRead),
      rooms: bucketRooms(added),
    });
  } catch {
    /* counting must never break an upload */
  }
}

function finishUpload(added, skipped, failed, notes, serverError, readers, scanned, ocrEmpty) {
  window.dispatchEvent(new CustomEvent('ll-import',{detail:false}));
  state.ui.busy = false;
  el.dropzone.classList.remove('busy');
  setProgress(null);
  renderAll();
  saveSoon();

  const parts = [`${added} room(s) added`];
  if (skipped) parts.push(`${skipped} looked like duplicates and were skipped`);
  if (failed) parts.push(`${failed} file(s) could not be read`);
  let msg = parts.join(', ') + '. ';
  const readerWords = [...(readers || [])].map((k) => READER_LABEL[k] || k);
  if (readerWords.length) msg += `Read by ${joinWords(readerWords)}. `;
  msg += notes.join(' | ');
  if (scanned) msg += ` ${SCANNED_MSG}`;
    if (ocrEmpty) msg += ` | ${OCR_NO_ROOMS_MSG}`;
    if (serverError) msg = `Server: ${serverError}. These files were read in your browser. ${msg}`;
    setStatus(scanned || ocrEmpty ? 'warn' : (failed && !added ? 'err' : (failed || skipped || serverError ? 'warn' : 'ok')), msg);
  if (!added && !skipped && retryFile && !failed) {
    window.dispatchEvent(new CustomEvent('ll-recovery',{detail:{
      file:retryFile, scanned, tried:readers.has('ocr')
    }}));
  }
  retryFile=null;
  if (!added && !skipped) {
    // No usable room came out of this upload: record ONE coarse reason, then the calc-empty signal.
    noteParseFailed(uploadFailReason || (ocrEmpty ? 'no_rooms' : scanned ? 'no_text' : 'no_rooms'));
    noteCalcEmpty('upload');   // nothing usable came out of this upload
  }
  // The drawing is up and its rooms now exist: place them, then trace the outlines, by itself. A call
  // that arrives before the viewer has finished loading is harmless — openPlan's own end calls again.
  // An UPLOAD forgets what earlier drawings were set up for: the user has just handed us a drawing and
  // expects it set up, and the same file hashes to the same id, so a remembered "done" would silently
  // refuse to run again — measured after Clear all rooms + re-uploading the same PDF, where nothing
  // was placed or traced a second time. Rooms that keep their geometry are still left alone below.
  planAutoSetupDone.clear();
  invalidatePlanSetup();           // an upload replaces the drawing: abandon a run still on the old one
  maybeAutoSetupPlan();
}

let cancelled=false,readingController,retryFile;
function stopImport(){
  cancelled=true;
  readingController?.abort();
}
function finishStop(){
  retryFile=null;
  state.ui.busy=false;
  el.dropzone.classList.remove('busy');
  setProgress(null);
  setStatus('warn','Import stopped. Previously added rooms were retained.');
  renderAll();
  saveSoon();
  window.dispatchEvent(new CustomEvent('ll-import',{detail:false}));
}
async function handleFiles(fileList, forceOcr=false) {
  if (state.ui.busy) return;
  cancelled=false;
  const all = [...fileList];
  // Route by extension: room schedules (.csv / .tsv / .xlsx) go to js/schedule.js,
  // PDF drawings to the server-or-browser path (or to OCR when the box is ticked).
  const schedules = all.filter(isScheduleUpload);
  const pdfs = all.filter(isPdfUpload);
  retryFile=all.length===1 ? pdfs[0] : null;
  const freshPlan = all.length === 1 && !state.rooms.length;
  if (!pdfs.length && !schedules.length) {
    setStatus('err', NO_FILES_MSG);
    return;
  }
  state.ui.busy = true;
  window.dispatchEvent(new CustomEvent('ll-import',{detail:true}));
  el.dropzone.classList.add('busy');
  setStatus(null);
  let added = 0, skipped = 0, failed = 0;
  const notes = [];
  const readers = new Set();
  let serverError = '';
  let scanned = false;
  // OCR was on, the page(s) were read, and 0 rooms came out of them.
  let ocrEmpty = false;
  // OCR is a choice for this upload: with it on, PDFs are read here in the
  // browser with tesseract, also when the Express server is there.
  const useOcr = forceOcr || !!(el.ocrCheck && el.ocrCheck.checked);
  // A fresh upload attempt: forget the last attempt's reason so this attempt's first reason wins.
  parseFailedSent = false;
  uploadFailReason = '';

  // --- 1. room schedules: always read here in the browser ------------------
  for (let i = 0; i < schedules.length; i++) {
    if(cancelled)return finishStop();
    const f = schedules[i];
    setProgress(`File ${i + 1} of ${schedules.length}: ${f.name} — reading the room schedule`);
    try {
      const out = await parseScheduleFile(f);
      if(cancelled)return finishStop();
      const res = addRooms(withSource(out.rooms, 'schedule'));
      added += res.added;
      skipped += res.skipped;
      if (out.warnings && out.warnings.length) {
        pushWarnings(out.warnings.map((w) => `${f.name}: ${w}`));
      }
      readers.add('schedule');
      track('schedule_imported', { reader: 'schedule' });
      if (!res.added) uploadFailReason = uploadFailReason || 'no_rooms';   // read, but no rooms
      const bits = [`${res.added} room(s) from the schedule`];
      if (out.rowCount) bits.push(`${out.rowCount} row(s) read`);
      if (out.sheetName) bits.push(`sheet "${out.sheetName}"`);
      notes.push(`${f.name}: ${bits.join(', ')}`);
    } catch (err) {
      failed += 1;
      uploadFailReason = uploadFailReason || 'bad_file';   // the schedule could not be read
      const msg = (err && err.message) ? err.message : String(err);
      pushWarnings([`${f.name}: could not be read — ${msg}`]);
      notes.push(`${f.name}: FAILED — ${shortReason(msg)}`);
    }
  }

  // --- 2. PDF drawings -----------------------------------------------------
  // Pages read across the whole upload, used for one coarse plan_upload line at the end.
  let pagesRead = 0;
  // Server path: text-layer PDFs only, and never when the user asked for OCR.
  if (pdfs.length && !useOcr && state.server.available) {
    setProgress(pdfs.length === 1
      ? `Uploading file 1 of 1: ${pdfs[0].name} …`
      : `Uploading ${pdfs.length} files to the server …`);
    // the server reads the whole file at once and answers in one piece,
    // so after the upload we only have one line left to show — indeterminate, since the work left
    // is genuinely unknown here.
    const readingTimer = setTimeout(() => setProgress('Reading PDF on the server …', null), 500);
    // the plan panel needs the bytes too; the parse below reads the File itself
    if (pdfs[0] && pdfs[0].size <= 25 * 1024 * 1024) {
      pdfs[0].arrayBuffer().then(bytes=>openPlan(bytes,{freshPlan,scanUpload:true})).catch(() => {});
    }
    try {
      const out = await parseFilesOnServer(pdfs);
      clearTimeout(readingTimer);
      readingController=null;
      if(cancelled)return finishStop();
      // merge exactly like the local path: addRooms() for the rooms
      // (same duplicate guard), pushWarnings() for the notes
      const res = addRooms(withSource(out.rooms, 'pdf'));
      added = res.added;
      skipped = res.skipped;
      noteDetectedUnits(out);   // one plain line: what system the SHEET uses
      if (out.warnings && out.warnings.length) pushWarnings(out.warnings);
      readers.add('server');
      if (res.added) track('plan_parsed', { reader: 'server' });
      pagesRead += (out.files || []).reduce((s, info) => s + (info.pages || 0), 0);
      if (out.files && out.files.length) {
        for (const info of out.files) {
          const n = (typeof info.roomCount === 'number')
            ? info.roomCount
            : (Array.isArray(info.rooms) ? info.rooms.length : 0);
          notes.push(`${info.name}: ${n} room(s)${info.pages ? ` from ${info.pages} page(s)` : ''}`);
          if (!n && await pdfLooksScanned(info)) scanned = true;
        }
      } else {
        notes.push(`${pdfs.length} file(s) read on the server`);
      }
      if (!res.added) uploadFailReason = uploadFailReason || (scanned ? 'no_text' : 'no_rooms');
      trackPlanUpload(pdfs, pagesRead, added, readers);
      finishUpload(added, skipped, failed, notes, '', readers, scanned);
      return;
    } catch (err) {
      clearTimeout(readingTimer);
      readingController=null;
      if(cancelled)return finishStop();
      serverError = (err && err.message) ? err.message : String(err);
      uploadFailReason = (err && err.reason) || 'server_error';   // coarse code set by parseFilesOnServer
      setStatus('warn', `Server: ${serverError}. Reading the file(s) in your browser instead.`);
      // fall through to the local path below, the user still gets a result
    }
  }

  // --- local path: pdf.js, or tesseract OCR when the box is ticked ---------
  for (let i = 0; i < pdfs.length; i++) {
    if(cancelled)return finishStop();
    const f = pdfs[i];
    setProgress(`File ${i + 1} of ${pdfs.length}: ${f.name} — ${useOcr ? 'preparing OCR' : 'opening'}`);
    try {
      const buf = await f.arrayBuffer();
      if (i === 0) openPlan(buf, { name: f.name, freshPlan, scanUpload:true });   // show the drawing while it is being read
      const out = useOcr
        ? await parseOneWithOcr(buf, f.name, i, pdfs.length, forceOcr)
        : await parseOne(buf, f.name, i, pdfs.length);
      if(cancelled)return finishStop();
      const rows = withSource(out.rooms, useOcr ? 'ocr' : 'pdf');
      for(const row of rows) if(row.source==='ocr'){row.include=false;row.pendingMeasurement=true;}
      const res = addRooms(rows);
      added += res.added;
      skipped += res.skipped;
      noteDetectedUnits(out);   // one plain line: what system the SHEET uses
      readers.add(useOcr ? 'ocr' : 'browser');
      if (res.added) track('plan_parsed', { reader: useOcr ? 'ocr' : 'browser' });
      pagesRead += out.pages || 0;
      if (out.warnings && out.warnings.length) {
        pushWarnings(out.warnings.map((w) => `${f.name}: ${w}`));
      }
      const ocrPages = (useOcr && Array.isArray(out.usedOcr) && out.usedOcr.length)
        ? `, OCR on page(s) ${out.usedOcr.join(', ')}` : '';
      notes.push(`${f.name}: ${res.added} room(s)${out.pages ? ` from ${out.pages} page(s)` : ''}${ocrPages}`);
      // no rooms and no text layer: one clear line about the OCR box
      if (!useOcr && (!out.rooms || !out.rooms.length) && await pdfLooksScanned(out)) scanned = true;
      // zero rooms out of this file: a scan has no text layer, anything else simply has no rooms
      if (!res.added) uploadFailReason = uploadFailReason || (scanned ? 'no_text' : 'no_rooms');
      // OCR ran and read the page(s) but found no rooms: say why, and what works better.
      if (useOcr && !res.added && out.pages) {
        ocrEmpty = true;
        pushWarnings([`${f.name}: ${OCR_NO_ROOMS_MSG}`]);
      }
    } catch (err) {
      failed += 1;
      uploadFailReason = uploadFailReason || 'bad_file';   // pdf.js / OCR could not read the file
      const msg = (err && err.message) ? err.message : String(err);
      pushWarnings([`${f.name}: could not be read — ${msg}`]);
      notes.push(`${f.name}: FAILED — ${shortReason(msg)}`);
    }
  }

  trackPlanUpload(pdfs, pagesRead, added, readers);   // local path: the server path returned above

  finishUpload(added, skipped, failed, notes, serverError, readers, scanned, ocrEmpty);
}


  return { handleFiles, stopImport, probeServer, updateParseWhere };
}
