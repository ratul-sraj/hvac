// Independent golden cases for the simplified design-day room load equations.
// Expected values are fixed here and documented in docs/ENGINEERING.md; do not derive them
// by calling helpers from calc.js, since that would make a shared bug pass the test.
import assert from 'node:assert/strict';
import {calcRoom} from '../js/calc.js';

const project={country:'Custom',city:'Custom',outDb:35,outWb:25,inDb:24,inRh:50,
  uWall:2,uGlass:5.8,sc:.6,uRoof:2,roofEtd:22,uPart:2.2,infilAch:.5,
  safety:10,supplyDt:11,wwr:30};
const room={name:'East office',area:20,height:3,type:'office',people:3,light:10,equip:15,
  orient:'E',extWall:12,glass:4,roof:true,partition:8,include:true};
const near=(actual,expected,label)=>assert.ok(Math.abs(actual-expected)<=1e-8*Math.max(1,Math.abs(expected)),`${label}: ${actual} != ${expected}`);
const r=calcRoom(room,project);
for(const [key,value] of Object.entries({glassSolar:1056,glassCond:255.2,wall:192,roof:880,
  partition:140.8,people:225,lighting:200,equipment:300,infiltration:112.75}))near(r.sensible[key],value,`sensible.${key}`);
near(r.latent.people,165,'latent.people');
near(r.latent.infiltration,163.48322251393498,'latent.infiltration');
near(r.rsh,3697.925,'room sensible after 10% safety');
near(r.rlh,361.3315447653285,'room latent after 10% safety');
near(r.safetyW,369.0233222513935,'safety allowance');
near(r.oaLs,13.5,'outdoor air');
near(r.oaSens,182.655,'outdoor air sensible');
near(r.oaLat,264.84282047257466,'outdoor air latent');
near(r.supplyLs,273.3130081300813,'supply air');
near(r.totalW,4506.754365237903,'grand total');

// Safety is clamped at zero, while a zero supply ΔT is explicitly not calculable.
const edge=calcRoom(room,{...project,safety:-5,supplyDt:0});
near(edge.rsh,3361.75,'zero-safety sensible');
near(edge.rlh,328.48322251393498,'zero-safety latent');
near(edge.safetyW,0,'clamped safety allowance');
assert.equal(edge.supplyOk,false);
assert.equal(edge.supplyLs,0);
console.log('Engineering golden cases passed: envelope, infiltration, safety, ventilation, and supply');
