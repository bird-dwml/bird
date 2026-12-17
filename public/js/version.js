/* ===== 版本顯示 + 強制刷新 =====
   版本：Vercel build 時把 commit 寫入 version.json（vercel.json buildCommand），
   前台 no-cache 讀取顯示短碼；本機/無 build 時顯示 dev。
   刷新：清 Cache Storage + 以時間戳重新載入（繞過 HTTP 快取拿最新 index/projects-data），
   不清 localStorage（批註草稿、登入、回收紀錄保留）。有未送出圈選時先確認。 */
(function(){
  fetch("version.json?t="+Date.now(),{cache:"no-store"}).then(r=>r.ok?r.json():null)
    .then(v=>{const el=document.getElementById("verTag");
      if(el)el.textContent=v&&v.commit&&v.commit!=="dev"?String(v.commit).slice(0,7):"本機版";})
    .catch(()=>{const el=document.getElementById("verTag");if(el)el.textContent="本機版";});
  const btn=document.getElementById("refreshBtn");
  if(btn)btn.addEventListener("click",async()=>{
    if(window.__wbStrokes&&window.__wbStrokes()>0&&
       !confirm("有未送出的圈選批註，強制刷新會遺失圈選。確定刷新？"))return;
    btn.classList.add("spin");btn.disabled=true;
    try{ if(window.caches){const ks=await caches.keys();
      await Promise.all(ks.map(k=>caches.delete(k)));} }catch(e){}
    const u=new URL(location.href);u.searchParams.set("v",Date.now());
    location.replace(u.toString());
  });
})();
