import {openRoomReview} from './room-review.js';
import {teamReview} from './team-review.js';
import {linkDraft,noteChanges} from './studio-share.js';
import {checkReferences} from './studio-validation.js';
import {mountSheet,paintSheet,sheetRegions,cadRegions} from './studio-map.js';
import {readDxf,cadRooms} from './studio-cad.js';
import {checkpoint,versions,getFile,removeVersion,thumbnail} from './studio-projects.js';
import {workbook} from './studio-export.js';
import {office,review,signature,historyStack,comparison} from './studio-core.js';
import {calcProject,DEFAULT_PROJECT,SPACE_TYPES} from './calc.js';
import {esc,breakdown} from './report.js';
import {reconcileGrossArea} from './reconcile.js';
const $=s=>document.querySelector(s);
const icons={
  overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  import:'M12 16V3m-5 5 5-5 5 5M3 14v6h18v-6',
  plan:'M3 3h18v18H3z M3 13h8V3m0 6h10m-7 12v-7h7',
  rooms:'M3 4h18v16H3zM3 9h18M3 14h18M9 4v16',
  design:'M3 6h5m4 0h9M3 17h10m4 0h4M8 3v6h4V3zM13 14v6h4v-6z',
  results:'M3 3v18h18M8 16v-5m5 5V5m5 11V9',
  reports:'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h6',
  folder:'M2 6V4h8l2 3h10v13H2zM2 10h20',
  moon:'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z',
  help:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9c0-4 7-3 6 0 0 2-3 2-3 5m0 3v.1',
  left:'M10 6 4 12l6 6M4 12h10a6 6 0 0 1 6 6',
  right:'M14 6l6 6-6 6m6-6H10a6 6 0 0 0-6 6',
  menu:'M3 5h18M3 12h18M3 19h18',
  arrow:'M4 12h16m-6-6 6 6-6 6',
  down:'M12 3v13m-5-5 5 5 5-5M3 17v4h18v-4',
  expand:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  review:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 6-7',
  add:'M12 4v16M4 12h16'
};
function icon(id){return `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[id]}"/></svg>`}
const fmt=(n,d=1)=>Number(n||0).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const button=(id,label,ic='',cls='')=>`<button type="button" class="action ${cls}" data-do="${id}" aria-label="${label}" title="${label}">${ic?icon(ic):''}<span>${label}</span></button>`;
const views={overview:'Overview',import:'Import',plan:'Drawings',rooms:'Rooms',review:'Review',design:'Design',results:'Results',reports:'Reports',folder:'Projects'};
const nav=(id)=>button(id,views[id],id,'navitem');
function diagram(rooms,calc,pick,mode='heat',mini=false){
  const max=Math.max(...calc.results.map(r=>r.room.include?r.tr:0),.01);
  const colors=['#daf3ee','#afe4da','#76cebf','#39b8aa','#128f87'];
  const blocks=rooms.map((r,i)=>{
    if(!Array.isArray(r.diagram)||r.diagram.length!==4||!r.diagram.every(Number.isFinite))return '';
    const [x,y,w,h]=r.diagram.map(n=>n*22);
    const z=calc.results[i],hot=z.room.include?Math.min(4,Math.floor(z.tr/max*5)):0;
    const color=mode==='review'?(r.verified===signature(r)?'#ace4d5':'#ffe7be'):colors[hot];
    return `<g transform="translate(${x} ${y})" ${mini?'':`data-pick="${i}" role="button" tabindex="0" aria-label="${esc(r.name)}"`}>
      <rect width="${w}" height="${h}" fill="${!z.room.include?'#e7eaed':color}" stroke="#28485b" stroke-width="3"/>
      <path d="M12 ${h}h21" stroke="#f8ffff" stroke-width="4"/>
      <path d="M12 ${h}v-21a21 21 0 0 1 21 21" stroke="#44677a" stroke-width="1" fill="none"/>
      <path d="M${w*.3} 0h${w*.4}" stroke="white" stroke-width="2"/>
      <g fill="${mode==='heat'&&hot===4?'white':'#12344a'}" text-anchor="middle">
      <text x="${w/2}" y="${h/2-3}" font-size="15" font-weight="600">${esc(String(r.name).slice(0,16))}</text>
      <text x="${w/2}" y="${h/2+17}" font-size="13">${z.room.include?fmt(z.tr,2)+' TR':'Excluded'}</text></g>
      ${i===pick?`<rect x="4" y="4" width="${w-8}" height="${h-8}" stroke="#164ef2" stroke-width="4" fill="none"/>`:''}</g>`;
  }).join('');
  return `<svg class="studio-plan" viewBox="-25 -28 666 364" aria-label="Illustrative office layout">${blocks}<path d="M0 -9H616M0 -14v10m616-10v10M-10 0v308m-5 0h10M-15 0h10" stroke="#8ea7b3"/></svg>`;
}
export function studio(api){
  const {state:s,plan,currentCalc,renderAll,saveNow,saveSoon,syncProjectInputs,openDetail,closeDetail}=api;
  const root=document.createElement('div');
  root.id='studio';
  const main=$('main.wrap');
  const sections={design:$('#projectPanel'),plan:$('#planCard'),import:$('#uploadHead').closest('section'),results:$('#sumHead').closest('section'),rooms:$('#roomsHead').closest('section'),reports:$('#fileHead').closest('section')};
  const sample=office(),preview=diagram(sample,calcProject(sample,DEFAULT_PROJECT),-1,'heat',true);
  root.innerHTML=`<aside id="rail">
    <a class="ll-brand" href="index.html" title="LoadLens home"><svg viewBox="0 0 36 36" width="34" height="34" fill="none" stroke="#69e1cc" stroke-width="3.4"><path d="M4 11 18 4l14 7-14 7zM4 18l14 7 14-7M4 25l14 7 14-7"/></svg><b>LoadLens</b></a>
    <nav aria-label="Workspace"><small>Workspace</small>${['overview','import','plan','rooms','review'].map(nav).join('')}
    <small>Analysis</small>${['design','results','reports'].map(nav).join('')}</nav>
    <div class="rail-foot">${nav('folder')}${button('theme','Theme','moon','navitem')}<a class="action navitem" href="help.html" target="_blank">${icon('help')}<span>Help</span></a></div>
  </aside>
  <div id="desk">
    <header id="deskbar">${button('toggle','Toggle navigation','menu','square')}<div id="projectTitle"></div><span id="saveFlag" role="status">${api.homeDemo?'Temporary demo':'Local draft'}</span>
    <div class="spacer"></div>${button('undo','Undo','left','square')}${button('redo','Redo','right','square')}${button('reports','Export','down','primary')}</header>
    <nav id="miniNav" aria-label="Quick access">${['overview','plan','rooms','review','results'].map(id=>button(id,views[id],id)).join('')}</nav>
    <div id="page">
    <div id="heading"><div><div class="overline" id="place"></div><h1 id="title"></h1></div><div class="spacer"></div><div id="actions"></div></div>
    <div id="demoNotice" class="paper" role="note" ${api.homeDemo?'':'hidden'}><strong>Temporary sample.</strong> Changes stay in this demo and do not replace your saved work. Reloading starts a fresh sample. To keep a copy, open Projects and choose Save version, or export the project. <a href="app.html">Return to my draft</a>.</div>
    <section id="guide" class="paper" aria-label="Calculation progress"></section><section class="paper prompt" id="pageScan" role="status" hidden></section><div id="gate"></div><div id="metrics"></div>
    <section id="welcome" class="paper"><div class="intro"><span class="overline">Start a project</span><h2>Calculate cooling loads<br>from your floor plan.</h2>
    <p>Import a drawing or room schedule, review the rooms and export your estimate.</p>
    <div class="line">${button('upload','Upload Floor Plan','import','primary')}${button('manual','Add room','add')}</div>
    <p class="fine">PDF, CSV, TSV or XLSX · Drop files here</p></div>
    <div id="example"><div class="line"><strong>Office floor</strong><span class="spacer"></span><span>8 rooms</span></div>${preview}${button('example','Explore sample project','arrow')}<a href="sample-report.html" target="_blank" rel="noopener">Read sample report ↗</a></div></section>
    <div id="starts"><h2>More ways to start</h2><div class="startlist">${[['tower','Office drawing','Multi-room PDF','plan'],['house','House plan','Residential PDF','folder'],['open','Open project','LoadLens JSON','reports']].map(([k,t,d,i])=>`<button data-do="${k}" class="paper">${icon(i)}<div><b>${t}</b><small>${d}</small></div>${icon('arrow')}</button>`).join('')}</div></div>
    <section id="recent" class="paper"><div class="line"><strong>Local projects</strong><span class="spacer"></span>${button('fresh','Start New Project','add')}</div><div id="recentList"></div></section>
    <section id="overviewPane"></section>
    <div id="sections"></div>
    <section id="extra"></section>
    <footer id="studioFoot">Preliminary estimates · Verify design inputs and results with a qualified HVAC engineer. <a href="method.html" target="_blank">Calculation method</a></footer>
    </div></div><dialog id="studioModal"></dialog><div id="snack" role="status" hidden></div>`;
  document.body.insertBefore(root,main);
  root.querySelector('#sections').append(main);
  for(const [key,el] of Object.entries(sections)){
    el.dataset.section=key;
    const title=el.querySelector('h2');
    title.textContent=title.textContent.replace(/^\d+\. /,'');
  }
  document.body.classList.add('studio-active');

  let hist=historyStack(),worker=null;
  let lastGuide='';
  let view='overview',pick=0,mode='heat',filter='needs',term='',limit=60,prevCount=s.rooms.length;
  let timer;
  if(api.restored)$('#saveFlag').textContent='Restored locally';
  root.addEventListener('click',e=>{
    if(e.target.closest('#page')&&!e.target.closest('[data-do="toggle"]'))root.classList.remove('show-nav');
  });
  window.addEventListener('ll-message',e=>{
    if(view!=='import'&&view!=='plan'&&e.detail.kind==='err')tell(e.detail.msg);
  });
  function tell(msg){clearTimeout(timer);$('#snack').hidden=false;$('#snack').textContent=msg;timer=setTimeout(()=>$('#snack').hidden=true,4200)}
  function snapshot(){return JSON.stringify({project:s.project,rooms:s.rooms})}
  function remember(){
    hist.record(snapshot());
    for(const k of ['undo','redo'])root.querySelector('[data-do="'+k+'"]').disabled=!hist[k];
  }
  function go(id){
    if(worker){worker.terminate();worker=null}
    view=id;pick=Math.min(Math.max(0,pick),Math.max(0,s.rooms.length-1));limit=60;
    root.classList.remove('show-nav','focus-plan');
    document.body.dataset.view=view;
    if(!api.homeDemo)try{sessionStorage.setItem('ll.view',id)}catch{}
    paint();
    window.scrollTo(0,0);
    if(view==='plan')requestAnimationFrame(async()=>{
      if(plan.loaded)await api.planFitWidth();
      if(s.ui.openId)await api.planRevealRoom(s.ui.openId);
    });
  }
  function rows(calc,checks){
    const hits=checks.filter(c=>(filter==='all'||(filter==='needs'?c.needs:filter===c.status))&&
      [s.rooms[c.index].name,s.rooms[c.index].level,s.rooms[c.index].number].join(' ').toLowerCase().includes(term.toLowerCase()));
    return `<div class="room-list"><div class="roomline labels"><b>Room</b><span>Area m²</span><span>Load TR</span><span>Status</span></div>${hits.slice(0,limit).map(({index:i,label,status})=>{
      const r=calc.results[i];
      return `<button data-pick="${i}" class="roomline ${i===pick?'chosen':''}"><b>${esc(r.room.name)}<small>${esc(s.rooms[i].level||'No level')} · ${esc(s.rooms[i].source||'Manual')}</small></b><span>${r.room.area>0?fmt(r.room.area):'—'}</span><span>${r.room.include?fmt(r.tr,2):'—'}</span><span class="tag ${status}">${label}</span></button>`;
    }).join('')||'<p class="quiet">No matching rooms. Change the filter or search.</p>'}${hits.length>limit?button('more','Show more'):''}</div>`;
  }
  function inspector(calc,checks){
    const r=calc.results[pick],raw=s.rooms[pick],c=checks[pick];
    if(!r)return '';
    const factors=breakdown(r).filter(x=>x.w>0).sort((a,b)=>b.w-a.w);
    return `<article class="paper inspect"><div class="line"><span class="overline">Room details</span><span class="spacer"></span><span class="tag ${c.status}">${c.label}</span></div>
    <h2>${esc(r.room.name)}</h2><div class="quiet">${esc(raw.level||'Unspecified')} · ${fmt(r.room.area)} m² · ${esc(raw.source||'Manual')}</div>
    <div class="roomtr">${fmt(r.tr,2)} <small>TR</small> <span>${fmt(r.totalW,0)} W</span></div>
    ${r.room.include?'':'<p>Excluded from project totals</p>'}
    <div class="split"><b>Load components</b><small>Watts</small></div>
    ${factors.slice(0,6).map(x=>`<div class="barlabel"><span>${esc(x.label)}</span><b>${fmt(x.w,0)}</b></div><div class="track"><div style="width:${100*x.w/factors[0].w}%"></div></div>`).join('')}
    <p class="quiet">${r.warnings.map(esc).join(' ')} ${esc(raw.reviewNote)}</p>
    <div class="line">${button('edit','Edit room')}${button('detail','Breakdown')}${plan.loaded?button('locate','Locate on plan','plan'):''}</div>
    ${raw.pendingMeasurement?button('edit',raw.source==='ocr'?'Review OCR':'Review outline','add','primary wide'):c.status==='check'&&!r.warnings.length?button('approve','Mark reviewed','review','primary wide'):c.status==='missing'?button('edit',raw.dimensionHint?'Review dimensions':'Enter area','add','primary wide'):c.status==='ok'?button('unverify','Reopen review') :''}
    </article>`;
  }
  let scanSummary=null;
  function paintScan(){
    const panel=$('#pageScan'),info=scanSummary;
    panel.hidden=!info||!['overview','import','review'].includes(view);
    $('#guide').classList.toggle('reviewing-outlines',!!info?.total&&!panel.hidden);
    const retry=$('[data-do=tryWalls]');
    if(retry)retry.hidden=!!info?.total;
    if(!info)return;
    const text=info.busy?'Checking room boundaries on page '+info.page+'…':
      `<strong>Page ${info.page} · ${info.total} suggested ${info.total===1?'outline':'outlines'}</strong>
       <p>${info.located?info.located+' room labels · '+info.missing+' still unmatched':'No room labels to match'}</p>
       ${info.total?`<p>Both scans agree on ${info.agreed} of ${info.total} outlines. ${info.agreed<info.total?'Check the others for missing walls and merged rooms.':''}</p>`:''}
       ${info.withheld?'<p>Some outlines may span multiple rooms. We left them out of the suggestions. Check the drawing and trace missing rooms separately.</p>':''}
       ${info.total?'Verify scale and edges before assigning. These suggestions do not affect totals.':'Use the drawing to check any missing rooms.'}
       <div class="line">${info.total?button('reviewScan','Review outlines','plan','primary'):button('plan','Open drawing','plan')}</div>`;
    if(panel.dataset.content!==text){panel.innerHTML=text;panel.dataset.content=text}
  }
  window.addEventListener('ll-page-scan',e=>{scanSummary=e.detail;paintScan()});
  function paint(){
    paintScan();
    if(!s.rooms.length&&view==='review'&&!$('#newRoomType'))$('#studioModal').close();
    const calc=currentCalc(),t=calc.totals,n=s.rooms.length;
    const detected=s.rooms.filter(r=>r.at&&Number.isFinite(Number(r.at.x))&&Number.isFinite(Number(r.at.y)));
    const detectedAreas=detected.filter(r=>Number(r.area)>0&&!r.areaUnknown).length;
    const outlined=detected.filter(r=>Array.isArray(r.poly)&&r.poly.length>2).length;
    const missingDetectedAreas=Math.max(0,detected.length-detectedAreas);
    const checks=review(s.rooms,calc),count=checks.filter(c=>c.needs).length;
    if(pick>=n)pick=0;
    const empty=!n&&view==='overview',overview=view==='overview',reviewing=view==='review',hasPlan=!sections.plan.classList.contains('hidden');
    const needsRooms=!n&&['rooms','results','review'].includes(view);
    for(const [key,el] of Object.entries(sections))el.hidden=key!==view||needsRooms;
    $('#detailPanel').hidden=!['rooms','plan'].includes(view);
    $('#recent').hidden=!overview||api.homeDemo;
    $('#welcome').hidden=$('#starts').hidden=!empty;
    $('#overviewPane').hidden=!((overview||reviewing)&&n);
    $('#extra').innerHTML='';
    for(const item of root.querySelectorAll('#rail [data-do],#miniNav [data-do]'))item.setAttribute('aria-current',item.dataset.do===view?'page':'false');
    $('#projectTitle').textContent=s.project.name||'Untitled project';
    $('#rail [data-do="review"] span').textContent=count?'Review · '+count:'Review';
    const locationLabel=[s.project.city,s.project.country].filter(v=>v&&v!=='Custom').join(' / ');
    $('#place').textContent=locationLabel;
    $('#place').hidden=!locationLabel;
    $('#title').textContent=empty?'New project':views[view];
    $('#actions').innerHTML=overview&&api.homeDemo
      ? '<a class="action primary" href="app.html?view=import">Upload Floor Plan</a>'
      : (overview&&n)||view==='import'?button('upload','Upload Floor Plan','import','primary')
      : view==='folder'?button('checkpoint','Save version','add','primary'):view==='rooms'&&n?button('manual','Add room','add','primary'):'';
    const metrics=t.units==="ip"?[["Cooling load",fmt(t.tr,2),"TR"],["Total heat",fmt(t.totalBtuh,0),"BTU/h"],["Supply air",t.supplyOk?fmt(t.cfm,0):"—","CFM"],["Conditioned area",fmt(t.areaSqft),"ft²"],["Included rooms",t.rooms,"/ "+n]]:[['Cooling load',fmt(t.tr,2),'TR'],['Total heat',fmt(t.totalW/1000,2),'kW'],['Supply air',t.supplyOk?fmt(t.ls,0):'—','L/s'],['Conditioned area',fmt(t.area),'m²'],['Included rooms',t.rooms,'/ '+n]];
    const ready=api.basisGate().ok;
    const guide=$('#guide');
    guide.hidden=!['overview','results','import','reports'].includes(view);
    const usable=t.rooms>0&&t.tr>0, missing=s.rooms.filter(r=>r.areaUnknown||!(r.area>0)).length;
    const step=!n?(hasPlan?1:0):!usable?1:!ready?2:view==='reports'?4:3;
    const guideMarkup=`<ol>${['Upload','Rooms','Design','Tonnage','Report'].map((name,i)=>
      `<li ${i===step?'aria-current="step"':''}>${i+1} ${name}</li>`).join('')}</ol>
      ${n?`<p>Rooms with an area · ${n-missing} of ${n}. ${missing?missing+' missing. ':''}${n-t.rooms} excluded from the load. Check room sizes and scale before using the estimate.</p>
      <div class="line">${button('review','Review rooms ('+count+')','review',usable?'':'primary')}
      ${usable&&ready?button('tonnageReport','Generate Tonnage Report','reports','primary'):''}</div>`:hasPlan?'Check the drawing scale and find room outlines or enter areas manually.':''}`;
    // Keep focused buttons mounted across autosave refreshes.
    if(guideMarkup!==lastGuide){guide.innerHTML=guideMarkup;lastGuide=guideMarkup;}
    $('#gate').hidden=ready||!n||view==='design'||view==='results';
    $('#gate').innerHTML=button('basis','Review assumptions','design',usable?'primary':'')+'<span>Check the climate, indoor temperature and building materials. Confirm the design assumptions to see cooling capacity in tons.</span>';
    if(!ready)metrics.splice(0,3,['Room checks',count,'remaining']);
    $('#metrics').classList.toggle('compact',!ready);
    $('#metrics').hidden=!n;
    $('#metrics').innerHTML=metrics.map(([k,v,u])=>`<div><small>${k}</small><b>${v} <span>${u}</span></b></div>`).join('');
    if(!$('#overviewPane').hidden){
      const detectionSummary=overview&&detected.length?`<article class="paper room-summary" role="status">
        <div><strong>${detected.length} room labels detected</strong><span> · ${outlined} outlined · ${detectedAreas} have an area · ${t.rooms} included in the cooling load</span></div>
        ${missingDetectedAreas?`<p>${missingDetectedAreas} detected labels still have no area, so those rows do not add to the load. Enter an area in Rooms, or use Fill areas when the drawing has room outlines.</p>`:'<p>Every detected label has an area available.</p>'}
      </article>`:'';
      const mapped=overview&&!hasPlan&&s.rooms.some(r=>r.diagram);
      const showSheet=overview&&(hasPlan||s.rooms.some(r=>r.cadOutline));
      const map=mapped?`<article class="paper map"><div class="line"><h2>Office floor</h2><div class="spacer"></div>${button('color',mode==='heat'?'Show review':'Show loads')}</div><div class="gridpaper">${diagram(s.rooms,calc,pick,mode)}</div>
        <div class="mapkey">Illustrative layout · ${mode==='heat'?'<span class="ramp"></span> Low to high TR':'Amber · Needs review &nbsp; Mint · Reviewed'}</div></article>`:'';
      const grossCheck=reconcileGrossArea(s.rooms,s.project.grossFloorArea);
      const grossHtml=overview?`<article class="paper"><h2>Gross floor area check</h2><label>Gross floor area (m²) <input id="grossFloorArea" type="number" min="0" step="any" value="${esc(s.project.grossFloorArea||'')}"></label><p>${grossCheck.gross==null?'Enter the project gross floor area to compare it with all known room areas.':`${fmt(grossCheck.measured,1)} m² in ${grossCheck.includedCount} included rooms · ${fmt(grossCheck.excluded,1)} m² in ${grossCheck.excludedCount} excluded rooms. ${grossCheck.missingCount} labels have no area. ${grossCheck.excess>0?`Measured rooms exceed the entered gross area by ${fmt(grossCheck.excess,1)} m².`:`Unaccounted area · ${fmt(grossCheck.difference,1)} m².`} Walls, circulation and services may explain a difference. Check for duplicated rooms.`}</p></article>`:'';
      $('#overviewPane').innerHTML=`${detectionSummary}${grossHtml}<div class="board"><div>${map}${showSheet?`<div class="paper line jump">${hasPlan?button("plan","Open drawing","plan")+button("focus","Full screen","expand"):""}${button("color",mode==="heat"?"Show review":"Show loads")}</div>`:''}
        <article class="paper register"><div class="line"><h2>${reviewing?'Review queue':'Room schedule'}</h2><span class="spacer"></span>${reviewing?button('next','Next issue','arrow'):button('rooms','Edit table','rooms')}</div>
        <div class="line filters"><input id="studioFind" type="search" placeholder="Search rooms or levels" aria-label="Search rooms or levels"><select id="studioFilter" aria-label="Review status">
        ${Object.entries({all:'All rooms',needs:'Needs review',missing:'Area required',check:'Check inputs',ok:'Reviewed',excluded:'Excluded'}).map(([k,v])=>`<option value="${k}" ${filter===k?'selected':''}>${v}</option>`).join('')}</select></div>
        <div id="roster">${rows(calc,checks)}</div></article></div><div class="grip" title="Drag to resize"></div><div>${inspector(calc,checks)}</div></div>`;
      $('#studioFind').value=term;
      $('#studioFind').oninput=e=>{term=e.target.value;$('#roster').innerHTML=rows(calc,checks)};
      $('#studioFilter').onchange=e=>{filter=e.target.value;paint()};
      const grossInput=$('#grossFloorArea'); if(grossInput)grossInput.onchange=e=>{s.project.grossFloorArea=Number(e.target.value)>0?Number(e.target.value):null;saveSoon();paint()};
    }
    if(needsRooms){
      const title=view==='results'?'Add rooms to see your cooling estimate':reviewing?'No rooms to review yet':'Add your first room';
      $('#extra').innerHTML=`<section class="paper prompt"><h2>${title}</h2>
        <p>${hasPlan?'Open Drawings to find rooms on your plan.':'Upload a PDF floor plan or a room list from Excel.'} You can also enter a room by hand using its floor area.</p>
        <div class="line">${hasPlan?button('plan','Open Drawings','plan','primary'):button('upload','Upload Floor Plan','import','primary')}
        ${button('manual','Add room','add')}</div></section>`;
    }
    if(view==='plan'&&!hasPlan)$('#extra').innerHTML=`<div class="paper prompt"><h2>Open a floor plan</h2><p>Import a PDF to draw, measure or select spaces.</p>${button('import','Import files','import','primary')}</div>`;
    const sheet=$('#overviewPane .jump');
    if(overview&&n&&sheet)mountSheet(sheet,hasPlan?$('#planView canvas'):null,s,plan,calc,checks,mode,pick);
    if(view==='folder')library();
    if(view==='reports')reports(calc,checks);
    if(view==='plan'&&hasPlan){
      heat(calc,checks);
      $('#keyInfo').textContent=mode==='heat'?'Cooling load · teal to red, 0 to '+fmt(Math.max(0,...calc.results.map(r=>r.room.include?r.tr:0)),2)+' TR':'Amber · Check inputs   Green · Reviewed   Grey · Excluded';
    }
    if(view==='results'&&n){if(ready&&t.rooms){analysis(calc);sizing(calc)}validation()}
    prevCount=n;
  }
  function restore(data){
    closeDetail();api.clearDeleteUndo();api.clearFillUndo();
    s.project={...DEFAULT_PROJECT,...data.project};s.rooms=structuredClone(data.rooms);s.warnings=[];
    s.ui.q='';s.ui.level='all';$('#filterName').value='';
    syncProjectInputs();renderAll();saveNow();paint();
  }
  function next(){
    const issues=review(s.rooms,currentCalc()).filter(c=>c.needs&&
      (filter==='needs'||filter==='all'||filter===c.status)&&
      [s.rooms[c.index].name,s.rooms[c.index].level,s.rooms[c.index].number].join(' ').toLowerCase().includes(term.toLowerCase()));
    if(!issues.length){tell('No pending checks in this selection');return}
    pick=(issues.find(c=>c.index>pick)||issues[0]).index;
    paint();return true;
  }
  function showInspector(){
    const modal=$('#studioModal');
    modal.innerHTML=button('cancel','Close')+inspector(currentCalc(),review(s.rooms,currentCalc()));
    if(!modal.open)modal.showModal();
  }
  window.addEventListener('ll-add-room',()=>edit(true));
  function edit(creating=false){
    const r=creating?{name:'',source:'manual',level:s.ui.level==='all'?'':s.ui.level}:s.rooms[pick];
    const hint=!(Number(r.area)>0)&&r.dimensionHint;
    if($('#studioModal').open)$('#studioModal').close();
    const modal=$('#studioModal');
    modal.innerHTML=`<form id="editor"><h2>${creating?'Add room':'Edit room'}</h2>
      ${creating?`<label>Room type<select required id="newRoomType"><option value="">Choose a room type</option>
        ${Object.entries(SPACE_TYPES).map(([key,item])=>`<option value="${key}">${esc(item.label)}</option>`).join('')}</select></label>`:''}
      <label>Room name<input required id="editName"></label>
      ${r.areaSource==='scan'?'<p>Experimental scan. Check dimensions against the original drawing before using this area.</p>':''}
      ${r.pendingMeasurement?'<p>Check the highlighted outline and drawing scale. Select Include in total only for confirmed conditioned rooms.</p>':''}
      ${hint?`<p>Printed dimensions · ${esc(hint.length)} × ${esc(hint.width)} m. Check the shape and any recesses. Maximum dimensions can overstate the floor area.</p><button type="button" class="action" id="useDimensions">Use rectangle estimate · ${fmt(Number(hint.area),2)} m²</button>`:''}
      <label>Floor area (m²)<input required type="number" min=".01" step="any" id="editArea"></label>
      ${creating?'<p class="hint">For a rectangular room, multiply length by width. A 4 m × 3 m room is 12 m².</p>':''}
      <label>People · blank uses default<input type="number" min="0" step="1" id="editPeople"></label>
      <label>Reviewer note<input id="reviewNote" maxlength="280"></label><label><input id="editIn" type="checkbox"> Include in total</label>
      <div class="line">${button('cancel','Cancel')}<button class="action primary">${creating?'Add room':'Save changes'}</button></div></form>`;
    $('#reviewNote').value=r.reviewNote||'';$('#editName').value=r.name;$('#editArea').value=r.area||'';$('#editPeople').value=r.people??'';
    $('#editIn').checked=creating||currentCalc().results[pick].room.include;
    if(hint)$('#useDimensions').onclick=()=>{
      $('#editArea').value=Number(hint.area);
      $('#editArea').focus();
    };
    $('#editor').onsubmit=e=>{
      e.preventDefault();
      if(!$('#editName').value.trim())return $('#editName').focus();
      if(creating){
        remember();
        r.type=$('#newRoomType').value;
        r.id=api.newId();
        s.rooms.push(r);
        pick=s.rooms.length-1;
      }
      r.name=$('#editName').value.trim();r.reviewNote=$('#reviewNote').value.trim();
      if(Number(r.area)!==+$('#editArea').value){
        r.area=+$('#editArea').value;
        r.areaTyped=true;delete r.areaFromDrawing;delete r.areaSource;delete r.areaUnknown;
        if(hint && r.area===Number(hint.area)) r.areaSource='dimensions';
      }
      if($('#editPeople').value==='')delete r.people;else r.people=+$('#editPeople').value;
      delete r.pendingMeasurement;r.include=$('#editIn').checked;delete r.verified;modal.close();renderAll();saveNow();
      if(creating)go('overview');
      else paint();
    };
    modal.showModal();
  }
  function heat(calc,checks){
    const map=new Map(s.rooms.map((r,i)=>[String(r.id),i]));
    const max=Math.max(.001,...calc.results.map(r=>r.room.include?r.tr:0));
    for(const g of document.querySelectorAll('#planView [data-room-id]')){
      const i=map.get(g.dataset.roomId),r=calc.results[i],box=g.querySelector('.plan-room-box');
      if(!r||!box)continue;
      box.style.fill=!r.room.include?'#64748b44':mode==='review'?(checks[i].needs?'#ffaf2280':'#00ba9088'):`hsla(${175-155*Math.min(1,r.tr/max)},85%,45%,.44)`;
    }
  }
  function dispatch(id,el){
    if(views[id]){
      if(id==='review'){filter='needs';term='';pick=review(s.rooms,currentCalc()).find(c=>c.needs)?.index??0}
      if(id==='overview'){filter='all';term=''}
      return go(id);
    }
    if(id==='reviewScan'){
      if(s.ui.busy||s.ui.autoSetupBusy||s.ui.traceBusy)return tell('Finish processing the plan before review.');
      clearRecovery();go('plan');
      const scan=$('#findPageRooms');
      scan.scrollIntoView({block:'center'});if(!scan.hidden)scan.click();
      return;
    }
    if(id==='tonnageReport'&&api.basisGate().ok&&currentCalc().totals.tr>0){
      go('reports');$('#btnPrint2').click();return;
    }
    if(id==='basis'){go('design');$('#basisBlock').open=true;$('#basisBlock').scrollIntoView({block:'start'})}
    if(id==='sendcopy')$('#btnSave').click();
    if(id==='theme'){document.body.classList.toggle('night');try{localStorage.setItem('ll.night',document.body.classList.contains('night')?'1':'0')}catch{}}
    if(id==='toggle'){
      root.classList.toggle(innerWidth<770?'show-nav':'collapsed');
      if(view==='plan')requestAnimationFrame(api.planFitWidth);
    }
    if(id==='undo'||id==='redo'){remember();const data=hist.go(id==='undo'?-1:1);if(data)restore(data)}
    if(id==='manual')return edit(true);
    if(id==='upload'||id==='tower'||id==='house'||id==='open'){
      go(id==='open'?'reports':'import');
      $({upload:'#fileInput',tower:'#btnSample',house:'#btnSampleHouse',open:'#btnOpen'}[id]).click();
    }
    if(id==='example'&&!s.rooms.length){restore({rooms:office(),project:{...s.project,name:'Harbour House · Office sample'}});go('overview')}
    if(id==='more'){limit+=60;paint()}
    if(id==='next'){if(next()&&innerWidth<=950)showInspector()}
    if(id==='boundaries')openRoomReview(api,{remember,tell,edit:i=>{pick=i;edit()}});
    if(id==='color'){mode=mode==='heat'?'review':'heat';paint()}
    if(id==='focus'){if(view!=='plan')go('plan');root.classList.toggle('focus-plan');requestAnimationFrame(api.planFitWidth)}
    if(id==='edit')edit();
    if(id==='cancel')$('#studioModal').close();
    if(id==='approve'||id==='unverify'){
      $('#studioModal').close();const r=s.rooms[pick];if(id==='approve')r.verified=signature(r);else delete r.verified;
      saveNow();paint();if(view==='review'&&id==='approve'&&next()&&innerWidth<=950)showInspector();
    }
    if(id==='locate'){
      $('#studioModal').close();go('plan');$('#planModeSelect').click();openDetail(s.rooms[pick].id,{keepView:true});
    }
    if(id==='detail'){
      $('#studioModal').close();go('rooms');
      api.ensureTableRoom(pick,true);
      openDetail(s.rooms[pick].id);
    }
    if(id==='fresh'||id==='checkpoint'||el?.dataset.record)projectAction(id,el);
    if(id==='excel'||id==='scenario')extended(id);
  }
  root.addEventListener('click',e=>{
    const a=e.target.closest('[data-do]'),b=e.target.closest('[data-pick]');
    if(a)dispatch(a.dataset.do,a);
    if(b){pick=+b.dataset.pick;paint();if(innerWidth<=950)showInspector()}
  });
  root.addEventListener('keydown',e=>{
    if(['Enter',' '].includes(e.key)&&e.target.matches('svg [data-pick]')){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}))}
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape')root.classList.remove('focus-plan','show-nav');
    if(e.target.closest('input,textarea,select,dialog,[contenteditable]'))return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();dispatch(e.shiftKey?'redo':'undo')}
    if(e.key==='/'&&$('#studioFind')&&!$('#overviewPane').hidden){e.preventDefault();$('#studioFind').focus()}
  });
  $('#welcome').ondragover=e=>e.preventDefault();
  $('#welcome').ondrop=e=>{e.preventDefault();go('import');api.handleFiles(e.dataTransfer.files)};
  $('#planHead').insertAdjacentHTML('afterend',`<div class="line">${button('boundaries','Review boundaries','plan','primary')}${button('focus','Expand / restore','expand')}${button('color','Load / review colors')}</div>`);
  let heatFrame;
  window.addEventListener('ll-overlay',()=>{
    if(view==='plan'&&!heatFrame)heatFrame=requestAnimationFrame(()=>{
      heatFrame=null;
      const c=currentCalc();
      heat(c,review(s.rooms,c));
    });
  });
  let refreshTimer;
  window.addEventListener('ll-replace',()=>{link.disconnect();hist=historyStack();term='';filter='all';pick=0;});
  window.addEventListener('ll-opened',()=>go('overview'));
  window.addEventListener('ll-basis',()=>go('design'));
  window.addEventListener('ll-dirty',()=>{$('#saveFlag').textContent='Saving…'});
  window.addEventListener('ll-save',e=>{
    const ok=e.detail;
    link.queue();
    $('#saveFlag').textContent=ok?(api.homeDemo?'Saved in this demo':'Saved locally'):'Save failed · Export JSON';
    $('#saveFlag').classList.toggle('failed',!ok);
    remember();
    if(s.rooms.length!==prevCount&&s.rooms.length>0&&['import','overview'].includes(view)&&!s.ui.busy){filter='all';go('overview')}
    else if(!root.querySelector('#extra :focus,#studioFind:focus'))paint();
  });
  window.addEventListener('ll-render',()=>{
    clearTimeout(refreshTimer);
    refreshTimer=setTimeout(()=>{
      if(!prevCount&&s.rooms.length&&['overview','import'].includes(view)){filter='all';go('overview')}
      else if(!root.querySelector('#extra :focus,#studioFind:focus'))paint();
    },120);
  });
  window.addEventListener('pagehide',()=>{if($('#saveFlag').textContent==='Saving…')saveNow()});
  
  let linkStatus='Not linked';
  const link=linkDraft(snapshot,(msg,problem)=>{
    linkStatus=msg;
    if($('#linkState'))$('#linkState').textContent=msg;
    if($('#unlink'))$('#unlink').hidden=!link.active;
    if(problem)tell(msg);
  });
  function collaboration(){
    const host=$('#extra');
    host.insertAdjacentHTML('beforeend',`<section class="paper prompt">
    <h2>Working copy</h2>
    <p>Save edits to a new JSON file in a folder you control. If the folder syncs, its sharing settings apply. PDFs stay in this browser. Only one editor should use the file. Reconnect after reloading.</p>
    ${window.showSaveFilePicker?`<div class="line"><button id="linkDraft" class="action">Link a new file</button><button id="unlink" class="action" hidden>Disconnect</button><span id="linkState" role="status"></span></div>`:'<p>File linking needs a browser with a file picker such as desktop Edge or Chrome. You can still export JSON from Reports.</p>'}
    <h2>Reviewer handoff</h2><p>Send a project JSON to a reviewer. They can add notes using Edit room and return the JSON. Only notes for uniquely matching rooms will be added. Design inputs, approvals and areas stay yours.</p>
    <div class="line">${button('sendcopy','Download review copy','down')}<label>Read returned file <input id="noteFile" type="file" accept=".json"></label></div><div id="suggestions"></div></section>`);
    if($('#linkDraft')){
      $('#linkState').textContent=linkStatus;
      $('#unlink').hidden=!link.active;
      $('#linkDraft').onclick=async()=>{try{await link.connect()}catch(e){if(e.name!=='AbortError')tell(e.message)}};
      $('#unlink').onclick=link.disconnect;
    }
    $('#noteFile').onchange=async e=>{
      const f=e.target.files[0];
      if(!f)return;
      const panel=$('#suggestions');
      try{
        if(f.size>32000000)throw Error();
        const data=JSON.parse(await f.text());
        if(!Array.isArray(data.rooms))throw Error();
        const changes=noteChanges(s.rooms,data.rooms);
        panel.innerHTML=changes.map(({room,note})=>`<p><b>${esc(room.name)}</b> · ${esc(note)}</p>`).join('')||'<p>No new notes on uniquely matching rooms.</p>';
        if(changes.length){
          const merge=document.createElement('button');
          merge.className='action primary';merge.textContent='Add '+changes.length+' notes';
          merge.onclick=()=>{
            for(const {room,note} of changes){
              room.reviewNote=[room.reviewNote,note].filter(Boolean).join(' · ');
              delete room.verified;
            }
            renderAll();saveNow();tell('Added notes. Changed rooms need review.');
          };
          panel.append(merge);
        }
      }catch{panel.textContent='Choose a valid LoadLens JSON project under 32 MB.'}
    };
  }
  function validation(){
    const cases=checkReferences();
    $('#extra').insertAdjacentHTML('beforeend',`<section class="paper prompt">
    <h2>Calculation checks · ${cases.filter(x=>x.pass).length}/${cases.length} passed</h2>
    <p>These synthetic examples check internal gains and outdoor airflow against hand calculations. They exclude the envelope, infiltration and safety margin. They do not validate a real building or certify compliance.</p>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Example</th><th>Area m²</th><th>People</th><th>Sensible W</th><th>Latent W</th><th>Air L/s</th><th>Check</th></tr></thead><tbody>
    ${cases.map(c=>`<tr><td>${c.name}</td><td>${c.area}</td><td>${c.people}</td>${c.measured.map((x,i)=>`<td>${fmt(x)} / ${c.expected[i]}</td>`).join('')}<td>${c.pass?'Pass':'Check'}</td></tr>`).join('')}</tbody></table></div>
    <p>Calculated / expected. Example office sensible gain = 60 m² × (10 + 15) W/m² + 6 × 75 W = 1,950 W.</p></section>`);
  }

  let first='overview';
  try{
    document.body.classList.toggle('night',localStorage.getItem('ll.night')==='1');
    if(!api.homeDemo)first=sessionStorage.getItem('ll.view')||first;
  }catch{}
  const intro=$('.plan-intro');
  const help=document.createElement('details');
  help.innerHTML='<summary>How to measure, draw and review rooms</summary>';
  intro.before(help);help.append(intro);
  $('#planView').insertAdjacentHTML('beforebegin','<div class="line scale-tools"><label>Panel height <input id="panelSize" type="range" min="300" max="1200" value="560"></label><span id="keyInfo"></span></div>');
  $('#panelSize').oninput=e=>{const box=$('#planView');box.style.height=e.target.value+'px';box.style.maxHeight='none'};
  sections.rooms.insertAdjacentHTML('afterbegin','<label class="line">Table height <input id="tableSize" type="range" min="220" max="980" value="460"></label>');
  $('#tableSize').oninput=e=>{$('#roomsTable').parentElement.style.maxHeight=e.target.value+'px'};
  $('#roomsTable').parentElement.style.overflow='auto';
  $('#roomsTable').parentElement.style.maxHeight='460px';
  $('#planHead').textContent='Floor plan';
  $('#planView').insertAdjacentHTML('afterend','<div id="planPick" class="line"></div>');
  document.addEventListener('ll-select',e=>{
    const i=s.rooms.findIndex(r=>r.id===e.detail);
    if(i>=0)pick=i;
    if(view==='plan'){
      $('#planPick').innerHTML=i<0?'':`<strong>${esc(s.rooms[i].name)}</strong><span>${fmt(currentCalc().results[i].tr,2)} TR</span>${button('edit','Edit room')}${button('rooms','Room table')}`;
    }
  });
  sections.import.insertAdjacentHTML('beforeend',`<details class="cad"><summary>CAD and BIM · DXF or Revit schedule</summary>
    <p>Use the drop zone above for a Revit room schedule exported to CSV, TSV or XLSX. Include room name, level, number and area with units.</p>
    <p>For an ASCII DXF, select a room boundary layer with simple closed straight LWPOLYLINE or 2D POLYLINE boundaries. Curves, blocks, holes and wall centre lines are unsupported. Check for overlap before including rooms.</p>
    <input id="dxf" type="file" accept=".dxf" aria-label="DXF drawing"><div id="cadSettings"></div></details>`);
  $('#dxf').onchange=async e=>{
    const host=$('#cadSettings'),file=e.target.files[0];
    if(!file)return;
    try{
      if(file.size>8000000)throw Error('Choose a DXF up to 8 MB.');
      const {paths,ignored}=readDxf(await file.text());
      const layers=[...new Set(paths.map(p=>p.layer))];
      host.innerHTML=`<p>${paths.length} closed boundaries · ${ignored} unsupported polylines skipped</p>
      <div class="fields"><label>Layer<select id="cadLayer">${layers.map(l=>`<option>${esc(l)}</option>`).join('')}</select></label>
      <label>Drawing units<select id="cadUnits"><option value="">Choose units</option><option value=".001">Millimetres</option><option value="1">Metres</option><option value=".3048">Feet</option><option value=".0254">Inches</option></select></label>
      <label>North clockwise from +Y (°)<input type="number" id="north" min="0" max="360"></label></div>
      <label><input type="checkbox" id="cadOrient"> Use the longest edge without an exact neighbour to suggest a façade direction. Verify each one.</label><p id="cadCount"></p>
      <button id="importCad" class="action primary">Add as excluded rooms</button>`;
      let data=[];
      const preview=()=>{
        data=[];$('#importCad').disabled=true;
        try{
          if(!$('#north').validity.valid)throw Error('North must be between 0 and 360°.');
          data=cadRooms(paths.filter(p=>p.layer===$('#cadLayer').value),+$('#cadUnits').value,$('#north').valueAsNumber);
          $('#cadCount').textContent=data.length+' rooms · '+fmt(data.reduce((v,r)=>v+r.area,0))+' m²';
          $('#importCad').disabled=false;
        }catch(err){$('#cadCount').textContent=err.message}
      };
      host.oninput=preview;preview();
      $('#importCad').onclick=()=>{
        if($('#cadOrient').checked)for(const r of data)if(r.cadOrientation)r.orient=r.cadOrientation;
        const result=api.addRooms(data);renderAll();saveNow();go('rooms');
        tell(result.added+' added · '+result.skipped+' duplicates skipped. Check areas before inclusion.');
      };
    }catch(err){host.textContent=err.message}
  };
  $('#progressBox').insertAdjacentHTML('afterend','<button class="action" id="stopReading" hidden>Stop import</button>');
  $('#stopReading').onclick=()=>{api.stopImport();tell('Stopping import. Any rooms already added are retained.')};
  const recovery=document.createElement('section');
  recovery.className='paper prompt';recovery.hidden=true;
  $('#gate').before(recovery);
  function clearRecovery(){recovery.hidden=true;recovery.replaceChildren()}
  window.addEventListener('ll-import',e=>{
    $('#stopReading').hidden=!e.detail;
    if(e.detail)clearRecovery();
  });
  window.addEventListener('ll-replace',clearRecovery);
  window.addEventListener('ll-recovery',({detail:{file,scanned,tried}})=>{
    recovery.hidden=false;
    recovery.innerHTML='<h2 tabindex="-1">'+(scanned?'No readable text found':'No room labels found')+'</h2>'+
      '<p>'+(tried?'OCR could not identify rooms. Try a sharper scan or use the walls instead.':'Try local text recognition, or check the drawing scale and look for enclosed spaces. Review recovered areas before including them.')+'</p>'+
      '<div class="line">'+(tried?'':button('retryOcr','Read with OCR','import','primary'))+
      button('tryWalls','Find rooms on page','plan')+button('manual','Add room','add')+button('hideRetry','Dismiss')+'</div>';
    paintScan();
    recovery.querySelector('h2').focus();
    const retry=recovery.querySelector('[data-do=retryOcr]');
    if(retry)retry.onclick=()=>api.handleFiles([file],true);
    recovery.querySelector('[data-do=tryWalls]').onclick=()=>{
      go('plan');
      const scan=$('#findPageRooms');
      if(!plan.loaded||!scan)return tell('Wait for the PDF to open, then choose Find rooms on page.');
      clearRecovery();scan.scrollIntoView({block:'center'});scan.click();
    };
    recovery.querySelector('[data-do=hideRetry]').onclick=clearRecovery;
  });
  const split=$('#overviewPane');
  split.addEventListener('pointerdown',e=>{
    if(!e.target.matches('.grip'))return;
    const grip=e.target;grip.setPointerCapture(e.pointerId);
    grip.onpointermove=ev=>{
      const width=split.getBoundingClientRect().right-ev.clientX;
      split.style.setProperty('--inspector',Math.max(265,Math.min(width,split.clientWidth*.5))+'px');
    };
    grip.onlostpointercapture=()=>{grip.onpointermove=null};
  });
  function sizing(calc){
    const extra=$('#extra');
    extra.insertAdjacentHTML('beforeend',`<section class="paper prompt"><h2>Compare available capacity</h2>
    <p>Enter the verified net capacity of one unit at your design conditions. This arithmetic assumes equal load sharing. Check sensible and latent performance, airflow, zoning and part-load operation separately.</p>
    <div class="line"><label>Net kW per unit <input type="number" id="netKW" min=".01" step="any"></label><label>Units <input type="number" id="unitCount" min="1" value="1"></label></div><p id="capacityResult" role="status"></p></section>`);
    function update(){
      const size=$('#netKW').valueAsNumber,n=$('#unitCount').valueAsNumber;
      const delta=size*n-calc.totals.totalW/1000;
      $('#capacityResult').textContent=size>0&&n>0&&Number.isInteger(n)&&calc.totals.rooms?fmt(size*n,2)+' kW total · '+fmt(Math.abs(delta),2)+' kW '+(delta>=0?'above':'below')+' the preliminary total.':'Enter positive values and include at least one room.';
    }
    $('#netKW').oninput=$('#unitCount').oninput=update;
  }

  async function recentProjects(){
    if(api.homeDemo)return;
    const host=$('#recentList');
    try{
      const seen=new Set();
      const recent=(await versions()).filter(rec=>{
        const key=rec.project.studioId||rec.id;
        if(seen.has(key))return false;
        seen.add(key);return true;
      }).slice(0,3);
      host.innerHTML=recent.length?'<p>Recent saves · Restore keeps a version of your current work.</p>'+recent.map(rec=>
        `<button class="action" data-do="Restore" data-record="${esc(rec.id)}">${esc(rec.project.name)} · ${rec.rooms.length} rooms · ${new Date(rec.at).toLocaleString()}</button>`
      ).join(''):'Your draft autosaves here. Saved versions will appear below.';
    }catch{host.textContent='Local versions unavailable. Back up your draft as JSON.'}
  }
  recentProjects();
  const requested=new URLSearchParams(location.search).get('view');
  if(!api.homeDemo&&['overview','rooms','results','design','import'].includes(requested))first=requested;
  remember();filter=first==='review'?'needs':'all';go(views[first]?first:'overview');
  async function saveVersion(tag='Manual'){
    if(s.ui.busy||s.ui.traceBusy||s.ui.autoSetupBusy)throw Error('Finish processing the drawing before saving a version.');
    if(!s.project.studioId)s.project.studioId=crypto.randomUUID();
    const data=JSON.parse(snapshot());
    const bytes=plan.loaded?(await api.drawingBytesForTrace())?.bytes:null;
    if(plan.loaded&&(!bytes||api.drawingIdentity(bytes)!==plan.drawingId))throw Error('Drawing unavailable. Export the project JSON before switching.');
    if(tag.startsWith('Version ')){
      const history=Array.isArray(data.project.studioHistory)?data.project.studioHistory:[];
      data.project.studioHistory=[...history.slice(-19),{revision:data.project.revision||'Draft',at:new Date().toISOString(),note:data.project.revisionNote||''}];
    }
    const saved=await checkpoint(data,bytes,thumbnail($('#planView canvas')),tag);
    recentProjects();
    return saved;
  }
  async function library(){
    const extra=$('#extra');
    extra.innerHTML=`<div class="paper prompt"><div class="line"><h2>Local projects & versions</h2><span class="spacer"></span>${button('fresh','New project','add')}${button('open','Open JSON','folder')}</div><p>Saved in this browser. Save a version to keep a separate snapshot with its PDF. Download JSON for a portable copy of inputs.</p><div id="versions"></div></div>`;
    collaboration();
    teamReview(extra,s);
    const host=$('#versions');
    try{
      const list=await versions();
      host.innerHTML=list.map(rec=>{
        const t=calcProject(rec.rooms,rec.project).totals;
        return `<article class="revision"><div class="line">${rec.thumb?`<img width="108" alt="Drawing preview" src="${esc(rec.thumb)}">`:icon('folder')}<div><h3>${esc(rec.project.name)}</h3><small>${esc(rec.tag)} · ${new Date(rec.at).toLocaleString()} · ${rec.rooms.length} rooms · ${api.confirmed(rec.project)?fmt(t.tr,2)+' TR':'Basis pending'}</small></div></div>
        <div class="line">${['Restore','Duplicate','Compare','Remove'].map(k=>`<button class="action" data-do="${k}" data-record="${rec.id}">${k}</button>`).join('')}</div></article>`;
      }).join('')||'<p class="quiet">No saved versions yet. Your current draft stays separate.</p>';
    }catch{host.textContent='Browser storage unavailable. Save JSON from Reports.'}
  }
  async function changeProject(id,el){
    if(id==='checkpoint'){
      const revision=s.project.revision||'Draft';
      const rec=await saveVersion('Version '+revision);
      if(s.project.studioId===rec.project.studioId){
        s.project.studioHistory=rec.project.studioHistory;
        saveNow();
      }
      tell('Saved a version in this browser');
      if(view==='folder')return library();
      return;
    }
    if(id==='fresh'){
      if(!confirm('Start a new project? Your current project will be saved as a version first.'))return;
      await saveVersion('Before new project');
      link.disconnect();
      await api.unloadPlan();restore({rooms:[],project:{...DEFAULT_PROJECT}});resetUndo();go('overview');return;
    }
    const rec=(await versions()).find(x=>x.id===el.dataset.record);
    if(!rec)throw Error('This version is unavailable.');
    if(id==='Remove'){
      if(confirm('Remove this saved version from this browser?')){await removeVersion(rec.id);recentProjects();library()}
    }else if(id==='Compare'){
      if(!api.basisGate().ok||!api.confirmed(rec.project))return tell('Confirm the design basis on both versions before comparing totals.');
      const c=comparison(s.project,s.rooms,rec);
      const current=thumbnail($('#planView canvas'),480);
      const previews=[['Saved',rec.thumb],['Current',current]].map(([label,img])=>validLogo(img)?'<figure style="margin:12px 0"><figcaption>'+label+'</figcaption><img style="width:100%" alt="Drawing" src="'+img+'"></figure>':'').join('');
      $('#studioModal').innerHTML=`<h2>Current vs saved</h2>${previews}<p>${fmt(c.after,2)} vs ${fmt(c.before,2)} TR · Δ ${fmt(c.delta,2)} TR</p><p>Matches by ID, then level, number and name. Area changes in m², load changes in W.</p>
        ${c.rows.map(([name,status,delta,area])=>`<p>${esc(name)} · ${status} · ${fmt(area)} m² · ${fmt(delta,0)} W</p>`).join('')||'<p>No room load or area changes.</p>'}${button('cancel','Close')}`;
      $('#studioModal').showModal();
    }else{
      const bytes=rec.file?await getFile(rec.file):null;
      if(rec.file&&!bytes)throw Error('Saved drawing is missing.');
      await saveVersion('Before switching');
      link.disconnect();
      if(id==='Duplicate'){rec.project.name+=' · Copy';rec.project.studioId=crypto.randomUUID()}
      await api.unloadPlan();
      restore(rec);resetUndo();go('overview');
      if(bytes)await api.openPlan(bytes,{name:'Saved drawing.pdf',page:rec.project.planPage||1,restoring:true});
      paint();
    }
  }
  function resetUndo(){hist=historyStack();remember()}
  let switching=false;
  async function projectAction(id,el){
    if(switching)return;
    switching=true;
    try{await changeProject(id,el)}
    catch(e){tell(e.message||'Save failed. Export JSON.')}
    finally{switching=false}
  }
  function reports(calc,checks){
    const pending=api.basisGate().gaps.length;
    $('#extra').innerHTML=`<div class="paper prompt"><div class="line"><h2>Report details</h2><span class="spacer"></span>${button('excel','Download Excel','down')}</div>
    <p>${pending?pending+' design inputs need confirmation before a PDF can be issued.':'Design basis confirmed.'} ${checks.filter(c=>c.needs).length} outstanding room checks. Workbooks are preliminary.</p>
    <div class="line">${button('basis','Check design basis','design')}${button('review','Review rooms','review')}</div>
    <div class="fields">${Object.entries({company:'Company',prepared:'Prepared by',checked:'Checked by',revision:'Revision',revisionNote:'Revision note'}).map(([key,label])=>`<label>${label}<input data-meta="${key}" maxlength="150"></label>`).join('')}
    <label>Company logo · PNG or JPEG<input id="brandFile" type="file" accept="image/png,image/jpeg"></label></div>
    <div id="brandPreview"></div><p>PDF includes the current drawing page when available. Enter a revision note and save a project version for comparisons.</p></div>`;
    $('#extra [data-do="excel"]').disabled=!!pending||!s.rooms.length;
    for(const input of root.querySelectorAll('[data-meta]')){
      input.value=s.project[input.dataset.meta]||'';
      input.oninput=()=>{s.project[input.dataset.meta]=input.value;saveSoon()};
    }
    if(validLogo(s.project.logo)){
      $('#brandPreview').innerHTML=`<img height="44" alt="Company logo" src="${s.project.logo}"><button class="action">Remove logo</button>`;
      $('#brandPreview button').onclick=()=>{delete s.project.logo;saveNow()};
    }
    $('#brandFile').onchange=async e=>{
      const f=e.target.files[0];if(!f)return;
      try{
        if(!['image/jpeg','image/png'].includes(f.type)||f.size>4000000)throw Error();
        const img=await createImageBitmap(f);
        s.project.logo=thumbnail(img,320);img.close();
        saveNow();paint();
      }catch{tell('Choose a valid PNG or JPEG under 4 MB')}
    };
  }
  function extended(id){
    if(id==='excel'){
      if(!api.basisGate().ok)return dispatch('basis');
      if(!s.rooms.length)return tell('Add rooms before downloading.');
      const file=workbook(s,currentCalc(),api.basisGate().ok);
      api.download(api.safeName()+'.xlsx',file,file.type);
      api.track('export_excel');api.markExported();
    }
  }
  function analysis(calc){
    if(worker){worker.terminate();worker=null}
    $('#extra').innerHTML=`<div class="paper prompt"><h2>Compare a design alternative</h2><p>Change one assumption to see its effect without editing this project.</p>
      <div class="line"><select id="assumption" aria-label="Assumption"><option value="inDb">Indoor temperature °C</option><option value="safety">Safety margin %</option><option value="uGlass">Glass U-value W/m²K</option><option value="sc">Shading coefficient</option></select><input aria-label="Alternative value" type="number" step="any" id="candidate"></div><button class="action" id="resetScenario">Reset alternative</button><p id="impact" role="status"></p>
      <h2>Hourly cross-check</h2><p>Fixed occupancy and instantaneous loads using the bundled Cochin weather day, 10 February. This is a sensitivity check, independent of the design totals. Choose a single-day EPW to substitute your own weather.</p>
      <div class="line"><input aria-label="Weather file" type="file" accept=".epw" id="epw"><button class="action" id="simulate">Run 24 hours</button></div>
      <div id="profile" role="status"></div></div>`;
    const key=$('#assumption'),input=$('#candidate');
    const check=()=>{
      const v=input.valueAsNumber,range={inDb:[10,35],safety:[0,100],uGlass:[0,20],sc:[0,1]}[key.value];
      if(!Number.isFinite(v)||v<range[0]||v>range[1]){$('#impact').textContent='Enter a value between '+range.join(' and ');return}
      const alt=calcProject(s.rooms,{...s.project,[key.value]:v}).totals;
      const base=calc.totals.tr,delta=alt.tr-base;
      $('#impact').textContent=`Current ${s.project[key.value]} → ${fmt(base,2)} TR · Alternative ${v} → ${fmt(alt.tr,2)} TR · Change ${fmt(delta,2)} TR`+
        (base>0?` (${fmt(100*delta/base,1)}%)`:'');
    };
    key.onchange=()=>{input.value=s.project[key.value];check()};key.onchange();input.oninput=check;
    $('#resetScenario').onclick=key.onchange;
    const run=$('#simulate'),chart=$('#profile');
    run.onclick=async()=>{
      if(worker){worker.terminate();worker=null;run.textContent='Run 24 hours';chart.textContent='Cancelled';return}
      if(!calc.totals.rooms)return tell('Include a room first.');
      const file=$('#epw').files[0];
      if(file?.size>1500000)return tell('Select a single-day EPW.');
      let text;
      try {
        text=file?await file.text():'';
        if(!run.isConnected || worker)return;
        worker=new Worker(new URL('./profile-worker.js',import.meta.url),{type:'module'});
      } catch {
        chart.textContent='Hourly check unavailable. Allow background workers or retry without a weather file. Your design totals are unchanged.';
        return;
      }
      run.textContent='Cancel';chart.textContent='Calculating…';
      const done=()=>{worker?.terminate();worker=null;run.textContent='Run 24 hours'};
      worker.onerror=()=>{done();chart.textContent='Could not compute weather profile.'};
      worker.onmessage=({data})=>{
        done();
        if(data.error){chart.textContent=data.error;return}
        const peak=data.profile.reduce((a,b)=>a.tr>b.tr?a:b);
        chart.innerHTML=`<h3>${esc(data.station)} · ${esc(data.date)}</h3><p>Peak ${fmt(peak.tr,2)} TR in hour ending ${peak.hour}:00</p>
        <div class="hourly">${data.profile.map(pt=>`<div title="Hour ${pt.hour} · ${fmt(pt.tr,2)} TR" style="height:${100*pt.tr/(peak.tr||1)}%"><small>${pt.hour}</small></div>`).join('')}</div>
        <details><summary>Hourly values</summary>${data.profile.map(pt=>`<p>Hour ${pt.hour} · ${fmt(pt.tr,2)} TR</p>`).join('')}</details>`;
      };
      try { worker.postMessage({project:s.project,rooms:s.rooms,text}); }
      catch { done();chart.textContent='Hourly check unavailable. Your design totals are unchanged.'; }
    };
  }
}
function validLogo(value){return /^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(value||'')}
export function enrichReport(html,s,calc,plan){
  const p=s.project,checks=review(s.rooms,calc);
  const source=document.querySelector('#planView canvas');
  const cad=source?null:cadRegions(s.rooms);
  const regions=source?sheetRegions(s.rooms,plan):cad?.regions;
  const ratio=cad?.ratio||(source?.width/source?.height);
  const pic=regions&&ratio?paintSheet(document.createElement('canvas'),source,regions,calc,checks,'review',-1,ratio,1600).toDataURL('image/jpeg',.9):'';
  const appendix=`<section style="break-before:page;padding:16px;color:#14344a">
    ${validLogo(p.logo)?`<img height="54" src="${p.logo}" alt="Logo">`:''}
    <h2>${esc(p.company||'LoadLens')} · Revision ${esc(p.revision||'Draft')}</h2>
    <p>Prepared by ${esc(p.prepared||'—')} · Checked by ${esc(p.checked||'—')}</p>
    <p>${esc(p.revisionNote||'')}</p>
    ${Array.isArray(p.studioHistory)?'<h3>Revision history</h3>'+p.studioHistory.slice(-20).map(item=>'<p>'+esc(item?.revision)+' · '+esc(String(item?.at||'').slice(0,10))+' · '+esc(item?.note)+'</p>').join(''):''}
    <h3>Largest included loads</h3>
    ${calc.results.filter(x=>x.room.include).sort((a,b)=>b.totalW-a.totalW).slice(0,8).map(x=>'<p>'+esc(x.room.name)+' · '+fmt(x.tr,2)+' TR</p><div style="border-top:6px solid #00776d;width:'+Math.max(0,Math.min(100,x.totalW/(calc.totals.totalW||1)*100))+'%"></div>').join('')}
    <h3>Outstanding room checks (${checks.filter(c=>c.needs).length})</h3>
    ${checks.filter(c=>c.needs).map(c=>`<div>${esc(s.rooms[c.index].name)} · ${c.label}</div>`).join('')}
    ${pic?`<h3>Drawing · ${cad?"DXF":"page "+plan.page} · review status</h3><p>Amber · Needs review. Green · Reviewed. Grey · Excluded. Dashed borders indicate approximate placements.</p><img alt="Floor plan" style="max-width:100%;max-height:480px" src="${pic}">`:''}
    </section>`;
  return html.replace('</body>',()=>appendix+'</body>');
}
