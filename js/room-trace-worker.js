// Each worker handles one candidate. Only compact outlines leave the worker.
import {traceRegionsAsync} from './trace.js';

self.onmessage = async ({data}) => {
  const progress = step => self.postMessage({progress:step});
  try {
    const result = await traceRegionsAsync(data, progress, progress);
    self.postMessage({result});
  } catch (error) {
    self.postMessage({error:error.message || String(error)});
  }
};
