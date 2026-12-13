import assert from 'node:assert/strict';
import {readComments,postComment,reviewKey} from '../js/team-review.js';
const contents=new Map();
const folder={
  async getFileHandle(name){return {async createWritable(){
    let data;
    return {write(s){data=s},close(){contents.set(name,data)}};
  }}},
  async *entries(){for(const [name,data] of contents)yield [name,{kind:'file',getFile:async()=>({size:data.length,text:async()=>data})}]}
};
const project={name:'Team'}, rooms=[{id:'a',name:'Office'},{id:'b',name:'Office'}];
const key=await reviewKey(project,rooms);
assert.equal(key,await reviewKey(project,[...rooms].reverse()));
assert.notEqual(key,await reviewKey({name:'Other'},rooms));
await Promise.all(['One','Two'].map(author=>postComment(folder,key,rooms[0],author,'Check area')));
assert.equal(contents.size,2);
assert.equal((await readComments(folder,key,rooms)).notes.length,2);
assert.equal((await readComments(folder,'other',rooms)).notes.length,0);
contents.set('loadlens-'+key+'-incomplete.json','{');
assert.equal((await readComments(folder,key,rooms)).skipped,1);
await assert.rejects(postComment(folder,key,rooms[0],'','msg'));
assert.equal(contents.size,3);
console.log('PASS concurrent comments, isolation, invalid and incomplete files');
