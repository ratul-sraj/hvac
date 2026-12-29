import {survey, windowHints} from './envelope.js';
import {DEFAULT_SCALE_DENOM} from './planview.js';
import {length, lengthUnit, fmtArea, areaUnit} from './units.js';

export function envelopeReview(host, state, room, plan, height, sys) {
  if (!room.polyDrawing || room.polyDrawing!==plan.drawingId || !room.polyPage ||
      !Array.isArray(room.poly) || room.subZone) return;
  const scale=Number(state.project.planScale)||DEFAULT_SCALE_DENOM;
  const peers=state.rooms.filter(r=>r!==room && !r.subZone && r.polyDrawing===room.polyDrawing &&
    r.polyPage===room.polyPage && Array.isArray(r.poly));
  const panel=document.createElement('details');
  panel.className='envelope-review';
  panel.innerHTML='<summary>Review exterior walls · estimate</summary><div></div>';
  host.before(panel);
  const body=panel.lastElementChild;
  panel.addEventListener('toggle', async ()=>{
    if (!panel.open || body.childElementCount) return;
    const result=survey(room.poly,peers.map(r=>r.poly),scale);
    if (!result) {
      body.textContent='Check this complex outline manually against the plan.';
      return;
    }
    const {totals,sides,pieces,unit}=result;
    const distance=m=>length(m,sys).toFixed(1)+'\u00a0'+lengthUnit(sys);
    const xs=room.poly.map(p=>p.x*unit), ys=room.poly.map(p=>-p.y*unit);
    const x=Math.min(...xs), y=Math.min(...ys);
    const w=Math.max(...xs)-x, h=Math.max(...ys)-y, pad=Math.max(w,h)*.09;
    const paths={outside:'',shared:'',unknown:''};
    const line=p=>'M'+(p.px+p.ny*p.len/2)+' '+(-p.py+p.nx*p.len/2)+'l'+(-p.ny*p.len)+' '+(-p.nx*p.len);
    for (const p of pieces) paths[p.kind]+=line(p);
    body.innerHTML=`
      <p>Based on ${peers.length+1} outlines on page ${Number(room.polyPage)} at 1:${scale}. Missing rooms can look like outside space. Verify scale and north on the drawing.</p>
      <svg role="img" aria-label="Estimated wall locations in PDF coordinates" viewBox="${x-pad} ${y-pad} ${w+2*pad} ${h+2*pad}" fill="none" stroke-width="${pad*.32}" stroke-linecap="round">
        <path stroke="#08766c" d="${paths.outside}"/>
        <path stroke="#526379" d="${paths.shared}"/>
        <path stroke="#bd6200" d="${paths.unknown}"/>
        <path stroke="#3873ed" stroke-width="${pad*.16}"/>
      </svg>
      <strong>Likely exterior · ${distance(totals.outside)}</strong>
      <p>${Object.entries(sides).map(([s,m])=>s+' '+distance(m)).join(' · ')}</p>
      <p>Shared (grey) ${distance(totals.shared)} · Uncertain (orange) ${distance(totals.unknown)}</p>
      <p>${height>0 && totals.outside ? 'Estimated gross exterior area '+fmtArea(totals.outside*height,sys)+' '+areaUnit(sys)+' at '+distance(height)+' high.' : 'Verify exposure manually.'} Check glazing and solar orientation before editing the Rooms table. Load inputs stay unchanged.</p>
      <p role="status">Checking PDF for possible windows…</p>`;
    const status=body.lastElementChild;
    try {
      const segments=await plan.viewer?.pageLines(room.polyPage);
      if (!panel.isConnected) return;
      const hints=segments?.length && windowHints(result,segments);
      if (hints) {
        body.querySelector('path:last-child').setAttribute('d',[...hints].map(line).join(''));
        status.textContent=hints.size ? 'Blue marks show possible windows. Check for vents and confirm each width and height on the window schedule.' :
          'No clear window pattern found. Check glazing manually.';
        return;
      }
    } catch { /* Scans and unavailable drawings need manual review. */ }
    status.textContent='Window check unavailable. Verify glazing manually.';
  });
}
