import assert from 'node:assert/strict';
import places from '../js/world-places.js';
import {normalize,stationFor,screening,estimate} from '../js/world-weather.js';
assert.equal(Object.keys(places).length,250);
let count=0;
for(const [country,rows] of Object.values(places)){
  assert.ok(country);
  for(const [name,,lat,lon] of rows){
    assert.ok(name && Math.abs(lat)<=90 && Math.abs(lon)<=180);
    count++;
  }
}
assert.ok(count>34000);
assert.equal(normalize('São Paulo'),'sao paulo');
assert.ok(stationFor('United Kingdom','London',places.GB[1]).station);
assert.equal(stationFor('United Kingdom','London',[['London'],['London']]),null);
await assert.rejects(estimate(91,0),/Invalid coordinates/);
const T2M={},T2MWET={},data={properties:{parameter:{T2M,T2MWET}}};
assert.throws(()=>screening(data,2024,2024),/Incomplete/);
for(let i=0;i<8784;i++){
  const key=new Date(Date.UTC(2024,0,1,i)).toISOString().slice(0,13).replace(/[-T]/g,'');
  T2M[key]=i<35?42:i<50?38:30;
  T2MWET[key]=i<35?20:i<50?25:21;
}
const estimateRow=screening(data,2024,2024);
assert.equal(estimateRow.db,38);
assert.equal(estimateRow.wb,25);
assert.ok(estimateRow.indicative);
for(const key of Object.keys(T2MWET).slice(0,15))T2MWET[key]=-999;
assert.equal(screening(data,2024,2024).db,38);
for(const key of Object.keys(T2MWET).slice(35,45))T2MWET[key]=-999;
assert.throws(()=>screening(data,2024,2024),/Incomplete/);
console.log('PASS',count,'locations, station matching, paired weather and incomplete data');
