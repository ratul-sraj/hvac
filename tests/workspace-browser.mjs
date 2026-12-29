// Browser acceptance tests against an ephemeral preview and disposable browser context.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import puppeteer from 'puppeteer-core';
import {serve} from '../tools/preview.mjs';
const executablePath=[process.env.BROWSER_BIN,'/usr/bin/google-chrome','/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p&&fs.existsSync(p));
assert.ok(executablePath,'Set BROWSER_BIN to an installed Chrome or Edge executable');
const server=serve(0);
await once(server,'listening');
const host='http://127.0.0.1:'+server.address().port;
let browser;
const errors=[];
try{
  browser=await puppeteer.launch({executablePath,headless:true,pipe:true,timeout:18000,protocolTimeout:180000});
  const page=await browser.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(18000);
  await page.setViewport({width:1440,height:960});
  await page.goto(host+'/app.html');
  const click=async sel=>{await page.waitForSelector(sel,{visible:true});await page.click(sel)};
  const nav=async id=>{
    if(await page.evaluate(()=>innerWidth<770))await click('[data-do=toggle]');
    await click('#rail [data-do='+id+']');
  };
  const screenshots=process.env.SNAPSHOT_DIR||'tests/qa/studio';
  fs.mkdirSync(screenshots,{recursive:true});
  async function check(name){
    const dims=await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);
    assert.ok(dims[0]<=dims[1]+1,name+' overflow '+dims);
    await page.screenshot({path:screenshots+'/'+name+'.png'});
    console.log('PASS',name);
  }
  await page.waitForSelector('#welcome',{visible:true});
  await check('start');
  await nav('results');
  assert.equal(await page.$eval('#summaryCards',el=>el.getClientRects().length),0);
  await click('#extra [data-do=manual]');
  assert.equal(await page.$eval('#editArea',el=>el.value),'');
  await click('#editor [data-do=cancel]');
  await nav('rooms');
  await click('#extra [data-do=manual]');
  await page.select('#newRoomType','office');
  await page.type('#editName','Study');
  await page.type('#editArea','12');
  await click('#editor .primary');
  await page.waitForFunction(()=>document.querySelector('#metrics').textContent.includes('12.0'));
  await click('[data-do=undo]');
  await page.waitForSelector('#welcome',{visible:true});
  console.log('PASS empty results, cancel, manual area and undo');
  await click('[data-do=example]');
  await check('overview');
  assert.equal(await page.$eval('#metrics',el=>el.textContent.includes('16.15')),false);
  await nav('review');
  await click('.inspect [data-do=approve]');
  assert.equal(await page.$$eval('#roster [data-pick]',xs=>xs.length),7);
  await click('[data-do=undo]');
  assert.equal(await page.$$eval('#roster [data-pick]',xs=>xs.length),8);
  await click('[data-do=redo]');
  await nav('results');
  await click('#btnBasisConfirmAll2');
  await page.waitForFunction(()=>document.querySelector('#metrics').textContent.includes('16.15'));
  await page.waitForFunction(()=>document.querySelector('#saveFlag').textContent==='Saved locally');
  await click('#simulate');
  await page.waitForSelector('.hourly div:nth-child(24)');
  await click('#resetScenario');
  assert.match(await page.$eval('#impact',el=>el.textContent),/Change 0.00 TR/);
  await nav('folder');
  await click('[data-do=checkpoint]');
  await page.waitForSelector('[data-do=Restore]');
  await nav('reports');
  assert.equal(await page.$eval('[data-do=excel]',el=>el.disabled),false);
  await click('#guide [data-do=tonnageReport]');
  await page.waitForFunction(()=>document.querySelector('#reportFrame').srcdoc.includes('Outstanding room checks'));
  await click('#reportClose');
  await nav('overview');
  await page.reload();
  await page.waitForSelector('.studio-plan');
  for(const width of [760,390]){
    await page.setViewport({width,height:850});
    await check('overview-'+width);
    await click('.roomline[data-pick="0"]');
    await click('dialog [data-do=edit]');
    await check('edit-'+width);
    await click('dialog [data-do=cancel]');
    for(const id of ['design','rooms','reports','folder','import','results','overview']){
      await nav(id);await check(id+'-mobile-'+width);
    }
  }
  const isolated=await browser.createBrowserContext();
  const marketing=await isolated.newPage();
  await marketing.setViewport({width:390,height:844});
  for(const name of ['index','about','method','help']){
    await marketing.goto(host+'/'+name+'.html');
    if(name==='index'){
      await marketing.keyboard.press('Tab');
      assert.ok(await marketing.$('.skip-link:focus'));
      await marketing.keyboard.press('Enter');
      assert.ok(await marketing.$('#main-content:focus'));
    }
    await marketing.focus('.nav-burger');
    await marketing.keyboard.press('Enter');
    await marketing.keyboard.press('Tab');
    assert.ok(await marketing.$('.nav-links a:focus'),name+' menu should receive Tab');
    await marketing.keyboard.press('Escape');
    assert.ok(await marketing.$('.nav-burger[aria-expanded="false"]:focus'));
  }
  await marketing.close();
  console.log('PASS keyboard navigation');
  const pdf=await isolated.newPage();
  let tracedInWorker=false;
  pdf.on('workercreated',worker=>{
    if(worker.url().endsWith('/room-trace-worker.js'))tracedInWorker=true;
  });
  pdf.on('pageerror',e=>errors.push(e.message));
  await pdf.evaluateOnNewDocument(()=>{
    if(window!==top)return;
    window.sampleSteps=[];
    new MutationObserver(records=>{
      for(const {target} of records)if(target.id==='homeDemoProgressBar'){
        window.sampleSteps.push(Number(target.getAttribute('aria-valuenow')));
      }
    }).observe(document,{subtree:true,attributes:true,attributeFilter:['aria-valuenow']});
  });
  await pdf.goto(host+'/app.html?go=1&sample=synthetic');
  await pdf.waitForFunction(()=>document.querySelectorAll('#roomsBody tr[data-idx]').length===80,{timeout:60000});
  // The first rows render before the modal tracing overlay has finished.
  await pdf.waitForSelector('#homeDemoProgress[data-state="done"]',{timeout:180000});
  assert.ok(await pdf.$eval('#homeDemoProgress',el=>el.hidden),'Ready sample must immediately unblock the workspace');
  assert.match(await pdf.$eval('#overviewPane .room-summary',el=>el.innerText),/159 room labels detected/);
  const steps=await pdf.evaluate(()=>window.sampleSteps);
  assert.ok(new Set(steps).size>5 && steps.every((v,i)=>v>=0 && v<100 && (!i || v>=steps[i-1])));
  await pdf.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  assert.equal(await pdf.$eval('#homeDemoProgressBar',el=>getComputedStyle(el,'::after').animationName),'none');
  await pdf.click('#rail [data-do=rooms]');
  await pdf.click('#roomPager [data-shift="1"]');
  assert.equal(await pdf.$$eval('#roomsBody tr[data-idx]',xs=>xs.length),79);
  await pdf.click('#rail [data-do=plan]');
  await pdf.waitForSelector('#planView canvas',{visible:true});
  await pdf.screenshot({path:screenshots+'/drawing.png'});
  assert.ok(tracedInWorker,'Expected the sample to run the background tracer');
  // Seed a controlled boundary on the disposable sheet, then use the actual UI.
  for(const width of [1366,390]){
    await pdf.setViewport({width,height:850});
    await pdf.evaluate(()=>{
      const h=window.webhvac,v=h.plan.viewer.getViewport();
      const poly=[[.2,.2],[.8,.2],[.8,.8],[.2,.8]].map(([u,vv])=>{
        const [x,y]=v.convertToPdfPoint(u*v.width,vv*v.height);
        return {x,y};
      });
      h.state.rooms=[{id:'controlled',name:'Test office',area:80,source:'drawn',
        poly,polyPage:h.plan.page,polyDrawing:h.plan.drawingId,include:true}];
      h.renderAll();
    });
    const openReview=async()=>{
      await pdf.click('[data-do=boundaries]');
      await pdf.waitForSelector('#boundaryReview[open]',{visible:true});
    };
    await openReview();
    await pdf.click('#brSplit');
    const map=await (await pdf.$('#boundaryReview svg')).boundingBox();
    for(const y of [.35,.65])await pdf.mouse.click(map.x+map.width/2,map.y+map.height*y);
    assert.equal(await pdf.$eval('#brApply',el=>el.disabled),false);
    await pdf.screenshot({path:screenshots+'/division-'+width+'.png'});
    await pdf.click('#brApply');
    const count=()=>pdf.evaluate(()=>window.webhvac.state.rooms.length);
    assert.equal(await count(),2);
    assert.ok(await pdf.evaluate(()=>window.webhvac.state.rooms.every(r=>r.pendingMeasurement&&!r.include)));
    await pdf.click('[data-do=undo]');assert.equal(await count(),1);
    await pdf.click('[data-do=redo]');assert.equal(await count(),2);
    await openReview();
    await pdf.click('#brMerge');await pdf.select('#brOther','1');
    await pdf.click('#brApply');assert.equal(await count(),1);
    console.log('PASS room split, undo, redo and merge',width);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS · drawing, paging, review, recovery, reports, responsive views');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
