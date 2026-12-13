import {review} from './studio-core.js';
import {esc} from './report.js';
// Minimal OOXML package. All user-provided strings are literal inline strings.
function zip(files){
  const end=[],local=[],encoder=new TextEncoder();
  let offset=0;
  const u16=n=>[n&255,n>>>8&255],u32=n=>[...u16(n),...u16(n>>>16)];
  for(const [path,body] of Object.entries(files)){
    const name=encoder.encode(path),data=encoder.encode(body);
    let crc=-1;
    for(const c of data){
      crc^=c;
      for(let i=0;i<8;i++)crc=(crc>>>1)^(crc&1?0xedb88320:0);
    }
    const shared=[...u16(20),...u16(0),...u16(0),...u16(0),...u16(33),...u32(~crc),...u32(data.length),...u32(data.length),...u16(name.length),0,0];
    const head=Uint8Array.from([80,75,3,4,...shared,...name]);
    local.push(head,data);
    end.push(80,75,1,2,20,0,...shared,...Array(10).fill(0),...u32(offset),...name);
    offset+=head.length+data.length;
  }
  const count=Object.keys(files).length;
  const trailer=[80,75,5,6,0,0,0,0,...u16(count),...u16(count),...u32(end.length),...u32(offset),0,0];
  return new Blob([...local,Uint8Array.from(end),Uint8Array.from(trailer)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg='http://schemas.openxmlformats.org/package/2006/relationships';
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.';
const xml=s=>esc(String(s??'').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'')).slice(0,32000);
function sheet(rows){
  const body=rows.map((cells,i)=>`<row r="${i+1}">${cells.map((c,j)=>{
    const ref=String.fromCharCode(65+j)+(i+1);
    return Number.isFinite(c)?`<c r="${ref}" s="2"><v>${c}</v></c>`:
      `<c r="${ref}" s="${i===0?1:0}" t="inlineStr"><is><t>${xml(c)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="2" width="32" customWidth="1"/><col min="3" max="16" width="19" customWidth="1"/></cols><sheetData>${body}</sheetData><autoFilter ref="A1:${String.fromCharCode(64+rows[0].length)}${rows.length}"/></worksheet>`;
}
export function workbook(state,calc,confirmed){
  const t=calc.totals,p=state.project,checks=review(state.rooms,calc);
  const sheets={
    Summary:[['Preliminary estimate','Value'],['Project',p.name],['Basis',confirmed?'Confirmed inputs':'UNCONFIRMED · NOT FOR ISSUE'],['Room checks outstanding',checks.filter(c=>c.needs).length],['Cooling load (TR)',t.tr],['Heat (kW)',t.totalW/1000],['Area (m²)',t.area],['Supply (L/s)',t.supplyOk?t.ls:'—'],['Outdoor air (L/s)',t.oaLs],['Prepared by',p.prepared],['Checked by',p.checked],['Revision',p.revision],['Qualification','Engineering verification required']],
    Rooms:[['Room','Level','Included','Area m²','Load TR','Total W','Room sensible W','Room latent W','Supply L/s','Source','Review status'],
      ...calc.results.map((x,i)=>[x.room.name,x.room.level,x.room.include?'Yes':'No',+x.room.area||0,x.room.include?x.tr:0,x.room.include?x.totalW:0,x.room.include?x.rsh:0,x.room.include?x.rlh:0,x.room.include&&x.supplyOk?x.supplyLs:'—',state.rooms[i].source,checks[i].label])],
    Assumptions:[['Project field','Value'],...Object.entries(p).filter(([k,v])=>['string','number','boolean'].includes(typeof v)&&k!=='logo')]
  };
  const names=Object.keys(sheets);
  const link=(id,type,target)=>`<Relationship Id="rId${id}" Type="${rel}/${type}" Target="${target}"/>`;
  return zip({
    '[Content_Types].xml':`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${mime}styles+xml"/>${names.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="${mime}worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels':`<Relationships xmlns="${pkg}">${link(1,'officeDocument','xl/workbook.xml')}</Relationships>`,
    'xl/workbook.xml':`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${names.map((n,i)=>`<sheet name="${n}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':`<Relationships xmlns="${pkg}">${link(4,'styles','styles.xml')}${names.map((n,i)=>link(i+1,'worksheet','worksheets/sheet'+(i+1)+'.xml')).join('')}</Relationships>`,
    'xl/styles.xml':`<styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF086C68"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ...Object.fromEntries(names.map((k,i)=>['xl/worksheets/sheet'+(i+1)+'.xml',sheet(sheets[k])]))
  });
}
