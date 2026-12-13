import assert from 'node:assert/strict';
import {createPlanGestures} from '../js/plan-gestures.js';
import {createClimateDetection} from '../js/climate-detection.js';
import {createProjectActions} from '../js/project-actions.js';
import {createPlanTools} from '../js/plan-tools.js';

const noop = () => {};
const planTools = createPlanTools({state:{ui:{}},el:{},createPlanGestures});
assert.ok(planTools && planTools.plan, 'plan tool factory initializes with the real gesture factory');
globalThis.localStorage = {getItem: key => key === 'webhvac.geo.v1'
  ? JSON.stringify({ts:Date.now(),country:'India',city:'Mumbai'}) : null};
globalThis.fetch = async () => { throw Error('Offline'); };
for (const restored of [true, false]) {
  const state = {project:{outDb:42},ui:{}};
  let saves = 0;
  const climate = createClimateDetection({state, el:{}, projInput:()=>({value:'42'}),
    syncProjectInputs:noop, renderAll:noop, saveNow:()=>saves++});
  await climate.autoDetectClimate(restored);
  assert.equal(state.project.outDb, restored ? 42 : 36);
  assert.equal(saves, restored ? 0 : 1);
}
const listeners = {};
const planView = {addEventListener:(event,fn)=>listeners[event]=fn};
globalThis.window = globalThis.document = {addEventListener:noop};
const plan = {viewer:{getViewport:()=>({convertToPdfPoint:(x,y)=>[x,y]})},
  overlay:{el:{getBoundingClientRect:()=>({left:0,top:0})}}};
let cleared = 0;
const gestures = createPlanGestures({plan, state:{ui:{planMode:'shape'}}, el:{planView},
  reserveTotalsBar:noop, clearPendingUndo:()=>cleared++});
gestures.planWireGestures();
listeners.pointerdown({pointerId:1,clientX:10,clientY:10});
assert.ok(gestures.gestureActive());
listeners.pointercancel({pointerId:2});
assert.ok(gestures.gestureActive());
listeners.pointercancel({pointerId:1});
assert.equal(gestures.gestureActive(),false);
assert.equal(cleared,1);
const notices = [];
const actions = createProjectActions({state:{project:{name:'Office / East'}, rooms:[]},
  setStatus:(level,msg)=>notices.push([level,msg])});
assert.equal(actions.safeName(),'Office-East');
actions.exportCsv();
actions.printReport();
assert.deepEqual(notices.map(n=>n[0]),['warn','warn']);
console.log('PASS: plan factory initialization, climates, pointer ownership, cancellation, export guards');
