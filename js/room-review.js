import {divideRoom,joinRooms,shiftWall,measuredRoom,inspectPage} from './room-corrections.js';
import {pdfPointToView,viewPointToPdf,DEFAULT_SCALE_DENOM} from './planview.js';
import {pointInRegion,ringsOverlap} from './autotrace.js';
import {calcProject} from './calc.js';

const colors={Check:'#c73642',Review:'#ba6b04','Area agrees':'#00845f',Excluded:'#65748b'};
export function openRoomReview(api,{remember,edit,tell}){
  const {state,plan}=api;
  const source=document.querySelector('#planView canvas'),vp=plan.viewer?.getViewport();
  if(!plan.loaded||!vp||!source?.width)return tell('Open a PDF drawing first.');
  if(api.hasPendingShape()||plan.overlay?.hasDraft?.())return tell('Finish the current shape first.');
  const scale=Number(state.project.planScale);
  const denom=Number.isFinite(scale)&&scale>0?scale:DEFAULT_SCALE_DENOM;
  const calc=api.currentCalc(),entries=inspectPage(state.rooms,plan,denom,calc);
  const snapshot=()=>JSON.stringify([plan.drawingId,plan.page,state.project,state.rooms]);
  const original=snapshot();
  const busy=()=>state.ui.traceBusy||state.ui.autoSetupBusy||state.ui.busy;
  const readOnly=busy();
  const dialog=document.createElement('dialog');
  dialog.id='boundaryReview';
  dialog.setAttribute('aria-labelledby','boundaryHeading');
  dialog.innerHTML=`
    <header><h2 id="boundaryHeading">Review boundaries</h2><button id="brClose">Close</button></header>
    <div class="br-layout"><div>
      <div class="br-key"></div>
      <div class="br-map"><canvas></canvas><svg aria-label="Room outlines"></svg></div>
      <p id="brHelp"></p>
      <button id="brZoom">Zoom to room</button>
    </div><div class="br-side">
      <label>Room on page ${plan.page}<select id="brRoom"></select></label>
      <p id="brInfo"></p>
      <div class="br-tools"><button id="brSplit">Split</button><button id="brMerge">Merge</button>
      <button id="brMove">Move wall</button><button id="brPick">Pick missing boundary</button></div>
      <label id="brOtherLabel" hidden>Merge into selected room<select id="brOther"></select></label>
      <p id="brPreview" role="status"></p>
      <button id="brApply" disabled>Apply for review</button>
      <button id="brEdit">Review room inputs</button>
      <small>Scale 1:${denom}${scale>0?"":" (default)"} · Check against a known dimension. Changes replace measured areas and dimensions. Use Undo or Redo in the toolbar.</small>
    </div></div>`;
  const $=s=>dialog.querySelector(s);
  const svg=$('svg'),canvas=$('canvas'),select=$('#brRoom'),other=$('#brOther');
  const help=$('#brHelp'),preview=$('#brPreview'),apply=$('#brApply');
  canvas.width=source.width;canvas.height=source.height;
  canvas.getContext('2d').drawImage(source,0,0);
  svg.setAttribute('viewBox',`0 0 ${vp.width} ${vp.height}`);
  svg.setAttribute('preserveAspectRatio','none');
  for(const [name,color] of Object.entries(colors)){
    const key=document.createElement('span');
    key.style.setProperty('--key',color);key.textContent=name;
    $('.br-key').append(key);
  }
  for(const e of entries)select.add(new Option(e.status+' · '+e.room.name,String(e.i)));
  if(!entries.length)select.add(new Option('No rooms on this page',''));
  select.disabled=!entries.length;
  let chosen=entries.find(e=>e.room.id===state.ui.openId)||entries.find(e=>e.ring)||entries[0];
  let mode='',first=null,drag=null,draft=null,zoom=1;
  const view=p=>pdfPointToView(vp,p);
  const points=ring=>ring.map(p=>{const v=view(p);return v.x+','+v.y}).join(' ');
  // Transform both layers together. Pointer coordinates use the transformed SVG bounds.
  function focusRoom(on){
    const button=$('#brZoom');
    let x=0,y=0;
    zoom=1;
    if(on&&chosen?.ring){
      const pts=chosen.ring.map(view);
      const xs=pts.map(p=>p.x/vp.width),ys=pts.map(p=>p.y/vp.height);
      const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
      zoom=Math.min(12,Math.max(1,.76/Math.max(r-l,b-t)));
      const offset=center=>100*Math.min(0,Math.max(1-zoom,.5-center*zoom));
      x=offset((l+r)/2);y=offset((t+b)/2);
    }
    for(const layer of [svg,canvas])layer.style.transform=`translate(${x}%,${y}%) scale(${zoom})`;
    button.textContent=zoom>1?'Show full page':'Zoom to room';
    button.disabled=!chosen?.ring||on&&zoom===1;
  }
  $('#brZoom').onclick=()=>{focusRoom(zoom===1);reset(mode==='merge'?'':mode)};
  function draw(rings=[]){
    const base=entries.filter(e=>e.ring&&(!rings.length||e!==chosen)&&
      !(rings.length&&mode==='merge'&&String(e.i)===other.value));
    let markup=base.map(e=>`<polygon data-index="${e.i}" points="${points(e.ring)}"
      fill="${colors[e.status]}" stroke="${e===chosen?'#134fc2':colors[e.status]}" stroke-width="${e===chosen?3:1.5}"/>`).join('')+
      rings.map((r,i)=>`<polygon points="${points(r)}" fill="${i?'#8934bf':'#155dc5'}" stroke="${i?'#8934bf':'#155dc5'}" stroke-width="3"/>`).join('');
    // Missing boundaries have no polygon to select. Use their printed label as a target.
    if(!mode)for(const e of entries){
      if(e.ring||!Number.isFinite(e.room.at?.x)||!Number.isFinite(e.room.at?.y))continue;
      const p=view(e.room.at);
      markup+=`<circle data-index="${e.i}" cx="${p.x}" cy="${p.y}" r="${vp.width*6/zoom/(svg.clientWidth||500)}"
        fill="${colors[e.status]}" stroke="${e===chosen?'#134fc2':'white'}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
    }
    if(first){
      const p=view(first);
      markup+=`<circle cx="${p.x}" cy="${p.y}" r="${vp.width*.01/zoom}" fill="#1454c4"/>`;
    }
    if(mode==='move'&&chosen&&!rings.length){
      chosen.ring.forEach((a,i)=>{
        const b=chosen.ring[(i+1)%chosen.ring.length],p=view({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
        markup+=`<circle data-edge="${i}" cx="${p.x}" cy="${p.y}" r="${vp.width*10/zoom/(svg.clientWidth||500)}" fill="#175cd3" stroke="white"/>`;
      });
    }
    svg.innerHTML=markup;
  }
  function reset(next=''){
    mode=next;first=drag=draft=null;apply.disabled=true;
    svg.classList.toggle('moving',mode==='move');
    preview.textContent='';
    $('#brOtherLabel').hidden=mode!=='merge';
    const locked=readOnly||busy();
    for(const btn of dialog.querySelectorAll('.br-tools button')){
      btn.disabled=!!locked||(!chosen?.ring&&btn.id!=='brPick');
      btn.setAttribute('aria-pressed',String(btn.id.toLowerCase()==='br'+mode));
    }
    $('#brEdit').disabled=!!locked||!chosen;
    if(chosen)select.value=chosen.i;
    $('#brInfo').textContent=chosen?[chosen.status,Number(chosen.room.area)>0?Number(chosen.room.area).toFixed(2)+' m²':'Area missing',...chosen.flags].join(' · '):'Pick a missing room on the drawing.';
    help.textContent=locked?'Scanning in the background. Review completed outlines now. Editing unlocks when ready.':
      mode==='split'?'Tap two points along the divider. The line extends to both walls.':
      mode==='merge'?'Select the adjoining room to remove. The selected room keeps its name and inputs.':
      mode==='move'?'Drag a blue handle perpendicular to its wall.':
      'Select a room on the plan or from the list. Area agrees means the outline is within 10% of an independent area.';
    draw();
  }
  function propose(rings,removed){
    draft=null;apply.disabled=true;
    const raw=chosen.room;
    if(removed&&removed.room.level&&raw.level&&removed.room.level!==raw.level)
      throw Error('Choose rooms on the same level.');
    if(rings.length===2&&raw.at&&pointInRegion(raw.at.x,raw.at.y,[rings[1]],0)==='in')rings.reverse();
    const changed=rings.map((r,i)=>{
      if(r.some(p=>{const v=view(p);return v.x<0||v.y<0||v.x>vp.width||v.y>vp.height}))
        throw Error('Keep the wall on the page.');
      const conflict=entries.find(e=>e!==chosen&&e!==removed&&e.ring&&ringsOverlap([r],[e.ring]));
      if(conflict)throw Error('Overlaps '+conflict.room.name+'. Adjust the boundary.');
      return measuredRoom(i?{id:api.newId(),name:raw.name+' B',level:raw.level,type:raw.type,page:plan.page}:raw,r,plan,denom);
    });
    const next=state.rooms.flatMap((r,i)=>i===chosen.i?changed:i===removed?.i?[]:[r]);
    const message=[changed.map(r=>r.area.toFixed(2)+' m²').join(' + ')];
    if(removed)message.push('Removes '+removed.room.name+' and its inputs. Check occupancy and loads.');
    if(changed.length===2)message.push('First room keeps existing inputs. Check occupancy and exposure for both rooms.');
    if(api.basisGate().ok){
      const current=calc.totals.tr;
      const pending=calcProject(next,state.project).totals.tr;
      const included=calcProject(next.map(r=>changed.includes(r)?{...r,include:true}:r),state.project).totals.tr;
      message.push('Project now '+current.toFixed(2)+' TR · Pending '+pending.toFixed(2)+' TR · If included '+included.toFixed(2)+' TR.');
    }else message.push('Confirm the design basis for a tonnage preview.');
    message.push('Changed rooms stay excluded until reviewed.');
    preview.textContent=message.join(' ');
    draft=next;apply.disabled=false;draw(rings);
  }
  function attempt(fn){
    try{fn()}catch(e){draft=null;apply.disabled=true;preview.textContent=e.message;draw()}
  }
  function merge(){
    const target=entries.find(e=>String(e.i)===other.value);
    if(target)attempt(()=>propose([joinRooms(chosen.ring,target.ring)],target));
    else reset('merge');
  }
  $('#brMerge').onclick=()=>{
    reset('merge');other.replaceChildren(new Option('Choose a shared wall neighbour',''));
    for(const e of entries)if(e!==chosen&&e.ring)other.add(new Option(e.room.name,e.i));
  };
  other.onchange=merge;
  $('#brSplit').onclick=()=>reset('split');
  $('#brMove').onclick=()=>reset('move');
  select.onchange=()=>{chosen=entries.find(e=>String(e.i)===select.value);focusRoom(false);reset()};
  const point=e=>{
    const box=svg.getBoundingClientRect();
    return viewPointToPdf(vp,{x:(e.clientX-box.left)*vp.width/box.width,y:(e.clientY-box.top)*vp.height/box.height});
  };
  svg.onpointerdown=e=>{
    if(mode!=='move'||e.target.dataset.edge==null)return;
    draft=null;apply.disabled=true;preview.textContent='';
    drag={start:point(e),edge:+e.target.dataset.edge,id:e.pointerId};
    svg.setPointerCapture(e.pointerId);
  };
  function moved(e){
    const p=point(e);
    return shiftWall(chosen.ring,drag.edge,{x:p.x-drag.start.x,y:p.y-drag.start.y});
  }
  svg.onpointermove=e=>{if(drag?.id===e.pointerId)attempt(()=>draw([moved(e)]))};
  svg.onpointerup=e=>{
    if(drag?.id!==e.pointerId)return;
    attempt(()=>propose([moved(e)]));drag=null;
  };
  svg.onpointercancel=()=>reset(mode);
  svg.onclick=e=>{
    if(mode==='move')return;
    if(mode==='split'){
      if(!first){reset('split');first=point(e);draw();return}
      const a=first;first=null;
      attempt(()=>propose(divideRoom(chosen.ring,a,point(e))));
    }else if(e.target.dataset.index!=null){
      if(mode==='merge'){other.value=e.target.dataset.index;merge()}
      else{select.value=e.target.dataset.index;select.onchange()}
    }
  };
  function current(){
    if(snapshot()===original&&!busy())return true;
    dialog.close();tell('Drawing changed. Reopen boundary review to refresh.');return false;
  }
  apply.onclick=()=>{
    if(!draft||drag||!current())return;
    remember();api.closeDetail();api.clearDeleteUndo();api.clearFillUndo();
    state.rooms=draft;
    dialog.close();api.renderAll();api.saveNow();remember();
    tell('Outline saved. Review changed rooms before including them.');
  };
  $('#brEdit').onclick=()=>{if(current()){dialog.close();edit(chosen.i)}};
  $('#brPick').onclick=()=>{
    if(!current())return;
    dialog.close();
    if(chosen&&!chosen.ring)api.openDetail(chosen.room.id,{keepView:true});
    else api.closeDetail();
    const button=document.querySelector('#pickRoomBoundary');
    if(button.getAttribute('aria-pressed')!=='true')button.click();
    button.scrollIntoView({block:'center'});
  };
  $('#brClose').onclick=()=>dialog.close();
  // Refresh only a read-only review. Never replace an in-progress edit.
  const refresh=()=>{
    if(!dialog.open||!readOnly)return;
    if(!busy()||snapshot()!==original){
      dialog.close();dialog.remove();
      if(document.body.dataset.view==='plan'&&plan.loaded)openRoomReview(api,{remember,edit,tell});
    }
  };
  if(readOnly)window.addEventListener('ll-render',refresh);
  dialog.onclose=()=>{
    window.removeEventListener('ll-render',refresh);
    dialog.remove();
  };
  document.body.append(dialog);dialog.showModal();focusRoom(false);reset();
}
