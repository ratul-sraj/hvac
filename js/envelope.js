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

// Three spaced parallel strokes in a typical opening span are a glazing
// clue only. Repeated wall lines and detailing can look the same.
export function windowHints(result, segments) {
  const {pieces,unit}=result;
  const faces=pieces.filter(p=>p.kind==='outside');
  const lines=[];
  for (const s of segments) {
    const dx=(s.x2-s.x1)*unit, dy=(s.y2-s.y1)*unit;
    const size=Math.hypot(dx,dy);
    if (size>=.45 && size<=3.6) lines.push({x:s.x1*unit,y:s.y1*unit,dx,dy,size});
  }
  if (lines.length*faces.length>4000000) return null;
  const hints=new Set();
  for (const p of faces) {
    const offsets=[];
    for (const l of lines) {
      if (Math.abs(l.dx*p.nx+l.dy*p.ny)>.02*l.size) continue;
      const x=p.px-l.x, y=p.py-l.y;
      const offset=-(x*p.nx+y*p.ny);
      if (offset<-.05 || offset>.32) continue;
      const t=x*l.dx+y*l.dy;
      if (t<0 || t>l.size*l.size || offsets.some(v=>Math.abs(v-offset)<.018)) continue;
      offsets.push(offset);
      if (offsets.length===3) { hints.add(p); break; }
    }
  }
  return hints;
}
