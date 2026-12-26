// Keep the viewer responsive during rasterization and shared-space splitting.
// Local files and restricted browsers can still use the original in-page tracer.
export async function traceCandidate(trace, input, progress, segments = null) {
  if (typeof Worker !== 'undefined') {
    let worker;
    try {
      worker = new Worker(new URL('./room-trace-worker.js', import.meta.url), {type:'module'});
      const result = await new Promise((resolve, reject) => {
        worker.onerror = worker.onmessageerror = () => reject(new Error('Worker unavailable'));
        worker.onmessage = ({data}) => {
          if (data.progress) progress(data.progress);
          else if (data.error) reject(new Error(data.error));
          else resolve(data.result);
        };
        worker.postMessage({input,segments});
      });
      return result;
    } catch (error) {
      console.warn('Retrying room tracing in the viewer', error);
    } finally {
      worker?.terminate();
    }
  }
  if (segments) return trace.pickWallLinesAsync(segments,input,progress);
  return trace.traceRegionsAsync(input, async step => {
    progress(step);
    if (step.done % 6 === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }, progress);
}
