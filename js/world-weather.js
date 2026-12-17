import { CLIMATE_TABLE } from './climates.js';

export const normalize=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
export function stationFor(country, city, rows) {
  const cities=CLIMATE_TABLE[country]?.cities;
  if(!cities || rows.filter(r=>normalize(r[0])===normalize(city)).length!==1)return null;
  return Object.entries(cities).find(([name])=>normalize(name)===normalize(city))?.[1] || null;
}

// Screening statistic, not a published design condition. Pair WB with the same hot hours.
export function screening(data,start,end) {
  const {T2M:dry,T2MWET:wet}=data.properties.parameter;
  const hours=(Date.UTC(end+1,0)-Date.UTC(start,0))/3600000;
  const pairs=[];
  for(let t=Date.UTC(start,0);t<Date.UTC(end+1,0);t+=3600000){
    const key=new Date(t).toISOString().slice(0,13).replace(/[-T]/g,'');
    const d=dry[key],w=wet[key];
    if(Number.isFinite(d)&&d>=-90&&d<=65)pairs.push([d,w]);
  }
  if(pairs.length<hours*.999)throw Error('Incomplete hourly data');
  pairs.sort((a,b)=>b[0]-a[0]);
  const threshold=pairs[Math.ceil(pairs.length*.004)-1][0];
  const hot=pairs.filter(([d])=>Math.abs(d-threshold)<=0.5);
  // Wet bulb is only used for the coincident band. Never remove hours from
  // the dry-bulb distribution because a paired wet bulb was invalid.
  const band=hot.filter(([d,w])=>Number.isFinite(w)&&w>=-95&&w<=d);
  if(band.length<hot.length*.95 || band.length<10)throw Error('Incomplete wet bulb data');
  const mean=band.reduce((s,p)=>s+p[1],0)/band.length;
  if(mean>threshold)throw Error('Invalid wet bulb');
  return {db:+threshold.toFixed(1),wb:+mean.toFixed(1),indicative:true,
    why:'NASA POWER gridded hourly data '+start+'–'+end+', 99.6th percentile dry bulb and mean wet bulb within ±0.5 °C. Preliminary only'};
}
export async function estimate(lat,lon,signal) {
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180)throw Error('Invalid coordinates');
  const end=new Date().getUTCFullYear()-1,start=end-2;
  const query=new URLSearchParams({parameters:'T2M,T2MWET',community:'RE',longitude:lon.toFixed(3),latitude:lat.toFixed(3),start:start+'0101',end:end+'1231',format:'JSON'});
  const res=await fetch('https://power.larc.nasa.gov/api/temporal/hourly/point?'+query,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
  if(!res.ok)throw Error('Weather unavailable');
  return screening(await res.json(),start,end);
}

export function wireWorld({state,apply}) {
  const by=id=>document.getElementById('world-'+id);
  const country=by('country'),search=by('search'),city=by('city'),note=by('note'),use=by('use');
  const lat=by('lat'),lon=by('lon'),manual=by('manual');
  let places,request,loading;
  function cancel(){
    request?.abort();request=null;
    use.disabled=false;
  }
  function reset(){
    cancel();
    by('panel').open=false;
    note.textContent='';
  }
  function update(){
    cancel();
    const custom=manual.checked;
    by('coords').hidden=!custom;
    city.disabled=custom;
    search.disabled=custom;
    const [name,rows]=places[country.value];
    const row=rows[city.value];
    const preset=!custom&&row&&stationFor(name,row[0],rows);
    use.disabled=!custom&&!row;
    use.textContent=preset?'Use preset':'Get estimate';
    note.textContent=use.disabled?'No matching city. Try another name or enter coordinates.':
      preset?(preset.station||preset.why)+' · '+preset.db+' °C DB / '+preset.wb+' °C WB':
      'Get estimate sends coordinates to NASA POWER. No drawings or project details are sent. Verify the estimate before sizing.';
  }
  function filter(){
    const q=normalize(search.value);
    const rows=places[country.value][1];
    const options=[];
    rows.forEach(([name,area],i)=>{
      const label=[name,area].filter(Boolean).join(', ');
      if(normalize(label).includes(q))options.push(new Option(label,String(i)));
    });
    city.replaceChildren(...options);
    update();
  }
  function selectCountry(){
    search.value='';
    lat.value=lon.value='';
    manual.checked=!places[country.value][1].length;
    filter();
  }
  by('panel').addEventListener('toggle',async()=>{
    if(!by('panel').open){cancel();return;}
    if(places){update();return;}
    if(loading)return;
    loading=true;
    try{
      places=(await import('./world-places.js')).default;
      for(const [code,[name]] of Object.entries(places).sort((a,b)=>a[1][0].localeCompare(b[1][0]))){
        country.add(new Option(name,code));
        if(name===state.project.country)country.value=code;
      }
      by('fields').hidden=false;
      selectCountry();
      const i=places[country.value][1].findIndex(r=>r[0]===state.project.city);
      if(i>=0){city.value=String(i);update();}
    }catch{note.textContent='Directory unavailable. Reopen to retry or use the presets below.';}
    finally{loading=false;}
  });
  country.onchange=selectCountry;
  search.oninput=filter;
  city.onchange=manual.onchange=lat.oninput=lon.oninput=update;
  use.onclick=async()=>{
    const [name,rows]=places[country.value];
    const custom=manual.checked;
    if(custom&&[lat,lon].some(input=>!input.reportValidity()))return;
    const [place,area,y,x]=custom?['','',lat.valueAsNumber,lon.valueAsNumber]:rows[city.value];
    const label=custom?y.toFixed(3)+', '+x.toFixed(3):[place,area].filter(Boolean).join(', ');
    const preset=!custom&&stationFor(name,place,rows);
    const token=request=new AbortController();
    const timer=setTimeout(()=>token.abort(),30000);
    use.disabled=true;
    note.textContent='Reading three years of hourly weather…';
    try{
      const result=preset||await estimate(y,x,token.signal);
      if(request!==token)return;
      apply(name,label,result);
      reset();
    }catch{
      if(request===token)note.textContent='Weather unavailable or incomplete. Retry or use verified local values. No new estimate applied.';
    }finally{clearTimeout(timer);if(request===token)cancel();}
  };
  return reset;
}
