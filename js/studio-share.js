// A linked file is opt-in, scoped to one project and one browser tab.
// A folder provider can sync this JSON. No cloud service or credentials are embedded.
export function linkDraft(snapshot,notify){
  let target,baseline,pending,session=0,busy=false,failed=false;
  async function read(file){
    const f=await file.getFile();
    if(f.size>32*1024*1024)throw Error('This file is larger than the linked draft limit.');
    return f.text();
  }
  function disconnect(){
    target=null;session++;pending=null;failed=false;notify('Disconnected');
  }
  async function flush(){
    if(busy||!target||!pending||failed)return;
    const file=target,generation=session;
    busy=true;
    try{
      while(pending&&generation===session){
        const payload=pending;
        pending=null;
        if(payload===baseline)continue;
        if(await read(file)!==baseline)throw Error('File changed elsewhere. Save a new copy to keep both versions.');
        if(generation!==session)return;
        const stream=await file.createWritable();
        try{
          if(generation!==session){await stream.abort();return}
          await stream.write(payload);
          if(generation!==session){await stream.abort();return}
          await stream.close();
        }catch(error){try{await stream.abort()}catch{}throw error}
        baseline=payload;
        if(generation===session)notify('Linked · '+file.name);
      }
    }catch(error){
      if(generation===session){failed=true;notify('Sync paused · '+error.message,true)}
    }finally{busy=false;if(pending&&!failed&&target)flush()}
  }
  function queue(){
    if(!target||failed)return;
    pending=JSON.stringify({app:'LoadLens',v:1,...JSON.parse(snapshot())},null,2);
    void flush();
  }
  return {
    get active(){return !!target},get writing(){return busy},
    async connect(){
      if(busy)throw Error('Please wait for the current write.');
      const file=await window.showSaveFilePicker({suggestedName:'LoadLens-working-copy.json',types:[{description:'LoadLens project',accept:{'application/json':['.json']}}]});
      const text=await read(file);
      if(text.length)throw Error('Pick a new file name so an existing project stays intact.');
      target=file;session++;baseline=text;failed=false;
      queue();
    },
    queue,disconnect
  };
}
export function noteChanges(rooms,other){
  const key=r=>JSON.stringify([r.level||'',r.number||'',r.name||'']);
  const notes=new Map();
  for(const r of other){
    if(!r||typeof r.reviewNote!=='string'||!r.reviewNote.trim())continue;
    const k=key(r);
    notes.set(k,notes.has(k)?null:r);
  }
  const count=new Map();
  for(const r of rooms)count.set(key(r),(count.get(key(r))||0)+1);
  const changes=[];
  for(const r of rooms){
    const source=notes.get(key(r));
    if(!source||count.get(key(r))!==1||!r.id||source.id!==r.id)continue;
    const note=source.reviewNote.trim().slice(0,280);
    if(!String(r.reviewNote||'').includes(note))changes.push({room:r,note});
  }
  return changes;
}
