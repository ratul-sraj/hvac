// One immutable file per comment. The user's shared folder provides transport.
export async function reviewKey(project, rooms) {
  const key = JSON.stringify([project.name, rooms.map(r=>[r.id,r.number,r.name,r.level]).sort(
    (a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0)]);
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}

export async function postComment(folder,key,room,author,text) {
  if (!room.id || !author.trim() || !text.trim() || author.length>48 || text.length>280)
    throw Error('Choose a room and enter your name and a comment.');
  const entry = {key,room:room.id,author:author.trim(),text:text.trim(),at:Date.now()};
  const file = await folder.getFileHandle('loadlens-'+key+'-'+crypto.randomUUID()+'.json',{create:true});
  const stream = await file.createWritable();
  try { await stream.write(JSON.stringify(entry)); await stream.close(); }
  catch (error) { try {await stream.abort()} catch {} throw error; }
}

export async function readComments(folder,key,rooms) {
  const valid = new Set(rooms.map(r=>r.id));
  const notes = [];
  let skipped=0;
  for await (const [name,handle] of folder.entries()) {
    if (!name.startsWith('loadlens-'+key+'-') || !name.endsWith('.json') || handle.kind!=='file') continue;
    try {
      const file=await handle.getFile();
      if(file.size>8192) throw Error();
      const n=JSON.parse(await file.text());
      if(n.key!==key || !valid.has(n.room) || typeof n.author!=='string' || !n.author.trim() ||
         n.author.length>48 || typeof n.text!=='string' || !n.text.trim() || n.text.length>280 ||
         !Number.isSafeInteger(n.at) || n.at<0 || n.at>8640000000000000) throw Error();
      notes.push(n);
    } catch {skipped++}
  }
  return {notes:notes.sort((a,b)=>b.at-a.at),skipped};
}

export function teamReview(host,state) {
  const panel=document.createElement('section');
  panel.className='paper prompt team-review';
  host.append(panel);
  panel.innerHTML='<h2>Team comments</h2><p>Open the same review copy and choose a dedicated shared folder synced by your cloud provider. Each comment saves your name, room ID, project fingerprint, time and message in a separate file visible to everyone with folder access. Names are self-reported. Comments stay separate from approvals and reports.</p>';
  if (!window.showDirectoryPicker || !crypto.subtle || !state.rooms.length) {
    panel.insertAdjacentHTML('beforeend','<p class="quiet">'+(!state.rooms.length?'Open a project to start a discussion.':'Use desktop Chrome or Edge with a synced folder, or use the JSON handoff above.')+'</p>');
    return;
  }
  panel.insertAdjacentHTML('beforeend','<button type="button" class="action connect-team">Choose shared folder</button><div role="status"></div><div hidden class="thread"><div class="team-fields"><label>Room<select></select></label><label>Your name<input maxlength="48" autocomplete="off"></label></div><label>Comment<textarea rows="2" maxlength="280"></textarea></label><div class="line"><button class="action primary post-team">Post comment</button><button class="action refresh-team">Refresh</button><button class="action leave-team">Disconnect</button></div><div class="notes"></div></div>');
  const q=s=>panel.querySelector(s), status=q('[role=status]'), thread=q('.thread');
  const rooms=state.rooms.filter(r=>r.id);
  rooms.forEach((r,i)=>q('select').add(new Option([r.level,r.number,r.name].filter(Boolean).join(' · ')+' (#'+(i+1)+')',i)));
  let directory,key,revision=0;
  function disconnect(){
    revision++;directory=null;thread.hidden=true;q('.connect-team').hidden=false;
    q('.notes').replaceChildren();q('textarea').value='';q('input').value='';status.textContent='Disconnected';
  }
  async function refresh(){
    const token=++revision;
    const {notes,skipped}=await readComments(directory,key,rooms);
    if(token!==revision || !panel.isConnected)return;
    q('.notes').replaceChildren();
    const target=rooms[q('select').selectedIndex];
    const matches=notes.filter(n=>n.room===target?.id);
    status.textContent=matches.length+' comments for this room · '+notes.length+' in project'+(skipped?' · '+skipped+' unreadable files':'');
    for(const note of matches){
      const p=document.createElement('p'), title=document.createElement('strong');
      title.textContent=note.author+' · '+new Date(note.at).toLocaleString();
      p.append(title,document.createElement('br'),note.text);
      q('.notes').append(p);
    }
  }
  function run(fn){return async()=>{
    const controls=panel.querySelectorAll('button,input,textarea,select');
    controls.forEach(b=>b.disabled=true);
    try{await fn()}catch(e){if(e.name!=='AbortError')status.textContent='Could not finish. '+e.message}
    finally{controls.forEach(b=>b.disabled=false)}
  }}
  q('.connect-team').onclick=run(async()=>{
    const folder=await window.showDirectoryPicker({mode:'readwrite'});
    key=await reviewKey(state.project,rooms);directory=folder;
    thread.hidden=false;q('.connect-team').hidden=true;await refresh();
  });
  q('select').onchange=q('.refresh-team').onclick=run(refresh);
  q('.leave-team').onclick=disconnect;
  q('.post-team').onclick=run(async()=>{
    if(!panel.isConnected || key!==await reviewKey(state.project,state.rooms.filter(r=>r.id)))return disconnect();
    await postComment(directory,key,rooms[q('select').selectedIndex],q('input').value,q('textarea').value);
    q('textarea').value='';await refresh();
  });
}
