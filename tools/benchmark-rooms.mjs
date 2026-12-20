import {imageWalls,rasterPlan} from '../js/boundary-pick.js';
import fs from 'node:fs';
import {pdfjs} from '../lib/parse.js';
import {parsePdf} from '../js/pdfparse.js';
import {NON_AC_WORDS} from '../js/calc.js';
import {createPlanFillTools} from '../js/plan-fill.js';
import {classifyLabels} from '../js/labelclass.js';
import * as trace from '../js/trace.js';
import * as auto from '../js/autotrace.js';

// node tools/benchmark-rooms.mjs drawing.pdf@page@scale [...]
// Diagnostic conditional on parsed, positioned area tags. These are NOT
// independently annotated room counts or boundary ground truth.
for(const spec of process.argv.slice(2)){
const [f,page='1',scale='100']=spec.split('@'),denom=Number(scale);
const bytes=new Uint8Array(fs.readFileSync(f)).buffer;
const parsed=await parsePdf(bytes.slice(0),{pdfjs});
const refs=parsed.rooms.filter(r=>r.page===+page && r.at && r.source==='label' && r.area>0);
if(!refs.length){ console.log(spec,'No positioned area tags');continue; }
if(process.env.PRINTED){
 const doc=await pdfjs.getDocument({data:bytes.slice(0),verbosity:0}).promise;
 const pg=await doc.getPage(+page);
 const [x0,y0,x1,y1]=pg.view,box={x0,y0,x1,y1};
 const op=await pg.getOperatorList();
 const segs=trace.segmentsFromOperatorList(op.fnArray,op.argsArray,pdfjs.OPS,[1,0,0,1,0,0]).segments;
 const cropped=segs.some(s=>[s.x1,s.x2].some(x=>x<x0-2||x>x1+2)||[s.y1,s.y2].some(y=>y<y0-2||y>y1+2));
 const visible=cropped?trace.visibleStrokes(segs,box):segs;
 const canvas=rasterPlan(op,pdfjs.OPS,segs.length)?await import('@napi-rs/canvas'):null;
 const imageLines=rasterPlan(op,pdfjs.OPS,segs.length)?
   await imageWalls(pg,box,()=>canvas.createCanvas(1,1)):[];
 const options={rooms:refs,box,denom,pxPerPt:2,thickness:2};
 function grade(res){
  const good=res.filter(r=>r.ok&&Math.abs(r.ratio-1)<=.1);
  return [good.length,res.filter(r=>r.ok).length-good.length,
    Math.round(100*good.reduce((s,r)=>s+r.statedM2,0)/refs.reduce((s,r)=>s+r.area,0))];
 }
 const before=cropped?[]:trace.pickWallLines(segs,options).results;
 const traced=visible.length<.75*segs.length?{results:[]}:trace.pickWallLines(visible,{...options,imageLines,recoverPrinted:true});
 const after=traced.results;
 const ok=after.filter(r=>r.ok);
 const overlaps=ok.filter((r,i)=>ok.slice(0,i).some(t=>auto.ringsOverlap(t.rings,r.rings))).length;
 console.log(spec,refs.length,grade(before),grade(after),'overlaps',overlaps,'hint',traced.scaleHint?.denom||'-');
 await doc.destroy();
 continue;
}
const rooms=refs.map(r=>({...r,area:null,areaUnknown:true,include:false}));
const noop=()=>{};let status='';
const ctx=new Proxy({state:{rooms,ui:{}},el:{},plan:{drawingId:'a',viewer:true,page:+page},NON_AC_WORDS,pdfjs,TRACE_PX_PER_PT:2,TRACE_THICKNESS:2,
roomById:id=>rooms.find(r=>r.id===id),setStatus:(type,msg)=>{status=msg;if(type==='err')throw Error(msg)},planButtonWorking:()=>noop,planScaleDenom:()=>denom,loadTraceModule:()=>trace,loadAutotraceModule:()=>auto,
planMarkFittings:(regions,rs)=>classifyLabels(rs.filter(r=>r.at),regions).subZoneIds,
drawingBytesForTrace:()=>({bytes}),lineSegmentsForPage:(f,a,o)=>trace.segmentsFromOperatorList(f,a,o,[1,0,0,1,0,0]).segments,
segmentsInBox:(ss,b,t)=>ss.every(s=>[s.x1,s.x2].every(x=>x>=b.x0-t&&x<=b.x1+t)&&[s.y1,s.y2].every(y=>y>=b.y0-t&&y<=b.y1+t))},{get:(o,k)=>o[k]??noop});

await createPlanFillTools(ctx).planFillAreas();
const good=rooms.filter((r,i)=>r.area && Math.abs(r.area/refs[i].area-1)<=.1);
const extra=rooms.filter(r=>r.pendingMeasurement);
const correctExtra=extra.filter(r=>good.includes(r));
const coverage=refs.reduce((s,r,i)=>s+(good.includes(rooms[i])?r.area:0),0)/refs.reduce((s,r)=>s+r.area,0);
console.log(spec,JSON.stringify({tags:refs.length,blank:rooms.filter(r=>!r.area).length,within10:good.length,
  outside10:rooms.filter(r=>r.area).length-good.length,additional:extra.length,additionalWithin10:correctExtra.length,
  areaCoveragePct:+(100*coverage).toFixed(1)}));
if(extra.some(r=>r.include))throw Error('Unverified room in load');
}