import {signedRingArea} from './trace.js';
import {polyAreaM2,polyAreaPt2,ringIsUsable,roundRing} from './polyshape.js';
import {ringsOverlap,pointInRegion} from './autotrace.js';

const cross=(a,b,p)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
const same=(a,b)=>a.x===b.x&&a.y===b.y;
const length=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

function clean(points){
  const ring=roundRing(points).filter((p,i,r)=>!same(p,r[(i+1)%r.length]));
  if(!ringIsUsable(ring)||ring.some((p,i)=>length(p,ring[(i+1)%ring.length])<.01))
    throw Error('This would create an invalid outline. Try another position.');
  return ring;
}

// Clip both sides of one straight divider. Reject disconnected pieces in concave rooms.
export function divideRoom(ring,a,b){
  if(length(a,b)<.1)throw Error('Choose two different points.');
  const halves=[[],[]];
  let crossings=0;
  for(let i=0;i<ring.length;i++){
    const p=ring[i],q=ring[(i+1)%ring.length],d=cross(a,b,p),e=cross(a,b,q);
    if(d>=0)halves[0].push(p);
    if(d<=0)halves[1].push(p);
    if(d===0&&e===0)throw Error('Move the divider off the existing wall.');
    if(d===0||d*e<0)crossings++;
    if(d*e<0){
      const t=d/(d-e),hit={x:p.x+t*(q.x-p.x),y:p.y+t*(q.y-p.y)};
      for(const half of halves)half.push(hit);
    }
  }
  if(crossings!==2)throw Error('Draw a line that crosses the outline exactly twice.');
  const parts=halves.map(clean);
  if(Math.abs(parts.reduce((n,r)=>n+polyAreaPt2(r),0)-polyAreaPt2(ring))>polyAreaPt2(ring)*.001)
    throw Error('The two areas do not add up. Try a different line.');
  return parts;
}

// Orient both outlines alike, subdivide at shared endpoints and cancel opposite
// edges. A valid union leaves exactly one exterior loop and no holes.
export function joinRooms(first,second){
  const fail=()=>{throw Error('Choose two non-overlapping rooms with a shared wall.')};
  if(ringsOverlap([first],[second]))fail();
  const rings=[first,second].map(r=>{
    return signedRingArea(r)<0?[...r].reverse():r;
  });
  const edges=new Map(),key=p=>p.x+','+p.y;
  let shared=false;
  for(const [j,r] of rings.entries())for(let i=0;i<r.length;i++){
    const a=r[i],b=r[(i+1)%r.length];
    const cuts=rings[1-j].filter(p=>Math.abs(cross(a,b,p))<1e-6&&
      (p.x-a.x)*(p.x-b.x)+(p.y-a.y)*(p.y-b.y)<0);
    const path=[a,...cuts.sort((p,q)=>length(a,p)-length(a,q)),b];
    for(let k=1;k<path.length;k++){
      const p=path[k-1],q=path[k];
      if(edges.delete(key(q)+'/'+key(p)))shared=true;
      else edges.set(key(p)+'/'+key(q),[p,q]);
    }
  }
  if(!shared||!edges.size)fail();
  const next=new Map([...edges.values()].map(([p,q])=>[key(p),q]));
  if(next.size!==edges.size)fail();
  const loop=[];
  let p=next.values().next().value;
  while(p&&next.has(key(p))){
    loop.push(p);
    const k=key(p);
    p=next.get(k);
    next.delete(k);
  }
  if(next.size||!p||!same(loop[0],p))fail();
  // Drop redundant collinear seam endpoints so a later wall drag moves the entire wall.
  const result=clean(loop.filter((p,i)=>Math.abs(cross(loop[(i+loop.length-1)%loop.length],p,loop[(i+1)%loop.length]))>1e-6));
  if(Math.abs(polyAreaPt2(result)-polyAreaPt2(first)-polyAreaPt2(second))>.01)fail();
  return result;
}

export function shiftWall(ring,index,delta){
  const end=(index+1)%ring.length,a=ring[index],b=ring[end];
  const nx=(a.y-b.y)/length(a,b),ny=(b.x-a.x)/length(a,b);
  const d=nx*delta.x+ny*delta.y;
  const moved=clean(ring.map((p,i)=>i===index||i===end?{x:p.x+d*nx,y:p.y+d*ny}:p));
  if(moved.length!==ring.length||signedRingArea(ring)*signedRingArea(moved)<=0)
    throw Error('Keep this wall inside the opposite edge.');
  return moved;
}

export function pageRing(room,plan){
  const belongs=tag=>tag==null||String(tag)===String(plan.drawingId);
  if(room.poly?.length>=3){
    if(!belongs(room.polyDrawing)||Number(room.polyPage||room.rect?.page||1)!==plan.page)return null;
    return room.poly.every(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y))?room.poly:null;
  }
  const r=room.rect;
  if(!r||r.placed||!belongs(room.rectDrawing)||Number(r.page||1)!==plan.page)return null;
  if(![r.x,r.y,r.w,r.h].every(Number.isFinite)||r.w<=0||r.h<=0)return null;
  return [{x:r.x,y:r.y},{x:r.x+r.w,y:r.y},{x:r.x+r.w,y:r.y+r.h},{x:r.x,y:r.y+r.h}];
}

export function measuredRoom(raw,ring,plan,denom){
  const poly=clean(ring);
  const area=Math.round(polyAreaM2(poly,denom)*100)/100;
  if(!Number.isFinite(area)||area<.1)throw Error('Check the scale and room size.');
  const room={...raw,poly,area,polyPage:plan.page,polyDrawing:plan.drawingId,
    source:'drawn',scaleDenom:denom,include:false,pendingMeasurement:true,areaSource:'picked'};
  for(const k of ['rect','rectDrawing','areaTyped','areaUnknown','areaFromDrawing','openArea',
    'verified','polyArea','polyRatio','length','width','dimensionHint'])delete room[k];
  if(room.at&&pointInRegion(room.at.x,room.at.y,[poly],0)==='out')delete room.at;
  return room;
}

// Review flags are advisory. Geometry alone never confirms a load or a scale.
export function inspectPage(rooms,plan,denom,calc){
  const entries=[];
  rooms.forEach((room,i)=>{
    const ring=pageRing(room,plan);
    if(!ring&&(Number(room.at?.page??room.page??room.rect?.page)!==plan.page||
      (room.polyDrawing!=null&&room.polyDrawing!==plan.drawingId)))return;
    const flags=[];
    const area=Number(room.area),measured=ring?polyAreaM2(ring,denom):0;
    const result=calc.results[i];
    if(!ring)flags.push('Missing boundary');
    else if(!ringIsUsable(ring))flags.push('Invalid outline');
    if(ring&&room.at&&pointInRegion(room.at.x,room.at.y,[ring])==='out')flags.push('Label outside outline');
    if(room.openArea||room.possibleMerge)flags.push('Check for combined rooms');
    if(room.scaleDenom&&Number(room.scaleDenom)!==denom)flags.push('Different drawing scale');
    if(ring&&area>0&&Math.abs(measured/area-1)>.1)flags.push('Area differs by over 10% at this scale');
    if(area>0&&(area<1||area>2000))flags.push('Area outside 1–2,000 m²');
    const density=result.totalW/area;
    if(area>0&&result.room.include&&(density<25||density>350))
      flags.push('Check load density ('+Math.round(density)+' W/m²)');
    const independent=ring&&area>0&&!room.areaFromDrawing&&!room.areaSource&&
      room.source!=='drawn'&&!room.pendingMeasurement&&!room.areaUnknown&&
      (room.areaTyped||['label','table','pdf'].includes(room.source))&&Math.abs(measured/area-1)<=.1;
    entries.push({i,room,ring,flags,independent,included:result.room.include});
  });
  const outlined=entries.filter(e=>e.ring);
  const labels=entries.filter(e=>e.room.at);
  for(const e of outlined){
    let inside=0;
    for(const l of labels){
      if(pointInRegion(l.room.at.x,l.room.at.y,[e.ring])==='in'&&++inside>1)break;
    }
    if(inside>1)
      e.flags.push('Multiple room labels inside');
  }
  for(let i=0;i<outlined.length;i++){
    const a=outlined[i];
    for(let j=i+1;j<outlined.length;j++){
      const b=outlined[j];
      if(ringsOverlap([a.ring],[b.ring])){
        a.flags.push('Overlaps '+b.room.name);
        b.flags.push('Overlaps '+a.room.name);
      }
    }
  }
  for(const e of entries){
    const excluded=!e.included&&!e.room.pendingMeasurement&&e.room.area>0;
    e.status=excluded?'Excluded':e.flags.length?'Check':e.independent?'Area agrees':'Review';
  }
  return entries;
}
