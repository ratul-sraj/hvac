import assert from 'node:assert/strict';
import {morphClose,regionAt} from '../js/trace.js';
import {traceCandidate,clearTraceCache} from '../js/trace-task.js';

// Independent square-window reference, including clipped edges.
function filter(grid, w, h, r, value) {
  return grid.map((_, i) => {
    const x = i % w, y = Math.floor(i / w);
    for (let j = Math.max(0, y-r); j <= Math.min(h-1, y+r); j++)
      for (let k = Math.max(0, x-r); k <= Math.min(w-1, x+r); k++)
        if (grid[j*w+k] === value) return value;
    return 1-value;
  });
}
for (const [w,h] of [[1,9],[9,1],[3,7],[23,16],[64,33]]) {
  for (const r of [1,2,6,32]) {
    for (const period of [1,5,19,133]) {
      const grid = Uint8Array.from({length:w*h}, (_,i) => +(i%period===0));
      const original = grid.slice();
      assert.deepEqual(morphClose(grid,w,h,r),filter(filter(grid,w,h,r,1),w,h,r,0));
      assert.deepEqual(grid,original);
    }
  }
}

// Check word boundaries, partial final words, clipped edges and gaps
// wider than one word against the independent square-window reference.
for (const w of [31,32,33,63,64,65,127]) {
  const h = 11;
  for (const r of [1,6,31,32,36]) {
    const grid = new Uint8Array(w*h);
    for (const x of [0,31,32,64,w-1]) if (x < w) grid[5*w+x] = 1;
    assert.deepEqual(morphClose(grid,w,h,r),filter(filter(grid,w,h,r,1),w,h,r,0));
  }
}

const previous = globalThis.Worker;
let calls = 0;
globalThis.Worker = class {
  postMessage() { this.onmessage({data:{result:{regions:[{id:++calls}]}}}); }
  terminate() {}
};
try {
  const task = {rooms:[{id:'one',at:{x:2,y:3}}],segments:[{x1:4}],denom:100};
  const run = data => traceCandidate(null,data,()=>{});
  (await run(task)).regions[0].id = 99;
  assert.equal((await run(structuredClone(task))).regions[0].id,1);
  task.rooms[0].at.x++;
  assert.equal((await run(task)).regions[0].id,2);
  task.denom = 50;
  assert.equal((await run(task)).regions[0].id,3);
  task.segments[0].x1++;
  assert.equal((await run(task)).regions[0].id,4);
  task.rooms[0].id = 'two';
  assert.equal((await run(task)).regions[0].id,5);
  clearTraceCache();
  assert.equal((await run(task)).regions[0].id,6);
} finally {
  if (previous) globalThis.Worker = previous;
  else delete globalThis.Worker;
}
console.log('PASS wall mask equivalence, retry isolation and invalidation');

// The shared buffer must preserve traversal order, including queued cells
// on a capped flood, and leave previously accepted regions intact.
for (const maxCells of [1, 12, 500]) {
  const w = 17, h = 13;
  const grid = Uint8Array.from({length:w*h}, (_,i) => +(i%w===8 || i%23===0));
  function collect(storage) {
    const seen = new Uint8Array(w*h);
    const regionOf = new Int32Array(w*h).fill(-1);
    const regions = [];
    for (let i=0; i<grid.length; i++) {
      if (seen[i] || grid[i]) continue;
      const region = regionAt(grid,w,h,i%w,Math.floor(i/w),{seen,regionOf,maxCells,storage});
      for (const cell of region.cells) regionOf[cell] = region.over ? -2 : regions.length;
      if (!region.over) {
        regions.push(region);
        storage = storage?.subarray(region.areaPx);
      }
    }
    return {regionOf,seen,regions:regions.map(r=>({...r,cells:Array.from(r.cells)}))};
  }
  assert.deepEqual(collect(new Int32Array(w*h)),collect());
}
console.log('PASS shared flood storage and capped traversal');
