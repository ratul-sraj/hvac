// Recover enclosed floor regions directly from a rendered page. Work in PDF
// orientation (y up), independent of scale, room labels and printed areas.
export function enclosedSpaces(image,box,trace,{threshold=135,erosion=1,bridge=.15,faint=false,angle,recoverThin=false,restoreStrokes=false,bridgeDoors=false,penDoors=false}={}){
  const {width:w,height:h,data}=image;
  const size=w*h,short=Math.min(w,h);
  if(size>6000000||short<80||data.length!==4*size)return [];
  angle??=skewAngle(data,w,h);
  const c=Math.cos(angle),s=Math.sin(angle);
  const paper=new Uint8Array(size);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const col=Math.round(w/2+c*(x-w/2)-s*(y-h/2));
    const row=Math.round(h/2+s*(x-w/2)+c*(y-h/2));
    if(col<0||row<0||col>=w||row>=h){paper[(h-y-1)*w+x]=faint ? 255 : 1;continue}
    const i=4*(row*w+col);
    const gray=data[i+3]<128 ? 255 : data[i]*.299+data[i+1]*.587+data[i+2]*.114;
    paper[(h-y-1)*w+x]=faint ? Math.round(gray) : +(gray>threshold);
  }
  if(penDoors)return traceRooms(penWalls(paper,w,h,short));
  const repairs=recoverThin ? [] : null;
  const {walls,weight}=faint ? {walls:penMask(paper,w,h,short*bridge)} :
    solidMask(paper,w,h,short,bridge,erosion,trace,repairs,restoreStrokes,bridgeDoors);
  const original=traceRooms(walls,weight);
  // Preserve the thin-pen fallback on sparse pages.
  if(!repairs?.length || original.length<4)return original;
  // Retain new walls only if they enclose substantial previously missing
  // floor space. A split of an existing room alone is weak evidence.
  for(const [start,end,step] of repairs)for(let i=start;i<end;i+=step)walls[i]=1;
  const repaired=traceRooms(walls,weight);
  const area=rooms=>rooms.reduce((sum,r)=>sum+r.areaPt2,0);
  return repaired.length>original.length &&
    area(repaired)>area(original)+.02*(box.x1-box.x0)*(box.y1-box.y0) ? repaired : original;

  function traceRooms(mask,weight){
    let closed,visited;
    const seen=new Uint8Array(size),rooms=[];
    const scale=w/(box.x1-box.x0);
    for(let i=0;i<size;i++){
      if(seen[i]||mask[i])continue;
      const region=trace.regionAt(mask,w,h,i%w,Math.floor(i/w),{seen});
      const {x0,x1,y0,y1}=region.bbox;
      if(x0===0||y0===0||x1>=w-1||y1>=h-1||region.areaPx<size*(faint ? .004 : .0022)||
         region.areaPx>size*.62||Math.min(x1-x0,y1-y0)<short*.03||
         region.areaPx<.33*(x1-x0)*(y1-y0))continue;
      // Only reconsider indented interiors in the wall-weight doorway pass.
      if(weight && region.areaPx<.85*(x1-x0+1)*(y1-y0+1)){
        const pieces=splitAtJamb(region);
        if(pieces){rooms.push(...pieces);continue}
      }
      const room=outline(region);
      if(room)rooms.push(room);
    }
    return rooms;

    // A diagonal crack where a jamb meets a return can connect two rooms.
    // Seal roughly one wall thickness on a scratch grid. Closing only adds
    // wall pixels, so the resulting components stay inside the original.
    function splitAtJamb(region){
      closed??=trace.morphClose(mask,w,h,weight*.6);
      visited??=new Uint8Array(size);
      const parts=[];
      let covered=0;
      for(const p of region.cells){
        if(closed[p]||visited[p])continue;
        const part=trace.regionAt(closed,w,h,p%w,Math.floor(p/w),{seen:visited});
        const {x0,x1,y0,y1}=part.bbox;
        const dx=x1-x0+1,dy=y1-y0+1;
        // Reject narrow passages, tiny recesses and irregular residuals.
        if(Math.min(dx,dy)<Math.max(3.5*weight,.45*Math.max(dx,dy)) ||
           part.areaPx<Math.max(.004*size,.1*region.areaPx,.8*dx*dy))continue;
        covered+=part.areaPx;
        parts.push(part);
      }
      // Preserve the original unless all substantial parts trace successfully.
      if(parts.length<2||covered<.96*region.areaPx)return null;
      const pieces=parts.map(outline);
      return pieces.every(Boolean)?pieces:null;
    }

    function outline(region){
      const rings=trace.outlineFromRegion(region,w,box,scale,{simplifyTolPt:1.4/scale});
      const ring=rings.sort((a,b)=>trace.polygonAreaPt2(b)-trace.polygonAreaPt2(a))[0];
      if(!ring||ring.length<3)return null;
      const areaPt2=trace.polygonAreaPt2(ring);
      if(areaPt2*scale*scale>region.areaPx*1.12)return null;
      const cx=box.x0+w/(2*scale),cy=box.y0+h/(2*scale);
      const mapped=ring.map(({x,y})=>({x:cx+c*(x-cx)+s*(y-cy),y:cy+c*(y-cy)-s*(x-cx)}));
      if(mapped.every(p=>p.x>=box.x0&&p.y>=box.y0&&p.x<=box.x1&&p.y<=box.y1))
        return {rings:[mapped],areaPt2};
    }
  }
}
// Score how strongly sampled ink lines up along rows and columns. Sample
// only the central sheet so triangular scan borders cannot dominate.
export function skewAngle(data,w,h){
  const n=Math.ceil(Math.hypot(w,h)),hist=new Uint16Array(2*n+4);
  const xy=[];
  const stride=Math.max(1,Math.floor(Math.min(w,h)/450));
  for(let y=Math.floor(h*.12);y<h*.88;y+=stride)for(let x=Math.floor(w*.12);x<w*.88;x+=stride){
    const i=(y*w+x)*4;
    if(data[i+3]>127&&data[i]+data[i+1]+data[i+2]<400)xy.push(x-w/2,y-h/2);
  }
  // On pale scans the dark-ink sample can be empty. Sample at pixel
  // resolution so a one-pixel partition cannot fall between strides.
  // Reject dense backgrounds and bound the angular search cost.
  if(xy.length<200){
    xy.length=0;
    for(let y=Math.floor(h*.12);y<h*.88;y++)for(let x=Math.floor(w*.12);x<w*.88;x++){
      const i=(y*w+x)*4;
      if(data[i+3]>127&&data[i]+data[i+1]+data[i+2]<690){
        xy.push(x-w/2,y-h/2);
        if(xy.length>40000)return 0;
      }
    }
    if(xy.length<200)return 0;
  }
  function score(angle){
    const c=Math.cos(angle),s=Math.sin(angle);
    hist.fill(0);
    let value=0;
    for(let i=0;i<xy.length;i+=2){
      const x=xy[i],y=xy[i+1];
      value+=hist[Math.floor(x*c+y*s+n/2)]++;
      value+=hist[Math.floor(y*c-x*s+n*1.5)]++;
    }
    return value;
  }
  let best=0,max=score(0),base=max;
  for(let i=-89;i<=90;i++){
    const angle=i*Math.PI/360,v=score(angle);
    if(v>max){max=v;best=angle}
  }
  const coarse=best;
  for(let i=-5;i<=5;i++){
    const angle=coarse+i*Math.PI/3600,v=score(angle);
    if(v>max){max=v;best=angle}
  }
  return max>base*1.08?best:0;
}

function initialEnclosures(image,box,trace,angle,restoreStrokes,bridgeDoors){
  const short=Math.min(image.width,image.height);
  const solid=enclosedSpaces(image,box,trace,{angle,restoreStrokes,bridgeDoors,recoverThin:true,erosion:Math.max(1,Math.round(short/1080))});
  if(solid.length>=4 || solid.reduce((sum,r)=>sum+r.areaPt2,0)>.44*(box.x1-box.x0)*(box.y1-box.y0))return solid;
  // Thin pen drawings often lose the entire wall network during erosion.
  const pen=enclosedSpaces(image,box,trace,{angle,threshold:185,erosion:0,bridge:.075});
  return pen.length>solid.length*1.6?pen:solid;
}
// Compare each thin stroke to paper on both sides. A faint line can be
// continuous even when individual antialiased pixels miss a fixed cutoff.
function penMask(gray,w,h,gap){
  const walls=new Uint8Array(w*h);
  const minRun=Math.max(7,Math.round(Math.min(w,h)*.014));
  for(const vertical of [false,true]){
    const n=vertical?w:h,span=vertical?h:w,stride=vertical?w:1,across=vertical?1:w;
    const signal=new Int32Array(span+1);
    for(let line=4;line<n-4;line++){
      const offset=vertical?line:line*w;
      for(let p=0;p<span;p++){
        const i=offset+p*stride;
        const value=Math.min(gray[i-4*across],gray[i+4*across])-Math.min(gray[i],gray[i-across],gray[i+across]);
        signal[p+1]=signal[p]+(value>23?1:0);
      }
      let end=-1;
      for(let p=0;p+minRun<=span;p++){
        if(signal[p+minRun]-signal[p]<minRun*.85)continue;
        const lo=end>=0 && p-end<=gap?end:p;
        for(let k=lo;k<p+minRun;k++)walls[offset+k*stride]=1;
        end=p+minRun;
      }
    }
  }
  return walls;
}

export function detectEnclosures(image,box,trace,{restoreStrokes=true,bridgeDoors=false,angle}={}){
  const {width:w,height:h,data}=image;
  if(w*h>6000000||Math.min(w,h)<80||data.length!==4*w*h)return [];
  angle??=skewAngle(data,w,h);
  const fine=restoreStrokes&&bridgeDoors&&thinSheet(data,w,h);
  let first=initialEnclosures(image,box,trace,angle,restoreStrokes,bridgeDoors&&!fine);
  const area=(box.x1-box.x0)*(box.y1-box.y0);
  // Cap the contribution of large connected spaces so merged rooms
  // cannot dominate the choice between two whole-page interpretations.
  const score=rooms=>rooms.reduce((sum,r)=>sum+Math.min(.04,r.areaPt2/area),0);
  // Fine double-line CAD walls often disappear under erosion. Use
  // perpendicular wall ends only on predominantly thin-ink sheets.
  if(fine){
    const recovered=enclosedSpaces(image,box,trace,{angle,threshold:220,penDoors:true}).filter(r=>{
      const ring=r.rings[0];
      const xs=ring.map(p=>p.x),ys=ring.map(p=>p.y);
      const dx=Math.max(...xs)-Math.min(...xs),dy=Math.max(...ys)-Math.min(...ys);
      return r.areaPt2>.003*area&&r.areaPt2<.19*area&&Math.min(dx,dy)>.22*Math.max(dx,dy)&&
        r.areaPt2>.51*dx*dy&&ring.every(p=>p.x>box.x0+.02*(box.x1-box.x0)&&p.x<box.x1-.02*(box.x1-box.x0)&&
          p.y>box.y0+.02*(box.y1-box.y0)&&p.y<box.y1-.02*(box.y1-box.y0));
    });
    if(recovered.length>=4&&score(recovered)>score(first)*1.2)return recovered;
    first=initialEnclosures(image,box,trace,angle,restoreStrokes,true);
  }
  if(score(first)>=.32)return first;
  const faint=enclosedSpaces(image,box,trace,{angle,faint:true,bridge:.055});
  // Require a dense group of simple regions. Furniture and text often
  // generate small pockets or highly irregular contours in this pass.
  const simple=faint.filter(r=>r.areaPt2>=area*.007 && r.rings[0].length<=48);
  // A small plan may contain fewer than eight rooms. Require broad
  // coverage by substantial contours and no competing solid enclosures.
  if(!first.length && simple.length===faint.length && simple.length>=4 &&
     simple.every(r=>r.areaPt2>=area*.03) &&
     simple.reduce((sum,r)=>sum+r.areaPt2,0)>=area*.4)return simple;
  return simple.length>=8 && score(faint)>score(first)*1.3 ? faint : first;
}


function solidMask(paper,w,h,short,bridge,erosion,trace,repairs,restoreStrokes,bridgeDoors){
  const size=w*h;
  const free=trace.morphClose(paper,w,h,erosion);
  if(erosion)removeLabels(free,w,h,short*.038);
  const walls=new Uint8Array(size);
  if(erosion)for(let i=0;i<size;i++)walls[i]=1-free[i];

  const weight=restoreStrokes&&bridgeDoors&&recoverPartitions(paper,free,walls,w,h,short);
  // Only extend existing wall runs in their own direction. Always read
  // from the unbridged grid so a horizontal repair can't seed a vertical one.
  for(const vertical of [false,true]){
    const n=vertical?w:h,span=vertical?h:w,stride=vertical?w:1;
    const normal=vertical?1:w;
    // A wall end has free space on both flanks. Check the original mask
    // in wall-local coordinates so inferred edges cannot create new ends.
    function isTip(line,pos,direction){
      const back=pos-2*direction;
      if(back<0||back>=span)return false;
      const clearance=Math.max(2,Math.round(short*.007));
      for(let k=1;k<=clearance;k++){
        const next=pos+direction*k;
        if(next<0||next>=span||!free[line*normal+next*stride])return false;
      }
      for(const side of [-1,1]){
        let edge=line;
        while(edge>=0&&edge<n&&Math.abs(edge-line)<short*.045&&!free[edge*normal+pos*stride])edge+=side;
        if(edge<0||edge>=n||!free[edge*normal+pos*stride]||!free[edge*normal+back*stride])return false;
      }
      return true;
    }
    // Measure support in units of the dominant wall thickness. These
    // cutoffs approximate a shallow decision tree fitted on rendered plans.
    // Inspect the original mask only, so one repair cannot create another.
    function supportedGap(line,start,end){
      const gap=start-end,spanRatio=gap/short,units=gap/weight;
      const off=line*normal;
      // Close tiny interruptions at reconstructed wall junctions.
      if(gap<=weight&&(paper[off+(end-1)*stride]||paper[off+start*stride]))return true;
      function section(pos){
        if(pos<0||pos>=span)return {width:-1,arm:0};
        function reach(side){
          let r=line;
          while(r>=0&&r<n&&!free[r*normal+pos*stride]&&Math.abs(r-line)<6*weight)r+=side;
          return Math.abs(r-line);
        }
        const a=reach(-1),b=reach(1);
        return {width:(a+b-1)/weight,arm:Math.min(a,b)/weight};
      }
      function depth(pos,dir){
        let k=0;
        while(k<=13*weight&&pos>=0&&pos<span&&!free[off+pos*stride]){pos+=dir;k++}
        return k/weight;
      }
      const left=end-1,right=start;
      const a=section(left),b=section(right);
      const width=Math.min(a.width,b.width),arm=Math.max(a.arm,b.arm);
      const l=depth(left,-1),r=depth(right,1);
      const near=Math.min(l,r),far=Math.max(l,r);
      function support(back){
        return Math.min(section(left-back).width,section(right+back).width);
      }
      function clearance(dir){
        const mid=Math.floor((end+start)/2);
        let r=line;
        while(r>=0&&r<n&&Math.abs(r-line)<=6*weight&&free[r*normal+mid*stride])r+=dir;
        return Math.abs(r-line)/weight;
      }
      // A narrow end suggests an interrupted wall. For ordinary door
      // widths, require alignment, continuation, ink or nearby returns.
      if(width<1.08){
        if(units<=1.5)return units<.22||support(2*weight)>.15||Math.min(clearance(-1),clearance(1))<.65;
        // A jamb can project a little past a perpendicular partition.
        // Only bridge up to 12 wall thicknesses when both ends have
        // a nearby edge. The page-wide open-span limit still applies.
        if(units<=12&&arm<1.5)return true;
        if(units<=10.65){
          if(near<.93||support(weight)>.93)return true;
          let ink=0;
          for(let k=end;k<start;k++)if(!paper[off+k*stride])ink++;
          return ink>gap*.22||Math.max(clearance(-1),clearance(1))<=2.5;
        }
      }
      // Broad ends may be perpendicular walls. Compare the cross sections
      // behind both faces to distinguish short stubs from solid blocks.
      const half=Math.floor(weight/2);
      const behind=Math.max(section(left-half).width,section(right+half).width);
      if(width<1.08)return behind<=1.36||(arm<1.08?spanRatio<.285&&far<13:Math.max(clearance(-1),clearance(1))<=5.65);
      if(units<.22)return width>6.2||far>1.65;
      if(far<.93)return Math.min(a.arm,b.arm)<1.08&&(spanRatio>.115||arm<1.08);
      return behind<=1.5||(near<.93&&far>1.08);
    }
    for(let line=0;line<n;line++){
      const offset=vertical?line:line*w;
      let end=-1,jamb=-1;
      for(let start=0;start<span;){
        if(free[offset+start*stride]){start++;continue}
        let j=start+1;
        while(j<span&&!free[offset+j*stride])j++;
        // Check the original ink between supports before restoring a thin line.
        if(repairs && j-start>=short*.004){
          const gap=start-jamb;
          if(jamb>=0 && gap>=short*.025 && gap<short*.38){
            let ink=0;
            for(let k=jamb;k<start;k++)if(!paper[offset+k*stride])ink++;
            if(ink>=gap*.88)repairs.push([offset+jamb*stride,offset+start*stride,stride]);
          }
          jamb=j;
        }
        if(bridgeDoors){
          // Without a reliable wall weight, fall back to facing tips.
          if(j-start>=3){
            const gap=start-end;
            if(end>=0&&gap<short*.34){
              let bridgeGap;
              if(weight)bridgeGap=supportedGap(line,start,end);
              else{
                const left=isTip(line,end-1,1),right=isTip(line,start,-1);
                bridgeGap=gap<short*.025||(left&&right)||((left||right)&&gap<short*.21);
              }
              if(bridgeGap){
                for(let k=end;k<start;k++)walls[offset+k*stride]=1;
              }
            }
            end=j;
          }
        }else if(j-start>=short*(erosion ? .014 : .022)){
          if(!erosion)for(let k=start;k<j;k++)walls[offset+k*stride]=1;
          if(end>=0&&start-end<short*bridge)for(let k=end;k<start;k++)walls[offset+k*stride]=1;
          end=j;
        }
        start=j;
      }
    }
  }
  if(restoreStrokes&&!weight)restoreRuns(paper,free,walls,w,h,short);
  return {walls,weight};
}

function restoreRuns(paper,free,walls,w,h,short){
  // Recover continuous strokes that touch surviving wall ink. A small
  // raster tolerance reconnects endpoints. Never seed from repaired pixels.
  for(const vertical of [false,true]){
    const n=vertical?w:h,span=vertical?h:w,stride=vertical?w:1;
    for(let line=0;line<n;line++){
      const offset=vertical?line:line*w;
      for(let start=0;start<span;){
        if(paper[offset+start*stride]){start++;continue}
        let j=start+1;
        while(j<span&&!paper[offset+j*stride])j++;
        if(j-start>=short*.065){
          const a=Math.max(0,start-5),b=Math.min(span,j+5);
          let supported=false;
          for(let k=a;k<b;k++){
            if(!free[offset+k*stride]){supported=true;break}
          }
          if(supported)for(let k=a;k<b;k++)walls[offset+k*stride]=1;
        }
        start=j;
      }
    }
  }
}

// Remove isolated ink components before attempting to close doors.
// A row of characters can otherwise act like a row of short wall ends.
function removeLabels(free,w,h,minSpan){
  const queue=new Int32Array(w*h);
  for(let i=0;i<free.length;i++){
    if(free[i])continue;
    let count=1,x0=i%w,x1=x0,y0=Math.floor(i/w),y1=y0;
    queue[0]=i;free[i]=2;
    for(let p=0;p<count;p++){
      const j=queue[p],x=j%w,y=Math.floor(j/w);
      x0=Math.min(x0,x);x1=Math.max(x1,x);
      y0=Math.min(y0,y);y1=Math.max(y1,y);
      if(x && !free[j-1]){free[j-1]=2;queue[count++]=j-1}
      if(x+1<w && !free[j+1]){free[j+1]=2;queue[count++]=j+1}
      if(y && !free[j-w]){free[j-w]=2;queue[count++]=j-w}
      if(y+1<h && !free[j+w]){free[j+w]=2;queue[count++]=j+w}
    }
    if(Math.max(x1-x0,y1-y0)<minSpan)for(let p=0;p<count;p++)free[queue[p]]=1;
  }
  for(let i=0;i<free.length;i++)if(free[i]===2)free[i]=0;
}

// Estimate the predominant printed wall weight from orthogonal cross sections.
// Thin fixtures and text have already been removed from the structural mask.
function recoverPartitions(paper,free,walls,w,h,short){
  const histogram=new Uint32Array(Math.ceil(short*.035)+1);
  for(const vertical of [false,true]){
    const n=vertical?w:h,span=vertical?h:w,stride=vertical?w:1;
    for(let line=0;line<n;line+=2){
      const off=vertical?line:line*w;
      for(let i=0;i<span;){
        if(free[off+i*stride]){i++;continue}
        let j=i+1;
        while(j<span&&!free[off+j*stride])j++;
        if(j-i<histogram.length)histogram[j-i]++;
        i=j;
      }
    }
  }
  let weight=0;
  for(let k=3;k<histogram.length;k++)if(histogram[k]>histogram[weight])weight=k;
  if(!weight||histogram[weight]<short*.35)return 0;
  const radius=Math.floor(weight/2);
  // Reconstruct a thin door or glazing stroke only beside existing masonry.
  for(const vertical of [false,true]){
    const n=vertical?w:h,span=vertical?h:w,stride=vertical?w:1,normal=vertical?1:w;
    for(let line=0;line<n;line++){
      const off=line*normal;
      for(let i=0;i<span;){
        if(paper[off+i*stride]){i++;continue}
        let j=i+1;
        while(j<span&&!paper[off+j*stride])j++;
        if(j-i>short*.05){
          let thin=0;
          for(let k=i;k<j;k++)if(free[off+k*stride])thin++;
          if(thin>short*.035){
            const a=Math.max(0,i-weight),b=Math.min(span,j+weight);
            const lo=Math.max(0,line-radius),hi=Math.min(n-1,line+radius);
            let supported=false;
            for(let r=lo;r<=hi&&!supported;r++){
              for(let k=Math.max(0,a-weight);k<Math.min(span,b+weight);k++){
                if(!free[r*normal+k*stride]){supported=true;break}
              }
            }
            // A long thin run with a perpendicular return at each end
            // on the same side suggests a cabinet, even against one wall.
            // Two solid junctions instead support a real partition.
            const none=0,masonry=1,thinReturn=2;
            function returnsAt(pos,dir){
              const extent=Math.max(4,weight);
              let solid=false;
              for(let u=Math.max(0,pos-2);u<=Math.min(span-1,pos+2);u++){
                let r=line;
                while(r>=0&&r<n&&Math.abs(r-line)<extent&&!paper[r*normal+u*stride])r+=dir;
                if(Math.abs(r-line)>=extent){
                  if(free[(r-dir)*normal+u*stride])return thinReturn;
                  solid=true;
                }
              }
              return solid?masonry:none;
            }
            const fixture=[-1,1].some(side=>{
              const a=returnsAt(i,side),b=returnsAt(j-1,side);
              return a&&b&&(a===thinReturn||b===thinReturn);
            });
            if(!fixture&&(supported||thin>short*.09))for(let r=lo;r<=hi;r++)
              for(let k=a;k<b;k++)walls[r*normal+k*stride]=1;
          }
        }
        i=j;
      }
    }
  }
  for(let q=0;q<w*h;q++)free[q]=1-walls[q];
  return weight;
}

function thinSheet(data,w,h){
  let ink=0,core=0;
  const dark=i=>data[i+3]>=128&&data[i]+data[i+1]+data[i+2]<600;
  for(let y=2;y<h-2;y+=2)for(let x=2;x<w-2;x+=2){
    const i=(y*w+x)*4;
    if(!dark(i))continue;
    ink++;
    if(dark(i-8)&&dark(i+8)&&dark(i-w*8)&&dark(i+w*8))core++;
  }
  return ink>w*h*.001&&core<ink*.18;
}

function penWalls(paper,w,h,short){
  const walls=new Uint8Array(w*h);
  for(const vertical of [false,true]){
    const n=vertical?w:h,span=vertical?h:w,stride=vertical?w:1,normal=vertical?1:w;
    for(let line=0;line<n;line++){
      let last=-span;
      const off=line*normal;
      for(let i=0;i<span;){
        if(paper[off+i*stride]){i++;continue}
        let j=i+1;
        while(j<span&&!paper[off+j*stride])j++;
        if(j-i>=short*.026){
          const a=Math.max(0,i-last<short*.018?last:i-4),b=Math.min(span,j+4);
          for(let k=a;k<b;k++)walls[off+k*stride]=1;
          last=j;
        }
        i=j;
      }
    }
  }
  const raw=walls.slice();
  for(const vertical of [false,true]){
    const n=vertical?w:h,span=vertical?h:w,stride=vertical?w:1,normal=vertical?1:w;
    for(let line=0;line<n;line++){
      let end=-1,length=0;
      const off=line*normal;
      for(let i=0;i<span;){
        if(!raw[off+i*stride]){i++;continue}
        let j=i+1;
        while(j<span&&raw[off+j*stride])j++;
        if(end>=0&&i-end<short*.065&&Math.max(j-i,length)>short*.046){
          for(let k=end;k<i;k++)walls[off+k*stride]=1;
        }
        end=j;length=j-i;i=j;
      }
    }
  }
  return walls;
}
