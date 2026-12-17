/** Find long dark horizontal and vertical strokes in an upright rasterized PDF page.
 * Coordinates returned are PDF user-space points (y up), matching trace.js segments.
 */
export function scanWalls(imageData, box) {
  const { width: w, height: h, data } = imageData || {};
  if (!w || !h || !data || !box || !(box.x1 > box.x0 && box.y1 > box.y0)) return [];
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
  const stride = w + 1, integ = new Float64Array((w + 1) * (h + 1));
  for (let y = 1; y <= h; y++) { let row = 0; for (let x = 1; x <= w; x++) { row += gray[(y - 1) * w + x - 1]; integ[y * stride + x] = integ[(y - 1) * stride + x] + row; } }
  const rad = Math.max(8, Math.round(Math.min(w, h) * .018)), mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x-rad), x1 = Math.min(w, x+rad+1), y0 = Math.max(0, y-rad), y1 = Math.min(h, y+rad+1);
    const avg = (integ[y1*stride+x1]-integ[y0*stride+x1]-integ[y1*stride+x0]+integ[y0*stride+x0])/((x1-x0)*(y1-y0));
    mask[y*w+x] = gray[y*w+x] < Math.min(205, avg-24) ? 1 : 0;
  }
  const minRun = Math.max(12, Math.round(Math.min(w,h)*.022)), gap = Math.max(2, Math.round(Math.min(w,h)*.004));
  const raw = [];
  for (const horizontal of [true,false]) {
    const outer = horizontal ? h : w, inner = horizontal ? w : h;
    for (let a=0; a<outer; a++) {
      let start=-1,last=-1,ink=0;
      for (let b=0; b<=inner; b++) {
        const hit = b<inner && mask[horizontal ? a*w+b : b*w+a];
        if (hit) { if(start<0) start=b; last=b; ink++; }
        if ((!hit || b===inner) && start>=0 && (b===inner || b-last>gap)) {
          if (last-start+1>=minRun && ink/(last-start+1)>.55) {
            const X=n=>box.x0+n/w*(box.x1-box.x0), Y=n=>box.y1-n/h*(box.y1-box.y0);
            raw.push(horizontal ? {h:true,f:a,lo:start,hi:last} : {h:false,f:a,lo:start,hi:last});
          }
          start=hit?b:-1; last=hit?b:-1; ink=hit?1:0;
        }
      }
    }
  }
  // Combine neighboring scan rows/columns into one centerline; merge touching spans.
  const out=[];
  for (const horizontal of [true,false]) {
    const items=raw.filter(r=>r.h===horizontal).sort((a,b)=>a.f-b.f || a.lo-b.lo), groups=[];
    for(const r of items) {
      let g=groups[groups.length-1];
      if(g && r.f-g.lastF<=3 && r.lo<=g.hi+gap+1 && r.hi>=g.lo-gap-1) { g.lastF=r.f; g.fs.push(r.f); g.lo=Math.min(g.lo,r.lo); g.hi=Math.max(g.hi,r.hi); }
      else groups.push({lastF:r.f,fs:[r.f],lo:r.lo,hi:r.hi});
    }
    for(const g of groups) {
      const f=g.fs.reduce((a,b)=>a+b,0)/g.fs.length, X=n=>box.x0+n/w*(box.x1-box.x0), Y=n=>box.y1-n/h*(box.y1-box.y0);
      out.push(horizontal ? {x1:X(g.lo),y1:Y(f),x2:X(g.hi),y2:Y(f),width:1,color:[0,0,0]} : {x1:X(f),y1:Y(g.lo),x2:X(f),y2:Y(g.hi),width:1,color:[0,0,0]});
    }
  }
  return out;
}
