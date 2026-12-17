import { scanWalls } from '../js/scan-walls.js';
import assert from 'node:assert/strict';

const w=160,h=120,data=new Uint8ClampedArray(w*h*4);
for(let i=0;i<w*h;i++) data.set([255,255,255,255],i*4);
const ink=(x,y)=>data.set([20,20,20,255],(y*w+x)*4);
// A rectangular plan outline plus short text-like strokes.
for(let x=20;x<=140;x++) { for(let d=0;d<3;d++){ink(x,20+d);ink(x,100+d);} }
for(let y=20;y<=102;y++) { for(let d=0;d<3;d++){ink(20+d,y);ink(140+d,y);} }
for(let x=50;x<59;x++) ink(x,60);
const box={x0:10,y0:30,x1:170,y1:150};
const segs=scanWalls({width:w,height:h,data},box);
assert(segs.length>=4,`expected perimeter lines, got ${segs.length}`);
assert(segs.every(s=>[s.x1,s.y1,s.x2,s.y2].every(Number.isFinite)));
assert(segs.some(s=>Math.abs(s.y1-s.y2)<1e-8 && Math.abs(s.y1-130)<5));
assert(segs.some(s=>Math.abs(s.x1-s.x2)<1e-8 && Math.abs(s.x1-30)<5));
assert.deepEqual(scanWalls(null,box),[]);
console.log('scan-walls checks passed');
