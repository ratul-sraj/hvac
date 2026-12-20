// Paired architectural wall faces. Preserve their actual coordinates, bridging
// only aligned gaps shorter than a single doorway, never drawing a perimeter.
export function pairedFaces(segments,denom,opening=1.18){
 let checks=0;
 const u=72/(.0254*denom),out=[];
 for(const vertical of [true,false]){
  const axes=new Map();
  for(const s of segments){
   const [x,y,a,b]=vertical?[s.x1,s.x2,s.y1,s.y2]:[s.y1,s.y2,s.x1,s.x2];
   if(Math.abs(x-y)>.015*u||Math.abs(a-b)<.08*u||s.color&&Math.max(...s.color)>205)continue;
   const k=Math.round((x+y)/(.04*u));
   if(!axes.has(k))axes.set(k,[]);
   axes.get(k).push({x:(x+y)/2,lo:Math.min(a,b),hi:Math.max(a,b)});
  }
  const runs=[];
  for(const row of axes.values()){
   row.sort((a,b)=>a.lo-b.lo);
   let current;
   for(const a of row){
    if(!current||a.lo>current.hi+u*.08){current={...a};runs.push(current)}
    else current.hi=Math.max(current.hi,a.hi);
   }
  }
  runs.sort((a,b)=>a.x-b.x);
  for(let i=0;i<runs.length;i++){
   let a=runs[i];
   for(let j=i+1;j<runs.length&&runs[j].x-a.x<=.38*u;j++){
    if(++checks>1500000)return []; // Bound work on dense hatch fills.
    let b=runs[j];
    if(b.x-a.x<.065*u||Math.min(a.hi,b.hi)-Math.max(a.lo,b.lo)<.35*u)continue;
    a.paired=b.paired=true;
   }
  }
  let prev;
  for(const r of runs){
   if(!r.paired)continue;
   const x=r.x;
   let lo=r.lo;
   if(prev&&Math.abs(x-prev.x)<.025*u&&lo>prev.hi&&lo-prev.hi<=opening*u)lo=prev.hi;
   out.push(vertical?{x1:x,x2:x,y1:lo,y2:r.hi}:{x1:lo,x2:r.hi,y1:x,y2:x});
   prev=r;
  }
 }
 return out;
}
