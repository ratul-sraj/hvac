// Reproducible, allowlisted review bundle. No deployment, account state or user PDFs.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=fileURLToPath(new URL('../',import.meta.url));
const target=path.join(root,'dist','loadlens-review');
fs.mkdirSync(target,{recursive:true});
if(fs.readdirSync(target).length)throw Error('Choose a clean build folder before packaging.');
const files=['index.html','app.html','method.html','about.html','help.html','case-study.html','design-conditions.html','favicon.svg',
  'tools/preview.mjs','samples/level-11-floor-plan.pdf','samples/waller-estate-floor-plan.pdf',
  'tests/samples/sample-plan.pdf','tests/samples/schedule.csv','tests/samples/schedule.xlsx','tests/samples/design-day-cochin.epw',
  'docs/SAMPLE-CREDITS.md','docs/CAD.md','docs/ENGINEERING.md','docs/REVIEW.md','docs/RevitRooms.py','docs/CHANGELOG-2.md'];
for(const dir of ['js','css','img','vendor']){
  for(const name of fs.readdirSync(path.join(root,dir),{recursive:true})){
    const file=path.join(dir,name);
    if(fs.lstatSync(path.join(root,file)).isFile())files.push(file);
  }
}
for(const name of files){
  const out=path.join(target,name);
  fs.mkdirSync(path.dirname(out),{recursive:true});
  fs.copyFileSync(path.join(root,name),out);
}
fs.copyFileSync(path.join(root,'docs/REVIEW.md'),path.join(target,'README.txt'));
fs.writeFileSync(path.join(target,'Start-LoadLens.cmd'),[
  '@echo off','cd /d "%~dp0"','where node >nul 2>nul',
  'if errorlevel 1 (','  echo Node.js 22 or newer is needed to serve the preview.',
  '  pause','  exit /b 1',')','node tools/preview.mjs 4182 --open','pause',''
].join('\r\n'));
fs.writeFileSync(path.join(target,'SHA256SUMS.txt'),files.map(name=>createHash('sha256').update(fs.readFileSync(path.join(target,name))).digest('hex')+'  '+name.replaceAll('\\','/')).join('\n'));
console.log(files.length,'assets in',target);
