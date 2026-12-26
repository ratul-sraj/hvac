import assert from 'node:assert/strict';
import {scoreRooms} from '../../tools/room-score.mjs';

const box=(x,w)=>({rings:[[{x,y:1},{x:x+w,y:1},{x:x+w,y:2},{x,y:2}]]});
const left=Array.from({length:10},(_,i)=>i);
const right=left.map(i=>i+10);
const grade=pred=>scoreRooms([left,right],pred,20,2);
assert.deepEqual(grade([]),[2,0,0,0,0,0,0]);
assert.deepEqual(grade([box(0,10),box(10,10)]),[2,2,2,2,2,0,1]);
assert.deepEqual(grade([box(0,10),box(0,10)]),[2,2,1,1,1,0,0]);
assert.deepEqual(grade([box(0,20)]),[2,1,1,0,0,1,0]);
assert.deepEqual(grade([box(0,11)]),[2,1,1,1,1,0,0]);
assert.deepEqual(grade([box(0,4)]),[2,1,0,0,0,0,0]);
console.log('PASS room scoring, one-to-one matches, merges and thresholds');
