import assert from 'node:assert/strict';
import {detectEnclosures,skewAngle} from '../js/enclosed-spaces.js';
import * as trace from '../js/trace.js';
import {consensusBoundaries} from '../js/boundary-consensus.js';
const w=500,h=500,box={x0:100,y0:200,x1:600,y1:700};
const image={width:w,height:h,data:new Uint8ClampedArray(w*h*4).fill(255)};
assert.equal(detectEnclosures(image,box,trace).length,0);
function draw(angle){
  image.data.fill(255);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const a=(x-250)*Math.cos(angle)+(y-250)*Math.sin(angle);
    const b=(y-250)*Math.cos(angle)-(x-250)*Math.sin(angle);
    if(Math.abs(a)>183||Math.abs(b)>183)continue;
    if(Math.abs(a)>177||Math.abs(b)>177||Math.abs(a)<3||(Math.abs(b)<3&&Math.abs(a-60)>18)){
      const j=(y*w+x)*4;
      image.data.fill(0,j,j+3);
    }
  }
}
for(const angle of [0,.19,-.12]){
  draw(angle);
  assert.ok(Math.abs(skewAngle(image.data,w,h)-angle)<.02);
  const rooms=detectEnclosures(image,box,trace);
  assert.equal(rooms.length,4);
  for(const r of rooms)assert.ok(Math.abs(r.areaPt2/(174*174)-1)<.05);
}
// A small, faded plan has too few rooms for the dense-grid fallback.
// Check each quadrant independently so duplicate outlines cannot pass.
for(const angle of [0,.12,-.19]){
  image.data.fill(255);
  const c=Math.cos(angle),s=Math.sin(angle);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const a=Math.abs((x-250)*c+(y-250)*s);
    const b=Math.abs((y-250)*c-(x-250)*s);
    if(Math.max(a,b)<=180.6 && (Math.min(a,b)<=.6 || Math.max(a,b)>=179.4))
      image.data.fill(210,4*(y*w+x),4*(y*w+x)+3);
  }
  assert.ok(Math.abs(skewAngle(image.data,w,h)-angle)<.02);
  const rooms=detectEnclosures(image,box,trace);
  assert.equal(rooms.length,4);
  const quadrants=new Set();
  for(const {rings:[ring],areaPt2} of rooms){
    assert.ok(Math.abs(areaPt2/180**2-1)<.1);
    const xs=ring.map(p=>p.x-350),ys=ring.map(p=>p.y-450);
    const dx=(Math.min(...xs)+Math.max(...xs))/2;
    const dy=(Math.min(...ys)+Math.max(...ys))/2;
    assert.ok(Math.abs(Math.abs(dx*c-dy*s)-90)<5);
    assert.ok(Math.abs(Math.abs(dx*s+dy*c)-90)<5);
    quadrants.add(Math.sign(dx)+','+Math.sign(dy));
  }
  assert.equal(quadrants.size,4);
}
// A pale annotation grid occupying just a corner is insufficient.
image.data.fill(255);
for(let y=50;y<=210;y++)for(let x=50;x<=210;x++){
  if((x-50)%80 && (y-50)%80)continue;
  image.data.fill(210,4*(y*w+x),4*(y*w+x)+3);
}
assert.equal(detectEnclosures(image,box,trace).length,0);
const rect=x=>[[{x,y:0},{x:x+5,y:0},{x:x+5,y:5},{x,y:5}]];
const candidates=new Map([[1,{rings:rect(0),areaM2:25}]]);
const run=blocks=>consensusBoundaries([{id:1,at:{x:1,y:1}}],[candidates,candidates],blocks,new Set([1]),trace.outlineAreaPt2).size;
const fragment={owner:1,rings:[rect(0)[0].map(p=>({...p,x:p.x*.5}))]};
assert.equal(run([fragment]),1);
assert.equal(run([fragment,{owner:2,rings:rect(4)}]),0);
assert.equal(run([{rings:fragment.rings}]),0);
assert.equal(run([{owner:1,rings:rect(4)}]),0);
// Thin walls on a low-contrast scan. The pale grid is invisible at the
// absolute ink cutoffs. Its 12 rooms must remain distinct.
image.data.fill(255);
for(let y=70;y<=430;y++)for(let x=50;x<=450;x++){
  if((x-50)%100 && (y-70)%120)continue;
  const i=4*(y*w+x);
  image.data.fill(210,i,i+3);
}
const pale=detectEnclosures(image,box,trace);
assert.equal(pale.length,12);
assert.ok(pale.every(r=>Math.abs(r.areaPt2/12000-1)<.1));
for(let i=3;i<image.data.length;i+=4)image.data[i]=0;
assert.equal(detectEnclosures(image,box,trace).length,0);
// Four closed rooms and one room with a thin exterior wall. Disconnected
// marks on the same path are insufficient to enclose the fifth room.
for(const continuous of [false,true]){
  image.data.fill(255);
  for(let y=50;y<=205;y++)for(let x=40;x<=445;x++){
    const wall=y<=55||y>=200||(x-40)%80<=5 && x<440;
    const line=x===442 && (continuous||y%10===0);
    if(wall||line)image.data.fill(0,4*(y*w+x),4*(y*w+x)+3);
  }
  assert.equal(detectEnclosures(image,box,trace).length,continuous?5:4);
}
// Aligned text-sized marks should not form partitions inside the rooms.
image.data.fill(255);
for(let y=65;y<=435;y++)for(let x=65;x<=435;x++){
  if([x,y].some(v=>Math.abs(v-250)<=5||Math.abs(v-250)>=175)){
    const offset=4*(y*w+x);
    image.data.fill(0,offset,offset+3);
  }
}
for(let y of [142,330])for(let x of [113,143,173,203,295,325,355,385]){
  for(let j=y;j<y+11;j++)for(let i=x;i<x+9;i++){
    const offset=4*(j*w+i);
    image.data.fill(0,offset,offset+3);
  }
}
assert.equal(detectEnclosures(image,box,trace).length,4);

console.log('PASS blank, tilted, upright, faint and transparent pages, labels, thin walls, doors, fragments and protected boundaries');

// Hairline glass partitions disappear during erosion. A disconnected
// furniture outline should stay out of the set of room proposals.
image.data.fill(255);
for(let y=50;y<450;y++)for(let x=50;x<450;x++){
  if(x<57||x>=443||y<57||y>=443||x===250||y===250||
    (x>=100&&x<=185&&y>=100&&y<=185&&(x===100||x===185||y===100||y===185))){
    image.data.fill(0,4*(y*w+x),4*(y*w+x)+3);
  }
}
const restored=detectEnclosures(image,box,trace);
assert.equal(restored.length,4);
assert.ok(restored.every(r=>Math.abs(r.areaPt2/193**2-1)<.03));
assert.ok(detectEnclosures(image,box,trace,{restoreStrokes:false}).length<4);
console.log('PASS mixed wall weights and disconnected furniture');

// Aligned wall tips framing a double door. The classic mode leaves the
// opening intact, and even doorway mode must leave a broad open span alone.
for(const gap of [95,135,195]){
  image.data.fill(255);
  for(let y=55;y<445;y++)for(let x=55;x<445;x++){
    if(x<62||x>=438||y<62||y>=438||(Math.abs(x-250)<=3&&Math.abs(y-250)>=gap/2)){
      image.data.fill(0,4*(y*w+x),4*(y*w+x)+3);
    }
  }
  assert.equal(detectEnclosures(image,box,trace).length,1);
  const rooms=detectEnclosures(image,box,trace,{bridgeDoors:true});
  assert.equal(rooms.length,gap===195?1:2);
  if(gap!==195)assert.ok(rooms.every(r=>Math.abs(r.areaPt2/69560-1)<.01));
}
console.log('PASS optional double-door closure and open spans');

// Automatic review must not assign a merged outline, reuse an occupied
// area or select two proposals for the same label.
const {combineScans,reviewScans}=await import('../js/page-detection.js');
function rectangle(x,width){
  return {areaPt2:width*100,rings:[[{x,y:0},{x:x+width,y:0},{x:x+width,y:100},{x,y:100}]]};
}
const west=rectangle(0,95),east=rectangle(105,95),both=rectangle(0,200);
const labels=[{at:{x:50,y:50}},{at:{x:150,y:50}}];
assert.equal(combineScans([[both],[both]],labels).length,0);
const split=combineScans([[west,east],[both]],labels);
assert.deepEqual(split.map(r=>r.label),labels);
assert.equal(combineScans([[both],[west,east]]).length,2);
assert.equal(combineScans([[west],[west]],labels)[0].agreement,true);
assert.equal(combineScans([[west],[east]],labels,[{poly:west.rings[0]}]).length,1);
assert.equal(combineScans([[west],[rectangle(20,95)]],labels).length,1);
console.log('PASS automatic boundary review, label conflicts and protected areas');

// A credible area can break ties between two outlines. Pending suggestions
// cannot supply their own corroboration, and no measurement is overwritten.
const measured=Object.freeze({at:{x:50,y:50},area:95});
const toM2=points=>points/100;
const preferred=combineScans([[west],[both]],[measured],[],toM2);
assert.equal(preferred.length,1);
assert.equal(preferred[0].areaPt2,west.areaPt2);
assert.equal(preferred[0].areaConflict,false);
assert.equal(combineScans([[],[both]],[measured],[],toM2)[0].areaConflict,true);
assert.equal(combineScans([[],[both]],[{...measured,pendingMeasurement:true}],[],toM2)[0].areaConflict,false);

// A fine rectangle within a thick shell is furniture, not a fifth room.
image.data.fill(255);
for(let y=55;y<445;y++)for(let x=55;x<445;x++){
  if(x<62||x>=438||y<62||y>=438||Math.abs(x-250)<=3||Math.abs(y-250)<=3||
    (x>=105&&x<=185&&y>=105&&y<=180&&(x===105||x===185||y===105||y===180))){
    image.data.fill(0,4*(y*w+x),4*(y*w+x)+3);
  }
}
assert.equal(detectEnclosures(image,box,trace,{bridgeDoors:true}).length,4);
console.log('PASS area corroboration, conflict warnings and furniture rejection');

// Short perpendicular posts must not split a room across a wide opening.
image.data.fill(255);
for(let y=55;y<445;y++)for(let x=55;x<445;x++){
  if(x<62||x>=438||y<62||y>=438||Math.abs(x-250)<=3||Math.abs(y-250)<=3||
    (y>=145&&y<165&&(Math.abs(x-70)<=3||Math.abs(x-237)<=3))){
    image.data.fill(0,4*(y*w+x),4*(y*w+x)+3);
  }
}
assert.equal(detectEnclosures(image,box,trace,{bridgeDoors:true,angle:0}).length,4);

// A cabinet touching the west wall should neither split the room nor
// turn its horizontal edges into thick walls that shrink the measured area.
image.data.fill(255);
for(let y=55;y<445;y++)for(let x=55;x<445;x++){
  if(x<62||x>=438||y<62||y>=438||Math.abs(x-250)<=3||Math.abs(y-250)<=3||
    (x>=60&&x<=180&&y>=110&&y<=185&&(x<=61||x>=179||y<=111||y>=184))){
    image.data.fill(0,4*(y*w+x),4*(y*w+x)+3);
  }
}
const furnished=detectEnclosures(image,box,trace,{bridgeDoors:true,angle:0});
assert.equal(furnished.length,4);
assert.ok(furnished.every(room=>Math.abs(room.areaPt2/185**2-1)<.03));
console.log('PASS wide openings and furniture against a wall');

// Two recesses facing across a doorway can leave one continuous contour.
// Prefer the two enclosed spaces and never treat two labels as one room.
function recessed(count,depth=35){
  const points=[[0,0]];
  for(let i=0;i<count;i++){
    const x=30+i*40;
    points.push([x,0],[x,depth],[x+8,depth],[x+8,0]);
  }
  points.push([200,0],[200,100],[0,100]);
  const ring=points.map(([x,y])=>({x,y}));
  return {rings:[ring],areaPt2:trace.polygonAreaPt2(ring)};
}
const joined=recessed(2),complex=recessed(4);
const separated=reviewScans([[west,east],[joined]]);
assert.equal(separated.withheld,true);
assert.deepEqual(separated.choices.map(c=>c.areaPt2),[9500,9500]);
assert.equal(reviewScans([[both],[both]],labels).withheld,true);
assert.equal(combineScans([[],[complex]]).length,0);
assert.equal(combineScans([[complex],[complex]])[0].possibleMerge,false);
assert.equal(combineScans([[],[complex]],[labels[0]])[0].possibleMerge,true);
assert.equal(combineScans([[west,east],[joined]],[labels[0]])[0].label,labels[0]);
assert.equal(combineScans([[west,east],[joined]],[labels[0]])[0].possibleMerge,false);
console.log('PASS conflicting enclosure scans and possible merged-room warnings');
assert.equal(combineScans([[],[recessed(4,12)]]).length,1);
const isolated=rectangle(500,80);
const group=[west,east,rectangle(210,95),rectangle(315,95)];
assert.equal(combineScans([[isolated],group]).length,4);
assert.equal(combineScans([[isolated],group],[{at:{x:550,y:50}}]).length,5);
assert.equal(combineScans([[isolated],[]]).length,1);

// A perpendicular partition projects past the jamb. The short opening
// should enclose the corner room, but a long open connection must remain.
for(const transpose of [false,true])for(const tip of [185,135]){
  image.data.fill(255);
  for(let y=55;y<445;y++)for(let x=55;x<445;x++){
    if(x<62||x>=438||y<62||y>=438||
       (Math.abs(x-250)<=3&&y<=tip)||(Math.abs(y-250)<=3&&x>=239)){
      const offset=4*(transpose?x*w+y:y*w+x);
      image.data.fill(0,offset,offset+3);
    }
  }
  const spaces=detectEnclosures(image,box,trace,{bridgeDoors:true,angle:0});
  assert.equal(spaces.length,tip===185?2:1);
  if(tip===185)assert.ok(spaces.some(r=>Math.abs(r.areaPt2/185**2-1)<.03));
}
console.log('PASS offset door jambs and open connections in both orientations');

// A corner of the smaller chamber is interrupted at a perpendicular jamb.
// A wider passage must stay connected even when the two spaces are compact.
for(const transpose of [false,true])for(const gap of [3,6,12,40]){
  image.data.fill(255);
  function wall(x0,y0,x1,y1){
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
      const i=4*(transpose?x*w+y:y*w+x);
      image.data.fill(0,i,i+3);
    }
  }
  wall(100,60,340,67);
  wall(333,60,340,240);
  wall(100,60,107,240-gap);
  wall(100,240+gap,107,320);
  wall(100,313,215,320);
  wall(208,240,215,320);
  wall(107+gap,233,340,240);
  const rooms=detectEnclosures(image,box,trace,{bridgeDoors:true,angle:0});
  assert.equal(rooms.length,gap<=6?2:1);
  if(gap<=6){
    const [small,large]=rooms.map(r=>r.areaPt2).sort((a,b)=>a-b);
    assert.ok(Math.abs(small/(101*73)-1)<.01);
    assert.ok(Math.abs(large/(226*166)-1)<.01);
  }
}
console.log('PASS broken jamb corners and wider passages in both orientations');
