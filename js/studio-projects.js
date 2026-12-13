// Revisions are immutable. Drawings use a separate store keyed by their SHA-256 digest.
function db(){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('loadlens-library',1);
    request.onupgradeneeded=()=>{
      request.result.createObjectStore('versions',{keyPath:'id'});
      request.result.createObjectStore('files');
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>reject(Error('Close other preview tabs and retry'));
  });
}
async function run(write,work){
  const d=await db();
  try{
    return await new Promise((resolve,reject)=>{
      const t=d.transaction(['versions','files'],write?'readwrite':'readonly');
      const req=work(t.objectStore('versions'),t.objectStore('files'));
      t.oncomplete=()=>resolve(req?.result);
      t.onabort=()=>reject(t.error);
    });
  }finally{d.close()}
}
export async function versions(){
  const items=await run(false,v=>v.getAll());
  return items.sort((a,b)=>b.at-a.at);
}
export async function checkpoint(snapshot,bytes,thumb,tag){
  const rec={...snapshot,at:Date.now(),id:crypto.randomUUID(),thumb,tag};
  if(bytes?.byteLength){
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    rec.file=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  }
  await run(true,(v,f)=>{
    if(rec.file)f.put(bytes,rec.file);
    return v.add(rec);
  });
  return rec;
}
export const getFile=id=>run(false,(_,f)=>f.get(id));
export async function removeVersion(id){
  return run(true,(v,f)=>{
    const q=v.getAll();
    q.onsuccess=()=>{
      const rec=q.result.find(r=>r.id===id);
      if(rec?.file&&!q.result.some(r=>r.id!==id&&r.file===rec.file))f.delete(rec.file);
      v.delete(id);
    };
  });
}
export function thumbnail(canvas,w=320){
  if(!canvas?.width||!canvas.height)return '';
  const c=document.createElement('canvas');
  const k=Math.min(1,w/Math.max(canvas.width,canvas.height));
  c.width=canvas.width*k;c.height=canvas.height*k;
  const ctx=c.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);
  ctx.drawImage(canvas,0,0,c.width,c.height);
  return c.toDataURL('image/jpeg',.83);
}
