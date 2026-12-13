// Local-only, dependency-free renderer for review builds and browser tests.
import http from 'node:http';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.svg':'image/svg+xml','.css':'text/css','.pdf':'application/pdf','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'};
export function serve(port=4182){
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    const name=req.url.split('?')[0].slice(1)||'app.html';
    if([4196,4197,4198,4199,4200].includes(port)&&name==='review-tests.html'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(fs.readFileSync(path.join(root,'tests/review.html')))}
    if(!/^(?:[\w-]+\.(?:html|svg)|(?:css|js|lib|vendor|img|samples|tests\/samples)\/[\w./-]+)$/.test(name)||name.includes('..')||!['GET','HEAD'].includes(req.method))return res.writeHead(404).end();
    const file=path.join(root,name);
    if(!fs.statSync(file,{throwIfNoEntry:false})?.isFile())return res.writeHead(404).end();
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
    if(name.endsWith('.html'))return res.end(fs.readFileSync(file,'utf8').replace('<head>','<head><script>window.isPreview=true</script>'));
    fs.createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  });
  return server.listen(port,'127.0.0.1',()=>{
    const url='http://127.0.0.1:'+server.address().port+'/app.html';
    console.log('LoadLens preview · '+url);
    if(process.argv.includes('--open')&&process.platform==='win32'){
      spawn('explorer.exe',[url],{windowsHide:true}).on('error',()=>console.log('Open the URL above.'));
    }
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))serve(Number(process.argv[2]||4182));


