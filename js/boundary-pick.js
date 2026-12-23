import {combineScans,reviewScans,scanBoth} from './page-detection.js';
import {isFittingName} from './labelclass.js';
import {doorwayJoins} from './doorways.js';
import {scanWalls} from './scan-walls.js';
import {ringIsUsable,roundRing} from './polyshape.js';

// A PDF can have selectable room labels and a raster drawing tiled behind
// a handful of vector paths. A logo alone is not a scanned plan.
export function rasterPlan(op,OPS,count){
  const images=op.fnArray.filter(k=>k===OPS.paintImageXObject||k===OPS.paintInlineImageXObject).length;
  return (images>0 && count<100) || (images>=5 && count<1000) || (images>=24 && count<20000);
}

// Render unrotated so raster and vector results share PDF user coordinates.
export async function imageWalls(page,box,makeCanvas=()=>document.createElement('canvas')){
  const base=page.getViewport({scale:1,rotation:0});
  const scale=Math.min(3,2400/Math.max(base.width,base.height));
  const viewport=page.getViewport({scale,rotation:0});
  const canvas=makeCanvas();
  canvas.width=Math.ceil(viewport.width);
  canvas.height=Math.ceil(viewport.height);
  try {
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    await page.render({canvasContext:ctx,viewport}).promise;
    return scanWalls(ctx.getImageData(0,0,canvas.width,canvas.height),box);
  } finally { canvas.width=canvas.height=1; }
}

export function boundaryAt(trace,segments,box,point,denom){
  const width=box.x1-box.x0,height=box.y1-box.y0;
  if(!(width>0 && height>0 && denom>0 && segments.length))return null;
  const pxPerPt=Math.min(2,3000/Math.max(width,height));
  const joins=doorwayJoins(segments,denom);
  const opts={segments:segments.concat(joins),box,rooms:[{id:'pick',name:'Room',at:point}],
    denom,pxPerPt,thickness:2,closeGaps:Math.max(1,Math.round(pxPerPt*1.5))};
  const result=trace.traceRegions(opts);
  for(const r of result.regions){
    if(!r.closed||!r.memberIds.includes('pick')||!r.rings.length)continue;
    // A drawn room stores one outer ring. Small symbols can leave tiny
    // interior holes. Show the exact area the shape editor will save.
    const polygon=r.rings.reduce((a,b)=>trace.polygonAreaPt2(a)>trace.polygonAreaPt2(b)?a:b);
    const outer=trace.polygonAreaPt2(polygon);
    if(!ringIsUsable(polygon,denom)||Math.abs(outer-r.areaPt2)>.05*outer)continue;
    if(r.areaM2<.75||r.areaPt2>.85*width*height)continue;
    return {...r,polygon,areaM2:trace.pt2ToM2(outer,denom)};
  }
  return null;
}

// Render at bounded resolution in unrotated page coordinates. No pixels
// leave the browser. The proposals are never committed by the detector.
async function scanRaster(image,box,trace,signal){
  signal?.throwIfAborted();
  if(typeof Worker==='function'){
    let worker;
    try{
      worker=new Worker(new URL('./page-scan-worker.js',import.meta.url),{type:'module'});
      return await new Promise((resolve,reject)=>{
        const abort=()=>reject(signal.reason);
        const timer=setTimeout(()=>reject(Error('Scan timeout')),30000);
        const finish=fn=>value=>{
          clearTimeout(timer);
          signal?.removeEventListener('abort',stop);
          fn(value);
        };
        const stop=finish(abort);
        signal?.addEventListener('abort',stop,{once:true});
        worker.onmessage=e=>finish(resolve)(e.data);
        worker.onerror=e=>{e.preventDefault();finish(reject)(Error('Worker unavailable'))};
        try{worker.postMessage({image,box})}catch(e){finish(reject)(e)}
      });
    }catch(error){
      signal?.throwIfAborted();
      if(error.message==='Scan timeout')throw error;
    }finally{worker?.terminate()}
  }
  return scanBoth(image,box,trace);
}

async function pageMasks(pg,trace,makeCanvas=()=>document.createElement('canvas'),signal){
  const [x0,y0,x1,y1]=pg.view;
  const scale=1080/Math.max(x1-x0,y1-y0);
  const viewport=pg.getViewport({scale,rotation:0});
  const canvas=makeCanvas();
  canvas.width=Math.ceil(viewport.width);
  canvas.height=Math.ceil(viewport.height);
  try{
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    await pg.render({canvasContext:ctx,viewport}).promise;
    return scanRaster(ctx.getImageData(0,0,canvas.width,canvas.height),
      {x0,y0:y1-canvas.height/scale,x1:x0+canvas.width/scale,y1},trace,signal);
  }finally{canvas.width=canvas.height=1}
}

export async function scanPageRooms(pg,trace,makeCanvas){
  return combineScans(await pageMasks(pg,trace,makeCanvas));
}

export function wireBoundaryPick(api){
  const {el,plan,state,planScaleDenom,planSetMode,planDrawShape,shapeTools,
    drawingBytesForTrace,pdfjs,loadTraceModule,lineSegmentsForPage}=api;
  const bar=document.createElement('div');
  bar.className='line';
  bar.style.cssText='display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0';
  bar.innerHTML='<button type="button" class="btn btn-small" aria-pressed="false">Pick room boundary</button>'+
    '<button type="button" class="btn btn-small">Find rooms on page</button>'+
    '<button type="button" class="btn btn-small" hidden>Previous outline</button>'+
    '<button type="button" class="btn btn-small" hidden>Next outline</button>'+
    '<button type="button" class="btn btn-small" hidden>Review assignment</button>'+
    '<span role="status" style="flex:1 1 200px;font-size:13px"></span>';
  el.planView.before(bar);
  const [pick,scanPage,prev,next,accept,note]=bar.children;
  let job=null;
  function publish(detail){
    window.dispatchEvent(new CustomEvent('ll-page-scan',{detail}));
  }
  function masks(){
    const {page,drawingId,viewer}=plan;
    if(job&&job.page===page&&job.drawingId===drawingId&&job.viewer===viewer)return job.promise;
    job?.controller.abort();
    const controller=new AbortController(),{signal}=controller;
    const current=job={page,drawingId,viewer,controller};
    current.promise=(async()=>{
      const [trace,rec]=await Promise.all([loadTraceModule(),drawingBytesForTrace()]);
      signal.throwIfAborted();
      if(!rec?.bytes)throw Error('Missing PDF');
      const doc=await pdfjs.getDocument({data:rec.bytes.slice(0),verbosity:0}).promise;
      try{
        const scans=await pageMasks(await doc.getPage(page),trace,undefined,signal);
        signal.throwIfAborted();
        return {trace,scans};
      }finally{await doc.destroy()}
    })().catch(err=>{if(current===job)job=null;throw err});
    return current.promise;
  }
  function select(scans,trace){
    const existing=state.rooms.filter(r=>r.poly?.length && Number(r.polyPage||r.page||1)===plan.page &&
      (!r.polyDrawing||r.polyDrawing===plan.drawingId));
    const labels=plan.useScanLabels===false?[]:state.rooms.filter(r=>Number(r.page||1)===plan.page&&Number.isFinite(r.at?.x)&&
      Number.isFinite(r.at?.y)&&!isFittingName(r.name)&&!r.dimensionHint);
    const {choices,withheld}=reviewScans(scans,labels,existing,area=>trace.pt2ToM2(area,planScaleDenom()));
    const matched=new Set(choices.filter(r=>!r.possibleMerge).map(r=>r.label));
    return {choices,withheld,located:labels.length,missing:labels.filter(r=>!existing.includes(r)&&!matched.has(r)).length};
  }
  async function automatic(){
    const pending=masks(),current=job;
    publish({busy:true,page:plan.page});
    try{
      const {scans,trace}=await pending;
      if(job!==current)return;
      const refresh=()=>{
        if(job!==current||plan.page!==current.page||plan.drawingId!==current.drawingId)return;
        if(state.ui.busy||state.ui.autoSetupBusy||state.ui.traceBusy){
          current.timer=setTimeout(refresh,200);return;
        }
        const {choices,withheld,located,missing}=select(scans,trace);
        publish({page:plan.page,total:choices.length,withheld,located,missing,agreed:choices.filter(c=>c.agreement).length});
      };
      current.refresh=refresh;
      refresh();
    }catch{if(!job||job===current)publish(null)}
  }
  window.addEventListener('ll-save',()=>{
    if(job?.refresh){clearTimeout(job.timer);job.timer=setTimeout(job.refresh,250)}
  });
  let scanning=false,active=false,serial=0,proposal=null,start=null,cache=null;
  function cancel(message=''){
    serial++;scanning=false;active=false;start=null;
    if(proposal)plan.overlay?.clearPendingRing?.();
    proposal=null;accept.hidden=true;
    prev.hidden=next.hidden=true;
    scanPage.hidden=false;
    prev.onclick=next.onclick=null;
    pick.textContent='Pick room boundary';pick.setAttribute('aria-pressed','false');
    note.textContent=message;
  }
  scanPage.id='findPageRooms';
  pick.onclick=()=>{
    if(active)return cancel();
    if(!plan.loaded||state.ui.traceBusy||state.ui.autoSetupBusy||shapeTools.pendingShape||plan.overlay?.hasDraft?.()){
      note.textContent='Finish the current drawing or measurement first.';return;
    }
    planSetMode('select');active=true;
    scanPage.hidden=true;
    pick.textContent='Cancel pick';pick.setAttribute('aria-pressed','true');
    note.textContent='Tap inside a room, away from text and furniture. Check the scale first.';
  };
  scanPage.onclick=async()=>{
    if(active)return;
    pick.onclick();
    if(!active)return;
    const run=++serial,page=plan.page,id=plan.drawingId,viewer=plan.viewer,denom=planScaleDenom();
    const stale=()=>run!==serial||page!==plan.page||id!==plan.drawingId||viewer!==plan.viewer||denom!==planScaleDenom();
    scanning=true;pick.textContent='Cancel search';
    note.textContent='Checking wall lines and door gaps…';
    try{
      const {trace,scans}=await masks();
      if(stale())return;
      const {choices}=select(scans,trace);
      if(!choices.length)return cancel('No new enclosures found. Try Pick room boundary or draw a room.');
      let index=0;
      function show(i){
        if(stale())return cancel('Drawing or scale changed. Search again.');
        index=(i+choices.length)%choices.length;
        const polygon=roundRing(choices[index].rings[0]);
        const areaM2=trace.pt2ToM2(trace.polygonAreaPt2(polygon),denom);
        proposal={region:{polygon,areaM2},page,scan:true,stale,label:choices[index].possibleMerge?null:choices[index].label};
        plan.overlay.setPendingRing(polygon,page);
        note.textContent='Outline '+(index+1)+' of '+choices.length+' · '+areaM2.toFixed(2)+' m² at 1:'+denom+'. Check edges and scale.'+
          (choices[index].possibleMerge?' Possible combined rooms. Check every doorway and select a room manually only if the outline covers one room.':choices[index].agreement?' Both scans agree.':' Check this proposed boundary carefully.')+
          (proposal.label?' Suggested room: '+choices[index].label.name:'')+
          (choices[index].areaConflict?' Area differs by over 10% from the saved room. Check the scale and walls.':'');
      }
      prev.hidden=next.hidden=choices.length===1;
      prev.onclick=()=>show(index-1);
      next.onclick=()=>show(index+1);
      pick.textContent='Cancel review';accept.hidden=false;
      show(0);
    }catch{if(run===serial)cancel('Could not scan this page. Try picking a room manually.')}
    finally{if(run===serial&&stale())cancel('Drawing or scale changed. Search again.')}
  };
  async function find(point){
    const run=++serial,page=plan.page,id=plan.drawingId,denom=planScaleDenom(),viewer=plan.viewer;
    const stale=()=>run!==serial||viewer!==plan.viewer||page!==plan.page||id!==plan.drawingId||denom!==planScaleDenom();
    note.textContent='Reading walls…';
    try{
      const trace=await loadTraceModule();
      if(stale())return;
      if(!cache||cache.page!==page||cache.viewer!==viewer||cache.id!==id){
        const rec=await drawingBytesForTrace();
        if(!rec?.bytes)throw Error('Reopen the PDF to read its walls.');
        const doc=await pdfjs.getDocument({data:rec.bytes.slice(0),verbosity:0}).promise;
        try{
          const pg=await doc.getPage(page),[x0,y0,x1,y1]=pg.view,box={x0,y0,x1,y1};
          const op=await pg.getOperatorList();
          let lines=lineSegmentsForPage(op.fnArray,op.argsArray,pdfjs.OPS,trace);
          const scan=lines.length<8 || (lines.length<100 && rasterPlan(op,pdfjs.OPS,lines.length));
          if(scan)lines=await imageWalls(pg,box);
          if(stale())return;
          cache={page,viewer,id,box,lines,scan};
        }finally{await doc.destroy();}
      }
      if(stale())return;
      const {box,lines,scan}=cache;
      const styles=scan?[]:trace.styleCounts(lines).slice(0,2).map(([key])=>trace.filterByStyle(lines,key));
      let region;
      for(const group of [...styles,lines]){
        region=boundaryAt(trace,group,box,point,denom);
        if(region)break;
      }
      if(!region){note.textContent='No reliable closed boundary here. Tap another spot or cancel and draw it.';return;}
      proposal={region,page,stale,scan};
      plan.overlay.setPendingRing(region.polygon,page);
      plan.overlay.render();
      accept.hidden=false;
      note.textContent=(scan?'Experimental scan · verify manually':'Boundary estimate')+' · '+region.areaM2.toFixed(2)+' m² at 1:'+denom+'. Check the highlighted edges and scale before assigning.';
    }catch(err){if(run===serial)cancel('Could not read these walls. Try drawing the room manually.');}
  }
  accept.onclick=()=>{
    if(!proposal||proposal.stale()||shapeTools.pendingShape)return cancel('Drawing changed. Pick again.');
    const {region,page,scan,label}=proposal;
    cancel();planDrawShape(region.polygon,{page});
    if (!shapeTools.pendingShape || !el.planShapeAssignRoom)return;
    shapeTools.pendingShape.picked=true;
    shapeTools.pendingShape.scan=scan;
    shapeTools.pendingShape.denom=planScaleDenom();
    const list=el.planShapeAssignRoom;
    list.prepend(new Option('Choose a room…','__pending__'));
    const target=state.rooms.find(r=>r.id===(scan?label?.id:state.ui.openId) && !(Number(r.area)>0) && Number(r.page||page)===page);
    list.value=target&&Array.from(list.options).some(o=>o.value===target.id)?target.id:'__pending__';
    if(el.planShapeAssignClose)el.planShapeAssignClose.title='Discard boundary';
  };
  function intercept(e){
    if(!active)return;
    e.stopImmediatePropagation();
    if(e.type==='pointerdown')start={x:e.clientX,y:e.clientY,id:e.pointerId};
    if(e.type==='pointercancel')start=null;
    if(e.type!=='pointerup'||!start||e.pointerId!==start.id)return;
    const delta=Math.hypot(e.clientX-start.x,e.clientY-start.y);start=null;
    if(delta>7||proposal||!active||scanning)return;
    const canvas=el.planView.querySelector('#planCanvas'),vp=plan.viewer?.getViewport();
    if(!canvas||!vp)return;
    const b=canvas.getBoundingClientRect();
    if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)return;
    const [x,y]=vp.convertToPdfPoint((e.clientX-b.left)*vp.width/b.width,(e.clientY-b.top)*vp.height/b.height);
    find({x,y});
  }
  for(const type of ['pointerdown','pointerup','pointercancel','click','dblclick'])el.planView.addEventListener(type,intercept,true);
  document.addEventListener('keydown',e=>{if(active&&e.key==='Escape')cancel();});
  function reset(){
    cancel();cache=null;
    clearTimeout(job?.timer);job?.controller.abort();job=null;publish(null);
  }
  reset.automatic=automatic;
  return reset;
}
