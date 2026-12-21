import assert from 'node:assert/strict';
import {buildPayload,diagnosticContext} from '../js/usage.js';
import {eventLogLine} from '../lib/event.js';
const props=diagnosticContext(new TypeError('private.pdf'),'Android Mobile Chrome/130.2');
const event=buildPayload('js_error',{...props,filename:'private.pdf',stack:'secret'},{utm_content:'unique'});
assert.deepEqual(event,{e:'js_error',p:{kind:'type',version:'v2_1',browser:'chrome',device:'mobile'}});
const log=JSON.parse(eventLogLine({...event,utm_source:'unique',p:{...props,kind:'raw',browser:'random'}}));
assert.deepEqual(log,{evt:'usage',e:'js_error',p:{version:'v2_1',device:'mobile'}});
console.log('PASS coarse diagnostics, private strings rejected on client and server');
