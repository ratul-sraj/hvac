import {pdfPointToView,rectToViewBox} from './planview.js';
import {esc} from './report.js';

export function sheetRegions(rooms,plan){
  const vp=plan.viewer?.getViewport();
  if(!vp||!vp.width||!vp.height)return [];
  const belongs=tag=>tag==null||String(tag)===String(plan.drawingId);
  const result=[];
  rooms.forEach((r,i)=>{
    let points;
    if(Array.isArray(r.poly)&&r.poly.length>=3&&Number(r.polyPage||r.rect?.page||1)===plan.page&&belongs(r.polyDrawing)){
      points=r.poly.map(p=>pdfPointToView(vp,p));
    }else if(r.rect&&Number(r.rect.page||1)===plan.page&&belongs(r.rectDrawing)){
      const {x,y,w,h}=rectToViewBox(vp,r.rect);
      points=[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
    }
    if(points?.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)))
      result.push({i,points:points.map(p=>[p.x/vp.width,p.y/vp.height]),placed:!!r.rect?.placed&&!r.poly});
  });
  return result;
}
export function cadRegions(rooms){
  let left=Infinity,right=-Infinity,top=-Infinity,bottom=Infinity;
  const regions=[];
  rooms.forEach((r,i)=>{
    if(!Array.isArray(r.cadOutline)||!r.cadOutline.length||
       !r.cadOutline.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))return;
    for(const [x,y] of r.cadOutline){
      left=Math.min(left,x);right=Math.max(right,x);top=Math.max(top,y);bottom=Math.min(bottom,y);
    }
    regions.push({i,points:r.cadOutline});
  });
  const w=right-left,h=top-bottom;
  if(!(w>0&&h>0))return null;
  return {ratio:w/h,regions:regions.map(r=>({i:r.i,points:r.points.map(([x,y])=>[(x-left)/w,(top-y)/h])}))};
}
function tint(r,c,mode,max){
  if(!r.room.include)return '#899ab0';
  if(mode==='review')return c.needs?'#f29d21':'#00a487';
  return 'hsl('+(174-161*r.tr/max)+' 78% 43%)';
}
export function paintSheet(canvas,source,regions,calc,checks,mode,pick=-1,ratio=1,w=1500){
  const k=Math.min(w,w*ratio);
  canvas.width=Math.max(1,Math.round(k));
  canvas.height=Math.max(1,Math.round(k/ratio));
  const ctx=canvas.getContext('2d'),width=canvas.width,height=canvas.height;
  ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);
  if(source?.width&&source.height)ctx.drawImage(source,0,0,width,height);
  const max=Math.max(.001,...calc.results.map(r=>r.room.include?r.tr:0));
  for(const r of regions){
    const selected=r.i===pick;
    ctx.beginPath();
    r.points.forEach(([x,y],j)=>j?ctx.lineTo(x*width,y*height):ctx.moveTo(x*width,y*height));
    ctx.closePath();
    ctx.globalAlpha=source?.width ? 0.45 : 0.72;
    ctx.fillStyle=tint(calc.results[r.i],checks[r.i],mode,max);ctx.fill();
    ctx.globalAlpha=1;
    ctx.setLineDash(r.placed?[6,5]:[]);
    ctx.strokeStyle=selected?'#0c47e6':'#183e52';
    ctx.lineWidth=selected?6:1.4;ctx.stroke();
  }
  return canvas;
}
export function mountSheet(host,source,s,plan,calc,checks,mode,pick){
  const cad=source?null:cadRegions(s.rooms);
  if(!source&&!cad)return;
  const regions=cad?.regions||sheetRegions(s.rooms,plan);
  if(source&&(!source.width||!source.height))return;
  const ratio=cad?.ratio||source.width/source.height;
  const canvas=paintSheet(document.createElement('canvas'),source,regions,calc,checks,mode,pick,ratio);
  const box=document.createElement('div');
  box.className='sheet-map';
  box.style.aspectRatio=String(ratio);
  box.style.maxWidth=Math.round(510*ratio)+'px';
  box.innerHTML=`<svg role="group" aria-label="Select a room on this page" viewBox="0 0 1000 1000" preserveAspectRatio="none">${regions.map(({i,points})=>{
    const name=esc(s.rooms[i].name);
    return `<polygon tabindex="0" role="button" aria-label="${name}" data-pick="${i}" points="${points.map(([x,y])=>[x*1000,y*1000].join(',')).join(' ')}"><title>${name} · ${checks[i].label}</title></polygon>`;
  }).join('')}</svg>`;
  box.prepend(canvas);
  const key=document.createElement('div');key.className='mapkey';
  key.textContent=(cad?'DXF':'Page '+plan.page+' of '+plan.pages)+' · '+regions.length+' mapped · '+(mode==='heat'?'Teal → red by load':'Amber needs review, green reviewed')+' · Grey excluded';
  host.prepend(box,key);
}

