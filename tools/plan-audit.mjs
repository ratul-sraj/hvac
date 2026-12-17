import fs from 'node:fs';
import {pdfjs} from '../lib/parse.js';
import {parsePdf} from '../js/pdfparse.js';
import {calcProject,NON_AC_WORDS} from '../js/calc.js';
import {createPlanFillTools} from '../js/plan-fill.js';
import {classifyLabels} from '../js/labelclass.js';
import * as trace from '../js/trace.js';
import * as auto from '../js/autotrace.js';
// Supply a verified common scale only for drawings printed at that scale.
// Without it, this exercises text extraction alone. Results are diagnostic.
const args=process.argv.slice(2);
const blind=args[0]==="--blind";
if(blind)args.shift();
const denom=args[0]==='--scale'?Number(args.splice(0,2)[1]):null;
if(!args.length||denom!==null&&!(denom>0&&Number.isFinite(denom)))throw Error('Usage: node tools/plan-audit.mjs [--blind] [--scale 100] sheet.pdf ...');
for (const f of args) {
const bytes=new Uint8Array(fs.readFileSync(f)).buffer;
const {rooms}=await parsePdf(bytes.slice(0),{pdfjs});
const printed=rooms.filter(r=>r.area>0).length;
const truth=new Map();
if(blind){
 if(!denom)throw Error('Supply the drawing scale for a blind run');
 for(const room of rooms)if(room.area>0&&room.at){
   truth.set(room.id,room.area);
   delete room.length;delete room.width;room.area=null;room.include=false;room.areaUnknown=true;
 }
}
const noop=()=>{};let status='';
if(denom && rooms.length){
const ctx=new Proxy({state:{rooms,ui:{}},el:{},plan:{drawingId:'a',viewer:true,page:1},NON_AC_WORDS,pdfjs,TRACE_PX_PER_PT:2,TRACE_THICKNESS:2,
roomById:id=>rooms.find(r=>r.id===id),setStatus:(type,msg)=>{status=msg;if(type==='err')throw Error(msg)},passLabel:keys=>keys.join(", "),planButtonWorking:()=>noop,planScaleDenom:()=>denom,loadTraceModule:()=>trace,loadAutotraceModule:()=>auto,
planMarkFittings:(regions,rs)=>classifyLabels(rs.filter(r=>r.at),regions).subZoneIds,
drawingBytesForTrace:()=>({bytes}),lineSegmentsForPage:(f,a,o)=>trace.segmentsFromOperatorList(f,a,o,[1,0,0,1,0,0]).segments,
segmentsInBox:(ss,b,t)=>ss.every(s=>[s.x1,s.x2].every(x=>x>=b.x0-t&&x<=b.x1+t)&&[s.y1,s.y2].every(y=>y>=b.y0-t&&y<=b.y1+t))},{get:(o,k)=>o[k]??noop});
await createPlanFillTools(ctx).planFillAreas();
}
const t=calcProject(rooms).totals;
if(blind){
 const measured=rooms.filter(r=>truth.has(r.id)&&r.area>0);
 if(process.env.AUDIT_DETAILS)fs.writeFileSync(process.env.AUDIT_DETAILS,JSON.stringify(rooms.filter(r=>truth.has(r.id)).map(r=>({name:r.name,id:r.id,page:r.page,truth:truth.get(r.id),actual:r.area,ratio:r.area/truth.get(r.id),at:r.at,shared:!!r.openArea}))));
 const correct=measured.filter(r=>Math.abs(r.area/truth.get(r.id)-1)<=.10);
 console.log(JSON.stringify({reference:truth.size,measured:measured.length,within10:correct.length,outside10:measured.length-correct.length}));
}
if (process.env.PLAN_TRUTH) {
 const ref=JSON.parse(fs.readFileSync(process.env.PLAN_TRUTH));
 if(denom!==ref.scaleDenom)throw Error('Reference scale mismatch');
 const rows=ref.rooms.map(x=>{
   const r=rooms.find(r=>r.id===x.id);
   if(!r||r.name!==x.name)throw Error('Reference label mismatch '+x.id);
   const expected=x.areaPt2*(0.0254*denom/72)**2;
   return {id:x.id,name:x.name,expected:+expected.toFixed(2),actual:r.area,error:r.area?Math.round(100*(r.area/expected-1)):null,within10:r.area>0&&Math.abs(r.area/expected-1)<=0.1};
 });
 console.log(JSON.stringify({reference:rows.length,measured:rows.filter(r=>r.actual>0).length,within10:rows.filter(r=>r.within10).length,rows}));
}
console.log(JSON.stringify({
 file:f.split(/[\\/]/).pop(), scale:denom, labels:rooms.length, parsedAreas:printed,
 traced:rooms.filter(r=>r.areaFromDrawing).length,
 estimates:rooms.filter(r=>r.dimensionHint&&!r.area).length,
 unresolved:rooms.filter(r=>!(r.area>0)).length,
 included:t.rooms, includedM2:+t.area.toFixed(2), diagnosticTR:+t.tr.toFixed(2),status
}));
}
