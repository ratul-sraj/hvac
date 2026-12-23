// Check a running staging or production site without submitting any client data.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const base=new URL(process.argv[2]||'http://127.0.0.1:4182/');
const jsFiles=fs.readdirSync(new URL('../js/',import.meta.url),{withFileTypes:true})
  .filter(entry=>entry.isFile()&&entry.name.endsWith('.js'))
  .map(entry=>'js/'+entry.name).sort();
const upload='app.html?view=import';
for(const file of ['index.html','app.html',upload,'css/studio.css',...jsFiles]){
  const result=await fetch(new URL(file,base),{cache:'no-store',signal:AbortSignal.timeout(15000)});
  assert.equal(result.status,200,file);
  const text=await result.text();
  if(file==='index.html'){
    const hero=text.match(/<a\b[^>]*\bid="hero-cta"[^>]*>([^<]*)<\/a>/i);
    assert.equal(hero?.[1].trim(),'Upload Floor Plan','Missing homepage upload action');
    assert.ok(hero[0].includes('href="'+upload+'"'),'Homepage upload must open Import');
  }else if(file==='app.html'||file===upload){
    if(file===upload)assert.equal(new URL(result.url).searchParams.get('view'),'import','Redirect lost import view');
    assert.match(text,/<input\b[^>]*\bid="fileInput"[^>]*>/i,'Missing calculator file picker');
    assert.ok(text.includes('css/studio.css')&&text.includes('js/app.js'),file);
  }else{
    const expected=fs.readFileSync(new URL('../'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
    assert.ok(text.replaceAll('\r\n','\n')===expected,'Unexpected release contents for '+file);
  }
  console.log('PASS',file);
}
