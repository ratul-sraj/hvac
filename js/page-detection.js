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

export function combineScans(scans,labels=[],existing=[],areaToM2=null){
  const usable=scans.map(group=>group.flatMap(region=>{
    if(!ringIsUsable(region.rings[0])||existing.some(r=>ringsOverlap([r.poly],region.rings)))return [];
    const hits=labels.filter(r=>pointInRegion(r.at.x,r.at.y,region.rings)==='in');
    if(hits.length>1)return [];
    return [{...region,bounds:ringsBBox(region.rings),label:hits[0]||null}];
  }));
  const candidates=[];
  for(const mode of [1,0])for(const region of usable[mode]){
    const agreement=usable[1-mode].some(b=>b.label===region.label&&agrees(region,b));
    // Compare in metres at the selected scale. An existing measurement is
    // evidence for ranking only. Never replace it or invent a scale here.
    const label=region.label;
    const compare=areaToM2&&Number(label?.area)>0&&!label.pendingMeasurement&&!label.areaUnknown;
    const error=compare?Math.abs(areaToM2(region.areaPt2)/label.area-1):null;
    const corroborated=error!==null&&error<=.10;
    // Prefer a uniquely located label, then area and scan agreement.
    // Doorway recovery wins ties on unlabelled plans.
    candidates.push({...region,agreement,areaConflict:error!==null&&error>.10,
      priority:8*Number(!!label)+4*Number(corroborated)+2*Number(agreement)+mode});
  }
  const accepted=[];
  for(const r of candidates.sort((a,b)=>b.priority-a.priority)){
    if(!accepted.some(o=>(r.label&&o.label===r.label)||ringsOverlap(o.rings,r.rings)))accepted.push(r);
  }
  return accepted;
}
