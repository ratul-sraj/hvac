// Optional accelerator for large room floods. Keep the module inline so
// local/offline plans never wait for a fetch. Rebuild from tools/flood.ts.
// Memory layout mirrors the JS scratch arrays, plus one reserved page.
let compiled;
export function floodBuffer(grid, w, h, limit) {
  const n = w*h;
  if (typeof WebAssembly === "undefined" || n < 250_000 || n > 10_000_000 || !Number.isSafeInteger(limit) || limit <= 0) return null;
  try {
    compiled ??= new WebAssembly.Module(Uint8Array.from(atob('AGFzbQEAAAABCgFgBX9/f39/AX8DAgEABQMBAAAHEgIFZmxvb2QAAAZtZW1vcnkCAArdBAHaBAELfyAAIAFsIgZBA3RBgIAEaiEFIAMgBmpBAnRBgIAEaiELIAUhAyACIAVqIgYtAABFBEAgBkEBOgAAIAVBBGsiAyACNgIACyADIQIgACEDIAEhBgNAIAIgBUgEQAJAIAIoAgAhDCACQQRqIQIgByIIQQFqIQcgCyAIQQJ0aiAMNgIAIAwgDCAAbSIIIABsayINIAMgAyANShshAyANIAkgCSANSBshCSAIIAYgBiAIShshBiAIIAogCCAKShshCiANBEAgDEEBayIOIAVqIg8tAABFBEAgD0EBOgAAIAJBBGsiAiAONgIACwsgDUEBaiAASARAIAxBAWoiDiAFaiIPLQAARQRAIA9BAToAACACQQRrIgIgDjYCAAsLIAgEQCAMIABrIg4gBWoiDy0AAEUEQCAPQQE6AAAgAkEEayICIA42AgALCyAIQQFqIAFIBEAgACAMaiIOIAVqIg8tAABFBEAgD0EBOgAAIAJBBGsiAiAONgIACwsgDEECdEGAgARqIQwgBCAHSAR/QQEFIA0EfyAMQQRrKAIAQX5GBUEACwsEf0EBBSANQQFqIABIBH8gDCgCBEF+RgVBAAsLBH9BAQUgCAR/IAwgAEECdGsoAgBBfkYFQQALCwR/QQEFIAhBAWogAUgEfyAMIABBAnRqKAIAQX5GBUEACwsEQANAIAIgBUgEQCACKAIAQQJ0QYCABGpBfjYCACACQQRqIQIMAQsLQQAgB2shBwwBCwwCCwsLQfD/AyADNgIAQfT/AyAGNgIAQfj/AyAJNgIAQfz/AyAKNgIAIAcL'), c=>c.charCodeAt(0)));
    const {memory, flood} = new WebAssembly.Instance(compiled).exports;
    memory.grow(1+Math.ceil(9*n/65536));
    const box = new Int32Array(memory.buffer,65520,4);
    const ids = new Int32Array(memory.buffer,65536,n);
    const cells = new Int32Array(memory.buffer,65536+4*n,n);
    const seen = new Uint8Array(memory.buffer,65536+8*n,n);
    seen.set(grid);
    return {ids,cells,seen,run(start,storage) {
      const count = flood(w,h,start,n-storage.length,Math.min(n,limit));
      const areaPx = Math.abs(count);
      const [x0,y0,x1,y1] = box;
      return {cells:storage.subarray(0,areaPx),areaPx,bbox:{x0,y0,x1,y1},over:count<0};
    }};
  } catch { return null; }
}
