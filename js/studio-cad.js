// ASCII DXF. Straight, closed 2D polylines in model space are eligible.
export function readDxf(text){
  if(text.includes('\0')||text.length>8000000)throw Error('Choose an ASCII DXF up to 8 MB.');
  const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/);
  const paths=[];
  let entities=false,entity=null,legacy=false,vertex=null,ignored=0;
  function flush(){
    if(!entity)return;
    const {points:p}=entity;
    if(p.length>1&&p[0][0]===p.at(-1)[0]&&p[0][1]===p.at(-1)[1])p.pop();
    if(!entity.closed||entity.bad||p.length<3||p.length>500||!p.every(([x,y])=>Number.isFinite(x)&&Number.isFinite(y)))ignored++;
    else paths.push(entity);
    entity=null;
  }
  function finishVertex(){if(vertex){entity.points.push(vertex);vertex=null;}}
  for(let i=0;i+1<lines.length;i+=2){
    const code=Number(lines[i]),v=lines[i+1].trim();
    if(code===2&&v==='ENTITIES')entities=true;
    if(code===0){
      finishVertex();
      if(v==='SEQEND'&&legacy){flush();legacy=false;continue;}
      if(v==='VERTEX'&&legacy){vertex=[NaN,NaN];continue;}
      if(legacy){entity.bad=true;flush();legacy=false;}
      flush();
      if(v==='ENDSEC')entities=false;
      if(entities&&v==='LWPOLYLINE')entity={layer:'0',points:[]};
      if(entities&&v==='POLYLINE'){entity={layer:'0',points:[]};legacy=true;}
      continue;
    }
    if(!entity)continue;
    if(([38,39,40,41,42,43,67,210,220].includes(code)&&Number(v)!==0)||(code===230&&Number(v)!==1))entity.bad=true;
    if(legacy){
      if(!vertex){if(code===8)entity.layer=v;if(code===67&&Number(v)!==0)entity.bad=true;if(code===70&&(Number(v)&(2|4|8|16|32|64)))entity.bad=true;if(code===70)entity.closed=Boolean(Number(v)&1);if(code===30&&Number(v)!==0)entity.bad=true;}
      else {if(code===10)vertex[0]=Number(v);if(code===20)vertex[1]=Number(v);if(code===30&&Number(v)!==0)entity.bad=true;if(code===70&&Number(v)!==0)entity.bad=true;}
    }else{
      if(code===8)entity.layer=v;
      if(code===70){entity.closed=Boolean(Number(v)&1);if(Number(v)&(8|16|64))entity.bad=true;}
      if(code===10)entity.points.push([Number(v),NaN]);
      if(code===20&&entity.points.length)entity.points.at(-1)[1]=Number(v);

    }
  }
  finishVertex();
  if(legacy&&entity)entity.bad=true;
  flush();
  if(!paths.length)throw Error('No closed straight 2D polylines found in model space.');
  return {paths,ignored};
}
export function cadRooms(paths,scale,north){
  if(!Number.isFinite(scale)||scale<=0||!Number.isFinite(north))throw Error('Confirm units and north direction.');
  const dirs=['N','NE','E','SE','S','SW','W','NW'];
  const key=(a,b)=>[a.join(','),b.join(',')].sort().join('|');
  const counts=new Map();
  const candidates=paths.map(({points:p})=>{
    const edges=p.map((a,i)=>{
      const b=p[(i+1)%p.length],id=key(a,b);
      counts.set(id,(counts.get(id)||0)+1);
      return {dx:b[0]-a[0],dy:b[1]-a[1],id,signed:(a[0]-p[0][0])*(b[1]-p[0][1])-(b[0]-p[0][0])*(a[1]-p[0][1])};
    });
    return {edges,sum:edges.reduce((n,e)=>n+e.signed,0)};
  });
  return candidates.map(({edges,sum},i)=>{
    const area=Math.abs(sum)*scale*scale/2;
    if(!(area>=.01&&area<1e7))throw Error('Invalid area. Check units and closed boundaries.');
    const edge=edges.filter(e=>counts.get(e.id)===1).sort((a,b)=>Math.hypot(b.dx,b.dy)-Math.hypot(a.dx,a.dy))[0];
    const k=Math.sign(sum);
    const angle=edge?Math.atan2(k*edge.dy,-k*edge.dx)*180/Math.PI-north:0;
    const suggested=edge?dirs[(Math.round(angle/45)%8+8)%8]:null;
    return {name:paths[i].layer+' '+(i+1),area:+area.toFixed(2),source:'DXF',include:false,
      cadOrientation:suggested,cadOutline:paths[i].points.map(([x,y])=>[x*scale,y*scale])};
  });
}
