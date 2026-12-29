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

// Continuous wall lines, clipped frames and short inset panes in metres.
const stroke=(x1,x2,y)=>({x1,x2,y1:-y,y2:-y});
const continuous=[stroke(-2,6,0),stroke(-3,7,.2),stroke(1,2,.08),stroke(1,2,.12)];
const inset=[stroke(1,1.6,0),stroke(1,1.6,.2),stroke(1.1,1.5,.1)];
const r=survey(ring,[],scale);
assert.equal(windowHints(r,continuous.slice(0,3)).size,0);
assert.equal(windowHints(r,[stroke(0,3,0),stroke(1,2,.1),stroke(.5,4,.2)]).size,0);
assert.equal(windowHints(r,[stroke(1,2,0),stroke(1,2,.02),stroke(1,2,.04)]).size,0);
for (const lines of [continuous,inset]) {
  const count=windowHints(r,lines).size;
  assert.ok(count>=3);
  for (const angle of [.41, Math.PI/2, Math.PI]) {
    const rotate=({x,y})=>({x:20+2*(x*Math.cos(angle)-y*Math.sin(angle)),
      y:10+2*(x*Math.sin(angle)+y*Math.cos(angle))});
    const rotated=survey(ring.map(rotate),[],scale/2);
    const strokes=lines.map(({x1,y1,x2,y2})=>{
      const a=rotate({x:x2,y:y2}), b=rotate({x:x1,y:y1});
      return {x1:a.x,y1:a.y,x2:b.x,y2:b.y};
    }).reverse();
    assert.equal(windowHints(rotated,strokes).size,count);
  }
}
console.log('Envelope review checks passed');
