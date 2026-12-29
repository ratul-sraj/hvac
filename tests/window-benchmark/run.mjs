// Offline regression check. Supply a folder of PDFs matching cases.json.
// Manual perimeter in PDF coordinates, openings as [edge index, low, high]
// along the varying coordinate. Includes small framed openings, not glass area.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {pdfjs} from '../../lib/parse.js';
import {segmentsFromOperatorList} from '../../js/trace.js';
import {survey,windowHints} from '../../js/envelope.js';

const cases=JSON.parse(readFileSync(new URL('cases.json',import.meta.url)));
for (const {file,sha256,scale,ring,openings} of cases) {
  const data=new Uint8Array(readFileSync(join(process.argv[2],file)));
  assert.equal(createHash('sha256').update(data).digest('hex'),sha256);
  const doc=await pdfjs.getDocument({data,verbosity:0}).promise;
  const page=await doc.getPage(1);
  const op=await page.getOperatorList();
  const {segments}=segmentsFromOperatorList(op.fnArray,op.argsArray,pdfjs.OPS,[1,0,0,1,0,0]);
  await doc.destroy();
  const result=survey(ring.map(([x,y])=>({x,y})),[],scale);
  const hints=windowHints(result,segments);
  assert.ok(hints);
  const runs=[];
  let last;
  for (const p of result.pieces) {
    if (!hints.has(p)) { last=null; continue; }
    const x=p.px/result.unit, y=p.py/result.unit;
    const edge=ring.findIndex(([a,b],i)=>{
      const [c,d]=ring[(i+1)%ring.length];
      return Math.abs(Math.hypot(x-a,y-b)+Math.hypot(x-c,y-d)-Math.hypot(c-a,d-b))<1e-6;
    });
    assert.ok(edge>=0);
    const mid=p.nx ? y : x, half=p.len/result.unit/2;
    if (last?.edge!==edge) {
      last={edge,lo:mid,hi:mid};
      runs.push(last);
    }
    last.lo=Math.min(last.lo,mid-half);
    last.hi=Math.max(last.hi,mid+half);
  }
  const remaining=new Set(openings);
  for (const {edge,lo,hi} of runs) {
    for (const ref of remaining) {
      const [i,a,b]=ref;
      if (i!==edge) continue;
      const overlap=(Math.min(hi,b)-Math.max(lo,a))/(Math.max(hi,b)-Math.min(lo,a));
      if (overlap>=.5) { remaining.delete(ref); break; }
    }
  }
  const matches=openings.length-remaining.size;
  console.log(file,{matches,misses:remaining.size,extra:runs.length-matches});
  if (remaining.size || runs.length!==matches) process.exitCode=1;
}
