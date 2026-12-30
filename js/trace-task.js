// Same-tab retries only. Include every worker input (including room IDs,
// scale, names and linework), never the filename or a partial drawing hash.
// Store serialized snapshots so edits cannot mutate a later trace.
const recent = new Map();
const maxChars = 4_000_000;
let chars = 0;
let generation = 0;

export function clearTraceCache() {
  recent.clear();
  chars = 0;
  generation++;
}

function taskKey(input, segments) {
  if ((segments || input.segments || []).length + (input.imageLines?.length || 0) > 20000) return null;
  try {
    const key = JSON.stringify({input, segments}, (_, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite geometry');
      return value;
    });
    return key.length <= maxChars / 2 ? key : null;
  } catch { return null; }
}

function remember(key, result) {
  if (!key || !result || recent.has(key)) return;
  const snapshot = JSON.stringify(result);
  const size = key.length + snapshot.length;
  if (size > maxChars) return;
  while (chars + size > maxChars || recent.size >= 12) {
    const oldest = recent.keys().next().value;
    chars -= oldest.length + recent.get(oldest).length;
    recent.delete(oldest);
  }
  recent.set(key, snapshot);
  chars += size;
}

// Keep the viewer responsive during rasterization and shared-space splitting.
// Local files and restricted browsers can still use the original in-page tracer.
export async function traceCandidate(trace, input, progress, segments = null) {
  if (typeof Worker !== 'undefined') {
    const started = generation;
    const key = taskKey(input, segments);
    if (key && recent.has(key)) return JSON.parse(recent.get(key));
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
      if (started === generation) remember(key, result);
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
