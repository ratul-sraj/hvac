import assert from 'node:assert/strict';
import {parseText} from '../js/pdfparse.js';
import {traceRooms,visibleStrokes,pickWallLines,pickWallLinesAsync,outlineAreaPt2} from '../js/trace.js';
import {consensusBoundaries} from '../js/boundary-consensus.js';

function label(str,x,y,w=20,h=8){
  return {page:1,str,x,y,w,h,atPdf:{x,y:500-y}};
}
const tag=x=>[label('Office',x,10),label('12.5 m',x,20),label('2',x+20,17,3,5)];
const tagged=parseText([...tag(40),...tag(140),...tag(240),...tag(340),...tag(340)]);
assert.deepEqual(tagged.rooms.map(r=>r.area),[12.5,12.5,12.5,12.5]);
assert.ok(!parseText([label('Office',40,10),label('12.5 m',40,20),label('2',60,20)]).rooms.some(r=>r.area));
const room=(id,x)=>({id,name:'Office',at:{x,y:40},area:7.96});
const square=x=>[[{x,y:10},{x:x+80,y:10},{x:x+80,y:90},{x,y:90}]];
const sides=(x,width)=>square(x)[0].map(({x:x1,y:y1},i,r)=>({x1,y1,x2:r[(i+1)%4].x,y2:r[(i+1)%4].y,width,color:[0,0,0]}));
const box={x0:0,y0:0,x1:300,y1:100};
const segs=[...sides(10,1),...sides(110,2),...sides(210,3)];
assert.equal(visibleStrokes([...segs,...sides(-100,1)],box).length,12);
const opts={rooms:[room(1,40),room(2,150),room(3,250)],box,denom:100,recoverPrinted:true};
// A capped flood on a blank page cannot create walls for later labels.
const open=traceRooms({box:{x0:0,y0:0,x1:20,y1:20},segments:[],
  rooms:Array.from({length:19},(_,i)=>({id:i,at:{x:i+1,y:1},area:1})),
  denom:100,pxPerPt:1,maxCells:250});
assert.ok(open.results.every(r=>r.code==='too-big' && !r.rings.length));
const uniform=segs.map(s=>({...s,width:1}));
const single=pickWallLines(uniform,{...opts,recoverPrinted:false});
assert.equal(single.tried.length,1);
assert.equal(single.stats.accepted,3);
assert.deepEqual(await pickWallLinesAsync(uniform,{...opts,recoverPrinted:false}),single);
const sync=pickWallLines(segs,opts);
assert.equal(sync.stats.accepted,3);
assert.deepEqual((await pickWallLinesAsync(segs,opts,async()=>{})).results,sync.results);
const candidate=(x,a=8)=>new Map([[1,{areaM2:a,rings:square(x)}]]);
const find=(other,blocked=[],rooms=[room(1,40)])=>consensusBoundaries(rooms,[candidate(10),other],blocked,new Set([1]),outlineAreaPt2).size;
assert.equal(find(candidate(10)),1);
assert.equal(find(candidate(10,10)),0);
assert.equal(find(candidate(30)),0);
assert.equal(find(candidate(10),[{rings:square(20)}]),0);
assert.equal(find(candidate(10),[],[room(1,40),room(2,60)]),0);
console.log('PASS repeated rooms, raised units, crop, mixed styles, consensus, merges and overlaps');
