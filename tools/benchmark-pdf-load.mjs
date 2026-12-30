// Compare local servers running two revisions using the same upload and
// viewport. Supply ports only. No project data is written to disk.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const ports = process.argv.slice(2);
assert.ok(ports.length && ports.every(p=>/^\d+$/.test(p)), 'Pass one or more local server ports');
const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER_BIN || '/usr/bin/chromium',
  protocolTimeout:240000,
});
let reference;
try {
  for (const port of ports) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({width:390,height:844});
    await page.goto('http://localhost:'+port+'/app.html?view=import');
    await page.waitForSelector('#studio');
    const input = await page.$('#fileInput');
    const start = await page.evaluate(()=>performance.now());
    await input.uploadFile('tests/samples/sample-plan.pdf');
    await page.waitForFunction(()=>{
      const {state,planAutoSetupDone}=window.webhvac;
      return planAutoSetupDone.size && state.rooms.length && !state.ui.busy &&
        !state.ui.autoSetupBusy && !state.ui.traceBusy;
    },{timeout:240000});
    const result = await page.evaluate(async start=>{
      const {state,planTraceOutlines}=window.webhvac;
      const snapshot=()=>JSON.stringify(state.rooms.map(r=>[r.name,r.area,r.poly,r.include]));
      const initialMs=Math.round(performance.now()-start);
      const geometry=snapshot();
      const retry=performance.now();
      await planTraceOutlines();
      const retryMs=Math.round(performance.now()-retry);
      return {initialMs,retryMs,geometry,unchanged:geometry===snapshot(),
        rooms:state.rooms.length,outlines:state.rooms.filter(r=>r.poly?.length).length};
    },start);
    const {geometry,...metrics}=result;
    console.log(port,metrics);
    assert.ok(metrics.unchanged && metrics.outlines>0);
    reference ??= geometry;
    assert.ok(geometry===reference, 'Room data changed between revisions');
    await context.close();
  }
} finally {
  await browser.close();
}
