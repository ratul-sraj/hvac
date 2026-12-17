import assert from 'node:assert/strict';
import {parseText} from '../js/pdfparse.js';
import {calcProject,DEFAULT_PROJECT} from '../js/calc.js';
import {buildReportHtml} from '../js/report.js';
import {review} from '../js/studio-core.js';
const item=(str,y,x=10,page=1)=>({str,x,y,page,h:9,atPdf:{x,y}});
const name=item('BEDROOM 1',10),dims=item('3340mm x 2550mm (10\' 11" x 8\' 4")',21);
const [r]=parseText([name,dims]).rooms;
assert.deepEqual(r.dimensionHint,{length:3.34,width:2.55,area:8.52});
assert.equal(r.area,null);
assert.equal(r.include,false);
assert.equal(calcProject([r]).totals.tr,0);
assert.equal(review([r],calcProject([r]))[0].label,'Check dimensions');
for(const bad of [[name,dims,item('2m x 2m',22)],[name,item('2m x 2m',21,10,2)],[name,item('400mm x 300mm',21)],[name,item('4m x 5m',21,100)],[item('WINDOW',10),dims],[name,item('4m x 5m',21),item('Office',9)]]){
 assert.ok(parseText(bad).rooms.every(x=>!x.dimensionHint));
}
const report=rooms=>buildReportHtml(DEFAULT_PROJECT,calcProject(rooms),{enforceBasis:false});
assert.match(report([r]),/Partial load/);
const accepted={...r,include:true,area:8.52,areaSource:'dimensions',areaUnknown:false};
assert.match(report([accepted]),/Rectangular estimates/);
assert.doesNotMatch(report([accepted]),/Partial load/);
assert.ok(calcProject([accepted]).totals.tr>0);
console.log('PASS room dimension suggestions and report coverage');
