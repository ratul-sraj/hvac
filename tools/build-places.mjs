// Run from repo root with the directory containing extracted GeoNames dump files.
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const read=file=>readFileSync(join(process.argv[2],file+'.txt'),'utf8').split(/\r?\n/).filter(l=>l&&!l.startsWith('#')).map(l=>l.split('\t'));
const regions=new Map(read('admin1CodesASCII').map(([key,name])=>[key,name]));
const countries=Object.fromEntries(read('countryInfo').filter(([id])=>!['CS','AN'].includes(id)).map(([id,,, ,name])=>[id,[name,[]]]));
for(const row of read('cities15000').sort((a,b)=>b[14]-a[14])){
  const [,name,,,lat,lon,,,id,,area]=row;
  countries[id]?.[1].push([name,regions.get(id+'.'+area)||'',+Number(lat).toFixed(3),+Number(lon).toFixed(3)]);
}
const out='// GeoNames cities15000, admin1CodesASCII and countryInfo, CC BY 4.0. https://www.geonames.org/export/\nexport default '+JSON.stringify(countries)+';\n';
writeFileSync('js/world-places.js',out);
console.log(out.length,Object.keys(countries).length,Object.values(countries).flatMap(x=>x[1]).length,Object.values(countries).filter(x=>!x[1].length).map(x=>x[0]));
