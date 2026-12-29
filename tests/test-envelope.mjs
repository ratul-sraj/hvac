import assert from 'node:assert/strict';
import {survey,windowHints} from '../js/envelope.js';

const scale=72/.0254;
const box=(x,y,w,h)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const ring=box(0,0,4,3);
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<.001,actual+' vs '+expected);
for (const poly of [ring,ring.slice().reverse()]) {
  const r=survey(poly,[box(4.2,0,3,3)],scale);
  near(r.totals.outside,11);
  near(r.totals.shared,3);
  near(r.sides.Top,4);
  assert.equal(r.sides.Right,undefined);
  const lines=[0,.05,.1].map(y=>({x1:1,x2:3,y1:-y,y2:-y}));
  assert.equal(windowHints(r,lines.slice(0,2)).size,0);
  assert.equal(windowHints(r,lines.concat(lines)).size,windowHints(r,lines).size);
  assert.ok(windowHints(r,lines).size>0);
}
near(survey(ring,[box(7,0,4,3)],scale).totals.unknown,3);
near(survey(ring,[box(4,0,4,1.5)],scale).totals.shared,1.5);
near(survey(ring,[],scale/2).totals.outside,7);
assert.equal(survey(ring,[],0),null);
assert.equal(survey([null,...ring],[],scale),null);
console.log('Envelope review checks passed');
