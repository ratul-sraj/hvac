// Run from a directory of case{row_idx}.jpg files. Pass the corresponding
// Hugging Face rows JSON file as the first argument. See the public dataset
// peaceAsh/floorplan-room-segmentation (Floorplans Diff). No network calls.
// Scores use one-to-one intersection over union >= 0.50. High overlap >=
// 0.80. Potential merges cover over half of at least two reference masks.
import fs from 'node:fs';
import {pixels,scoreRooms} from './room-score.mjs';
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
 const score=scoreRooms(refs,pred,w,h);
 sums=sums.map((x,i)=>x+score[i]);if(process.env.VERBOSE)console.log(k,score.join(','));
}
const [references,proposals,matched,highOverlap,closeArea,potentialMerges,allMatchedPages]=sums;
console.log({references,proposals,matched,highOverlap,closeArea,potentialMerges,allMatchedPages,
  missed:references-matched,unmatched:proposals-matched});
}
