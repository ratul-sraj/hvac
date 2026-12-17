// Close only short, straight gaps framed by solid wall runs. Two sections
// of wall must visibly face one another. Do not bridge crossing linework.
export function doorwayJoins(segments,denom) {
  if (!(denom>0) || segments.length>60000) return [];
  const unit=72/(.0254*denom), tol=Math.min(1,unit*.025);
  const found=[];
  for (const vertical of [false,true]) {
    const rows=new Map();
    for (const s of segments) {
      const [a,b,c,d]=vertical?[s.y1,s.y2,s.x1,s.x2]:[s.x1,s.x2,s.y1,s.y2];
      if (Math.abs(c-d)>tol || Math.abs(a-b)<unit*.55) continue;
      const k=Math.round((c+d)/(2*tol));
      if(!rows.has(k))rows.set(k,[]);
      rows.get(k).push({lo:Math.min(a,b),hi:Math.max(a,b),axis:(c+d)/2});
    }
    for (const row of rows.values()) {
      row.sort((a,b)=>a.lo-b.lo);
      let prev=row[0];
      for(let i=1;i<row.length;i++){
        const next=row[i],gap=(next.lo-prev.hi)/unit;
        if(gap>=.68 && gap<=1.22 && prev.hi-prev.lo>=unit*.8 && next.hi-next.lo>=unit*.8){
          const l=prev.hi,h=next.lo,y=(prev.axis+next.axis)/2;
          const blocked=segments.some(s=>{
            const [a,b,c,d]=vertical?[s.y1,s.y2,s.x1,s.x2]:[s.x1,s.x2,s.y1,s.y2];
            if(Math.max(a,b)<=l+tol || Math.min(a,b)>=h-tol || Math.min(c,d)>y+tol || Math.max(c,d)<y-tol)return false;
            if(Math.abs(d-c)<=tol)return true;
            const x=a+(b-a)*(y-c)/(d-c);
            return x>l+tol && x<h-tol;
          });
          if(!blocked)found.push(vertical?{x1:y,y1:l,x2:y,y2:h,portal:true}:{x1:l,y1:y,x2:h,y2:y,portal:true});
          if(found.length>=128)return found;
        }
        if(next.hi>prev.hi)prev=next;
      }
    }
  }
  return found;
}
