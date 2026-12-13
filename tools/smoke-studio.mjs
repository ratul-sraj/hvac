// Check a running staging or production site without submitting any client data.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const base=new URL(process.argv[2]||'http://127.0.0.1:4182/');
const jsFiles=fs.readdirSync(new URL('../js/',import.meta.url),{withFileTypes:true})
  .filter(entry=>entry.isFile()&&entry.name.endsWith('.js'))
  .map(entry=>'js/'+entry.name).sort();
for(const file of ['app.html','css/studio.css',...jsFiles]){
  const result=await fetch(new URL(file,base),{cache:'no-store',signal:AbortSignal.timeout(15000)});
  assert.equal(result.status,200,file);
  const text=await result.text();
  if(file==='app.html'){
    assert.ok(text.includes('css/studio.css')&&text.includes('js/app.js'),file);
  }else{
    const expected=fs.readFileSync(new URL('../'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
    assert.ok(text.replaceAll('\r\n','\n')===expected,'Unexpected release contents for '+file);
  }
  console.log('PASS',file);
}
