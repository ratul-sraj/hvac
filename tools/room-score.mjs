import {createCanvas} from '@napi-rs/canvas';

export function pixels(rings,w,h){
  const ctx=createCanvas(w,h).getContext('2d');
  ctx.beginPath();
  for(const ring of rings){
    ring.forEach(({x,y},i)=>i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    ctx.closePath();
  }
  ctx.fill('evenodd');
  const {data}=ctx.getImageData(0,0,w,h);
  const indices=[];
  for(let i=3;i<data.length;i+=4)if(data[i]>127)indices.push(i>>2);
  return indices;
}

// References are disjoint pixel sets. Detector rings use bottom-left drawing coordinates.
export function scoreRooms(refs,pred,w,h){
  const mask=new Uint32Array(w*h);
  refs.forEach((room,i)=>room.forEach(n=>mask[n]=i+1));
  const matches=[];
  let merges=0;
  for(const [j,proposal] of pred.entries()){
    const rings=proposal.rings.map(r=>r.map(({x,y})=>({x,y:h-y})));
    const region=pixels(rings,w,h);
    const hits=Array(refs.length).fill(0);
    for(const n of region)if(mask[n])hits[mask[n]-1]++;
    if(hits.filter((v,i)=>v>refs[i].length*.5).length>1)merges++;
    hits.forEach((intersection,i)=>{
      const area=refs[i].length;
      const iou=intersection/(region.length+area-intersection);
      if(iou>=.5)matches.push({i,j,iou,close:Math.abs(region.length-area)*10<=area});
    });
  }
  const rooms=new Set(),proposals=new Set();
  const accepted=matches.sort((a,b)=>b.iou-a.iou).filter(({i,j})=>{
    if(rooms.has(i)||proposals.has(j))return false;
    rooms.add(i);
    proposals.add(j);
    return true;
  });
  const complete=accepted.length===refs.length && pred.length===refs.length;
  return [refs.length,pred.length,accepted.length,accepted.filter(m=>m.iou>=.8).length,
    accepted.filter(m=>m.close).length,merges,Number(complete)];
}
