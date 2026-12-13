import assert from 'node:assert/strict';
import {calcProject,DEFAULT_PROJECT} from '../js/calc.js';
import {office,review,historyStack,signature,comparison,storeDraft} from '../js/studio-core.js';
import {readDxf,cadRooms} from '../js/studio-cad.js';
import {workbook} from '../js/studio-export.js';
import {parseSchedule} from '../js/schedule.js';
import {performance} from 'node:perf_hooks';

const rooms=office(),project={...DEFAULT_PROJECT},calc=calcProject(rooms,project);
assert.equal(calc.totals.area,392);
assert.equal(calc.totals.rooms,8);
assert.equal(calc.totals.tr.toFixed(2),'16.15');
assert.equal(review(rooms,calc).filter(r=>r.needs).length,8);
rooms[0].verified=signature(rooms[0]);
assert.equal(review(rooms,calc)[0].status,'ok');
rooms[0].people++;
assert.equal(review(rooms,calc)[0].status,'check');
assert.equal(comparison(project,rooms,{project,rooms:office()}).rows.length,1);
const data=[{name:'Unknown',area:0,include:false},{name:'Excluded',area:2,include:false}];
assert.deepEqual(review(data,calcProject(data,project)).map(r=>r.status),['missing','excluded']);
const stack=historyStack();
stack.record('1');stack.record('2');stack.record('2');
assert.equal(stack.go(-1),1);assert.equal(stack.go(1),2);
stack.go(-1);stack.record('3');assert.equal(stack.redo,false);
assert.equal(storeDraft({setItem(){throw Error('Quota exceeded')}},'x','{}'),false);
const source=['0','SECTION','2','ENTITIES','0','LWPOLYLINE','8','Offices','70','1','10','0','20','0','10','4000','20','0','10','4000','20','3000','10','0','20','3000','0','ENDSEC','0','EOF'].join('\n');
const cad=cadRooms(readDxf(source).paths,.001,0);
assert.equal(cad[0].area,12);assert.equal(cad[0].include,false);
assert.throws(()=>readDxf(source.replace('70\n1','70\n0')));
assert.throws(()=>readDxf(source.replace('70\n1','70\n1\n42\n1')));
const file=workbook({project,rooms},calcProject(rooms,project),false);
const bytes=new Uint8Array(await file.arrayBuffer());
assert.equal(bytes[0],80);assert.equal(bytes[1],75);
const parsed=parseSchedule(bytes,{filename:'export.xlsx',sheet:1});
assert.equal(parsed.rooms.length,8);
assert.equal(parsed.rooms.reduce((n,r)=>n+r.area,0),392);
console.log('Studio regression checks passed including XLSX round trip');
for(const n of [50,200,500,1000]){
  const rows=Array.from({length:n},(_,i)=>({...rooms[i%8],id:'r'+i}));
  const samples=[];
  for(let j=0;j<8;j++){
    const t=performance.now();
    const c=calcProject(rows,project);
    assert.equal(review(rows,c).length,n);
    samples.push(performance.now()-t);
  }
  console.log(n,'rooms, median calculation + review',samples.sort((a,b)=>a-b)[4].toFixed(2),'ms');
}

import {sheetRegions,cadRegions} from '../js/studio-map.js';
import {noteChanges,linkDraft} from '../js/studio-share.js';
import {checkReferences} from '../js/studio-validation.js';
for(const check of checkReferences())assert.ok(check.pass,check.name);
const vp={width:100,height:100,convertToViewportPoint:(x,y)=>[x,100-y]};
const rr={rect:{x:10,y:15,w:20,h:25,page:1},rectDrawing:'A'};
const plan={viewer:{getViewport:()=>vp},drawingId:'A',page:1};
assert.deepEqual(sheetRegions([rr],plan)[0].points,[[.1,.6],[.3,.6],[.3,.85],[.1,.85]]);
assert.equal(sheetRegions([rr],{...plan,drawingId:'B'}).length,0);
assert.equal(sheetRegions([rr],{...plan,page:2}).length,0);
assert.equal(cadRegions(cad).ratio,4/3);
const notes=structuredClone(rooms);
notes[0].reviewNote='Please verify the west wall';
assert.equal(noteChanges(rooms,notes).length,1);
assert.equal(noteChanges(rooms,[...notes,notes[0]]).length,0);
assert.equal(noteChanges(rooms,[{...notes[0],id:'other'}]).length,0);
let stored='',msg='';
const linkedFile={
  name:'test.json',getFile:async()=>({text:async()=>stored}),
  createWritable:async()=>({write:async v=>{stored=v},close:async()=>{}})
};
globalThis.window={showSaveFilePicker:async()=>linkedFile};
const link=linkDraft(()=>JSON.stringify({project,rooms}),m=>msg=m);
await link.connect();
while(link.writing)await new Promise(r=>setTimeout(r,1));
assert.equal(JSON.parse(stored).rooms.length,8);
stored='external edit';
rooms[0].area++;
link.queue();
while(link.writing)await new Promise(r=>setTimeout(r,1));
assert.match(msg,/paused/);
assert.equal(stored,'external edit');
link.disconnect();
assert.equal(link.active,false);
console.log('PASS · 6 reference cases, map transforms, drawing identity, review handoff and sync conflict handling');


import {createProjectCalculator} from '../js/calc.js';
const incremental=createProjectCalculator();
const many=Array.from({length:1000},(_,i)=>({...office()[i%8],id:'t'+i}));
let last=incremental(many,project);
assert.deepEqual(last,calcProject(many,project));
for(let i=0;i<8;i++){
  many[i].area+=3.15;many[i].include=i%2===0;
  const edit=incremental(many,project);
  assert.equal(edit.results[999],last.results[999]);
  assert.notEqual(edit.results[i],last.results[i]);
  assert.deepEqual(edit,calcProject(many,project));
  last=edit;
}
const changed={...project,safety:15};
assert.deepEqual(incremental(many,changed),calcProject(many,changed));
const versionA=office(),versionB=office();
versionB[0].diagram[0]+=1;
assert.equal(comparison(project,versionA,{rooms:versionB,project}).rows[0][1],'Geometry changed');
console.log('PASS · full and incremental results agree for 1,000 rooms and drawing-only revisions');
