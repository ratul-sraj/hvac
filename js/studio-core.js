import {calcProject} from './calc.js';

export const stock = [
  ['Open office',0,0,13,9,14,'N'],['Meeting',13,0,7,5,9,'NE'],
  ['Studio',20,0,8,5,6,'E'],['Director',13,5,7,4,2,'S'],
  ['Team room',20,5,8,4,5,'E'],['Reception',0,9,9,5,3,'W'],
  ['Lounge',9,9,11,5,6,'S'],['Pantry',20,9,8,5,2,'SE']
];
export function office(){
  return stock.map(([name,x,y,w,h,people,orient],i)=>({
    id:'office'+i, name,level:'Level 01',area:w*h,length:w,width:h,people,orient,
    source:'manual', include:true, number:'1'+String(i+1).padStart(2,'0'),
    diagram:[x,y,w,h], roof:false
  }));
}
export function issue(raw,r){
  if(!(r.room.area>0))return ['missing',raw.dimensionHint?'Check dimensions':raw.unconfirmedLabel?'Check label':'Area required'];
  if(raw.pendingMeasurement && !r.room.include)return ['check',raw.source==='ocr'?'Check OCR':'Check outline'];
  if(!r.room.include)return ['excluded','Excluded'];
  if(r.warnings.length)return ['check','Check inputs'];
  if(raw.verified===signature(raw))return ['ok','Reviewed'];
  if(raw.source==='ocr')return ['check','Check OCR'];
  if(raw.rect||raw.poly||raw.source==='drawn')return ['check','Check area'];
  return ['check','To review'];
}
export function signature(raw){
  const {verified,...data}=raw;
  return JSON.stringify(data);
}
export function review(rooms,calc){
  return calc.results.map((r,i)=>{
    const [status,label]=issue(rooms[i],r);
    return {status,label,index:i,needs:['missing','check'].includes(status)};
  });
}
export function comparison(project,rooms,ref){
  const a=calcProject(rooms,project),b=calcProject(ref.rooms,ref.project);
  const match=r=>JSON.stringify([r.level||'',r.number||'',r.name||'']);
  const before=new Map(b.results.map(r=>[r.room.id,r]));
  const fallback=new Map();
  for(const r of b.results){
    const k=match(r.room);
    fallback.set(k,fallback.has(k)?null:r);
  }
  const rows=[];
  const shape=r=>JSON.stringify([r.rect,r.poly,r.cadOutline,r.diagram,r.at,r.page]);
  for(const r of a.results){
    const m=before.get(r.room.id)||fallback.get(match(r.room));
    const prev=m&&before.has(m.room.id)?m:null;
    if(prev)before.delete(prev.room.id);
    const delta=(r.room.include?r.totalW:0)-(prev?.room.include?prev.totalW:0);
    const geometry=prev&&shape(prev.room)!==shape(r.room);
    if(!prev||geometry||Math.abs(delta)>.01||prev.room.area!==r.room.area||prev.room.name!==r.room.name)
      rows.push([r.room.name,geometry?'Geometry changed':prev?'Changed':'Added',delta,r.room.area-(prev?.room.area||0)]);
  }
  for(const r of before.values())rows.push([r.room.name,'Removed',r.room.include?-r.totalW:0,-r.room.area]);
  return {rows,delta:a.totals.tr-b.totals.tr,before:b.totals.tr,after:a.totals.tr};
}
export function historyStack(max=25){
  let back=[],forward=[],present='';
  return {
    record(value){
      if(value===present)return;
      if(present)back.push(present);
      while(back.length>max)back.shift();
      present=value;
      forward=[];
    },
    go(dir){
      const from=dir<0?back:forward,to=dir<0?forward:back;
      if(!from.length)return;
      to.push(present);
      present=from.pop();
      return JSON.parse(present);
    },
    get undo(){return back.length>0},get redo(){return forward.length>0}
  };
}
export function storeDraft(storage,key,payload){
  try{storage.setItem(key,payload);return true}catch{return false}
}
