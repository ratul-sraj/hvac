import {dimsFromRect} from './planview.js';

// Cast outward from short stretches of each face. A distant obstruction may
// mean a courtyard or missing rooms. Leave it unresolved. All distances in m.
export function survey(ring, neighbours, scale) {
  const unit = dimsFromRect({w:1,h:1}, scale).length;
  if (!(unit > 0 && Number.isFinite(unit))) return null;
  const walls = [];
  let winding = 0, count = 0;
  for (const poly of [ring,...neighbours]) {
    if (!Array.isArray(poly) || poly.length < 3 || poly.length > 10000) return null;
    for (let i=0; i<poly.length; i++) {
      const a = poly[i], b = poly[(i+1)%poly.length];
      if (![a?.x,a?.y,b?.x,b?.y].every(Number.isFinite)) return null;
      const x=a.x*unit, y=a.y*unit, dx=(b.x-a.x)*unit, dy=(b.y-a.y)*unit;
      const size=Math.hypot(dx,dy);
      if (!size) continue;
      const own=poly===ring, steps=Math.ceil(size/.15);
      if (own) {
        winding += x*dy-y*dx;
        count += steps;
      }
      walls.push({x,y,dx,dy,size,own,steps});
      if (walls.length>20000 || count*walls.length>3000000) return null;
    }
  }
  if (!winding || !Number.isFinite(winding)) return null;
  const pieces=[], totals={outside:0,shared:0,unknown:0}, sides={};
  for (const wall of walls) {
    if (!wall.own) continue;
    const {x,y,dx,dy,size,steps}=wall;
    const nx=Math.sign(winding)*dy/size, ny=-Math.sign(winding)*dx/size;
    const side=['Right','Upper right','Top','Upper left','Left','Lower left','Bottom','Lower right'][
      (Math.round(Math.atan2(ny,nx)*4/Math.PI)+8)%8];
    for (let i=0;i<steps;i++) {
      const px=x+dx*(i+.5)/steps, py=y+dy*(i+.5)/steps;
      let distance=Infinity, hit;
      for (const w of walls) {
        if (w===wall) continue;
        const det=nx*w.dy-ny*w.dx;
        if (Math.abs(det)<1e-9) continue;
        const u=((w.x-px)*ny-(w.y-py)*nx)/det;
        if (u<0 || u>1) continue;
        const d=((w.x-px)*w.dy-(w.y-py)*w.dx)/det;
        if (d>=-1e-6 && d<distance) { distance=d; hit=w; }
      }
      const shared=hit && !hit.own && distance<=.45 &&
        Math.abs(nx*hit.dx+ny*hit.dy)<.15*hit.size;
      const kind=shared?'shared':hit?'unknown':'outside';
      const len=size/steps;
      totals[kind]+=len;
      if (kind==='outside') sides[side]=(sides[side]||0)+len;
      pieces.push({px,py,nx,ny,len,kind});
    }
  }
  return {pieces,totals,sides,unit};
}

// Look for two matching frame edges with a centred glazing stroke. CAD
// symbols often inset the glass at both jambs, especially on small vents.
// Coordinates here are metres in the local tangent/normal of a wall sample.
function framedOpening(lines) {
  for (const inner of lines) {
    if (inner.offset > .09 || inner.lo > 0 || inner.hi < 0 || inner.hi-inner.lo < .45 || inner.hi-inner.lo > 3.6) continue;
    for (const outer of lines) {
      const depth=outer.offset-inner.offset;
      if (depth < .075 || depth > .36 ||
          Math.abs(inner.lo-outer.lo) > .055 || Math.abs(inner.hi-outer.hi) > .055) continue;
      for (const glass of lines) {
        const fraction=(glass.offset-inner.offset)/depth;
        if (fraction < .25 || fraction > .75) continue;
        const left=glass.lo-inner.lo, right=inner.hi-glass.hi;
        if (Math.min(left,right) >= -.05 && Math.max(left,right) <= .16 &&
            Math.abs(left-right) <= .06) return true;
      }
    }
  }
  // A second convention draws continuous wall faces through an opening.
  // Require a matching pair of short glazing strokes between those faces.
  for (const a of lines) {
    if (a.lo>0 || a.hi<0 || a.hi-a.lo<.45 || a.hi-a.lo>3.6) continue;
    for (const b of lines) {
      const gap=b.offset-a.offset;
      if (gap<.018 || gap>.10 || Math.abs(a.lo-b.lo)>.04 || Math.abs(a.hi-b.hi)>.04) continue;
      const supports=lines.filter(l=>l.lo<=a.lo+.10 && l.hi>=a.hi-.10);
      for (const inner of supports) {
        if (inner.offset>.06 || a.offset-inner.offset<.025) continue;
        const expected=a.offset+b.offset-inner.offset;
        if (supports.some(l=>l.offset-b.offset>=.025 && l.offset-inner.offset<=.36 &&
            Math.abs(l.offset-expected)<.035)) return true;
      }
    }
  }
  return false;
}

export function windowHints(result, segments) {
  const {pieces,unit}=result;
  const faces=pieces.filter(p=>p.kind==='outside');
  const lines=[];
  for (const s of segments) {
    const dx=(s.x2-s.x1)*unit, dy=(s.y2-s.y1)*unit;
    const size=Math.hypot(dx,dy);
    if (size>=.25 && size<=30 && Number.isFinite(s.x1) && Number.isFinite(s.y1)) {
      lines.push({x:s.x1*unit,y:s.y1*unit,dx,dy,size});
      if (lines.length*faces.length>4000000) return null;
    }
  }
  const hints=new Set();
  let budget=4000000;
  for (const p of faces) {
    const nearby=[];
    for (const l of lines) {
      if (Math.abs(l.dx*p.nx+l.dy*p.ny)>.02*l.size) continue;
      const x=l.x-p.px, y=l.y-p.py;
      const offset=(x+l.dx/2)*p.nx+(y+l.dy/2)*p.ny;
      if (offset<-.06 || offset>.38) continue;
      const a=x*p.ny-y*p.nx, b=a+l.dx*p.ny-l.dy*p.nx;
      const lo=Math.min(a,b), hi=Math.max(a,b);
      if (lo>.16 || hi<-.16) continue;
      nearby.push({lo,hi,offset});
    }
    budget-=nearby.length**4;
    if (budget<0) return null;
    if (framedOpening(nearby)) hints.add(p);
  }
  return hints;
}
