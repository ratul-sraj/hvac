import {scanBoth} from './page-detection.js';
import * as trace from './trace.js';
self.onmessage=({data:{image,box}})=>self.postMessage(scanBoth(image,box,trace));
