import {detectEnclosures,skewAngle} from './enclosed-spaces.js';
import {pointInRegion,ringsBBox,ringsOverlap} from './autotrace.js';
import {ringIsUsable} from './polyshape.js';

// Same raster, registration and scale for both interpretations.
export function scanBoth(image,box,trace){
  const angle=skewAngle(image.data,image.width,image.height);
  return [false,true].map(bridgeDoors=>detectEnclosures(image,box,trace,{bridgeDoors,angle}));
}

// Agreement requires similar area, location and interior, not just a
// shared centre. Sample only for ranking, never for measured area.
function agrees(a,b){
  if(Math.min(a.areaPt2,b.areaPt2)<.92*Math.max(a.areaPt2,b.areaPt2))return false;
  const l=Math.min(a.bounds.x0,b.bounds.x0),r=Math.max(a.bounds.x1,b.bounds.x1);
  const d=Math.min(a.bounds.y0,b.bounds.y0),u=Math.max(a.bounds.y1,b.bounds.y1);
  if(a.bounds.x1<=b.bounds.x0||a.bounds.x0>=b.bounds.x1||
     a.bounds.y1<=b.bounds.y0||a.bounds.y0>=b.bounds.y1)return false;
  let union=0,both=0;
  for(let i=0;i<12;i++)for(let j=0;j<12;j++){
    const x=l+(i+.5)*(r-l)/12,y=d+(j+.5)*(u-d)/12;
    const p=pointInRegion(x,y,a.rings,0)==='in',q=pointInRegion(x,y,b.rings,0)==='in';
    if(p||q)union++;
    if(p&&q)both++;
  }
  return union>0&&both>=.9*union;
}

// A deeply indented outline may run through a doorway. Require the other
// scan to support it, or use smaller enclosures inside it for review.
function splitEvidence(parent,others){
  const box=parent.bounds;
  let count=0,area=0;
  for(const part of others){
    if(part.areaPt2>=parent.areaPt2*.9)continue;
    const b=part.bounds,pad=Math.sqrt(part.areaPt2)*.06;
    if(b.x0<box.x0-pad||b.x1>box.x1+pad||b.y0<box.y0-pad||b.y1>box.y1+pad)continue;
    if(!ringsOverlap(parent.rings,part.rings))continue;
    count++;
    area+=part.areaPt2;
  }
  return count>=2&&area>=.82*parent.areaPt2;
}

export function combineScans(scans,labels=[],existing=[],areaToM2=null){
  return reviewScans(scans,labels,existing,areaToM2).choices;
}

export function reviewScans(scans,labels=[],existing=[],areaToM2=null){
  let withheld=false;
  const usable=scans.map(group=>group.flatMap(region=>{
    if(!ringIsUsable(region.rings[0])||existing.some(r=>ringsOverlap([r.poly],region.rings)))return [];
    const hits=labels.filter(r=>pointInRegion(r.at.x,r.at.y,region.rings)==='in');
    if(hits.length>1){withheld=true;return []}
    return [{...region,bounds:ringsBBox(region.rings),label:hits[0]||null}];
  }));
  const candidates=[];
  for(const mode of [1,0])for(const region of usable[mode]){
    const agreement=usable[1-mode].some(b=>b.label===region.label&&agrees(region,b));
    // On simplified outlines, 12 vertices allow two opposing recesses.
    // Small tracing irregularities can add many corners to a rectangle.
    // Only use complexity alone when substantial floor space is missing
    // from the bounding box.
    const corners=region.rings[0].length;
    const split=!agreement&&corners>=12&&splitEvidence(region,usable[1-mode]);
    const {x0,x1,y0,y1}=region.bounds;
    const indented=corners>=20&&region.areaPt2<.96*(x1-x0)*(y1-y0);
    const possibleMerge=!agreement&&(split||indented);
    if(possibleMerge&&!region.label){withheld=true;continue}
    // Compare in metres at the selected scale. An existing measurement is
    // evidence for ranking only. Never replace it or invent a scale here.
    const label=region.label;
    const compare=areaToM2&&Number(label?.area)>0&&!label.pendingMeasurement&&!label.areaUnknown;
    const error=compare?Math.abs(areaToM2(region.areaPt2)/label.area-1):null;
    const corroborated=error!==null&&error<=.10;
    // Prefer a uniquely located label, then area and scan agreement.
    // Doorway recovery wins ties on unlabelled plans.
    candidates.push({...region,agreement,possibleMerge,areaConflict:error!==null&&error>.10,
      priority:8*Number(!!label)+4*Number(corroborated)+2*Number(agreement)+mode-2*Number(possibleMerge)});
  }
  const accepted=[];
  for(const r of candidates.sort((a,b)=>b.priority-a.priority)){
    // On a populated page the simpler gap scan can create isolated
    // pockets. Keep it for labelled rooms, split alternatives and pages
    // where the doorway scan found too few enclosures to compare.
    if(!r.priority&&!r.label&&usable[1].length>=4&&
       !usable[1].some(b=>ringsOverlap(b.rings,r.rings)))continue;
    if(!accepted.some(o=>(r.label&&o.label===r.label)||ringsOverlap(o.rings,r.rings)))accepted.push(r);
  }
  return {choices:accepted,withheld};
}
