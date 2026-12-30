// Optional rebuild only. The static app requires no build tooling.
// npm exec --yes --package=assemblyscript@0.28.9 -- asc tools/flood.ts --runtime stub --noAssert -O3 -o /tmp/flood.wasm
// Replace the base64 string in js/flood-buffer.js with the output of
// node -e "console.log(require('fs').readFileSync('/tmp/flood.wasm').toString('base64'))"
//
// Mirror regionAt in js/trace.js. Cell indices grow from the front and
// the DFS stack from the back. Mark on enqueue so each cell occupies at
// most one slot. Only the caller advances the offset for accepted regions.
// AssemblyScript. A page has n Int32 region IDs, n Int32 cell slots
// and n bytes of wall/visit flags, following the reserved first page.
@inline
function visit(c:i32, flags:i32, top:i32):i32 {
  if (!load<u8>(flags+c)) {
    store<u8>(flags+c,1);
    top -= 4;
    store<i32>(top,c);
  }
  return top;
}

export function flood(w:i32,h:i32,start:i32,offset:i32,limit:i32):i32 {
  const n = w*h;
  const ids = 65536;
  const flags = ids+8*n;
  const cells = ids+4*(n+offset);
  let top = visit(start,flags,flags);
  let count = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
  while (top < flags) {
    const c = load<i32>(top);
    top += 4;
    store<i32>(cells+4*count++,c);
    const y = c/w, x = c-y*w;
    x0 = min(x,x0); x1 = max(x,x1);
    y0 = min(y,y0); y1 = max(y,y1);
    if (x) top = visit(c-1,flags,top);
    if (x+1<w) top = visit(c+1,flags,top);
    if (y) top = visit(c-w,flags,top);
    if (y+1<h) top = visit(c+w,flags,top);
    const p = ids+4*c;
    if (count>limit || (x && load<i32>(p-4)==-2) || (x+1<w && load<i32>(p+4)==-2) ||
        (y && load<i32>(p-4*w)==-2) || (y+1<h && load<i32>(p+4*w)==-2)) {
      while (top < flags) {
        store<i32>(ids+4*load<i32>(top),-2);
        top += 4;
      }
      count = -count;
      break;
    }
  }
  store<i32>(65520,x0); store<i32>(65524,y0);
  store<i32>(65528,x1); store<i32>(65532,y1);
  return count;
}
