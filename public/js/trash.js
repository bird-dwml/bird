/* ===== 回收筒（軟刪除）=====
   專案/各階段產出刪除先移至回收筒：前端本機即時隱藏，送單 type=移至回收筒，
   製作端只標記 trashed 不刪檔；還原送 type=還原；永久刪除才送刪除單真刪。 */
(function(){
"use strict";
const TRASH_KEY="handdrawn-trash-v1", PERM_KEY="handdrawn-perm-deleted-v1", RESTORED_KEY="handdrawn-restored-v1";
const $=id=>document.getElementById(id);
const load=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))||d}catch(e){return d}};
const save=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
let trash=load(TRASH_KEY,[]), perm=load(PERM_KEY,[]), restored=load(RESTORED_KEY,[]);
const SESSION_TRASH_KEY="handdrawn-session-trash-v1";
let sessionTrash=load(SESSION_TRASH_KEY,[]);
function persistSessionTrash(){save(SESSION_TRASH_KEY,sessionTrash);renderTrashCount();}
window.__sessionTrashPush=function(target,index){
  const item=target.item; if(!item)return;
  sessionTrash.unshift({id:"sess"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),
    kind:"session-original",project:mode==="new"?(document.getElementById("project").value.trim()||"新製作"):(proj?proj.name:""),
    scope:"original",stage:"original",asset:"original",index,
    label:"原圖（"+(item.name||target.label||"未命名")+"）",
    deletedAt:new Date().toISOString(),modeAtDelete:mode,
    item:{name:item.name,role:item.role,ext:item.ext,size:item.size||null,
      thumb:item.thumb||"",edited:!!item.edited,mask:item.mask||null,
      baseSrc:item.baseSrc||"",backup:item.backup||null,
      dataUrl:(item.dataUrl&&item.dataUrl.length<3500000)?item.dataUrl:"",
      upload:(item.upload&&item.upload.state==="done")?item.upload:null}});
  persistSessionTrash();
  showTrashToast("原圖（本機回收，可還原）");
  setStatus("已移至本機回收筒（未送回收單），可在頂欄回收筒還原這張原圖。","ok");
};
function restoreSessionTrash(entry){
  const o=entry.item||{};
  if(!o.dataUrl&&!(o.upload&&(o.upload.path||o.upload.parts))&&!o.thumb){
    setStatus("這張原圖太大未存本機副本，無法還原，請重新上傳。","err");return false;}
  const item={id:"bg"+(++bgSeq),name:o.name||"參考圖",role:o.role||"reference",
    ext:o.ext||"png",size:o.size||null,thumb:o.thumb||"",
    dataUrl:o.dataUrl||(o.upload&&o.upload.url)||o.thumb||"",
    source:"upload",edited:!!o.edited,mask:o.mask||null,backup:o.backup||null,
    baseSrc:o.baseSrc||"",upload:o.upload||null,deleted:false};
  const at=Math.max(0,Math.min(entry.index||sessionOriginals.length,sessionOriginals.length));
  sessionOriginals.splice(at,0,item);
  if(mode==="new")sessionOriginals.forEach((x,j)=>x.role=j===0?"main":"reference");
  sessionTrash=sessionTrash.filter(t=>t.id!==entry.id);persistSessionTrash();
  if(!item.upload&&item.dataUrl)bgEnqueue(item); else bgPersist();
  origIdx=mode==="new"?at:Math.min(currentOriginals().length-1,
    projectOriginals(proj).length+at);
  renderOrigThumbs();renderTypeNav();renderAssetAction();
  selectOriginal(origIdx);
  setStatus("已還原原圖「"+item.name+"」（本機還原，未送單）。","ok");
  return true;
}
let pending=null; /* {kind,scope,stage,asset,label,cascadeOptions,apply,confirmWord,permanent,item} */
function persist(){save(TRASH_KEY,trash.filter(t=>!t.server));save(PERM_KEY,perm);renderTrashCount();}
/* 資料端專案層級 trashed 標記（製作端已處理的軟刪）：前台必須 honoring，
   否則換新瀏覽器（無本機回收紀錄）仍會看到已回收專案。
   舊標記不得隱藏之後重建/更新的專案：任一資產 updated_at 晚於 deleted_at 即視為已重建。 */
function projectNewerThanTrash(p){
  const del=Date.parse(p&&p.deleted_at||""); if(!del)return false;
  return !!(p.updated_at&&Date.parse(p.updated_at)>del);
}
function assetUpdatedAt(p,item){
  const v=variantOf(p,item.variant_style);
  if(!v)return "";
  if(item.asset==="rig"||item.scope==="animation"){
    const r=variantRig(p,v); if(r&&r.updated_at)return r.updated_at;}
  if(item.asset==="qr"){const q=variantQr(p,v); if(q&&q.updated_at)return q.updated_at;}
  /* asset_updated_at 分組時間戳 = 製作端最後回填該組資產的時間（server 蓋章）。
     回收後重製的立繪/剪影/深度/視圖靠它判定舊回收紀錄已失效，
     否則本機舊紀錄會把新資產藏掉（東方白鸛剪影消失 bug）。 */
  if(item.scope==="original")return "";
  const group=item.scope==="views"?(item.pose==="spread"?"views_spread_at":"views_at")
    :(item.scope==="animation"||["sheet","rig","qr"].includes(item.asset))?"animation_at":"portrait_at";
  return (v.asset_updated_at&&v.asset_updated_at[group])||v.updated_at||"";
}
function serverTrashedProjects(){
  return PROJECTS.filter(p=>p&&p.trashed&&p.trash_id&&!restored.includes(p.trash_id)
    &&!perm.some(t=>t.id===p.trash_id)&&!projectNewerThanTrash(p));
}
function mergeServerTrash(){
  trash=trash.filter(t=>!t.server);
  serverTrashedProjects().forEach(p=>{
    if(trash.some(t=>t.id===p.trash_id||(t.kind==="project"&&t.project===p.name)))return;
    trash.push({id:p.trash_id,kind:"project",project:p.name,scope:"project",stage:"project",
      asset:"",pose:"",variant_style:"",label:"專案「"+p.name+"」",cascade:true,
      deletedAt:p.deleted_at||"",server:true});
  });
  PROJECTS.forEach(p=>{
    (p.trashed_assets||[]).forEach(t=>{
      if(!t||!t.trashed||!t.trash_id||restored.includes(t.trash_id)||perm.some(x=>x.id===t.trash_id))return;
      if(trash.some(x=>x.id===t.trash_id))return;
      const st=t.variant_style?styleLabelSafe(t.variant_style):"";
      const lb=(t.original_label||assetKeyLabel(t.asset)||t.scope||"資產")+
        "（"+p.name+(st?"・"+st:"")+"）";
      trash.push({id:t.trash_id,kind:"asset",project:p.name,scope:t.scope||"asset",
        stage:t.stage||"",asset:t.asset||"",pose:t.pose||"",
        variant_style:t.variant_style||"",cascade:t.cascade!==false,
        original_index:t.original_index,original_src_fingerprint:t.original_src_fingerprint,
        original_label:t.original_label,label:lb,deletedAt:t.deleted_at||"",server:true});
    });
  });
  trash.sort((a,b)=>Date.parse(b.deletedAt||0)-Date.parse(a.deletedAt||0));
}
/* 本機殘留自動清理：專案已永久刪除（不在 projects-data）後，
   回收/永刪/還原紀錄、背景上傳暫存、rig 暫存都成孤兒，載入時自動清掉，
   避免徽章數字殘留、還原送出不存在的專案。projects-data 載入失敗（非陣列）時不清，
   以免網路問題誤刪紀錄；空陣列代表真的全刪完，照清。 */
function projectUpdatedAfter(p,iso){
  const del=Date.parse(iso||""); if(!p||!del)return false;
  let newer=false; const seen=new Set();
  (function walk(o){ if(newer||!o||typeof o!=="object"||seen.has(o))return; seen.add(o);
    if(o.updated_at&&Date.parse(o.updated_at)>del){newer=true;return;}
    Object.values(o).forEach(walk); })(p);
  return newer;
}
function pruneStaleLocal(){
  if(!Array.isArray(window.PROJECTS))return;
  const names=new Set(PROJECTS.map(p=>p.name));
  /* 同名專案刪除後重建：本機舊回收/永刪紀錄（deletedAt 早於專案 updated_at）
     不得再隱藏新專案，否則下拉會空。資產紀錄同理，資產重製會更新 updated_at。 */
  /* Firestore 同步前 PROJECTS 只是種子（東方白鸛/藍腹鷴不在種子裡），
     此時不得把非種子專案的回收/永刪紀錄當孤兒清掉，否則已回收資產會復活；
     同步完成（__firestoreSynced）後才清真正的孤兒 */
  const alive=t=>{ if(!t)return false;
    if(!names.has(t.project))return !window.__firestoreSynced;
    const p=PROJECTS.find(x=>x.name===t.project);
    if(t.kind==="project")
      return !(p.updated_at&&t.deletedAt&&Date.parse(p.updated_at)>Date.parse(t.deletedAt));
    const upd=assetUpdatedAt(p,t);
    return !(upd&&t.deletedAt&&Date.parse(upd)>Date.parse(t.deletedAt)); };
  trash=trash.filter(alive); perm=perm.filter(alive);
  const ids=new Set();
  PROJECTS.forEach(p=>{ if(p.trash_id)ids.add(p.trash_id);
    (p.trashed_assets||[]).forEach(t=>{if(t&&t.trash_id)ids.add(t.trash_id);}); });
  if(window.__firestoreSynced){
    restored=restored.filter(id=>ids.has(id));
    save(RESTORED_KEY,restored);
    try{ const store=JSON.parse(localStorage.getItem("handdrawn-bg-originals-v1")||"{}");
      Object.keys(store).forEach(k=>{
        if(k.indexOf("edit:")===0&&!names.has(k.slice(5)))delete store[k]; });
      localStorage.setItem("handdrawn-bg-originals-v1",JSON.stringify(store)); }catch(e){}
    try{ Object.keys(localStorage).forEach(k=>{
      if(k.indexOf("rigLastModel:")===0&&!names.has(k.slice(13)))
        localStorage.removeItem(k); }); }catch(e){}
  }
}
function renderTrashCount(){const c=$("trashCount");if(!c)return;
  const n=trash.length+sessionTrash.length;
  c.textContent=n;c.style.display=n?"block":"none";}
function hiddenProjects(){return new Set(trash.filter(t=>t.kind==="project").map(t=>t.project)
  .concat(perm.filter(t=>t.kind==="project").map(t=>t.project))
  .concat(serverTrashedProjects().map(p=>p.name)));}
function applyHiddenProjects(){
  const hid=hiddenProjects();
  [...sel.options].forEach(o=>{const p=PROJECTS[+o.value];if(p&&hid.has(p.name))o.remove();});
}
/* 下拉中最新製作的可見專案 option（排除 placeholder 與已隱藏） */
function latestVisibleOption(){
  let best=null,bestT=-1;
  [...sel.options].forEach(o=>{
    if(o.value==="")return;
    const p=PROJECTS[+o.value]; if(!p)return;
    const t=Math.max(Date.parse(p.updated_at||"")||0,Date.parse(p.created_at||"")||0);
    if(t>bestT){bestT=t;best=o;}
  });
  return best;
}
function variantOf(p,style){return projectVariants(p).find(v=>v.style===style)||null;}
function assetNewerThanTrash(p,v,kind,item){
  const obj=kind==="rig"?variantRig(p,v):kind==="qr"?variantQr(p,v):null;
  const upd=obj&&obj.updated_at, del=item&&item.deletedAt;
  return !!(upd&&del&&Date.parse(upd)>Date.parse(del));
}
function clearAssetLocal(p,item){
  const v=variantOf(p,item.variant_style); if(!v&&item.scope!=="animation"&&item.scope!=="original")return;
  /* 資產在回收之後重新製作回填（分組時間戳較新）：舊回收紀錄失效，不隱藏新資產 */
  const updAt=assetUpdatedAt(p,item);
  if(updAt&&item.deletedAt&&Date.parse(updAt)>Date.parse(item.deletedAt))return;
  /* 舊回收筒紀錄不得隱藏之後重新製作回填的資產（updated_at 較新者保留） */
  const keepRig=v&&assetNewerThanTrash(p,v,"rig",item);
  const keepQr=v&&assetNewerThanTrash(p,v,"qr",item);
  const savedRig=keepRig?variantRig(p,v):null, savedQr=keepQr?variantQr(p,v):null;
  const restoreNewer=()=>{ if(!v)return;
    if(savedRig){v.rig=savedRig; if(v.style===p.style)p.rig=savedRig;}
    if(savedQr){v.qr=savedQr; if(v.style===p.style)p.qr=savedQr;} };
  const casc=item.cascade!==false;
  if(item.scope==="original"){
    if(!p.__hiddenOriginals)p.__hiddenOriginals=[];
    const origs=Array.isArray(p.originals)?p.originals:[];
    let hit=null;
    if(item.original_src_fingerprint)
      hit=origs.find(o=>srcFingerprint(typeof o==="string"?o:(o.src||o.url||""))===item.original_src_fingerprint);
    if(!hit&&typeof item.original_index==="number")hit=origs[item.original_index];
    const src=hit?(typeof hit==="string"?hit:(hit.src||hit.url||"")):(p.original||"");
    if(src&&!p.__hiddenOriginals.includes(src))p.__hiddenOriginals.push(src);
    return;
  }
  const clearViews=(derivedToo,pose)=>{const field=pose==="spread"?"viewsSpread":"views";
    if(!v[field])v[field]={};
    viewFaces(pose).forEach(f=>{const sd=f.side;
    const e=v[field]&&v[field][sd];
    if(typeof e==="string"){if(!derivedToo)v[field][sd]={image:"",silhouette:null,depth:""};else v[field][sd]="";}
    else if(e){e.image="";if(derivedToo){e.silhouette=null;e.depth="";}}});};
  if(item.scope==="variant"){
    if(casc){v.portrait="";v.portraits={};v.silhouette=null;v.depth="";clearViews(true,"folded");clearViews(true,"spread");
      v.sheet="";v.rig=null;v.qr={url:"",status:"規劃中"};
      if(v.style===p.style){p.sheet="";p.rig=null;p.qr={url:"",status:"規劃中"};}}
    else {v.portrait=""; if(v.portraits&&v.portraits.foldedFront45)v.portraits.foldedFront45={image:"",silhouette:null,depth:""};}
    if(p.portrait&&projectVariants(p)[0]===v&&!v.portrait)p.portrait="";
    if(p.silhouette&&projectVariants(p)[0]===v&&!v.silhouette)p.silhouette=null;
  }else if(item.scope==="views"){clearViews(casc,item.pose||"folded");}
  else if(item.scope==="animation"&&v){v.sheet="";v.rig=null;
    if(v.style===p.style){p.sheet="";p.rig=null;}
    if(casc){v.qr={url:"",status:"規劃中"};
      if(v.style===p.style)p.qr={url:"",status:"規劃中"};}}
  else if(item.scope==="asset"){
    const k=item.asset;
    if(k==="portraitSpreadSide45"||k==="portraitFoldedFront45"){
      const kind=k==="portraitSpreadSide45"?"spreadSide45":"foldedFront45";
      if(!v.portraits)v.portraits={};
      const e=v.portraits[kind]||{}; e.image=""; if(casc){e.silhouette=null;e.depth="";}
      v.portraits[kind]=e;
      if(kind==="foldedFront45"){v.portrait="";if(casc){v.silhouette=null;v.depth="";}}
    }
    else if(k==="silhouette"){v.silhouette=null;if(v.portraits&&v.portraits.foldedFront45)v.portraits.foldedFront45.silhouette=null;if(projectVariants(p)[0]===v)p.silhouette=null;}
    else if(k==="depth"){v.depth="";if(v.portraits&&v.portraits.foldedFront45)v.portraits.foldedFront45.depth="";}
    else if(k==="qr"){v.qr={url:"",status:"規劃中"};
      if(v.style===p.style)p.qr={url:"",status:"規劃中"};}
    else if(k==="sheet"){v.sheet="";if(v.style===p.style)p.sheet="";}
    else if(k==="rig"){v.rig=null;if(v.style===p.style)p.rig=null;}
    else if(/^view(Front|Back|Top|Bottom|Side)(Silhouette|Depth)?$/.test(k)){
      const side=k.includes("Front")?"front":k.includes("Back")?"back":k.includes("Top")?"top":k.includes("Bottom")?"bottom":"side";
      const field=item.pose==="spread"?"viewsSpread":"views";
      if(!v[field])v[field]={};
      let e=v[field]&&v[field][side];
      if(typeof e==="string")e=v[field][side]={image:e,silhouette:null,depth:""};
      if(e){if(k.endsWith("Silhouette"))e.silhouette=null;
        else if(k.endsWith("Depth"))e.depth="";
        else{e.image="";if(casc){e.silhouette=null;e.depth="";}}}}
  }
  restoreNewer();
}
function applyHiddenAssets(){
  /* 資料端 trashed_assets 為製作端已處理的軟刪標記，前台必須 honoring，
     否則新瀏覽器會顯示已刪資產、舊瀏覽器只靠 localStorage 兩邊不一致 */
  PROJECTS.forEach(p=>{(p.trashed_assets||[]).forEach(t=>{
    if(t&&t.trashed&&!restored.includes(t.trash_id))clearAssetLocal(p,{scope:t.scope||"asset",asset:t.asset,
      variant_style:t.variant_style,pose:t.pose,cascade:t.cascade!==false,deletedAt:t.deleted_at,
      original_index:t.original_index,original_src_fingerprint:t.original_src_fingerprint});});});
  trash.concat(perm).filter(t=>t.kind==="asset").forEach(t=>{
    const p=PROJECTS.find(x=>x.name===t.project);if(p)clearAssetLocal(p,t);});
}
async function sendOrder(type,item,extra){
  const metadata={project:item.project,base_project:item.project,type,
    scope:item.scope,stage:item.stage||undefined,asset:item.asset||undefined,
    pose:item.pose||undefined,
    variant_style:item.variant_style||undefined,cascade:item.cascade,
    orphan_downstream:item.cascade===false?true:undefined,
    trash_id:item.id,deleted_at:item.deletedAt,
    original_index:typeof item.original_index==="number"?item.original_index:undefined,
    original_src_fingerprint:item.original_src_fingerprint||undefined,
    original_label:item.original_label||undefined,
    style:item.variant_style?{id:item.variant_style,label:styleLabelSafe(item.variant_style)}
      :(()=>{try{const st=currentStyle();return{id:st.id,label:st.label}}catch(e){return{id:"natural-history",label:""}}})(),
    species:(PROJECTS.find(p=>p.name===item.project)||{}).species||undefined,
    note:(extra&&extra.note)||"",actions:[],stroke_count:0,
    submitted_at:new Date().toISOString()};
  window.__lastDeleteMetadata=metadata;
  return postSubmit({metadata,images:[]});
}
function rerenderAll(){
  try{loadProjectAssets();}catch(e){}
  try{refreshStyleOptions();}catch(e){}
  try{renderTabs();renderTypeNav();renderAssetAction();renderProduct();
    showAssetKey();renderOrigThumbs();updateSummary();updateSteps();}catch(e){}
  
}
let toastTimer=null;
function showTrashToast(label){
  const t=$("trashToast");$("trashToastText").textContent="已移至回收筒：「"+label+"」";
  t.classList.add("show");clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>t.classList.remove("show"),6000);
}
$("trashToastRestore").onclick=()=>{
  $("trashToast").classList.remove("show");
  renderTrashList();$("trashModal").classList.add("open");
};
/* 軟刪：不用確認，點了直接移至回收筒（連帶範圍用預設） */
function makeSilThumbUrl(sil){
  if(!sil||!sil.path||!sil.viewBox)return"";
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+sil.viewBox+'">'+
    '<path d="'+sil.path+'" fill-rule="evenodd" fill="#23302b"/></svg>';
  return"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg);
}
function resolveTrashThumb(cfg){
  const p=PROJECTS.find(x=>x.name===cfg.project);
  if(!p)return"";
  const safeUrl=u=>(typeof u==="string"&&u&&!u.startsWith("data:")&&u.length<512)?u:"";
  if(cfg.scope==="original"){
    if(typeof currentOriginals==="function"&&typeof cfg.original_index==="number"&&proj&&proj.name===cfg.project){
      const o=currentOriginals()[cfg.original_index];
      if(o&&o.src&&(!o.src.startsWith("data:")||o.src.length<512))return o.src;
    }
    const origs=Array.isArray(p.originals)?p.originals:[];
    const hit=(cfg.original_src_fingerprint&&origs.find(o=>srcFingerprint(typeof o==="string"?o:(o.src||o.url||""))===cfg.original_src_fingerprint))
      ||origs[cfg.original_index||0];
    return safeUrl(hit?(typeof hit==="string"?hit:(hit.src||hit.url||"")):p.original);
  }
  if(cfg.kind==="project")return safeUrl(p.portrait||p.original);
  const v=projectVariants(p).find(x=>x.style===(cfg.variant_style||selectedStyleId(cfg.stage)));
  if(!v)return safeUrl(p.portrait||p.original);
  if(cfg.scope==="variant"||cfg.asset==="portrait")return safeUrl(v.portrait);
  if(cfg.asset==="silhouette")return makeSilThumbUrl(v.silhouette);
  if(cfg.asset==="depth")return safeUrl(v.depth);
  if(cfg.asset==="sheet")return safeUrl(variantSheet(p,v));
  if(cfg.scope==="views"){
    const pose=cfg.pose||"folded";
    for(const f of viewFaces(pose)){
      const e=viewEntry(f.side,v,pose);
      if(e&&e.image)return safeUrl(e.image);
    }
  }
  const m=/^view(Front|Back|Top|Bottom|Side)(Silhouette|Depth)?$/.exec(cfg.asset||"");
  if(m){
    const e=viewEntry(m[1].toLowerCase(),v,cfg.pose||"folded");
    if(m[2]==="Silhouette")return makeSilThumbUrl(e&&e.silhouette);
    if(m[2]==="Depth")return safeUrl(e&&e.depth);
    if(e&&e.image)return safeUrl(e.image);
  }
  return safeUrl(v.portrait||p.portrait||p.original);
}
function makeTrashThumbEl(src,label,kind){
  if(src){
    const im=document.createElement("img");
    im.className="trashThumb"+(src.startsWith("data:image/svg+xml")?" is-svg":"");
    im.src=src;im.alt=label||"縮圖";im.loading="lazy";
    im.onerror=()=>{im.replaceWith(makeTrashThumbEl("",label,kind));};
    return im;
  }
  const ph=document.createElement("div");
  ph.className="trashThumbPlaceholder";
  ph.setAttribute("aria-hidden","true");
  ph.innerHTML=kind==="project"
    ?'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>'
    :'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-6 6-3-3-4 4"/></svg>';
  return ph;
}
async function softDelete(cfg,quiet){
  const cascade=cfg.cascadeOptions?cfg.cascadeOptions[0].cascade!==false:true;
  const thumb=resolveTrashThumb(cfg);
  const item={id:Date.now().toString(36)+Math.random().toString(36).slice(2,7),
    kind:cfg.kind,project:cfg.project,scope:cfg.scope,stage:cfg.stage||"",
    asset:cfg.asset||"",pose:cfg.pose||"",variant_style:cfg.variant_style||"",
    label:cfg.label,cascade,deletedAt:new Date().toISOString(),
    thumb:thumb||undefined,
    original_index:cfg.original_index,original_src_fingerprint:cfg.original_src_fingerprint,
    original_label:cfg.original_label};
  try{
    const data=await sendOrder("移至回收筒",item,
      {note:"軟刪除移至回收筒："+item.label+"。後端只同步 Firestore trashed 標記，不建單、不刪檔。"});
    trash.unshift(item);persist();
    cfg.apply&&cfg.apply(item);
    if(!quiet){showTrashToast(item.label);
      setStatus("已移至回收筒：「"+item.label+"」，可在頂欄回收筒還原。","ok");}
    window.__lastDeleteResult=data;
    return true;
  }catch(err){
    setStatus("刪除送單失敗（"+err.message+"），「"+item.label+"」未刪除，請稍後再試。","err");
    return false;
  }
}
/* 多風格刪除：候選=實際持有該產出的風格；原圖為全風格共用，列出但不可分刪 */
function assetExistsForVariant(p,v,cfg){
  if(!p||!v)return false;
  const pose=cfg.pose||"folded";
  if(cfg.kind==="project"||cfg.scope==="original")return true;
  if(cfg.scope==="variant")return !!anyPortraitEntry(v).image;
  if(cfg.scope==="views")return viewFaces(pose).some(f=>viewEntry(f.side,v,pose).image);
  if(cfg.scope==="animation")return !!(variantSheet(p,v)||(variantRig(p,v)||{}).glb);
  const k=cfg.asset;
  if(k==="portrait")return !!anyPortraitEntry(v).image;
  if(k==="portraitSpreadSide45")return !!portraitEntry("spreadSide45",v).image;
  if(k==="portraitFoldedFront45")return !!portraitEntry("foldedFront45",v).image;
  if(k==="silhouette")return !!anyPortraitEntry(v).silhouette;
  if(k==="depth")return !!anyPortraitEntry(v).depth;
  if(k==="sheet")return !!variantSheet(p,v);
  if(k==="rig")return !!(variantRig(p,v)||{}).glb;
  if(k==="qr")return !!variantQr(p,v).url;
  const m=/^view(Front|Back|Top|Bottom|Side)(Silhouette|Depth)?$/.exec(k||"");
  if(m){const e=viewEntry(m[1].toLowerCase(),v,pose);
    return m[2]==="Silhouette"?!!e.silhouette:m[2]==="Depth"?!!e.depth:!!e.image;}
  return false;
}
function deleteStyleCandidates(cfg){
  const p=PROJECTS.find(x=>x.name===cfg.project);
  if(!p)return[];
  return projectVariants(p).filter(v=>assetExistsForVariant(p,v,cfg));
}
function anyAsset(cfgLike){
  return deleteStyleCandidates(Object.assign({kind:"asset",project:proj.name,
    pose:viewPose},cfgLike)).length>0;
}
let pendingStyleCfg=null;
/* 刪除種類維度：不只風格，種類也算。依入口階段列出可刪種類，
   彈窗為風格×種類矩陣逐格勾選；單格才直接刪。 */
function deleteKindDefs(cfg){
  const K=(id,label,scope,asset,extra)=>Object.assign({id,label,scope,asset,cascade:false},extra||{});
  if(cfg.scope==="original")return[K("original","原圖","original","original")];
  if(cfg.kind==="project")return[
    K("portraitSpreadSide45","立繪・展翅側面45°","asset","portraitSpreadSide45",{cascade:true}),
    K("portraitFoldedFront45","立繪・合翅正面45°","asset","portraitFoldedFront45",{cascade:true}),
    K("viewsFolded","合翅視圖","views","views",{pose:"folded",cascade:true}),
    K("viewsSpread","展翅視圖","views","views",{pose:"spread",cascade:true}),
    K("sheet","抽幀動畫","asset","sheet"),
    K("rig","綁骨 3D","asset","rig"),
    K("qr","QR 頁","asset","qr")];
  if(cfg.stage==="animation"||cfg.scope==="animation")return[
    K("sheet","抽幀動畫","asset","sheet"),
    K("rig","綁骨 3D","asset","rig"),
    K("qr","QR 頁","asset","qr")];
  if(cfg.stage==="portrait")return[
    K("portraitSpreadSide45","立繪・展翅側面45°","asset","portraitSpreadSide45",{cascade:true}),
    K("portraitFoldedFront45","立繪・合翅正面45°","asset","portraitFoldedFront45",{cascade:true})];
  if(cfg.stage==="views"){
    const defs=[];
    [["folded","合翅"],["spread","展翅"]].forEach(([pose,pl])=>{
      viewFaces(pose).forEach(f=>{
        const sd=f.side, face=viewFaceKey(sd);
        defs.push(K(pose+"-"+face,pl+"・"+f.label,"asset",face,{pose,cascade:true}));
      });
    });
    return defs;
  }
  return[K(cfg.asset||cfg.scope,cfg.label,"asset",cfg.asset)];
}
function deleteMatrixCells(cfg){
  const p=PROJECTS.find(x=>x.name===cfg.project);
  if(!p)return{styles:[],kinds:[],cells:[]};
  const kinds=deleteKindDefs(cfg);
  const styles=projectVariants(p);
  const cells=[];
  styles.forEach(v=>kinds.forEach(k=>{
    const exists=cfg.scope==="original"||assetExistsForVariant(p,v,
      {kind:"asset",scope:k.scope,asset:k.asset,pose:k.pose});
    if(exists)cells.push({style:v.style,kind:k});
  }));
  /* 只保留實際有產出的風格列與種類欄 */
  const usedStyles=styles.filter(v=>cells.some(c=>c.style===v.style));
  const usedKinds=kinds.filter(k=>cells.some(c=>c.kind.id===k.id));
  return{styles:usedStyles,kinds:usedKinds,cells};
}
function defaultCheckedCells(cfg,matrix){
  const cur=cfg.variant_style||selectedStyleId(cfg.stage);
  /* 整組入口（刪動畫/刪立繪變體/刪視圖整組/刪專案）預設目前風格全部種類；
     單項入口只預設該種類 */
  const whole=cfg.kind==="project"||cfg.scope==="animation"||cfg.scope==="variant"||cfg.scope==="views";
  return matrix.cells.filter(c=>{
    if(cfg.kind==="project")return true;
    if(c.style!==cur)return false;
    if(whole){
      if(cfg.scope==="views")return c.kind.pose===(cfg.pose||"folded");
      return true;
    }
    if(cfg.stage==="views")return c.kind.asset===cfg.asset&&c.kind.pose===(cfg.pose||"folded");
    return c.kind.asset===cfg.asset;
  }).map(c=>c.style+"|"+c.kind.id);
}
function openStyleDelete(cfg,matrix){
  pendingStyleCfg=cfg;pending=null;permArmed=false;
  const shared=cfg.scope==="original";
  const curStyle=cfg.variant_style||selectedStyleId(cfg.stage);
  const stageLabel=(STAGES.find(x=>x.id===cfg.stage)||{}).label||"";
  $("deleteTitle").textContent=shared?"刪除原圖"
    :"刪除產出"+(stageLabel?"・"+stageLabel+"階段":"");
  $("deleteTitle").style.color="var(--title)";
  $("deleteWarn").innerHTML=shared
    ?"原圖為所有風格共用，刪除會影響全部風格。移至回收筒可還原。"
    :"已預選<b>目前風格</b>的產出，點選標籤增減。移至回收筒可還原，未選的保留。";
  const box=$("deleteStyles");box.className="delStyles open";box.innerHTML="";
  const defaults=new Set(defaultCheckedCells(cfg,matrix));
  const cbs=()=>[...box.querySelectorAll(".deleteCellCb")];
  const sync=()=>{
    const n=cbs().filter(c=>c.checked).length;
    const btn=$("deleteConfirm");
    btn.disabled=!n;
    btn.textContent=n?("移至回收筒（"+n+" 項）"):"移至回收筒";
  };
  if(!shared&&matrix.styles.length>1){
    const quick=document.createElement("div");quick.className="delQuick";
    const mkQuick=(label,fn)=>{const b=document.createElement("button");b.type="button";
      b.textContent=label;b.onclick=()=>{fn();sync();};quick.appendChild(b);};
    mkQuick("只選目前風格",()=>cbs().forEach(c=>c.checked=defaults.has(c.value)));
    mkQuick("全選",()=>cbs().forEach(c=>c.checked=true));
    mkQuick("全不選",()=>cbs().forEach(c=>c.checked=false));
    box.appendChild(quick);
  }
  matrix.styles.forEach(v=>{
    const group=document.createElement("div");group.className="delStyleGroup";
    const head=document.createElement("div");head.className="delStyleGroupHead";
    const name=document.createElement("b");
    name.textContent=styleLabelSafe(v.style)+(v.style===curStyle?"（目前）":"");
    head.appendChild(name);
    if(!shared&&matrix.styles.length>1){
      const rowBtn=document.createElement("button");rowBtn.type="button";
      rowBtn.textContent="全選此風格";
      rowBtn.onclick=()=>{
        const mine=cbs().filter(c=>c.dataset.style===v.style);
        const target=!mine.every(c=>c.checked);
        mine.forEach(c=>c.checked=target);sync();};
      head.appendChild(rowBtn);
    }
    group.appendChild(head);
    const mkChip=(k,shortLabel)=>{
      const lab=document.createElement("label");lab.className="delChip";
      const cb=document.createElement("input");cb.type="checkbox";
      cb.className="deleteCellCb";cb.value=v.style+"|"+k.id;
      cb.dataset.style=v.style;cb.dataset.kind=k.id;
      cb.setAttribute("aria-label",styleLabelSafe(v.style)+" "+k.label);
      cb.checked=shared||defaults.has(cb.value);
      cb.disabled=shared;cb.onchange=sync;
      const txt=document.createElement("span");
      txt.textContent=shortLabel||k.label;
      lab.appendChild(cb);lab.appendChild(txt);
      return lab;
    };
    const styleKinds=matrix.kinds.filter(k=>matrix.cells.some(c=>c.style===v.style&&c.kind.id===k.id));
    const isViewsGrid=styleKinds.some(k=>/^(folded|spread)-/.test(k.id));
    if(isViewsGrid){
      const note=document.createElement("div");note.className="delPoseNote";
      note.textContent="刪除視圖時會自動連帶移除該面的剪影與深度圖。";
      group.appendChild(note);
      const poses=[["folded","合翅・列印版"],["spread","展翅・綁骨版"]];
      poses.forEach(([poseId,poseTitle])=>{
        const pk=styleKinds.filter(k=>k.id.startsWith(poseId+"-"));
        if(!pk.length)return;
        const pCard=document.createElement("div");pCard.className="delPoseCard";
        const pHead=document.createElement("div");pHead.className="delPoseHead";
        const pTitle=document.createElement("span");pTitle.textContent=poseTitle;
        pHead.appendChild(pTitle);
        const pToggle=document.createElement("button");pToggle.type="button";
        pToggle.textContent="全選／取消";
        pToggle.onclick=()=>{
          const mine=cbs().filter(c=>c.dataset.style===v.style&&c.dataset.kind.startsWith(poseId+"-"));
          const target=!mine.every(c=>c.checked);
          mine.forEach(c=>c.checked=target);sync();
        };
        pHead.appendChild(pToggle);pCard.appendChild(pHead);
        const chips=document.createElement("div");chips.className="delChips";
        pk.forEach(k=>{
          const faceName=k.label.replace(/^(合翅|展翅)・/,"");
          chips.appendChild(mkChip(k,faceName));
        });
        pCard.appendChild(chips);
        group.appendChild(pCard);
      });
    }else{
      const chips=document.createElement("div");chips.className="delChips";
      styleKinds.forEach(k=>chips.appendChild(mkChip(k)));
      group.appendChild(chips);
    }
    box.appendChild(group);
  });
  sync();
  $("deleteModal").classList.add("open");
  const boxEl=$("deleteModal").querySelector(".delBox");if(boxEl)boxEl.scrollTop=0;
  setTimeout(()=>$("deleteCancel").focus({preventScroll:true}),50);
}
let pendingOrigDelete=false;
async function runOriginalBatchDelete(){
  const picked=[...document.querySelectorAll(".deleteOrigCb:checked")]
    .map(c=>Number(c.value)).filter(n=>Number.isInteger(n)&&n>=0)
    .sort((a,b)=>b-a);
  if(!picked.length)return;
  pendingOrigDelete=false;$("deleteModal").classList.remove("open");
  $("deleteStyles").className="delStyles";
  const origs=currentOriginals();
  let ok=0;
  for(const idx of picked){
    const target=origs[idx];if(!target)continue;
    const one={
      kind:"asset",project:proj.name,scope:"original",stage:"original",asset:"original",
      original_index:idx,
      original_label:target.label||"",
      original_src_fingerprint:srcFingerprint(target.baseSrc||target.src||""),
      label:"原圖（"+proj.name+" 第 "+(idx+1)+" 張）",
      variant_style:selectedStyleId("original"),
      apply:()=>{deleteOriginal(idx);}
    };
    if(await softDelete(one,true))ok++;else break;
  }
  if(ok){
    showTrashToast("原圖・"+ok+" 張");
    setStatus("已移至回收筒："+ok+" 張原圖，未勾選保留，可在頂欄回收筒還原。","ok");
  }
}
function openOriginalBatchDelete(){
  const origs=currentOriginals();
  if(!origs.length){(window.__showFlowMsg||setStatus)("此階段尚無原圖可刪。","err");return;}
  pendingStyleCfg=null;pending=null;permArmed=false;pendingOrigDelete=true;
  $("deleteTitle").textContent="刪除原圖";
  $("deleteTitle").style.color="var(--title)";
  $("deleteWarn").innerHTML="原圖為所有風格共用，請勾選要移至回收筒的原圖（可還原，永久刪除才真刪）。";
  const box=$("deleteStyles");box.className="delStyles open";box.innerHTML="";
  const cbs=()=>[...box.querySelectorAll(".deleteOrigCb")];
  const sync=()=>{
    const n=cbs().filter(c=>c.checked).length;
    const btn=$("deleteConfirm");
    btn.disabled=!n;
    btn.textContent=n?("移至回收筒（"+n+" 張）"):"移至回收筒";
  };
  if(origs.length>1){
    const quick=document.createElement("div");quick.className="delQuick";
    const mkQuick=(label,fn)=>{const b=document.createElement("button");b.type="button";
      b.textContent=label;b.onclick=()=>{fn();sync();};quick.appendChild(b);};
    mkQuick("只選目前這張",()=>cbs().forEach(c=>c.checked=Number(c.value)===origIdx));
    mkQuick("全選",()=>cbs().forEach(c=>c.checked=true));
    mkQuick("全不選",()=>cbs().forEach(c=>c.checked=false));
    box.appendChild(quick);
  }
  const grid=document.createElement("div");grid.className="delOrigGrid";
  origs.forEach((o,i)=>{
    const lab=document.createElement("label");lab.className="delOrigChip";
    const cb=document.createElement("input");cb.type="checkbox";
    cb.className="deleteOrigCb";cb.value=String(i);
    cb.checked=i===origIdx;cb.onchange=sync;
    const imgEl=document.createElement("img");
    imgEl.src=o.src;imgEl.alt=o.label||("原圖 "+(i+1));imgEl.loading="lazy";
    const txt=document.createElement("span");
    txt.textContent=(i===0?"主圖":"參考 "+(i+1));
    lab.appendChild(cb);lab.appendChild(imgEl);lab.appendChild(txt);
    grid.appendChild(lab);
  });
  box.appendChild(grid);
  sync();
  $("deleteModal").classList.add("open");
  const boxEl=$("deleteModal").querySelector(".delBox");if(boxEl)boxEl.scrollTop=0;
  setTimeout(()=>$("deleteCancel").focus({preventScroll:true}),50);
}
async function runStyleDelete(){
  const cfg=pendingStyleCfg;if(!cfg)return;
  const picked=[...document.querySelectorAll(".deleteCellCb:checked")]
    .map(c=>({style:c.dataset.style,kindId:c.dataset.kind}));
  if(!picked.length)return;
  pendingStyleCfg=null;$("deleteModal").classList.remove("open");
  $("deleteStyles").className="delStyles";
  if(cfg.scope==="original"){await softDelete(cfg);return;}
  const matrix=deleteMatrixCells(cfg);
  if(cfg.kind==="project"&&picked.length>=matrix.cells.length){
    await softDelete(cfg);return;}
  const kindById={};matrix.kinds.forEach(k=>kindById[k.id]=k);
  let ok=0;
  for(const cell of picked){
    const k=kindById[cell.kindId];if(!k)continue;
    const one={kind:"asset",project:cfg.project,scope:k.scope,
      stage:cfg.stage,asset:k.asset,pose:k.pose,
      variant_style:cell.style,
      label:k.label+"（"+cfg.project+"・"+styleLabelSafe(cell.style)+"）",
      cascadeOptions:[{cascade:k.cascade}],
      apply:item=>{const pp=PROJECTS.find(x=>x.name===cfg.project);
        if(pp)clearAssetLocal(pp,item);rerenderAll();}};
    if(await softDelete(one,true))ok++;else break;
  }
  if(ok){showTrashToast(cfg.label+"・"+ok+" 項");
    setStatus("已移至回收筒："+ok+" 項（風格×種類），未勾選保留，可在頂欄回收筒還原。","ok");}
}
let permArmed=false;
function openConfirm(cfg){
  if(!cfg.permanent){
    const matrix=deleteMatrixCells(cfg);
    if(matrix.cells.length>1){openStyleDelete(cfg,matrix);return;}
    softDelete(cfg);return;
  }
  pendingStyleCfg=null;$("deleteStyles").className="delStyles";
  pending=cfg;permArmed=false;
  $("deleteTitle").textContent="永久刪除";
  $("deleteWarn").innerHTML=String(cfg.warn||"").replace("請選連帶範圍：","連帶範圍用預設（見刪除選單說明）。");
  const btn=$("deleteConfirm");btn.disabled=false;btn.textContent="永久刪除";
  $("deleteModal").classList.add("open");
  const boxEl2=$("deleteModal").querySelector(".delBox");if(boxEl2)boxEl2.scrollTop=0;
  setTimeout(()=>$("deleteCancel").focus({preventScroll:true}),50);
}
$("deleteCloseX").onclick=()=>$("deleteCancel").click();
$("deleteCancel").onclick=()=>{$("deleteModal").classList.remove("open");
  pending=null;pendingStyleCfg=null;pendingOrigDelete=false;permArmed=false;
  $("deleteStyles").className="delStyles";};
$("deleteModal").addEventListener("click",e=>{if(e.target.id==="deleteModal")$("deleteCancel").click();});
$("deleteConfirm").onclick=async()=>{
  if(pendingOrigDelete){await runOriginalBatchDelete();return;}
  if(pendingStyleCfg){await runStyleDelete();return;}
  if(!pending)return;
  const btn=$("deleteConfirm");
  if(!permArmed){permArmed=true;btn.textContent="再按一次確認永久刪除";return;}
  const cfg=pending;pending=null;permArmed=false;
  btn.disabled=true;btn.textContent="送出中…";
  try{
    const item=cfg.item;
    const data=await sendOrder(item.kind==="project"?"刪除專案":"刪除產出",item,
      {note:"永久刪除（回收筒）："+item.label+"。製作端請真刪："+
        (item.kind==="project"?"移除 projects-data 該專案與其全部資產檔、index.html 對應 script。"
        :"依 scope/stage/asset/variant_style/cascade 移除該產出與連帶資產檔並回填 projects-data。")});
    trash=trash.filter(t=>t.id!==item.id);perm.push(item);persist();
    $("deleteModal").classList.remove("open");renderTrashList();
    setStatus("已送出永久刪除單，製作端將真刪「"+item.label+"」。","ok");
    window.__lastDeleteResult=data;
  }catch(err){
    setStatus("刪除送單失敗（"+err.message+"），未刪除任何內容，請稍後再試。","err");
    $("deleteModal").classList.remove("open");
  }finally{btn.disabled=false;btn.textContent="永久刪除";}
};
/* 刪除專案 */
$("deleteProjectBtn").onclick=()=>{
  if(mode!=="edit"||!proj){setStatus("目前沒有選取專案可刪除。","err");return;}
  const name=proj.name;
  softDelete({kind:"project",project:name,scope:"project",stage:"project",
    label:"專案「"+name+"」",confirmWord:name,
    warn:"將把專案 <b>"+name+"</b> 整個移至回收筒：原圖、所有風格立繪與衍生、視圖、動畫與 QR 都會先隱藏，檔案不刪，可在回收筒還原。永久刪除才會真刪。",
    apply:()=>{
      applyHiddenProjects();
      const next=latestVisibleOption();
      if(next){sel.value=next.value;sel.onchange&&sel.onchange();}
      else{proj=null;enterNew();}
      
    }});
};
/* 各階段刪除產出：直接開啟細項勾選彈窗 */
function baseCfg(scope,stage,asset,label,warn,cascadeOptions){
  return {kind:"asset",project:proj.name,scope,stage,asset,
    pose:stage==="views"?viewPose:undefined,label,
    variant_style:selectedStyleId(stage),confirmWord:"刪除",warn,cascadeOptions,
    apply:item=>{clearAssetLocal(proj,item);
      if(scope==="variant"&&item.cascade&&item.variant_style===selectedStyleId(stage)){pendingStyleId=item.variant_style;}
      rerenderAll();}};
}
window.__openStageMenu=(stage)=>{
  const showFlowErr=m=>window.__showFlowMsg?window.__showFlowMsg(m):setStatus(m,"err");
  if(mode!=="edit"||!proj||hiddenProjects().has(proj.name)){
    showFlowErr("請先選擇既有專案再刪除產出。");return;
  }
  if(stage==="original"){openOriginalBatchDelete();return;}
  const style=styleLabelSafe(selectedStyleId(stage));
  let cfg=null;
  if(stage==="portrait"){
    cfg=baseCfg("variant","portrait","portrait","立繪階段（"+proj.name+"・"+style+"）","");
  }else if(stage==="views"){
    cfg=baseCfg("views","views","views","視圖階段（"+proj.name+"・"+style+"）","");
  }else if(stage==="animation"){
    cfg=baseCfg("animation","animation","sheet","動畫階段（"+proj.name+"・"+style+"）","");
  }else{
    showFlowErr("輸出檢核階段無產出可刪。");return;
  }
  const matrix=deleteMatrixCells(cfg);
  if(!matrix.cells.length){
    const stageLabel=(STAGES.find(x=>x.id===stage)||{}).label||stage;
    showFlowErr(stageLabel+"階段尚無產出可刪。");return;
  }
  openStyleDelete(cfg,matrix);
};
function closeStageMenu(){}
/* 原圖縮圖 × 補確認（攔截原 onclick） */
document.addEventListener("click",e=>{
  const del=e.target.closest&&e.target.closest(".origThumb .del");
  if(!del)return;
  e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();
  const thumbs=[...document.querySelectorAll(".origThumb")];
  const i=thumbs.indexOf(del.closest(".origThumb"));
  if(i<0)return;
  const target=currentOriginals()[i];
  if(target&&target.item&&sessionOriginals.includes(target.item)){
    deleteOriginal(i);return; /* session 圖只進本機回收，不送回收單 */
  }
  const isProj=mode==="edit"&&proj;
  openConfirm({kind:"asset",project:isProj?proj.name:(document.getElementById("project").value.trim()||"新製作"),
    scope:"original",stage:"original",asset:"original",
    original_index:i,original_label:target?target.label:"",
    original_src_fingerprint:target?srcFingerprint(target.baseSrc||target.src):"",
    label:"原圖（第 "+(i+1)+" 張）",variant_style:isProj?selectedStyleId():"",
    confirmWord:"刪除",
    warn:"將把這張原圖移至回收筒，可還原；永久刪除才真刪原圖檔。",
    apply:()=>{deleteOriginal(i);}});
},true);
/* 回收筒清單 */
function fmtTime(iso){try{return new Date(iso).toLocaleString("zh-TW",{hour12:false})}catch(e){return iso}}
async function restoreItem(item){
  await sendOrder("還原",item,{note:"自回收筒還原："+item.label+"。後端只同步 Firestore 取消 trashed 標記，不建單、不刪檔。"});
  if(item.scope==="original"){
    const p=PROJECTS.find(x=>x.name===item.project);
    if(p&&p.__hiddenOriginals){
      const origs=Array.isArray(p.originals)?p.originals:[];
      const hit=origs.find(o=>srcFingerprint(typeof o==="string"?o:(o.src||o.url||""))===item.original_src_fingerprint)
        ||origs[item.original_index];
      const src=hit?(typeof hit==="string"?hit:(hit.src||hit.url||"")):"";
      p.__hiddenOriginals=p.__hiddenOriginals.filter(x=>x!==src);
    }
  }
  restored.push(item.id);save(RESTORED_KEY,restored);
  trash=trash.filter(t=>t.id!==item.id);persist();
}
async function permDeleteItem(item){
  const data=await sendOrder(item.kind==="project"?"刪除專案":"刪除產出",item,
    {note:"永久刪除（回收筒）："+item.label+"。製作端請真刪："+
      (item.kind==="project"?"移除 projects-data 該專案與其全部資產檔、index.html 對應 script。"
      :"依 scope/stage/asset/variant_style/cascade 移除該產出與連帶資產檔並回填 projects-data。")});
  trash=trash.filter(t=>t.id!==item.id);perm.push(item);persist();
  window.__lastDeleteResult=data;
}
function renderTrashList(){
  const box=$("trashList");box.innerHTML="";
  const bulk=$("trashBulk");bulk.innerHTML="";
  const total=trash.length+sessionTrash.length;
  if(!total){box.innerHTML='<div class="trashEmpty">回收筒是空的<br><small>刪除的專案與產出會先放在這裡，可還原；永久刪除才真刪。</small></div>';return;}
  const count=document.createElement("span");
  count.textContent="共 "+total+" 項";
  bulk.appendChild(count);
  if(total>1){
    const allBtn=document.createElement("button");allBtn.type="button";
    allBtn.className="tonal small";allBtn.textContent="全部還原";
    allBtn.onclick=async()=>{
      allBtn.disabled=true;allBtn.textContent="還原中…";
      try{
        [...sessionTrash].forEach(en=>restoreSessionTrash(en));
        for(const item of [...trash])await restoreItem(item);
        renderTrashList();
        setStatus("已全部還原，重新整理載入資產中…","ok");
        setTimeout(()=>location.reload(),600);
      }catch(err){allBtn.disabled=false;allBtn.textContent="全部還原";
        renderTrashList();
        setStatus("還原送單失敗（"+err.message+"），未還原的仍在回收筒。","err");}
    };
    bulk.appendChild(allBtn);
  }
  sessionTrash.forEach(entry=>{
    const row=document.createElement("div");row.className="trashItem";
    row.appendChild(makeTrashThumbEl(entry.item&&entry.item.src,entry.label,"asset"));
    const meta=document.createElement("div");meta.className="meta";
    meta.innerHTML='<b></b><span></span>';
    meta.querySelector("b").textContent=entry.label;
    meta.querySelector("span").textContent="本機原圖（未送回收單）・"+fmtTime(entry.deletedAt);
    row.appendChild(meta);
    const restore=document.createElement("button");restore.type="button";
    restore.className="tonal small";restore.textContent="還原";
    restore.onclick=()=>{if(restoreSessionTrash(entry))renderTrashList();};
    const permBtn=document.createElement("button");permBtn.type="button";
    permBtn.className="dangerBtn small";permBtn.textContent="永久刪除";permBtn.style.flex="none";
    let armed=false,armTimer=null;
    permBtn.onclick=async()=>{
      if(!armed){armed=true;permBtn.classList.add("armed");
        permBtn.textContent="再按一次真刪";
        armTimer=setTimeout(()=>{armed=false;permBtn.classList.remove("armed");
          permBtn.textContent="永久刪除";},4000);
        return;}
      clearTimeout(armTimer);
      const o=entry.item||{};
      const paths=[];
      const collect=u=>{
        if(!u)return;
        if(u.path)paths.push(u.path);
        if(Array.isArray(u.parts))u.parts.forEach(p=>{if(p)paths.push(p);});
      };
      collect(o.upload);
      if(o.backup)collect(o.backup.upload);
      if(paths.length){
        permBtn.disabled=true;permBtn.textContent="刪除中…";
        try{
          await postSubmit({delete_inbox_files:{paths:[...new Set(paths)]}});
        }catch(err){
          permBtn.disabled=false;armed=false;
          permBtn.classList.remove("armed");permBtn.textContent="永久刪除";
          setStatus("清理 GitHub 暫存失敗（"+err.message+"），未刪除本機紀錄。","err");
          return;
        }
      }
      sessionTrash=sessionTrash.filter(t=>t.id!==entry.id);
      persistSessionTrash();renderTrashList();
      setStatus("已永久刪除本機原圖「"+entry.label+"」"+(paths.length?"（已同步清理 GitHub 暫存）。":"。"),"ok");};
    row.appendChild(restore);row.appendChild(permBtn);box.appendChild(row);
  });
  trash.forEach(item=>{
    const row=document.createElement("div");row.className="trashItem";
    row.appendChild(makeTrashThumbEl(item.thumb||resolveTrashThumb(item),item.label,item.kind));
    const meta=document.createElement("div");meta.className="meta";
    meta.innerHTML='<b></b><span></span>';
    meta.querySelector("b").textContent=item.label;
    meta.querySelector("span").textContent=(item.kind==="project"?"專案":"資產")+
      "・"+fmtTime(item.deletedAt);
    row.appendChild(meta);
    const restore=document.createElement("button");restore.type="button";
    restore.className="tonal small";restore.textContent="還原";
    restore.onclick=async()=>{
      restore.disabled=true;
      try{
        await restoreItem(item);renderTrashList();
        setStatus("已還原「"+item.label+"」，重新整理載入資產中…","ok");
        setTimeout(()=>location.reload(),600);
      }catch(err){restore.disabled=false;
        setStatus("還原送單失敗（"+err.message+"），項目仍在回收筒。","err");}
    };
    const permBtn=document.createElement("button");permBtn.type="button";
    permBtn.className="dangerBtn small";permBtn.textContent="永久刪除";permBtn.style.flex="none";
    let armed=false,armTimer=null;
    permBtn.onclick=async()=>{
      if(!armed){armed=true;permBtn.classList.add("armed");
        permBtn.textContent="再按一次真刪";
        armTimer=setTimeout(()=>{armed=false;permBtn.classList.remove("armed");
          permBtn.textContent="永久刪除";},4000);
        return;}
      clearTimeout(armTimer);permBtn.disabled=true;permBtn.textContent="送出中…";
      try{
        await permDeleteItem(item);renderTrashList();
        setStatus("已送出永久刪除單，製作端將真刪「"+item.label+"」。","ok");
      }catch(err){permBtn.disabled=false;armed=false;
        permBtn.classList.remove("armed");permBtn.textContent="永久刪除";
        setStatus("刪除送單失敗（"+err.message+"），未刪除任何內容，請稍後再試。","err");}
    };
    row.appendChild(restore);row.appendChild(permBtn);box.appendChild(row);
  });
}
$("trashBtn").onclick=()=>{renderTrashList();$("trashModal").classList.add("open");};
$("trashClose").onclick=()=>$("trashModal").classList.remove("open");
$("trashModal").addEventListener("click",e=>{if(e.target.id==="trashModal")$("trashClose").click();});
$("trashCloseX").onclick=()=>$("trashClose").click();
document.addEventListener("keydown",e=>{
  if(e.key!=="Escape")return;
  if($("deleteModal").classList.contains("open"))$("deleteCancel").click();
  if($("trashModal").classList.contains("open"))$("trashClose").click();
});
/* 初始化：套用已軟刪/永刪隱藏，監看階段變化更新刪除卡 */
pruneStaleLocal();mergeServerTrash();applyHiddenAssets();applyHiddenProjects();persist();
try{applyProjectStyle();}catch(e){} /* 隱藏資產清掉後重算各階段風格/姿勢初值，徽章才正確 */
try{renderTabs();renderTypeNav();updateSteps();}catch(e){}
if(proj&&hiddenProjects().has(proj.name)){
  const next=latestVisibleOption();
  if(next){sel.value=next.value;sel.onchange&&sel.onchange();}
  else{proj=null;enterNew();}
}

window.__syncServerTrash=function(){
  pruneStaleLocal();mergeServerTrash();applyHiddenAssets();applyHiddenProjects();persist();
  /* 回收套用後資產可見性改變：reconcile 風格/姿勢/徽章，避免停在已隱藏資產 */
  try{reconcileProjectState("trash-sync");}catch(e){}
};
window.__trashState=()=>({trash,perm});
})();
