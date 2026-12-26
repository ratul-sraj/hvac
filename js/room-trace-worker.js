// Each worker handles one candidate. Only compact outlines leave the worker.
import {traceRegionsAsync,pickWallLinesAsync} from './trace.js';

self.onmessage = async ({data}) => {
  const progress = step => self.postMessage({progress:step});
  try {
    const {input,segments}=data;
    const result = segments ? await pickWallLinesAsync(segments,input,progress)
      : await traceRegionsAsync(input,progress,progress);
    self.postMessage({result});
  } catch (error) {
    self.postMessage({error:error.message || String(error)});
  }
};
