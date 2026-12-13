import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readDxf,cadRooms} from '../js/studio-cad.js';
import {parseSchedule} from '../js/schedule.js';

const dxf = entities => `0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
const lw = ['0','LWPOLYLINE','8','Level 1','70','1','10','0','20','0','10','4000','20','0','10','4000','20','3000','10','0','20','3000'].join('\n')+'\n';
const legacy = ['0','POLYLINE','8','Level 1','66','1','70','1',
  '0','VERTEX','10','5000','20','0','0','VERTEX','10','9000','20','0',
  '0','VERTEX','10','9000','20','3000','0','VERTEX','10','5000','20','3000',
  '0','SEQEND'].join('\n')+'\n';
let parsed=readDxf(dxf(lw+legacy));
assert.equal(parsed.paths.length,2);
assert.equal(cadRooms(parsed.paths,.001,0)[0].area,12);
assert.equal(cadRooms(parsed.paths,.001,0)[1].area,12);

const rejected = dxf(legacy.replace('70\n1','70\n9'));
assert.throws(()=>readDxf(rejected),/No closed straight 2D polylines/);
assert.throws(()=>readDxf(dxf(lw.replace('10\n4000','10\n4000\n42\n0.5'))),/No closed straight 2D polylines/);
assert.equal(readDxf(dxf(lw+'0\nLWPOLYLINE\n8\nOpen\n70\n0\n10\n0\n20\n0\n10\n1\n20\n0\n10\n1\n20\n1\n')).ignored,1);

for(const invalid of [legacy.replace('10\n5000','42\n0.5\n10\n5000'), legacy.replace('0\nSEQEND\n',''), lw.replace('70\n1','70\n1\n43\n2')]){
  assert.throws(()=>readDxf(dxf(invalid)),/No closed/);
}

const python=await readFile(new URL('../docs/RevitRooms.py',import.meta.url),'utf8');
assert.match(python,/writer\.writerow\(\["Room Name", "Room Number", "Level", "Area \(m2\)", "Height \(m\)"\]\)/);
assert.match(python,/round\(room\.Area \* 0\.09290304, 3\)/);
assert.match(python,/round\(room\.UnboundedHeight \* 0\.3048, 3\)/);
assert.match(python,/open\(destination, "x"/);
assert.doesNotMatch(python,/def label\(/);

const csv='Room Name,Room Number,Level,Area (m2),Height (m)\r\nLiving Room,01,Ground Floor,25.5,2.8\r\n';
parsed=parseSchedule(csv,{filename:'revit.csv'});
assert.equal(parsed.rooms.length,1);
assert.equal(parsed.rooms[0].name,'Living Room');
assert.equal(parsed.rooms[0].number,'01');
assert.equal(parsed.rooms[0].level,'Ground Floor');
assert.equal(parsed.rooms[0].area,25.5);
assert.equal(parsed.rooms[0].height,2.8);
console.log('CAD/Revit integration checks passed: ASCII lightweight + legacy polyline parsing, safe skips, and schedule schema round-trip');
