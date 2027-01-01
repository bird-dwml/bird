/* ===== 原圖放大鏡＋編輯工具（裁切／旋轉／畫筆圈選主體） ===== */
(function(){
"use strict";
const $ = id => document.getElementById(id);
const zoomBtn=$("origZoomBtn"), editCanvas=$("origEditCanvas"),
      ectx=editCanvas.getContext("2d"), card=$("origEditCard");
let tool=null, entryKey="", curImg=null, curEntry=null;
let crop={x:.08,y:.08,w:.84,h:.84,ratio:0}, angle=0;
let maskMode="brush", maskCanvas=null, maskDirty=false;
let drag=null, zoom={scale:1,x:0,y:0,img:null};
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const isOrigStage=()=>stageId==="original";
function entry(){ const o=currentOriginals(); return o[Math.min(origIdx,o.length-1)]||null; }
function keyOf(e){ return e ? [mode,origIdx,e.baseSrc||"",e.src.slice(0,80),e.src.length].join("|") : ""; }
function loadImage(src){ return new Promise((res,rej)=>{ const im=new Image(); im.crossOrigin="anonymous";
  im.onload=()=>res(im); im.onerror=rej; im.src=src; }); }
function savedMask(e){
  if(!e) return null;
  if(e.item&&e.item.mask) return e.item.mask;
  if(e.baseSrc&&proj&&proj.__subjectMasks) return proj.__subjectMasks[e.baseSrc]||null;
  return null;
}
function allMasks(){
  const out=[];
  currentOriginals().forEach((e,i)=>{ const m=savedMask(e);
    if(m&&m.dataUrl) out.push({index:i,role:e.role,name:e.label,mask:m}); });
  return out;
}
function syncUI(){
  const origMode=isOrigStage();
  const e=origMode?entry():null;
  zoomBtn.hidden=!e;
  const has=origMode?!!e:!!(typeof proj!=="undefined"&&proj);
  card.querySelectorAll("button,input").forEach(el=>{
    if(el.id!=="origEditRestore") el.disabled=!has;
  });
  const restore=$("origEditRestore");
  const cancelBtn=$("origEditCancel"), applyBtn=$("origEditApply");
  const foot=card.querySelector(".origEditFoot");
  restore.hidden=!origMode||!(e&&((e.item&&(e.item.edited||e.item.backup))||savedMask(e)));
  restore.disabled=!e;
  const imgToolActive=origMode&&Boolean(tool);
  if(cancelBtn) cancelBtn.hidden=!imgToolActive;
  if(applyBtn) applyBtn.hidden=!imgToolActive;
  if(foot) foot.hidden=!imgToolActive&&restore.hidden;
  const noteLbl=$("origEditNoteLabel");
  if(noteLbl) noteLbl.textContent=origMode?"批註說明（輔助說明原圖）":"批註說明（圈選處要怎麼改）";
  if(e&&keyOf(e)!==entryKey){
    entryKey=keyOf(e); curEntry=e; curImg=null;
    loadImage(e.src).then(im=>{ if(keyOf(entry())===entryKey){curImg=im;drawEdit();syncState();} }).catch(()=>{});
    if(tool) startTool(tool,true);
  }
  syncState();
}
function syncState(){
  const el=$("origEditState"); if(!el) return;
  if(typeof stageId!=="undefined"&&stageId!=="original"){
    const st=(typeof STAGES!=="undefined"&&STAGES.find(s=>s.id===stageId));
    var akLabel=(typeof assetKey!=="undefined"&&assetKey!=="original"&&typeof assetKeyLabel==="function")?assetKeyLabel(assetKey):"";
    if(stageId==="portrait"&&assetKey==="portrait"&&typeof portraitKind!=="undefined"){
      var pk=(typeof PORTRAIT_KINDS!=="undefined")&&PORTRAIT_KINDS.find(function(k){return k.id===portraitKind});
      if(pk)akLabel=pk.label;
    }
    el.textContent=(st?st.label:"")+(akLabel&&akLabel!==(st?st.label:"")?"・"+akLabel:"");
    el.title=el.textContent;
    return;
  }
  const e=entry();
  if(!e){ el.textContent="尚無原圖"; return; }
  const m=savedMask(e);
  el.textContent=(e.role==="main"?"主圖":"參考圖")+
    (curImg?"・"+curImg.naturalWidth+"×"+curImg.naturalHeight:"")+
    (e.item&&e.item.edited?"・已編輯":"")+
    (m?"・主體遮罩 "+Math.round(m.coverage*100)+"%":"");
  el.title=el.textContent;
}
setInterval(syncUI,300);
new MutationObserver(syncUI).observe(document.body,{attributes:true,attributeFilter:["data-stage","data-mode","data-asset"]});

/* ---------- 放大鏡：真實解析度 100% ---------- */
const modal=$("origZoomModal"), zimg=$("origZoomImg");
function zoomApply(){
  zimg.style.width=zoom.img.naturalWidth+"px";
  zimg.style.height=zoom.img.naturalHeight+"px";
  zimg.style.transform="translate("+zoom.x+"px,"+zoom.y+"px) scale("+zoom.scale+")";
  zimg.style.transformOrigin="0 0";
  $("origZoomPct").textContent=Math.round(zoom.scale*100)+"%";
}
function zoomCenter(scale){
  zoom.scale=scale;
  zoom.x=(innerWidth-zoom.img.naturalWidth*scale)/2;
  zoom.y=(innerHeight-zoom.img.naturalHeight*scale)/2;
  zoomApply();
}
async function openZoom(){
  const e=entry(); if(!e) return;
  try{ zoom.img=await loadImage(e.src); }catch(err){ return setStatus("原圖載入失敗，無法放大檢視。","err"); }
  zimg.src=e.src;
  $("origZoomDims").textContent=zoom.img.naturalWidth+" × "+zoom.img.naturalHeight+" px・真實解析度";
  modal.classList.add("open");
  zoomCenter(1); /* 100% 像素 */
}
function closeZoom(){ modal.classList.remove("open"); }
zoomBtn.onclick=openZoom;
$("origZoomClose").onclick=closeZoom;
$("origZoom100").onclick=()=>zoomCenter(1);
$("origZoomFit").onclick=()=>zoomCenter(Math.min(innerWidth/zoom.img.naturalWidth,innerHeight/zoom.img.naturalHeight));
function zoomAt(cx,cy,factor){
  const ns=clamp(zoom.scale*factor,.05,8), k=ns/zoom.scale;
  zoom.x=cx-(cx-zoom.x)*k; zoom.y=cy-(cy-zoom.y)*k; zoom.scale=ns; zoomApply();
}
$("origZoomIn").onclick=()=>zoomAt(innerWidth/2,innerHeight/2,1.25);
$("origZoomOut").onclick=()=>zoomAt(innerWidth/2,innerHeight/2,.8);
modal.addEventListener("wheel",e=>{ e.preventDefault();
  zoomAt(e.clientX,e.clientY,e.deltaY<0?1.12:.89); },{passive:false});
let zDrag=null; const zPointers=new Map(); let pinchD=0;
zimg.addEventListener("pointerdown",e=>{ zimg.setPointerCapture(e.pointerId);
  zPointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  zDrag={x:e.clientX,y:e.clientY}; zimg.classList.add("dragging");
  if(zPointers.size===2){ const p=[...zPointers.values()];
    pinchD=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y); }});
zimg.addEventListener("pointermove",e=>{
  if(!zPointers.has(e.pointerId)) return;
  const prev=zPointers.get(e.pointerId);
  zPointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(zPointers.size===2){
    const p=[...zPointers.values()], d=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);
    if(pinchD) zoomAt((p[0].x+p[1].x)/2,(p[0].y+p[1].y)/2,d/pinchD);
    pinchD=d; return;
  }
  if(zDrag){ zoom.x+=e.clientX-prev.x; zoom.y+=e.clientY-prev.y; zoomApply(); }
});
["pointerup","pointercancel"].forEach(ev=>zimg.addEventListener(ev,e=>{
  zPointers.delete(e.pointerId); if(!zPointers.size){zDrag=null;zimg.classList.remove("dragging");}}));
document.addEventListener("keydown",e=>{ if(e.key==="Escape"&&modal.classList.contains("open")) closeZoom(); });
window.__origZoomState=()=>({open:modal.classList.contains("open"),scale:zoom.scale,
  w:zoom.img?zoom.img.naturalWidth:0,h:zoom.img?zoom.img.naturalHeight:0});

/* ---------- 編輯舞台 overlay ---------- */
function stageRect(){
  if(!curImg) return null;
  return fitRect(curImg.naturalWidth,curImg.naturalHeight);
}
function sizeEditCanvas(){
  const r=stageWrap.getBoundingClientRect();
  editCanvas.width=Math.round(r.width*dpr); editCanvas.height=Math.round(r.height*dpr);
}
function drawEdit(){
  sizeEditCanvas();
  ectx.setTransform(dpr,0,0,dpr,0,0);
  ectx.clearRect(0,0,stageW,stageH);
  editCanvas.classList.toggle("on",!!tool&&isOrigStage()&&!!entry());
  if(!tool||!curImg) return;
  const r=stageRect(); if(!r) return;
  if(tool==="rotate"){
    ectx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue("--stage-b")||"#fdeadd";
    ectx.fillRect(0,0,stageW,stageH);
    const rad=angle*Math.PI/180, iw=curImg.naturalWidth, ih=curImg.naturalHeight;
    const bw=Math.abs(iw*Math.cos(rad))+Math.abs(ih*Math.sin(rad));
    const bh=Math.abs(iw*Math.sin(rad))+Math.abs(ih*Math.cos(rad));
    const sc=Math.min((stageW-40)/bw,(stageH-40)/bh);
    ectx.save(); ectx.translate(stageW/2,stageH/2); ectx.rotate(rad);
    ectx.drawImage(curImg,-iw*sc/2,-ih*sc/2,iw*sc,ih*sc); ectx.restore();
    return;
  }
  if(tool==="mask"&&maskCanvas){
    const tint=document.createElement("canvas");
    tint.width=maskCanvas.width; tint.height=maskCanvas.height;
    const tx=tint.getContext("2d");
    tx.drawImage(maskCanvas,0,0);
    tx.globalCompositeOperation="source-in";
    tx.fillStyle="rgba(232,50,80,.52)"; tx.fillRect(0,0,tint.width,tint.height);
    ectx.drawImage(tint,r.x,r.y,r.w,r.h);
    ectx.strokeStyle="rgba(232,50,80,.85)"; ectx.lineWidth=1.5;
    ectx.strokeRect(r.x,r.y,r.w,r.h);
    return;
  }
  if(tool==="crop"){
    const x=r.x+crop.x*r.w,y=r.y+crop.y*r.h,w=crop.w*r.w,h=crop.h*r.h;
    ectx.fillStyle="rgba(38,24,32,.52)";
    ectx.beginPath(); ectx.rect(0,0,stageW,stageH); ectx.rect(x,y,w,h);
    ectx.fill("evenodd");
    ectx.strokeStyle="#fff"; ectx.lineWidth=2; ectx.strokeRect(x,y,w,h);
    ectx.strokeStyle="rgba(255,255,255,.55)"; ectx.lineWidth=1;
    for(let i=1;i<3;i++){ ectx.beginPath();
      ectx.moveTo(x+w*i/3,y); ectx.lineTo(x+w*i/3,y+h);
      ectx.moveTo(x,y+h*i/3); ectx.lineTo(x+w,y+h*i/3); ectx.stroke(); }
    ectx.fillStyle="#fff";
    [[x,y],[x+w,y],[x,y+h],[x+w,y+h],[x+w/2,y],[x+w/2,y+h],[x,y+h/2],[x+w,y+h/2]]
      .forEach(p=>{ ectx.beginPath(); ectx.arc(p[0],p[1],5,0,7); ectx.fill(); });
    $("cropInfo").textContent=Math.round(crop.w*curImg.naturalWidth)+"×"+
      Math.round(crop.h*curImg.naturalHeight)+" px";
  }
}
new ResizeObserver(()=>drawEdit()).observe(stageWrap);

async function initMask(){
  const e=entry(); if(!curImg||!e) return;
  const scale=Math.min(1,1024/Math.max(curImg.naturalWidth,curImg.naturalHeight));
  maskCanvas=document.createElement("canvas");
  maskCanvas.width=Math.max(2,Math.round(curImg.naturalWidth*scale));
  maskCanvas.height=Math.max(2,Math.round(curImg.naturalHeight*scale));
  const m=savedMask(e);
  if(m&&m.dataUrl){
    try{ const im=await loadImage(m.dataUrl);
      maskCanvas.getContext("2d").drawImage(im,0,0,maskCanvas.width,maskCanvas.height);
    }catch(err){}
  }
  maskDirty=false; updateMaskInfo(); drawEdit();
}
function maskCoverage(){
  if(!maskCanvas) return 0;
  const x=maskCanvas.getContext("2d");
  const d=x.getImageData(0,0,maskCanvas.width,maskCanvas.height).data;
  let hit=0,total=0;
  for(let i=3;i<d.length;i+=16){ total++; if(d[i]>10) hit++; }
  return total?hit/total:0;
}
function updateMaskInfo(){
  $("maskInfo").textContent=maskCanvas?
    "遮罩覆蓋 "+Math.round(maskCoverage()*100)+"%":"塗抹主體範圍";
}
async function startTool(next,keep){
  const e=entry();
  if(!e) return setStatus("請先上傳或選擇原圖，再使用編輯工具。","err");
  if(tool===next&&!keep){ cancelTool(); return; }
  tool=next;
  if(annotating) setAnnotating(false);
  document.querySelectorAll("[data-orig-tool]").forEach(b=>{
    const on=b.dataset.origTool===tool;
    b.classList.toggle("on",on); b.setAttribute("aria-selected",on?"true":"false");
  });
  document.querySelectorAll("[data-orig-panel]").forEach(p=>
    p.classList.toggle("on",p.dataset.origPanel===tool));
  if(!curImg||keyOf(e)!==entryKey){ entryKey=keyOf(e); curEntry=e;
    try{curImg=await loadImage(e.src);}catch(err){return setStatus("原圖載入失敗。","err");} }
  if(tool==="crop"&&!keep) crop={x:.08,y:.08,w:.84,h:.84,ratio:crop.ratio||0};
  if(tool==="rotate"&&!keep){ angle=0; $("rotateAngle").value=0; $("rotateAngleVal").textContent="0°"; }
  if(tool==="mask") await initMask();
  drawEdit();
  setStatus(tool==="crop"?"拖框選裁切範圍，選比例後按「套用」。"
    :tool==="rotate"?"左右轉或拉角度滑桿預覽，按「套用」產生新圖。"
    :"用畫筆塗抹主體範圍（橡皮擦修正），按「套用」儲存主體遮罩。","ok");
}
function cancelTool(){
  tool=null; drag=null; maskDirty=false;
  document.querySelectorAll("[data-orig-tool]").forEach(b=>{
    b.classList.remove("on"); b.setAttribute("aria-selected","false");});
  document.querySelectorAll("[data-orig-panel]").forEach(p=>p.classList.remove("on"));
  drawEdit();
}
window.__cancelOrigTool=cancelTool;
document.querySelectorAll("[data-orig-tool]").forEach(b=>
  b.onclick=()=>startTool(b.dataset.origTool));
$("origEditCancel").onclick=()=>{ cancelTool(); if(annotating) setAnnotating(false); setStatus("已取消編輯，原圖未變更。","ok"); };
document.querySelectorAll("[data-crop-ratio]").forEach(b=>b.onclick=()=>{
  document.querySelectorAll("[data-crop-ratio]").forEach(x=>x.classList.toggle("on",x===b));
  crop.ratio=+b.dataset.cropRatio;
  if(crop.ratio&&curImg){
    const target=crop.ratio*curImg.naturalHeight/curImg.naturalWidth; /* w/h normalized */
    crop.h=crop.w/target;
    if(crop.y+crop.h>1){ crop.h=1-crop.y; crop.w=crop.h*target; }
    if(crop.x+crop.w>1){ crop.w=1-crop.x; crop.h=crop.w/target; }
    if(crop.h<.03){ crop.h=.03; crop.w=crop.h*target; }
    crop.x=clamp(crop.x,0,1-crop.w); crop.y=clamp(crop.y,0,1-crop.h);
  }
  drawEdit();
});
function setAngle(v){
  angle=((v+540)%360)-180;
  $("rotateAngle").value=angle;
  $("rotateAngleVal").textContent=Math.round(angle)+"°";
  drawEdit();
}
$("cropReset").onclick=()=>{
  crop={x:.08,y:.08,w:.84,h:.84,ratio:0};
  document.querySelectorAll("[data-crop-ratio]").forEach((x,i)=>x.classList.toggle("on",i===0));
  drawEdit();
};
$("rotateLeft").onclick=()=>setAngle(angle-90);
$("rotateRight").onclick=()=>setAngle(angle+90);
$("rotateAngle").oninput=e=>setAngle(+e.target.value);
$("rotateReset").onclick=()=>setAngle(0);
document.querySelectorAll("[data-mask-mode]").forEach(b=>b.onclick=()=>{
  maskMode=b.dataset.maskMode;
  document.querySelectorAll("[data-mask-mode]").forEach(x=>x.classList.toggle("on",x===b));
});
$("maskClear").onclick=()=>{ if(maskCanvas){
  maskCanvas.getContext("2d").clearRect(0,0,maskCanvas.width,maskCanvas.height);
  maskDirty=true; updateMaskInfo(); drawEdit(); }};

/* pointer：裁切拖框／遮罩塗抹（觸控可用） */
function normPos(e){
  const cr=editCanvas.getBoundingClientRect(), r=stageRect();
  return {x:clamp((e.clientX-cr.left-r.x)/r.w,0,1),
          y:clamp((e.clientY-cr.top-r.y)/r.h,0,1),
          px:e.clientX-cr.left,py:e.clientY-cr.top,r};
}
function cropHandle(p){
  const r=p.r,x=r.x+crop.x*r.w,y=r.y+crop.y*r.h,w=crop.w*r.w,h=crop.h*r.h;
  const pts={nw:[x,y],ne:[x+w,y],sw:[x,y+h],se:[x+w,y+h],
             n:[x+w/2,y],s:[x+w/2,y+h],w:[x,y+h/2],e:[x+w,y+h/2]};
  for(const k in pts) if(Math.hypot(p.px-pts[k][0],p.py-pts[k][1])<20) return k;
  if(p.px>x&&p.px<x+w&&p.py>y&&p.py<y+h) return "move";
  return "new";
}
function applyRatio(){
  if(!crop.ratio||!curImg) return;
  const target=crop.ratio*curImg.naturalHeight/curImg.naturalWidth;
  crop.h=crop.w/target;
  if(crop.y+crop.h>1){ crop.h=1-crop.y; crop.w=crop.h*target; }
  if(crop.x+crop.w>1){ crop.w=1-crop.x; crop.h=crop.w/target; }
}
function paintMask(p,from){
  if(!maskCanvas) return;
  const x=maskCanvas.getContext("2d");
  const r=p.r, size=+$("maskBrush").value;
  x.lineCap="round"; x.lineJoin="round";
  x.lineWidth=Math.max(2,size/r.w*maskCanvas.width);
  x.globalCompositeOperation=maskMode==="eraser"?"destination-out":"source-over";
  x.strokeStyle="#fff"; x.fillStyle="#fff";
  x.beginPath();
  const a=from||p;
  x.moveTo(a.x*maskCanvas.width,a.y*maskCanvas.height);
  x.lineTo(p.x*maskCanvas.width,p.y*maskCanvas.height);
  x.stroke();
  x.beginPath();
  x.arc(p.x*maskCanvas.width,p.y*maskCanvas.height,x.lineWidth/2,0,7); x.fill();
  maskDirty=true;
}
editCanvas.addEventListener("pointerdown",e=>{
  if(!tool||!curImg) return;
  editCanvas.setPointerCapture(e.pointerId);
  const p=normPos(e);
  if(tool==="crop"){
    const h=cropHandle(p);
    drag={kind:"crop",handle:h,start:p,orig:{...crop}};
    if(h==="new"){ crop={x:p.x,y:p.y,w:.01,h:.01,ratio:crop.ratio}; drag.orig={...crop}; }
  }else if(tool==="mask"){
    drag={kind:"mask",last:p}; paintMask(p); drawEdit(); updateMaskInfo();
  }
});
editCanvas.addEventListener("pointermove",e=>{
  if(!drag) return;
  const p=normPos(e);
  if(drag.kind==="mask"){ paintMask(p,drag.last); drag.last=p; drawEdit(); return; }
  if(drag.kind!=="crop") return;
  const o=drag.orig, dx=p.x-drag.start.x, dy=p.y-drag.start.y;
  if(drag.handle==="move"){
    crop.x=clamp(o.x+dx,0,1-o.w); crop.y=clamp(o.y+dy,0,1-o.h);
  }else if(drag.handle==="new"){
    crop.x=Math.min(drag.start.x,p.x); crop.y=Math.min(drag.start.y,p.y);
    crop.w=Math.max(.02,Math.abs(p.x-drag.start.x));
    crop.h=Math.max(.02,Math.abs(p.y-drag.start.y));
    applyRatio();
  }else{
    let x1=o.x,y1=o.y,x2=o.x+o.w,y2=o.y+o.h;
    if(drag.handle.includes("w")) x1=clamp(o.x+dx,0,x2-.02);
    if(drag.handle.includes("e")) x2=clamp(x2+dx,x1+.02,1);
    if(drag.handle.includes("n")) y1=clamp(o.y+dy,0,y2-.02);
    if(drag.handle.includes("s")) y2=clamp(y2+dy,y1+.02,1);
    crop={x:x1,y:y1,w:x2-x1,h:y2-y1,ratio:crop.ratio};
    applyRatio();
  }
  drawEdit();
});
["pointerup","pointercancel"].forEach(ev=>editCanvas.addEventListener(ev,()=>{
  if(drag&&drag.kind==="mask") updateMaskInfo();
  drag=null;
}));

/* ---------- 套用／還原 ---------- */
function canvasDataUrl(c){
  let out=c.toDataURL("image/webp",.94);
  if(!out.startsWith("data:image/webp")) out=c.toDataURL("image/png");
  return out;
}
async function transformed(src,kind){
  const im=await loadImage(src), c=document.createElement("canvas"), x=c.getContext("2d");
  if(kind==="crop"){
    const sx=Math.round(crop.x*im.naturalWidth), sy=Math.round(crop.y*im.naturalHeight);
    c.width=Math.max(1,Math.round(crop.w*im.naturalWidth));
    c.height=Math.max(1,Math.round(crop.h*im.naturalHeight));
    x.drawImage(im,sx,sy,c.width,c.height,0,0,c.width,c.height);
  }else{
    const rad=angle*Math.PI/180;
    c.width=Math.max(1,Math.round(Math.abs(im.naturalWidth*Math.cos(rad))+
      Math.abs(im.naturalHeight*Math.sin(rad))));
    c.height=Math.max(1,Math.round(Math.abs(im.naturalWidth*Math.sin(rad))+
      Math.abs(im.naturalHeight*Math.cos(rad))));
    x.translate(c.width/2,c.height/2); x.rotate(rad);
    x.drawImage(im,-im.naturalWidth/2,-im.naturalHeight/2);
  }
  return c;
}
function ensureItem(e){
  if(e.item) return e.item;
  if(!proj.__editedOriginals) proj.__editedOriginals={};
  const item={id:"bg"+(++bgSeq),name:e.label,role:e.role,dataUrl:e.src,
    source:"edited",baseSrc:e.baseSrc,ext:dataUrlExt(e.src),size:null};
  proj.__editedOriginals[e.baseSrc]=item;
  return item;
}
async function applyEdit(){
  if(!tool){
    if(annotating){
      setAnnotating(false);
      return setStatus(strokes.length
        ?"已套用原圖批註（"+strokes.length+" 處），送單時會一併附上。"
        :"已結束原圖批註。","ok");
    }
    return setStatus("先選裁切、旋轉、圈選主體或批註工具。","err");
  }
  const e=entry(); if(!e) return setStatus("請先上傳或選擇原圖。","err");
  if(tool==="mask"){
    if(!maskCanvas) await initMask();
    const coverage=maskCoverage();
    const mask=coverage>0?{dataUrl:maskCanvas.toDataURL("image/png"),
      coverage:Math.round(coverage*1000)/1000,
      width:maskCanvas.width,height:maskCanvas.height}:null;
    if(e.item) e.item.mask=mask;
    else { if(!proj.__subjectMasks) proj.__subjectMasks={};
      if(mask) proj.__subjectMasks[e.baseSrc]=mask;
      else delete proj.__subjectMasks[e.baseSrc]; }
    maskDirty=false; bgPersist(); cancelTool(); syncUI();
    return setStatus(mask?"主體遮罩已套用（覆蓋 "+Math.round(coverage*100)+
      "%），送單時會附遮罩圖並在 metadata 標示。":"主體遮罩已清除。","ok");
  }
  if(tool==="rotate"&&!angle) return setStatus("角度是 0°，請先旋轉再套用。","err");
  const kind=tool;
  const outCanvas=await transformed(e.src,kind);
  const out=canvasDataUrl(outCanvas);
  const oldMask=savedMask(e);
  let newMask=null;
  if(oldMask&&oldMask.dataUrl){
    const mc=await transformed(oldMask.dataUrl,kind);
    const scale=Math.min(1,1024/Math.max(mc.width,mc.height));
    const sc=document.createElement("canvas");
    sc.width=Math.max(2,Math.round(mc.width*scale));
    sc.height=Math.max(2,Math.round(mc.height*scale));
    sc.getContext("2d").drawImage(mc,0,0,sc.width,sc.height);
    const keep=maskCanvas; maskCanvas=sc;
    const cov=maskCoverage(); maskCanvas=keep;
    newMask=cov>0?{dataUrl:sc.toDataURL("image/png"),
      coverage:Math.round(cov*1000)/1000,width:sc.width,height:sc.height}:null;
  }
  const item=ensureItem(e);
  if(!item.backup) item.backup={name:e.label,dataUrl:e.src,
    ext:dataUrlExt(e.src),size:item.size||null,
    upload:item.upload?JSON.parse(JSON.stringify(item.upload)):null,
    baseSrc:e.baseSrc||""};
  item.edited=true; item.dataUrl=out; item.ext=dataUrlExt(out);
  item.size=Math.floor((out.split(",")[1]||"").length*3/4);
  item.name=String(e.label||"原圖").replace(/\.[a-z0-9]+$/i,"")
    .replace(/(-編輯)+$/,"")+"-編輯."+item.ext;
  item.role=e.role; item.baseSrc=e.baseSrc||item.baseSrc||"";
  item.thumb=""; item.mask=newMask;
  if(e.baseSrc&&proj&&proj.__subjectMasks) delete proj.__subjectMasks[e.baseSrc];
  strokes=[]; annoView=""; annoOrigIdx=-1;
  if(annotating) setAnnotating(false);
  cancelTool();
  bgEnqueue(item); bgPersist();
  entryKey=""; curImg=null;
  selectOriginal(origIdx); renderOrigThumbs(); renderTypeNav(); renderAssetAction();
  syncUI();
  setStatus("已套用"+(kind==="crop"?"裁切":"旋轉")+"，新圖取代目前原圖並在背景上傳（縮圖看進度）；原檔保留，可按「還原原圖」。","ok");
}
$("origEditApply").onclick=()=>applyEdit().catch(err=>
  setStatus("套用編輯失敗："+err.message,"err"));
$("origEditRestore").onclick=()=>{
  const e=entry(); if(!e) return;
  cancelTool();
  if(e.item&&sessionOriginals.includes(e.item)){
    const item=e.item, b=item.backup||{};
    item.dataUrl=b.dataUrl||(b.upload&&b.upload.url)||item.dataUrl;
    item.name=b.name||item.name; item.ext=b.ext||dataUrlExt(item.dataUrl);
    item.size=b.size||null; item.edited=false; item.mask=null; item.backup=null;
    item.thumb="";
    if(b.upload&&b.upload.state==="done") item.upload=b.upload;
    else bgEnqueue(item);
  }else if(e.baseSrc&&proj){
    if(proj.__editedOriginals) delete proj.__editedOriginals[e.baseSrc];
    if(proj.__subjectMasks) delete proj.__subjectMasks[e.baseSrc];
  }
  strokes=[]; annoView=""; annoOrigIdx=-1;
  if(annotating) setAnnotating(false);
  entryKey=""; curImg=null;
  bgPersist(); selectOriginal(origIdx); renderOrigThumbs(); renderTypeNav();
  renderAssetAction(); syncUI();
  setStatus("已還原原圖（主體遮罩一併清除），順序不變。","ok");
};

/* ---------- 專案編輯原圖／遮罩暫存還原 ---------- */
function serializeItem(item,baseSrc){
  const up=item.upload;
  return {baseSrc,name:item.name,role:item.role,ext:item.ext,size:item.size||null,
    dataUrl:(item.dataUrl&&item.dataUrl.length<1800000)?item.dataUrl:"",
    thumb:item.thumb||"",mask:item.mask||null,
    backup:item.backup?{name:item.backup.name,ext:item.backup.ext,
      size:item.backup.size||null,upload:item.backup.upload||null,
      dataUrl:(item.backup.dataUrl&&item.backup.dataUrl.length<1800000)
        ?item.backup.dataUrl:""}:null,
    upload:(up&&up.state==="done")?up:null};
}
window.__persistEditedOriginals=function(store){
  try{
    if(proj){
      const overrides=Object.entries(proj.__editedOriginals||{})
        .map(([base,item])=>serializeItem(item,base));
      const masks=proj.__subjectMasks||{};
      if(overrides.length||Object.keys(masks).length)
        store["edited:"+proj.name]={overrides,masks};
      else delete store["edited:"+proj.name];
    }
    localStorage.setItem(BG_STORE_KEY,JSON.stringify(store));
  }catch(e){}
};
function restoreEditedOriginals(){
  if(!proj) return;
  try{
    const data=bgLoadStore()["edited:"+proj.name];
    if(!data) return;
    proj.__subjectMasks=data.masks||{};
    proj.__editedOriginals={};
    (data.overrides||[]).forEach(o=>{
      const item={id:"bg"+(++bgSeq),name:o.name,role:o.role||"reference",
        ext:o.ext||"png",size:o.size||null,thumb:o.thumb||"",
        dataUrl:o.dataUrl||(o.upload&&o.upload.url)||o.thumb||"",
        source:"edited",baseSrc:o.baseSrc,edited:true,mask:o.mask||null,
        backup:o.backup||null,upload:o.upload||null};
      proj.__editedOriginals[o.baseSrc]=item;
      if(!item.upload&&item.dataUrl) bgEnqueue(item);
    });
  }catch(e){}
}
restoreEditedOriginals();
sel.addEventListener("change",()=>setTimeout(()=>{
  restoreEditedOriginals(); entryKey=""; curImg=null;
  if(isOrigStage()){ selectOriginal(origIdx); renderOrigThumbs(); renderAssetAction(); }
  syncUI();
},0));

/* ---------- metadata＋送單附主體遮罩 ---------- */
const _buildMetadata=buildSubmitMetadata;
buildSubmitMetadata=function(){
  const md=_buildMetadata();
  if(md.type==="外部3D綁骨動畫") return md;
  const masks=allMasks();
  const cur=savedMask(entry());
  md.subject_mask={present:!!cur,coverage:cur?cur.coverage:0,
    items:masks.map(m=>({index:m.index,role:m.role,name:m.name,
      coverage:m.mask.coverage,width:m.mask.width,height:m.mask.height}))};
  if(masks.length) md.note=(md.note?md.note+"\n":"")+
    "主體遮罩：附圖 kind=subject-mask 為使用者畫筆圈選的主體範圍（白=主體、透明=背景），"+
    "請依遮罩辨識主體與背景，立繪／動畫保留主體形態特徵。";
  return md;
};
window.__buildSubmitMetadata=()=>buildSubmitMetadata();
const _submitOrder=submitOrder;
submitOrder=async function(metadata,dataUrl,btn,extraImages,model){
  if(metadata.type==="外部3D綁骨動畫")
    return _submitOrder(metadata,dataUrl,btn,extraImages,model);
  const masks=allMasks().map(m=>({
    image_base64:(m.mask.dataUrl||"").split(",")[1]||"",ext:"png",
    name:"subject-mask-"+(m.index+1)+".png",role:"subject-mask",
    kind:"subject-mask"}));
  if(masks.length){
    if(extraImages) extraImages=extraImages.concat(masks);
    else{
      extraImages=[];
      const seen=new Set();
      currentOriginals().forEach(e=>{
        if(!e.item||seen.has(e.item)) return; seen.add(e.item);
        const up=e.item.upload;
        if(up&&up.state==="done"&&(up.path||up.parts))
          extraImages.push({path:up.path||undefined,parts:up.parts||undefined,
            url:up.url||"",name:e.label,role:e.role,kind:"original",
            ext:e.item.ext||"png"});
        else extraImages.push({image_base64:(e.src||"").split(",")[1]||"",
          name:e.label,role:e.role,kind:"original"});
      });
      extraImages=extraImages.concat(masks);
    }
  }
  return _submitOrder(metadata,dataUrl,btn,extraImages,model);
};
window.__origEditState=()=>({tool,angle,crop:{...crop},
  maskCoverage:maskCanvas?maskCoverage():(savedMask(entry())||{}).coverage||0,
  entry:entry()?{label:entry().label,role:entry().role,source:entry().source,
    edited:!!(entry().item&&entry().item.edited),
    upload:entry().item&&entry().item.upload?entry().item.upload.state:null,
    mask:savedMask(entry())?savedMask(entry()).coverage:0}:null});
window.__origEditStart=t=>startTool(t);
syncUI();
})();
