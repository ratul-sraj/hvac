import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pdfjs} from '../lib/parse.js';
import {parsePdf} from '../js/pdfparse.js';
import {calcProject,NON_AC_WORDS} from '../js/calc.js';
import {createPlanFillTools} from '../js/plan-fill.js';
import {createPlanScaleTools} from '../js/plan-scale.js';
import {classifyLabels} from '../js/labelclass.js';
import * as trace from '../js/trace.js';
import * as auto from '../js/autotrace.js';
import * as scales from '../js/scalecal.js';
import {review} from '../js/studio-core.js';
const bytes=new Uint8Array(fs.readFileSync('samples/level-11-floor-plan.pdf')).buffer;
const {rooms}=await parsePdf(bytes.slice(0),{pdfjs});
const noop=()=>{};
let denom=100,status='';
const ctx={state:{rooms,ui:{autoSetupBusy:true}},el:{},plan:{drawingId:'test',viewer:true,page:1},NON_AC_WORDS,pdfjs,
 TRACE_PX_PER_PT:2,TRACE_THICKNESS:2,roomById:id=>rooms.find(r=>r.id===id),
 setStatus:(type,msg)=>{status=msg;if(type==='err')throw Error(msg)},
 planButtonWorking:()=>noop,planScaleDenom:()=>denom,loadTraceModule:()=>trace,
 loadAutotraceModule:()=>auto,loadScaleCalModule:()=>scales,
 planMarkFittings:(regions,rs)=>classifyLabels(rs.filter(r=>r.at),regions).subZoneIds,
 drawingBytesForTrace:()=>({bytes}),lineSegmentsForPage:(f,a,o)=>trace.segmentsFromOperatorList(f,a,o,[1,0,0,1,0,0]).segments,
 segmentsInBox:(ss,b,t)=>ss.every(s=>[s.x1,s.x2].every(x=>x>=b.x0-t&&x<=b.x1+t)&&[s.y1,s.y2].every(y=>y>=b.y0-t&&y<=b.y1+t)),
 planTraceBusy:noop,planProgressShow:noop,planProgressHide:noop,planProgressCount:noop,planProgressIndeterminate:noop,
 saveNow:noop,renderAll:noop,planRenderGeometry:noop,nextFrame:noop,yieldToBrowser:noop,planShowScaleConfidence:noop,applyDetectedScale:n=>denom=n};
ctx.planCalibrateScale=createPlanScaleTools(ctx).planCalibrateScale;
const tools=createPlanFillTools(ctx);
await tools.planFillAreas({__auto:true,current:()=>true});
console.log(status);
const pending=rooms.filter(r=>r.pendingMeasurement);
assert.equal(pending.length,25);
assert.ok(pending.every(r=>r.poly?.length>2 && r.include===false));
assert.equal(calcProject(rooms).totals.tr,0);
assert.equal(review(rooms,calcProject(rooms)).filter(x=>x.label==='Check outline').length,25);
tools.planUndoFill();
assert.ok(rooms.every(r=>!r.poly&&!r.area&&!r.pendingMeasurement));
ctx.state.ui.fillSig=null;
ctx.planCalibrateScale=()=>({denom:100,confidence:'conflict'});
await createPlanFillTools(ctx).planFillAreas({__auto:true,current:()=>true});
assert.match(status,/Check the drawing scale/);
assert.ok(rooms.every(r=>!r.area));
console.log('PASS imported drawing, review isolation, undo and conflicting scale');
