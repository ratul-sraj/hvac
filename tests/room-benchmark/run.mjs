import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import * as trace from '../../js/trace.js';
import {scanBoth,combineScans} from '../../js/page-detection.js';
import {scoreRooms} from '../../tools/room-score.mjs';

const alternate=process.argv.includes('--alternate');
const dir=alternate ? join(process.argv[2],'alternate') : process.argv[2];
const lines=name=>readFileSync(new URL(name,import.meta.url),'utf8').trim().split(/\r?\n/);
const ids=lines('layouts.tsv').map(line=>Number(line.split('\t')[0]));
assert.equal(new Set(ids).size,89);
assert.equal(ids.length,89);
const totals=Array(7).fill(0), results=[], times=[];
for(const id of ids){
  const image=await loadImage(join(dir,`p${id}.png`));
  const {width:w,height:h}=image;
  const ctx=createCanvas(w,h).getContext('2d');
  ctx.drawImage(image,0,0);
  const input=ctx.getImageData(0,0,w,h);
  const start=performance.now();
  const pred=combineScans(scanBoth(input,{x0:0,y0:0,x1:w,y1:h},trace));
  times.push(performance.now()-start);

  const mask=await loadImage(join(dir,`r${id}.png`));
  assert.equal(mask.width,w);
  assert.equal(mask.height,h);
  ctx.drawImage(mask,0,0);
  const {data}=ctx.getImageData(0,0,w,h);
  const refs=new Map();
  for(let i=0;i<data.length;i+=4){
    const k=data[i];
    if(!k)continue;
    if(!refs.has(k))refs.set(k,[]);
    refs.get(k).push(i/4);
  }
  assert.ok(refs.size,`No references on ${id}`);
  const score=scoreRooms([...refs.values()],pred,w,h);
  score.forEach((v,i)=>totals[i]+=v);
  results.push([id,...score].join(','));
}
const header='id,rooms,proposals,matched,strong,closeArea,possibleMerges,perfect';
if(process.argv.includes('--csv')){
  console.log([header,...results].join('\n'));
}else{
  const [rooms,proposals,matched,strong,closeArea,possibleMerges,perfect]=totals;
  times.sort((a,b)=>a-b);
  const percent=n=>(100*n).toFixed(2)+'%';
  console.log({pages:ids.length,rooms,proposals,matched,missed:rooms-matched,extra:proposals-matched,
    recall:percent(matched/rooms),precision:percent(matched/proposals),strong,closeArea,
    possibleMerges,perfect,medianMs:Math.round(times[44]),p95Ms:Math.round(times[84])});
  const [columns,...baseline]=lines(alternate ? 'alternate.csv' : 'baseline.csv');
  assert.equal(columns,header);
  assert.equal(baseline.length,ids.length);
  const changes=results.flatMap((row,i)=>row===baseline[i]?[]:[{before:baseline[i],after:row}]);
  if(changes.length){
    console.table(changes);
    throw Error('Review changed plans before updating the baseline');
  }
}
