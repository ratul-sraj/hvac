import {pdfjs,parseUpload} from '../lib/parse.js';
import fs from 'node:fs';
import {createCanvas} from '@napi-rs/canvas';
import {imageWalls} from '../js/boundary-pick.js';
import * as trace from '../js/trace.js';
import {doorwayJoins} from '../js/doorways.js';
const read=file=>fs.readFileSync('tests/samples/'+file+'.pdf');
const source=read('headquarters'),{rooms}=await parseUpload({originalname:'a.pdf',buffer:source});
const get=buffer=>pdfjs.getDocument({data:new Uint8Array(buffer),verbosity:0}).promise;
const doc=await get(read('headquarters-scanned')),pg=await doc.getPage(1),ref=await get(source),vp=(await ref.getPage(1)).getViewport({scale:1});
const [x0,y0,x1,y1]=pg.view,box={x0,y0,x1,y1};
const lines=await imageWalls(pg,box,()=>createCanvas(1,1));
const seeds=rooms.filter(r=>r.page===1&&r.at).map(r=>{let [x,y]=vp.convertToViewportPoint(r.at.x,r.at.y);return {...r,at:{x:x*x1/vp.width,y:y1-y*y1/vp.height}}});
const denom=228*vp.width/x1;
const segments=lines.concat(doorwayJoins(lines,denom));
console.log('Assisted test with supplied vector anchors and previously calibrated scale',denom,seeds.length);
for(const closeGaps of [1,2,3,5,7,10,14]){
 const regions=trace.traceRegions({segments,box,rooms:seeds,denom,pxPerPt:3000/x1,thickness:2,closeGaps}).regions;
 const pairs=[];
 for(const r of regions){
   const areas=r.rings.map(trace.polygonAreaPt2),outer=Math.max(...areas);
   if(!r.closed||r.memberIds.length!==1||Math.abs(outer-r.areaPt2)>.05*outer||r.areaM2<.75||r.areaPt2>.85*x1*y1)continue;
   const t=seeds.find(s=>s.id===r.memberIds[0]);pairs.push(trace.pt2ToM2(outer,denom)/t.area);
 }
 console.log(closeGaps,pairs.length,pairs.filter(v=>Math.abs(1-v)<=.1).length,pairs.map(v=>v.toFixed(2)).join(','));
}
await doc.destroy();await ref.destroy();
