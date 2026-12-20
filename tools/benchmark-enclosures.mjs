// Run from a directory of case{row_idx}.jpg files. Pass the corresponding
// Hugging Face rows JSON file as the first argument. See the public dataset
// peaceAsh/floorplan-room-segmentation (Floorplans Diff). No network calls.
// Scores use one-to-one intersection over union >= 0.50. High overlap >=
// 0.80. Potential merges cover over half of at least two reference masks.
import fs from 'node:fs';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import * as trace from '../js/trace.js';
import {detectEnclosures as enclosedSpaces} from '../js/enclosed-spaces.js';
// For CubiCasa5K skv4, run from the extracted images.tar root with the
// split JSONL. Its room polygons measure to the wall centerline.
const input=fs.readFileSync(process.argv[2],'utf8');
const cube=process.argv[2].endsWith('.jsonl');
const rows=cube ? input.trim().split(/\r?\n/).map(line=>{
 const r=JSON.parse(line);
 return {row_idx:r.id,row:{imagePath:r.image,frame:r.frame,
   annotations:r.gt.rooms.map(room=>({segmentation:[room.polygon.flat()]}))}};
}) : JSON.parse(input).rows;
function pixels(rings,w,h){
 const c=createCanvas(w,h),ctx=c.getContext('2d');ctx.beginPath();
 for(let ring of rings){ring.forEach(({x,y},i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath()}
 ctx.fill('evenodd');let a=ctx.getImageData(0,0,w,h).data,b=[];
 for(let i=3;i<a.length;i+=4)if(a[i]>127)b.push(i>>2);
 return b;
}
{
let sums=[0,0,0,0,0,0,0];
for(const {row:r,row_idx:k} of rows.slice(+process.env.START||0,+process.env.END||rows.length)){
 const image=await loadImage(r.imagePath||'case'+k+'.jpg');
 const longest=Math.max(image.width,image.height);
 const factor=cube ? (Number(process.env.EDGE)||longest)/longest : 1;
 const w=r.width||Math.round(image.width*factor),h=r.height||Math.round(image.height*factor);
 const scale=cube ? Math.max(w,h)/r.frame : 1;
 const c=createCanvas(w,h),ctx=c.getContext('2d');
 ctx.drawImage(image,0,0,w,h);
 const pred=enclosedSpaces(ctx.getImageData(0,0,w,h),{x0:0,y0:0,x1:w,y1:h},trace);
 let refs=r.annotations.map(a=>pixels(a.segmentation.map(ring=>Array.from({length:ring.length/2},(_,i)=>({x:ring[2*i]*scale,y:ring[2*i+1]*scale}))),w,h));
 let mask=new Int16Array(w*h);refs.forEach((p,i)=>p.forEach(j=>mask[j]=i+1));
 let matches=[],merges=0;
 for(let [j,o] of pred.entries()){
  let pp=pixels(o.rings.map(r=>r.map(({x,y})=>({x,y:h-y}))),w,h),hits=Array(refs.length).fill(0);
  pp.forEach(n=>{if(mask[n])hits[mask[n]-1]++});
  if(hits.filter((v,i)=>v>refs[i].length*.5).length>1)merges++;
  hits.forEach((v,i)=>{let iou=v/(pp.length+refs[i].length-v);if(iou>=.5)matches.push({i,j,iou,close:Math.abs(pp.length/refs[i].length-1)<=.1})});
 }
 let a=new Set(),b=new Set(),ok=matches.sort((u,v)=>v.iou-u.iou).filter(m=>{if(a.has(m.i)||b.has(m.j))return false;a.add(m.i);b.add(m.j);return true});
 let score=[refs.length,pred.length,ok.length,ok.filter(m=>m.iou>=.8).length,ok.filter(m=>m.close).length,merges,ok.length===refs.length&&pred.length===refs.length?1:0];
 sums=sums.map((x,i)=>x+score[i]);if(process.env.VERBOSE)console.log(k,score.join(','));
}
const [references,proposals,matched,highOverlap,closeArea,potentialMerges,allMatchedPages]=sums;
console.log({references,proposals,matched,highOverlap,closeArea,potentialMerges,allMatchedPages,
  missed:references-matched,unmatched:proposals-matched});
}
