import {pointInRegion,ringsOverlap,ringsIntersectionArea} from './autotrace.js';

// Two geometry passes must agree on footprint and area. Do not use
// printed sizes as an input. Only tentative assignments can be refined.
export function consensusBoundaries(rooms, passes, blocked, eligible, areaOf) {
  const occupied=blocked.filter(x=>x.rings?.length);
  const result=new Map();
  for(const room of rooms){
    if(!eligible.has(room.id)||!room.at)continue;
    const a=passes[0].get(room.id),b=passes[1].get(room.id);
    if(!a||!b||a.rings?.length!==1||b.rings?.length!==1)continue;
    if(!(a.areaM2>=2 && b.areaM2>=2 && Math.abs(a.areaM2/b.areaM2-1)<=.04))continue;
    const rings=a.rings;
    if(pointInRegion(room.at.x,room.at.y,rings)!=='in' ||
      rooms.some(r=>r.id!==room.id && r.at && pointInRegion(r.at.x,r.at.y,rings)!=='out'))continue;
    const larger=Math.max(areaOf(rings),areaOf(b.rings));
    if(!(larger>0 && ringsIntersectionArea(rings,b.rings,32)>=.92*larger))continue;
    // Furniture and hatch lines can cut a closed room into fragments.
    // Only expand a fragment when both wall passes agree, and the
    // candidate fully contains it without claiming a neighbour.
    const prior=occupied.find(o=>o.owner===room.id);
    if(prior){
      const old=areaOf(prior.rings);
      if(!(old>0 && larger>old*1.12 && larger<=old*5 &&
          ringsIntersectionArea(prior.rings,rings,40)>=old*.94))continue;
    }
    if(occupied.some(o=>o.owner!==room.id&&ringsOverlap(o.rings,rings)))continue;
    occupied.push({rings});
    result.set(room.id,a);
  }
  return result;
}

export async function recoverBlanks({segments,rooms,box,denom,trace,auto,eligible,blocked,tick,runTrace=trace.traceRegionsAsync}){
  if(Math.round(.48/trace.metresPerPt(denom))===Math.round(.59/trace.metresPerPt(denom)) ||
    Math.round(.48/trace.metresPerPt(denom))>=32)return new Map();
  const walls=trace.wallRuns(segments,denom);
  if(!eligible.size||walls.length<4)return new Map();
  const passes=[];
  for(const gap of [.48,.59]){
    const out=await runTrace({rooms,box,segments:walls,denom,pxPerPt:1,
      thickness:1,maxCells:Math.ceil(350/trace.metresPerPt(denom)**2),
      closeGaps:Math.max(1,Math.min(32,Math.round(gap/trace.metresPerPt(denom)))),
      rejectSheetFrame:true,splitShared:false},step=>tick?.(step,passes.length));
    const byId=new Map(out.regions.map(r=>[r.id,r]));
    const {assignments}=auto.matchRoomsToRegions({rooms,regions:out.regions});
    passes.push(new Map(assignments.map(a=>[a.roomId,{...a,rings:byId.get(a.regionId)?.rings}])));
  }
  return consensusBoundaries(rooms,passes,blocked,eligible,trace.outlineAreaPt2);
}
