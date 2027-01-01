"use strict";
/* ---------- 已完成專案與預覽 ---------- */
const ACTIONS = ["待機","走路","游泳","理毛","拍翅","飛行"];
const FPS = [4,10,8,6,8,12], LOOP = [1,1,1,0,0,1];
const CW = 384, CH = 320;
const PROJECTS = window.PROJECTS || [];
const sel = document.getElementById("projectSel");
const placeholderOpt = document.createElement("option");
placeholderOpt.value = ""; placeholderOpt.textContent = "選擇既有專案…";
sel.appendChild(placeholderOpt);
PROJECTS.forEach((p, i) => {
  const o = document.createElement("option");
  o.value = i; o.textContent = p.name;
  sel.appendChild(o);
});
/* 預設選最新製作專案：updated_at（次選 created_at）最新、非回收者。
   資料端 trashed 但 updated_at 晚於 deleted_at 視為重建，不排除。 */
function projectTime(p) {
  return Math.max(Date.parse(p && p.updated_at || "") || 0,
                  Date.parse(p && p.created_at || "") || 0);
}
function latestProjectIdx(list) {
  let best = -1, bestT = -1;
  (list || []).forEach((p, i) => {
    if (!p) return;
    if (p.trashed && !(Date.parse(p.updated_at || "") > Date.parse(p.deleted_at || ""))) return;
    const t = projectTime(p);
    if (t > bestT) { bestT = t; best = i; }
  });
  return best;
}
window.__latestProjectIdx = latestProjectIdx;
let proj = PROJECTS[latestProjectIdx(PROJECTS)] || null;
if (proj) sel.value = String(PROJECTS.indexOf(proj));
const sheet = new Image(), portraitImg = new Image(), originalImg = new Image();
sheet.crossOrigin = "anonymous"; portraitImg.crossOrigin = "anonymous"; originalImg.crossOrigin = "anonymous";
const _previewImgEl = document.getElementById("assetPreviewImg");
if (_previewImgEl) _previewImgEl.crossOrigin = "anonymous";
/* CDN 新資產傳播延遲（403/404）時舞台圖自動重試自癒，不留空白等重新整理。
   重試帶 cache-bust 避開瀏覽器快取的失敗回應；src 已被切換則放棄舊重試。 */
function armImgRetry(im) {
  if (!im || im.__retryArmed) return;
  im.__retryArmed = true;
  im.addEventListener("error", () => {
    const base = (im.getAttribute("src") || "").split("?")[0];
    if (!/^https?:/.test(base)) return;
    im.__retryBase = base;
    im.__retryN = (im.__retryFor === base ? (im.__retryN || 0) : 0) + 1;
    im.__retryFor = base;
    /* CDN 傳播可達數分鐘（黑鳶頂圖 2026-12-30 回填後 3 分鐘仍空白）：
       重試窗口拉長到約 4 分鐘（20 次、間隔漸增封頂 15 秒），撐過傳播自癒。 */
    if (im.__retryN > 20) return;
    setTimeout(() => {
      if ((im.getAttribute("src") || "").split("?")[0] !== base) return;
      im.src = base + "?r=" + Date.now();
    }, Math.min(1500 * im.__retryN, 15000));
  });
  im.addEventListener("load", () => { im.__retryN = 0; im.__retryFor = ""; });
}
[sheet, portraitImg, originalImg, _previewImgEl].forEach(armImgRetry);
window.__armImgRetry = armImgRetry;
function loadProjectAssets() {
  if (!proj) return;
  sheet.src = currentSheet() || "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  portraitImg.src = proj.portrait;
  originalImg.src = proj.original || "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
}
loadProjectAssets();
/* 背景向 Firestore 同步最新專案（新製作／回填／動作挑選／軟刪皆免部署即更新）。
   種子復活修正：fetch 回 [] = Firestore 成功但已清空，信任清空（種子專案
   不可復活）；回 null = 讀取失敗，才保留 projects-data.js 種子當 fallback。 */
if (window.__birdStore && window.__birdStore.fetchFirestoreProjects) {
  window.__birdStore.fetchFirestoreProjects().then(liveList => {
    if (!Array.isArray(liveList)) return;
    const prevName = proj ? proj.name : "";
    PROJECTS.length = 0;
    liveList.forEach(p => PROJECTS.push(p));
    while (sel.options.length > 1) sel.remove(1);
    PROJECTS.forEach((p, i) => {
      const o = document.createElement("option");
      o.value = i; o.textContent = p.name;
      sel.appendChild(o);
    });
    /* 未手動切換：預設最新製作；已手動切換（session 內）：尊重選擇不跳回 */
    const idx = window.__userPickedProject && prevName
      ? PROJECTS.findIndex(p => p.name === prevName) : -1;
    let nextIdx = idx >= 0 ? idx : latestProjectIdx(PROJECTS);
    proj = PROJECTS[nextIdx] || null;
    window.__firestoreSynced = true;
    if (window.__syncServerTrash) window.__syncServerTrash();
    /* 同步後預設專案若被回收紀錄隱藏（option 已移除），改選第一個可見專案，
       不要停在看不到的專案上 */
    if (proj && ![...sel.options].some(o => o.value === String(nextIdx))) {
      const first = [...sel.options].find(o => o.value !== "");
      nextIdx = first ? +first.value : -1;
      proj = PROJECTS[nextIdx] || null;
    }
    if (!proj) sel.value = "";
    if (mode === "edit" && proj) {
      sel.value = String(nextIdx);
      /* 同步換了專案（種子→Firestore 最新製作）：各階段風格初值必須依新專案
         重算，否則 stageStyle 停在種子專案風格（如 natural-history），
         新專案資產（東方白鸛 realistic-pencil）全被當未製作、徽章 0、舞台空白 */
      /* 不論專案名是否改變都 reconcile：同名專案新增風格/資產回填時
         stageStyle/pending/姿勢/頁籤也可能停在舊狀態造成前台看不見 */
      if (proj.name !== prevName) { variantIdx = 0; pendingStyleId = null; origIdx = 0;
        window.__userPickedStageStyle = {}; }
      try { reconcileProjectState("firestore-sync"); } catch (e) {}
      loadProjectAssets();
      try {
        refreshStyleOptions(); renderTabs(); renderTypeNav();
        renderAssetAction(); renderProduct(); showAssetKey();
        renderOrigThumbs(); updateSummary(); updateSteps();
      } catch (e) {}
    }
  });
}
/* 原圖多圖：proj.originals[]（{src,label,role} 或字串）相容舊 original 單圖 */
let origIdx = 0, annoOrigIdx = -1; /* 筆跡所屬原圖索引 */
let sessionOriginals = []; /* 本次上傳/新增 {name,role,dataUrl,source} */
let removedOriginals = 0;
function projectOriginals(p) {
  if (!p) return [];
  const hidden = p.__hiddenOriginals || [];
  const edited = p.__editedOriginals || {};
  const wrap = (src, label, role) => {
    const item = edited[src];
    return item
      ? { src: item.dataUrl, label: item.name || label, role, source: "edited",
          item, baseSrc: src }
      : { src, label, role, source: "project", baseSrc: src };
  };
  if (Array.isArray(p.originals) && p.originals.length)
    return p.originals.map((o, i) => typeof o === "string"
      ? wrap(o, i ? "參考圖 " + i : "主圖", i ? "reference" : "main")
      : wrap(o.src || o.url || "", o.label || (i ? "參考圖 " + i : "主圖"),
          o.role || (i ? "reference" : "main")))
      .filter(o => o.baseSrc && !hidden.includes(o.baseSrc));
  return (p.original && !hidden.includes(p.original))
    ? [wrap(p.original, "主圖", "main")] : [];
}
function currentOriginals() {
  const up = sessionOriginals.map(o => ({ src: o.dataUrl, label: o.name, role: o.role,
    source: o.edited ? "edited" : "upload", item: o, baseSrc: o.baseSrc || "" }));
  if (mode === "new") return up;
  return projectOriginals(proj).concat(up);
}
function originalsMetadata() {
  const items = currentOriginals().map(o => {
    const it = { name: o.label, role: o.role, source: o.source,
      index: currentOriginals().indexOf(o),
      src_fingerprint: srcFingerprint(o.baseSrc || o.src) };
    if (o.item && o.item.edited) it.edited = true;
    if (o.item && o.item.mask) it.subject_mask = {
      present: true, coverage: o.item.mask.coverage,
      width: o.item.mask.width, height: o.item.mask.height };
    const up = o.item && o.item.upload;
    if (up) {
      it.upload_state = up.state;
      if (up.path) it.path = up.path;
      if (up.parts) it.parts = up.parts;
      if (o.item.size) it.size = o.item.size;
    }
    return it;
  });
  const removedList = (mode === "edit" && proj && Array.isArray(proj.__hiddenOriginals))
    ? proj.__hiddenOriginals.slice(0, 50) : [];
  return { count: items.length, items, removed: removedList, removed_count: removedOriginals };
}
/* ---------- 原圖背景逐張上傳（原檔不壓縮） ----------
   上傳當下即背景佇列逐張傳原檔到 inbox/（單張超約 2.8 MB binary 自動分段，
   每請求接近但不超 Vercel 4.5 MB 上限）；送單只帶已上傳路徑＋批註圖，
   請求小而快。已上傳路徑以 localStorage 綁專案暫存，重新整理還原不重傳。
   背景上傳失敗的圖，送單時走壓縮 fallback。 */
const BG_STORE_KEY = "handdrawn-bg-originals-v1";
/* 前端先判斷限制：超限不加入佇列、不給發送，挑圖當下明確提示 */
const ORIG_MAX_BYTES = 25 * 1024 * 1024;    /* 單張原圖上限 25 MB */
const ORIG_TOTAL_MAX_BYTES = 60 * 1024 * 1024; /* 原圖總量上限 60 MB */
const ORIG_OK_EXTS = ["png", "jpg", "jpeg", "webp", "gif"];
let submitBlockReason = "";
function fmtMB(n) { return (n / 1024 / 1024).toFixed(1) + " MB"; }
function syncSubmitGate() {
  const btn = document.getElementById("submit");
  const lbl = document.getElementById("submitLabel");
  if (!btn || !lbl) return;
  const pending = bgPending().length;
  if (pending) {
    btn.disabled = true;
    lbl.textContent = "等待原圖上傳（剩 " + pending + " 張）";
    btn.title = "原檔背景逐張上傳中，完成後自動啟用送出";
    return;
  }
  if (submitBlockReason && !sessionOriginals.length &&
      (mode === "new" || isOriginalView())) {
    btn.disabled = true;
    lbl.textContent = "圖片超限，無法送出";
    btn.title = submitBlockReason;
    return;
  }
  btn.disabled = false;
  btn.title = "";
  updateSteps();
}
let bgQueue = [], bgRunning = false, bgWaiters = [], bgSeq = 0;
function bgBindKeys() {
  if (mode === "new") {
    const name = document.getElementById("project").value.trim();
    return name ? ["new:" + name, "new:__draft__"] : ["new:__draft__"];
  }
  return ["edit:" + (proj ? proj.name : "")];
}
function bgLoadStore() {
  try { return JSON.parse(localStorage.getItem(BG_STORE_KEY) || "{}") || {}; }
  catch (e) { return {}; }
}
function safeStorageSet(key, value, label) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    if (typeof setStatus === "function") {
      setStatus((label || "本機暫存") + "寫入失敗（儲存空間已滿或無痕模式限制）", "warn");
    }
    return false;
  }
}
function bgPersist() {
  try {
    const store = bgLoadStore();
    const done = sessionOriginals.filter(o => !o.deleted &&
      ((o.upload && o.upload.state === "done") ||
       (o.dataUrl && o.dataUrl.length < 1800000)))
      .map(o => ({ name: o.name, role: o.role, ext: o.ext, size: o.size || null,
        path: (o.upload && o.upload.path) || null, parts: (o.upload && o.upload.parts) || null,
        url: (o.upload && o.upload.url) || "", thumb: o.thumb || "", at: Date.now(),
        edited: !!o.edited, mask: o.mask || null,
        dataUrl: (o.dataUrl && o.dataUrl.length < 1800000) ? o.dataUrl : "",
        backup: o.backup ? { name: o.backup.name, ext: o.backup.ext,
          size: o.backup.size || null,
          upload: o.backup.upload || null,
          dataUrl: (o.backup.dataUrl && o.backup.dataUrl.length < 1800000)
            ? o.backup.dataUrl : "" } : null }));
    for (const k of bgBindKeys()) {
      if (done.length) store[k] = done; else delete store[k];
    }
    safeStorageSet(BG_STORE_KEY, JSON.stringify(store), "原圖暫存");
    if (window.__persistEditedOriginals) window.__persistEditedOriginals(store);
  } catch (e) {
    if (typeof setStatus === "function") setStatus("原圖暫存序列化失敗：" + e.message, "warn");
  }
}
function bgRestore(key) {
  const list = bgLoadStore()[key || bgBindKeys()[0]] || [];
  return list.filter(o => o && (o.path || (o.parts && o.parts.length) || o.dataUrl)).map(o => ({
    id: "bg" + (++bgSeq), name: o.name || "參考圖", role: o.role || "reference",
    ext: o.ext || "png", size: o.size || null, thumb: o.thumb || "",
    dataUrl: o.dataUrl || o.url || o.thumb || "", source: "upload",
    edited: !!o.edited, mask: o.mask || null, backup: o.backup || null,
    upload: (o.path || (o.parts && o.parts.length))
      ? { state: "done", progress: 100, path: o.path || null,
          parts: o.parts || null, url: o.url || "" } : null
  }));
}
function bgClearPersisted() {
  try {
    const store = bgLoadStore();
    for (const k of bgBindKeys()) delete store[k];
    safeStorageSet(BG_STORE_KEY, JSON.stringify(store), "清除暫存");
  } catch (e) { /* ignore */ }
}
function bgPending() {
  return sessionOriginals.filter(o => !o.deleted && o.upload &&
    (o.upload.state === "queued" || o.upload.state === "uploading"));
}
function bgEnqueue(item) {
  item.deleted = false;
  item.upload = { state: "queued", progress: 0 };
  bgQueue.push(item);
  renderOrigThumbs(); syncSubmitGate();
  bgPump();
}
async function bgPump() {
  if (bgRunning) return;
  bgRunning = true;
  while (bgQueue.length) {
    const item = bgQueue.shift();
    if (item.deleted || !item.upload || item.upload.state === "done") continue;
    await bgUploadOne(item);
  }
  bgRunning = false;
  bgWaiters.splice(0).forEach(r => r());
}
async function bgUploadOne(item) {
  item.upload.state = "uploading"; item.upload.progress = 0;
  renderOrigThumbs(); syncSubmitGate();
  try {
    if (!item.thumb) {
      const t = await compressDataURL(item.dataUrl, 320, 0.7);
      if (t && t.length < 90000) item.thumb = t;
    }
    const b64 = (item.dataUrl || "").split(",")[1] || "";
    if (!b64) throw new Error("原圖讀取失敗");
    const ext = item.ext || dataUrlExt(item.dataUrl);
    const project = mode === "new"
      ? (document.getElementById("project").value.trim() || "新製作")
      : (proj ? proj.name : "project");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-") + "-" + item.id;
    if (b64.length <= FILE_CHUNK_B64) {
      const d = await postSubmit({ image_upload: {
        project, stamp, index: 0, total: 1, ext, name: item.name,
        content_base64: b64 } });
      item.upload = { state: "done", progress: 100, path: d.path, url: d.url || "" };
    } else {
      const total = Math.ceil(b64.length / FILE_CHUNK_B64);
      const parts = [];
      for (let i = 0; i < total; i++) {
        const d = await postSubmit({ file_chunk: {
          project, stamp, group: "orig" + item.id, name: item.name,
          format: ext, index: i, total,
          content_base64: b64.slice(i * FILE_CHUNK_B64, (i + 1) * FILE_CHUNK_B64) } });
        parts.push(d.path);
        item.upload.progress = Math.round((i + 1) / total * 100);
        renderOrigThumbs();
      }
      item.upload = { state: "done", progress: 100, parts, url: "" };
    }
  } catch (e) {
    item.upload = { state: "error", progress: 0, error: e.message || String(e) };
  }
  renderOrigThumbs();
  bgPersist();
  syncSubmitGate();
}
async function bgWaitAll() {
  while (bgPending().length) {
    const n = bgPending().length;
    const lbl = document.getElementById("submitLabel");
    if (lbl) lbl.textContent = "等待原圖上傳（剩 " + n + " 張）";
    setStatus("原圖背景上傳中（原檔不壓縮，剩 " + n + " 張），上傳完成後自動送出…", "ok");
    await new Promise(r => bgWaiters.push(r));
  }
  updateSteps();
}
window.__bgState = () => sessionOriginals.map(o => ({
  name: o.name, size: o.size || null,
  state: o.upload ? o.upload.state : null,
  progress: o.upload ? o.upload.progress : null,
  path: (o.upload && o.upload.path) || null,
  parts: (o.upload && o.upload.parts) || null }));
function isOriginalView() { return mode === "edit" && assetKey === "original"; }
/* 編號依可見區塊重新編排，不跳號 */
function updateSteps() {
  let n = 1;
  document.querySelectorAll("[data-stepnum]").forEach(el => {
    const box = el.closest("section,.submitBar");
    if (box && getComputedStyle(box).display !== "none") el.textContent = n++;
  });
  const lbl = document.getElementById("submitLabel");
  if (lbl) { try { lbl.textContent = smartSubmitState().label; }
    catch (e) { lbl.textContent = (mode === "new" || isOriginalView()) ? "製作立繪" : "送出製作"; } }
}
let variantIdx = 0, viewSide = "front";
let viewKind = "image"; /* 視圖子切換：image 視圖／silhouette 剪影／depth 深度圖（後兩者自動衍生） */
let viewPose = "folded"; /* 視圖姿勢：folded 合翅列印版（views，正/背/側三面）／spread 展翅綁骨版（viewsSpread，空中展翅飛行五方向），資產分開保存 */
const VIEW_POSES = { folded:{label:"合翅・列印版", field:"views"},
                     spread:{label:"展翅・綁骨版", field:"viewsSpread"} };
function viewPoseLabel(pose) { return (VIEW_POSES[pose || viewPose] || VIEW_POSES.folded).label; }
function viewsField(pose) { return (VIEW_POSES[pose || viewPose] || VIEW_POSES.folded).field; }
const VIEW_FACES = {
  folded:[{side:"front",label:"正圖"},{side:"back",label:"背圖"},{side:"side",label:"左/右圖"}],
  spread:[{side:"front",label:"正圖"},{side:"back",label:"背圖"},{side:"top",label:"頂圖"},
          {side:"bottom",label:"底圖"},{side:"side",label:"左/右圖"}] };
const VIEW_SIDES = ["front","back","side"]; /* 合翅三面（相容舊呼叫） */
const VIEW_SIDES_ALL = ["front","back","top","bottom","side"];
function viewFaces(pose) { return VIEW_FACES[pose || viewPose] || VIEW_FACES.folded; }
function viewFaceLabel(side, pose) {
  const f = viewFaces(pose).find(x => x.side === side);
  return f ? f.label : side;
}
function isViewFaceKey(key) { return /^view(Front|Back|Top|Bottom|Side)$/.test(key || ""); }
function viewEntry(side, variant, pose) {
  const views = ((variant || currentVariant() || {})[viewsField(pose)]) || {};
  const e = views[side];
  if (!e) return { image:"", silhouette:null, depth:"" };
  if (typeof e === "string") return { image:e, silhouette:null, depth:"" }; /* 相容舊字串格式 */
  return { image:e.image || "", silhouette:e.silhouette || null, depth:e.depth || "" };
}
function viewFaceKey(side) { return "view" + side[0].toUpperCase() + side.slice(1); }
/* 立繪雙圖規格（2026-12-18）：一次生成二張——展翅側面45°＋合翅正面45°。
   資料模型 variant.portraits.{spreadSide45,foldedFront45}.{image,silhouette,depth}；
   舊單張 variant.portrait/silhouette/depth 視為合翅正面45°相容別名（新回填同步寫別名）。 */
const PORTRAIT_KINDS = [
  { id:"spreadSide45", label:"展翅側面45°", file:"立繪-展翅側面45度",
    spec:"展翅側面45度：鳥展翅飛行、身體側面朝向、相機在側前方45度，雙翼展開可見翼面與身體側面，尾沿身體軸線水平向後不下垂" },
  { id:"foldedFront45", label:"合翅正面45°", file:"立繪-合翅正面45度",
    spec:"合翅正面45度：鳥合翅站立、身體正面朝向、相機在正前方45度，雙翼收摺貼身，頭臉與胸腹正面可見、略帶側面立體感" } ];
let portraitKind = "foldedFront45";
function portraitKindDef(kind) { return PORTRAIT_KINDS.find(k => k.id === (kind || portraitKind)) || PORTRAIT_KINDS[1]; }
function portraitAssetKey(kind) { const id = kind || portraitKind; return "portrait" + id[0].toUpperCase() + id.slice(1); }
function portraitEntry(kind, variant) {
  const v = variant || (typeof currentVariant === "function" ? currentVariant() : null) || {};
  const e = (v.portraits || {})[kind];
  if (e && typeof e === "object")
    return { image:e.image || "", silhouette:e.silhouette || null, depth:e.depth || "" };
  if (typeof e === "string" && e) return { image:e, silhouette:null, depth:"" };
  if (kind === "foldedFront45")
    return { image:v.portrait || "", silhouette:v.silhouette || null, depth:v.depth || "" };
  return { image:"", silhouette:null, depth:"" };
}
function anyPortraitEntry(variant) {
  for (const k of PORTRAIT_KINDS) { const e = portraitEntry(k.id, variant); if (e.image) return e; }
  return { image:"", silhouette:null, depth:"" };
}
function ensurePortraitKind() {
  if (pendingStyleId || !proj) return;
  if (!portraitEntry(portraitKind).image) {
    const other = PORTRAIT_KINDS.find(k => portraitEntry(k.id).image);
    if (other) portraitKind = other.id;
  }
}
function portraitLayoutMetadata(targetKind) {
  return { count:2, target:targetKind || "both",
    kinds:PORTRAIT_KINDS.map(k => ({ id:k.id, label:k.label, spec:k.spec,
      crop_to:"variants[].portraits." + k.id + ".{image,silhouette,depth}" })),
    derived:"每張立繪各自衍生剪影 SVG＋深度灰階圖",
    legacy_alias:"variant.portrait/silhouette/depth 同步合翅正面45°（foldedFront45）相容舊版",
    note:"立繪一次生成二張：展翅側面45度＋合翅正面45度，同風格同個體、形態特徵查 Wiki 鎖定一致；批註修改單張時只改 target 該張並重衍生其剪影/深度，另一張保留" };
}
function viewDerivedKey(side, kind) {
  return viewFaceKey(side) + (kind === "silhouette" ? "Silhouette" : kind === "depth" ? "Depth" : "");
}
function currentViewKey() { return viewDerivedKey(viewSide, viewKind); }
function isViewDerivedKey(key) { return /^view(Front|Back|Top|Bottom|Side)(Silhouette|Depth)$/.test(key || ""); }
function isSilhouetteKey(key) { return key === "silhouette" || /Silhouette$/.test(key || ""); }
function isDepthKey(key) { return key === "depth" || /Depth$/.test(key || ""); }
let pendingStyleId = null; /* 目前階段所選但尚未製作的風格（換風格重製／未製作預覽） */
/* 階段 1–4 各自獨立的風格選擇，互不同步；切換階段只套用該階段記住的風格 */
let stageStyle = { original:"natural-history", portrait:"natural-history",
                   views:"natural-history", animation:"natural-history", output:"natural-history" };
function stageStyleId(stage) {
  const id = stage || (typeof stageId !== "undefined" ? stageId : "portrait");
  return stageStyle[id] || "natural-history";
}
const VARIANT_ASSET_KEYS = ["portrait","portraitSpreadSide45","portraitFoldedFront45","silhouette","depth","viewFront","viewBack","viewTop","viewBottom","viewSide",
  "viewFrontSilhouette","viewFrontDepth","viewBackSilhouette","viewBackDepth",
  "viewTopSilhouette","viewTopDepth","viewBottomSilhouette","viewBottomDepth","viewSideSilhouette","viewSideDepth",
  "viewSpreadFront","viewSpreadBack","viewSpreadTop","viewSpreadBottom","viewSpreadSide",
  "sheet","rig","qr"];
/* 目前階段所選風格未製作時，視圖入口一律視為空（不讀舊 variant） */
function currentViewEntry(side, pose) {
  if (pendingStyleId) return { image:"", silhouette:null, depth:"" };
  return viewEntry(side, undefined, pose);
}
function srcFingerprint(src) {
  const t = String(src || "");
  let h = 2166136261;
  const sample = t.slice(0, 4096) + t.slice(Math.max(0, (t.length >> 1) - 2048), (t.length >> 1) + 2048) + t.slice(-4096);
  for (let i = 0; i < sample.length; i++) { h ^= sample.charCodeAt(i); h = Math.imul(h, 16777619); }
  return "fp" + t.length + "-" + (h >>> 0).toString(16);
}
/* 動畫/綁骨/QR 依風格分存於 variant.sheet/rig/qr；舊專案頂層共用資產
   遷移歸屬主風格（proj.style），其它風格不繼承，避免刪一風格誤刪共用一份。 */
function variantSheet(p,v){return (v&&v.sheet)||((v&&p&&v.style===p.style)?(p.sheet||""):"");}
function variantQr(p,v){return (v&&v.qr)||((v&&p&&v.style===p.style)?(p.qr||{}):{});}
function variantRig(p,v){return (v&&v.rig)||((v&&p&&v.style===p.style)?(p.rig||null):null);}
function currentVariantSafe(){try{return currentVariant()||{}}catch(e){return{}}}
function currentSheet(){return proj?variantSheet(proj,currentVariantSafe()):"";}
function currentQr(){return proj?variantQr(proj,currentVariantSafe()):{};}
function currentRig(){return proj?variantRig(proj,currentVariantSafe()):null;}
function variantIndexForStyle(styleId) {
  if (!proj || !styleId) return -1;
  return projectVariants(proj).findIndex(v => v.style === styleId);
}
function selectedStyleId(stage) { return stageStyleId(stage); }
function styleLabelSafe(styleId) {
  try { const st = STYLES.find(x => x.id === styleId); if (st) return st.label; } catch (e) {}
  return styleId || "";
}
let view = "立繪", action = 0, playing = true, fps = FPS[0], frameF = 0, lastT = performance.now();
let img = null, strokes = [], current = null, baseProject = "", targetAction = "";
window.__wbStrokes=()=>strokes.length;
let annotating = false, wasPlaying = true, editPaper = false;
let annoAssetKey = ""; /* 筆跡所屬資產，送單 metadata 據此標 asset */
let annoBaseExists = null; /* 筆跡底圖是否為資產本身（false=未製作以立繪為底圖） */
let mode = "edit", annoView = ""; /* 筆跡所屬分頁，切走隱藏、切回保留 */
let annoStyleId = "", annoProject = "", annoPose = "", annoOrigSrc = "";
const strokeStore = {}; /* 筆跡依 資產+風格+專案+姿勢 隔離保存，切回才還原 */
function strokeContextKey() {
  if (mode === "new") return "new";
  const key = stageId === "views" ? currentViewKey() : assetKey;
  return [proj ? proj.name : "", stageStyleId(stageId), key,
          stageId === "views" ? viewPose : stageId === "portrait" ? portraitKind : "",
          assetKey === "original" ? origIdx + ":" + annoOrigSrc : ""].join("|");
}
function saveStrokeContext() {
  if (mode !== "edit" || !img || !strokes.length) return;
  strokeStore[strokeContextKey()] = { img, strokes, annoAssetKey, annoView,
    annoBaseExists, baseProject, targetAction, editPaper, annoOrigIdx,
    annoStyleId, annoProject, annoPose, annoOrigSrc };
}
function clearStrokeContext() {
  img = null; strokes = []; current = null; annoAssetKey = ""; annoView = "";
  annoBaseExists = null; baseProject = ""; targetAction = ""; editPaper = false;
  annoStyleId = ""; annoProject = ""; annoPose = ""; annoOrigSrc = "";
}
function restoreStrokeContext() {
  if (mode !== "edit") return false;
  const saved = strokeStore[strokeContextKey()];
  if (!saved) return false;
  Object.assign({ img: null }, saved);
  img = saved.img; strokes = saved.strokes; annoAssetKey = saved.annoAssetKey;
  annoView = saved.annoView; annoBaseExists = saved.annoBaseExists;
  baseProject = saved.baseProject; targetAction = saved.targetAction;
  editPaper = saved.editPaper; annoOrigIdx = saved.annoOrigIdx;
  annoStyleId = saved.annoStyleId; annoProject = saved.annoProject;
  annoPose = saved.annoPose; annoOrigSrc = saved.annoOrigSrc;
  return true;
}
/* 目前畫面資產是否就是筆跡所屬資產（送單/合成只帶當前資產筆跡） */
function strokesBelongHere() {
  if (!img || !strokes.length) return false;
  if (mode === "new") return true;
  if (annoProject && proj && annoProject !== proj.name) return false;
  if (annoStyleId && annoStyleId !== stageStyleId(stageId)) return false;
  if (stageId === "output" || assetKey === "qr" || assetKey === "rig") return false;
  if (assetKey === "original")
    return annoView === "原圖" && annoOrigIdx === origIdx &&
      (!annoOrigSrc || annoOrigSrc === srcFingerprint((currentOriginals()[origIdx] || {}).baseSrc || (currentOriginals()[origIdx] || {}).src));
  if (stageId === "views")
    return annoAssetKey === currentViewKey() && annoPose === viewPose;
  if (assetKey === "sheet")
    return annoAssetKey === "sheet" || (!!targetAction && annoView === targetAction);
  if (assetKey === "portrait")
    return (annoAssetKey === "" || annoAssetKey === "portrait" ||
            annoAssetKey === portraitAssetKey()) && annoView === "立繪";
  return annoAssetKey === assetKey;
}
function currentStrokeCount() { return strokesBelongHere() ? strokes.length : 0; }
const stage = document.getElementById("stage"), sctx = stage.getContext("2d");
const tabs = document.getElementById("tabs");
const fpsEl = document.getElementById("fps"), fpsv = document.getElementById("fpsv");
/* ---------- 剪影分頁 ---------- */
let silMode = "fill", silColor = "#2e5a4c";
const SIL_COLORS = [
  { value: "#2e5a4c", label: "深林綠" },
  { value: "#1c1f1a", label: "黑" },
  { value: "#ffffff", label: "白" }
];
function curSilhouette() {
  if (!proj || pendingStyleId) return null;
  const vs = projectVariants(proj);
  const v = vs[Math.min(variantIdx, vs.length - 1)] || {};
  const m = /^view(Front|Back|Top|Bottom|Side)Silhouette$/.exec(annoAssetKey || "");
  if (m) return viewEntry(m[1].toLowerCase(), v).silhouette;
  if (stageId === "views" && viewKind === "silhouette")
    return viewEntry(viewSide, v).silhouette;
  return portraitEntry(portraitKind, v).silhouette || null;
}
function updateSilhouette() {
  const wrap = document.getElementById("stageWrap");
  const show = mode === "edit" && view === "剪影" && !!(proj && curSilhouette()) &&
    !(isSilhouetteKey(annoAssetKey) && (annotating || strokes.length));
  wrap.classList.toggle("showSil", show);
  document.body.classList.toggle("viewSilhouette", show);
  if (!show) return;
  const sil = curSilhouette();
  const svg = document.getElementById("silSvg");
  svg.setAttribute("viewBox", sil.viewBox);
  const path = document.getElementById("silPath");
  path.setAttribute("d", sil.path);
  path.setAttribute("fill-rule", "evenodd"); /* 剪影含腳間等封閉空隙（hole） */
  if (silMode === "fill") {
    path.setAttribute("fill", silColor);
    path.setAttribute("stroke", "none");
    path.removeAttribute("stroke-width");
  } else {
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", silColor);
    path.setAttribute("stroke-width", "3.5");
  }
}
document.querySelectorAll("#silModeSeg button").forEach(b => {
  b.onclick = () => {
    silMode = b.dataset.silmode;
    document.querySelectorAll("#silModeSeg button").forEach(x =>
      x.classList.toggle("on", x === b));
    updateSilhouette();
  };
});
const silSwatches = document.getElementById("silSwatches");
SIL_COLORS.forEach(c => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "swatch" + (c.value === silColor ? " on" : "");
  b.style.background = c.value;
  b.title = c.label;
  b.setAttribute("role", "radio");
  b.setAttribute("aria-label", "剪影顏色：" + c.label);
  b.setAttribute("aria-checked", c.value === silColor ? "true" : "false");
  b.onclick = () => {
    silColor = c.value;
    [...silSwatches.children].forEach((x, i) => {
      x.classList.toggle("on", SIL_COLORS[i].value === silColor);
      x.setAttribute("aria-checked", SIL_COLORS[i].value === silColor ? "true" : "false");
    });
    if (silColor === "#ffffff") {
      const night = document.querySelector('.bgbtn[data-bg="bg-night"]');
      if (night && !night.classList.contains("on")) night.click();
    }
    updateSilhouette();
  };
  silSwatches.appendChild(b);
});
document.getElementById("silDownload").onclick = () => {
  if (!proj || !curSilhouette()) return;
  const sil = curSilhouette();
  const fill = silMode === "fill" ? silColor : "none";
  const stroke = silMode === "fill" ? "none" : silColor;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + sil.viewBox +
    '" width="' + sil.width + '" height="' + sil.height + '">' +
    '<path d="' + sil.path + '" fill-rule="evenodd" fill="' + fill + '" stroke="' + stroke +
    '" stroke-width="3.5" stroke-linejoin="round"/></svg>';
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = proj.name + (stageId === "views"
    ? "-視圖-" + viewPoseLabel().replace("・", "-") + "-" + viewFaceLabel(viewSide).replace(/\//g, "-")
    : "-" + portraitKindDef().file) +
    (silMode === "fill" ? "-剪影.svg" : "-外框.svg");
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  setStatus("已下載「" + a.download + "」。", "ok");
};

/* 線條圖示（inline SVG，風格一致） */
const _ic = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
const ICONS = {
  original:_ic('<rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="8.5" cy="10" r="1.6"/><path d="m5 19 5-5 3 3 3-3 3 3"/>'),
  portrait:_ic('<circle cx="12" cy="8" r="3.4"/><path d="M4.5 20c1.4-3.6 4.2-5.4 7.5-5.4s6.1 1.8 7.5 5.4"/>'),
  silhouette:_ic('<path d="M5 20c-1-5 1-11 6-14 1-2 4-3 6-2l2 2-2.4.6c1 4-.6 9-4 11.4L12 20Z"/><circle cx="14.6" cy="6.4" r=".7" fill="currentColor"/>'),
  depth:_ic('<path d="m12 3 9 5-9 5-9-5Z"/><path d="m3 13 9 5 9-5"/>'),
  views:_ic('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9Z"/><path d="M12 12 20 7.5M12 12v9M12 12 4 7.5"/>'),
  viewFront:_ic('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.4"/>'),
  viewBack:_ic('<circle cx="12" cy="12" r="7"/><path d="M5 12h14"/>'),
  viewSide:_ic('<circle cx="12" cy="12" r="7"/><path d="M12 5v14"/>'),
  viewTop:_ic('<circle cx="12" cy="12" r="7"/><path d="M12 15V8m0 0-3 3m3-3 3 3"/>'),
  viewBottom:_ic('<circle cx="12" cy="12" r="7"/><path d="M12 9v7m0 0 3-3m-3 3-3-3"/>'),
  sheet:_ic('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 10h4M3 15h4M17 10h4M17 15h4"/>'),
  animation:_ic('<circle cx="12" cy="12" r="9"/><path d="m10 8.5 5 3.5-5 3.5Z"/>'),
  rig:_ic('<circle cx="12" cy="5" r="2.2"/><path d="M12 7.2V14M5 10.5 12 12l7-1.5M12 14l-3.5 6M12 14l3.5 6"/><circle cx="5" cy="10.5" r="1.3"/><circle cx="19" cy="10.5" r="1.3"/><circle cx="8.5" cy="20" r="1.3"/><circle cx="15.5" cy="20" r="1.3"/>'),
  qr:_ic('<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><path d="M13 13h3v3h-3zM19 16v4h-4"/>'),
  magnet:_ic('<path d="M7 3v9a5 5 0 0 0 10 0V3"/><path d="M7 3h4v5H7zM13 3h4v5h-4z"/>'),
  cube:_ic('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>'),
  output:_ic('<path d="M4 8h16v12H4z"/><path d="M4 8l2-4h12l2 4M9 13h6"/>'),
  download:_ic('<path d="M12 4v11m0 0 4-4m-4 4-4-4"/><path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/>'),
  external:_ic('<path d="M14 4h6v6M20 4l-9 9"/><path d="M19 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h6"/>'),
  make:_ic('<path d="M12 5v14M5 12h14"/>'),
  check:_ic('<path d="m4.5 12.5 5 5 10-11"/>'),
  ruler:_ic('<path d="M3 17 17 3l4 4L7 21Z"/><path d="m8 16 1.5 1.5M11 13l1.5 1.5M14 10l1.5 1.5"/>'),
  chevron:_ic('<path d="m6 9 6 6 6-6"/>')
};
const PRODUCT_ICONS = { "uv-relief":"magnet", "print-3d":"cube", "rig-3d":"rig", "anim-qr":"qr" };
const STAGE_ICONS = { original:"original", portrait:"portrait", views:"views", animation:"animation", output:"output" };
function iconSpan(name, sm) { return '<span class="ico' + (sm ? " sm" : "") + '" aria-hidden="true">' + (ICONS[name] || ICONS.portrait) + "</span>"; }
function infoBtnHTML(title, body) {
  return '<button type="button" class="infoBtn" aria-label="說明" aria-expanded="false" data-title="' +
    title.replace(/"/g, "&quot;") + '" data-body="' + body.replace(/"/g, "&quot;") + '">' +
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="6.2" r="1.2" fill="currentColor" stroke="none"/><path d="M12 10.8v7"/></svg></button>';
}

const PRODUCT_TYPES = [
  { id: "uv-relief", label: "冰貼浮雕", needs: ["portrait", "silhouette", "depth"] },
  { id: "print-3d", label: "3D 列印公仔", needs: ["viewFront", "viewBack", "viewSide"] },
  { id: "rig-3d", label: "3D 綁骨模型", needs: ["viewSpreadFront", "viewSpreadBack", "viewSpreadTop", "viewSpreadBottom", "viewSpreadSide"] },
  { id: "anim-qr", label: "動畫 QR", needs: ["sheet", "rig", "qr"] }
];
const ASSET_DEFS = [
  { key: "portrait", label: "立繪", use: "雙圖：展翅側面45°＋合翅正面45°・商品主圖・UV 印刷彩圖", kind: "image", ext: "png" },
  { key: "portraitSpreadSide45", label: "立繪・展翅側面45°", tabLabel: "展翅側面45°", use: "展翅飛行側面45度立繪", kind: "image", ext: "png" },
  { key: "portraitFoldedFront45", label: "立繪・合翅正面45°", tabLabel: "合翅正面45°", use: "合翅站立正面45度立繪", kind: "image", ext: "png" },
  { key: "silhouette", label: "剪影 SVG", tabLabel: "剪影", use: "雷切／3D 列印底板", kind: "svg", ext: "svg" },
  { key: "depth", label: "深度灰階圖", tabLabel: "深度圖", use: "UV 印刷立體浮雕高度", kind: "image", ext: "png",
    produceType: "製作深度灰階圖" },
  { key: "viewFront", label: "視圖・合翅正圖", tabLabel: "正圖", use: "合翅列印版・外部工具生成 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewBack", label: "視圖・合翅背圖", tabLabel: "背圖", use: "合翅列印版・外部工具生成 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewSide", label: "視圖・合翅左/右圖", tabLabel: "左/右圖", use: "合翅列印版・外部工具生成 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewTop", label: "視圖・展翅頂圖", tabLabel: "頂圖", use: "展翅綁骨版・空中展翅飛行俯視全翼展", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewBottom", label: "視圖・展翅底圖", tabLabel: "底圖", use: "展翅綁骨版・空中展翅飛行仰視全翼展", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewFrontSilhouette", label: "視圖・正圖剪影", tabLabel: "剪影", use: "正圖自動衍生・雷切／列印底板", kind: "svg", ext: "svg" },
  { key: "viewFrontDepth", label: "視圖・正圖深度圖", tabLabel: "深度圖", use: "正圖自動衍生・UV 浮雕高度", kind: "image", ext: "png" },
  { key: "viewBackSilhouette", label: "視圖・背圖剪影", tabLabel: "剪影", use: "背圖自動衍生・雷切／列印底板", kind: "svg", ext: "svg" },
  { key: "viewBackDepth", label: "視圖・背圖深度圖", tabLabel: "深度圖", use: "背圖自動衍生・UV 浮雕高度", kind: "image", ext: "png" },
  { key: "viewTopSilhouette", label: "視圖・頂圖剪影", tabLabel: "剪影", use: "頂圖自動衍生・雷切／列印底板", kind: "svg", ext: "svg" },
  { key: "viewTopDepth", label: "視圖・頂圖深度圖", tabLabel: "深度圖", use: "頂圖自動衍生・UV 浮雕高度", kind: "image", ext: "png" },
  { key: "viewBottomSilhouette", label: "視圖・底圖剪影", tabLabel: "剪影", use: "底圖自動衍生・雷切／列印底板", kind: "svg", ext: "svg" },
  { key: "viewBottomDepth", label: "視圖・底圖深度圖", tabLabel: "深度圖", use: "底圖自動衍生・UV 浮雕高度", kind: "image", ext: "png" },
  { key: "viewSideSilhouette", label: "視圖・左/右圖剪影", tabLabel: "剪影", use: "左/右圖自動衍生・雷切／列印底板", kind: "svg", ext: "svg" },
  { key: "viewSideDepth", label: "視圖・左/右圖深度圖", tabLabel: "深度圖", use: "左/右圖自動衍生・UV 浮雕高度", kind: "image", ext: "png" },
  { key: "viewSpreadFront", label: "展翅視圖・正圖", tabLabel: "正圖", use: "展翅綁骨版・空中展翅飛行正圖・生成可綁骨 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewSpreadBack", label: "展翅視圖・背圖", tabLabel: "背圖", use: "展翅綁骨版・空中展翅飛行背圖・生成可綁骨 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewSpreadTop", label: "展翅視圖・頂圖", tabLabel: "頂圖", use: "展翅綁骨版・空中展翅飛行俯視全翼展・生成可綁骨 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewSpreadBottom", label: "展翅視圖・底圖", tabLabel: "底圖", use: "展翅綁骨版・空中展翅飛行仰視全翼展・生成可綁骨 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "viewSpreadSide", label: "展翅視圖・左/右圖", tabLabel: "左/右圖", use: "展翅綁骨版・空中展翅飛行左/右圖・生成可綁骨 3D 模型", kind: "image", ext: "png",
    produceType: "製作視圖" },
  { key: "sheet", label: "動畫分格圖", tabLabel: "抽幀動畫", use: "影片抽幀動畫", kind: "image", ext: "webp",
    produceType: "確認定稿做動畫" },
  { key: "rig", label: "綁骨動畫", tabLabel: "綁骨 3D", use: "外部 3D 模型綁骨・GLB 動作播放", kind: "link" },
  { key: "qr", label: "QR 觀看頁", tabLabel: "QR 頁", use: "掃碼看動畫（抽幀／3D 綁骨）／解說", kind: "link" }
];
/* 目前頁籤是尚未製作、且可由下方「送出製作」直接產製的資產（深度圖／視圖／動畫）；
   風格變體未製作（pendingStyleId）時先走換風格重製，不在此列 */
function missingProduceDef() {
  if (mode !== "edit" || !proj || pendingStyleId || assetKey === "original") return null;
  if (assetKey === "sheet" && animMethod === "rig3d") return null; /* 外部 3D 綁骨另走模型上傳送單 */
  if (isViewFaceKey(assetKey)) {
    /* 視圖整組一次生成在一張圖（合翅三面／展翅五面）：任一面未製作，任一頁籤送出都送整組 */
    const faces = viewFaces();
    const allMade = faces.every(f => viewEntry(f.side).image);
    return allMade ? null : { key: "views", label: "視圖（" + viewPoseLabel() + "）",
      use: faces.map(f => f.label).join("／") + faces.length + "面同一張圖・" +
        (viewPose === "spread" ? "展翅綁骨 3D 模型" : "合翅列印 3D 模型"),
      produceType: "製作視圖" };
  }
  const def = ASSET_DEFS.find(a => a.key === assetKey);
  return (def && def.produceType && !assetValue(assetKey)) ? def : null;
}
let assetType = "portrait"; /* 目前預覽資產類型（右欄設定脈絡） */
let productId = "uv-relief"; /* 相容舊呼叫 */
let navMode = "stage"; /* 相容舊呼叫 */
let materialId = "portrait"; /* 相容舊呼叫 */
let assetKey = "portrait"; /* 預覽上方頁籤所選資產 key */
let animMethod = "frames"; /* 動畫製作方式：frames 影片抽幀／rig3d 外部 3D 綁骨 */
let modelFile = null; /* 已上傳外部 3D 模型 {name,size,format,contentBase64} */
let driveLinkMode = true; /* 外部 3D 綁骨一律走 Drive 資料夾：開資料夾上傳，送出時後端檢查新增模型 */
const MODEL_MAX_BYTES = 20 * 1024 * 1024; /* repo 分段上限；超過改 Drive 直傳 */
const DRIVE_MODEL_MAX_BYTES = 600 * 1024 * 1024;
function isRigAnim() { return mode === "edit" && stageId === "animation" &&
  (assetKey === "rig" || (assetKey === "sheet" && animMethod === "rig3d")); }
let stageId = "portrait"; /* 工作流階段：original/portrait/views/animation/output */
const STAGES = [
  { id:"original", label:"原圖", use:"上傳・批註說明", keys:["original"] },
  { id:"portrait", label:"立繪", use:"衍生剪影＋深度圖", keys:["portrait","silhouette","depth"] },
  { id:"views", label:"視圖", use:"合翅正背側／展翅五方向・每面衍生剪影深度", keys:["viewFront","viewBack","viewSide"] },
  { id:"animation", label:"動畫", use:"抽幀／3D 綁骨・QR 頁", keys:["sheet","rig","qr"] },
  { id:"output", label:"商品輸出", use:"檢核・下載", keys:[] }
];
function stageForAssetKey(key) {
  if (isViewDerivedKey(key)) return "views";
  return { original:"original", portrait:"portrait", silhouette:"portrait", depth:"portrait",
    viewFront:"views", viewBack:"views", viewTop:"views", viewBottom:"views", viewSide:"views", viewSpreadFront:"views", viewSpreadBack:"views", viewSpreadTop:"views", viewSpreadBottom:"views", viewSpreadSide:"views", sheet:"animation", rig:"animation", qr:"animation" }[key] || "portrait";
}
function hasCurrentPortrait() {
  return mode === "edit" && !!proj && !pendingStyleId && !!assetValue("portrait");
}
function stageLocked(id) {
  if (id === "original") return false;
  if (mode === "new") return true;
  return false; /* 視圖/動畫可進入改選該階段風格；所選未製作時預覽顯示未製作 */
}
function assetValueForStyle(key, styleId, pose) {
  if (!proj) return "";
  const idx = variantIndexForStyle(styleId);
  if (idx < 0) return key === "original" ? assetValue(key) : "";
  const v = projectVariants(proj)[idx] || {};
  switch (key) {
    case "portrait": return anyPortraitEntry(v).image;
    case "portraitSpreadSide45": return portraitEntry("spreadSide45", v).image;
    case "portraitFoldedFront45": return portraitEntry("foldedFront45", v).image;
    case "silhouette": return anyPortraitEntry(v).silhouette || "";
    case "depth": return anyPortraitEntry(v).depth || "";
    case "viewFront": return viewEntry("front", v, pose || "folded").image;
    case "viewBack": return viewEntry("back", v, pose || "folded").image;
    case "viewSide": return viewEntry("side", v, pose || "folded").image;
    case "viewTop": return viewEntry("top", v, "spread").image;
    case "viewBottom": return viewEntry("bottom", v, "spread").image;
    case "viewSpreadFront": return viewEntry("front", v, "spread").image;
    case "viewSpreadBack": return viewEntry("back", v, "spread").image;
    case "viewSpreadTop": return viewEntry("top", v, "spread").image;
    case "viewSpreadBottom": return viewEntry("bottom", v, "spread").image;
    case "viewSpreadSide": return viewEntry("side", v, "spread").image;
    case "sheet": return variantSheet(proj, v);
    case "rig": return ((variantRig(proj, v) || {}).glb) || "";
    case "qr": return variantQr(proj, v).url || "";
    default: return "";
  }
}
function viewsCountForStyle(sid, pose) {
  const idx = variantIndexForStyle(sid);
  if (idx < 0) return 0;
  const v = projectVariants(proj)[idx] || {};
  return viewFaces(pose).filter(f => viewEntry(f.side, v, pose).image).length;
}
function stageState(id) {
  /* 流程徽章只剩數字/分數：張數寫數字、多項用分數、未製作寫 0 */
  if (mode === "new") {
    if (id === "original") { const n = sessionOriginals.length;
      return [String(n), n > 0]; }
    return ["0", false];
  }
  if (id === "original") { const n = currentOriginals().length;
    return [String(n), n > 0]; }
  if (id === "portrait") {
    const sid = stageStyleId("portrait");
    if (!assetValueForStyle("portrait", sid)) return ["0", false];
    const idx = variantIndexForStyle(sid);
    const v = idx >= 0 ? projectVariants(proj)[idx] : {};
    const n = PORTRAIT_KINDS.reduce((sum,k) => { const e = portraitEntry(k.id, v);
      return sum + [e.image, e.silhouette, e.depth].filter(Boolean).length; }, 0);
    return [n + "/6", n === 6];
  }
  if (id === "views") {
    /* 徽章不依賴目前選的姿勢：合翅/展翅兩組都算，取較完整的一組，
       否則只有展翅版時初載入（預設合翅）會一直顯示 0，要點進去切姿勢才正確 */
    const sid = stageStyleId("views");
    /* 合翅分母 3、展翅分母 5；取較完整的一組（比例高者，同比例取面數多者） */
    const nf = viewsCountForStyle(sid, "folded"), ns = viewsCountForStyle(sid, "spread");
    const spreadBetter = ns / 5 > nf / 3 || (ns / 5 === nf / 3 && ns > nf);
    const n = spreadBetter ? ns : nf, total = spreadBetter ? 5 : 3;
    return [n ? n + "/" + total : "0", n === total];
  }
  if (id === "animation") {
    /* 抽幀／綁骨／QR 三種類分開計，依動畫階段所選風格 */
    const sid = stageStyleId("animation");
    const rigOk = rigEnabledCountForStyle(sid) > 0;
    const n = ["sheet","rig","qr"].filter(k => {
      if (!assetValueForStyle(k, sid)) return false;
      if (k === "rig") return rigOk;
      if (k === "qr") return !!assetValueForStyle("sheet", sid) || rigOk;
      return true; }).length;
    return [n ? n + "/3" : "0", n === 3];
  }
  if (id === "output") {
    const sid = stageStyleId("output");
    const ready = PRODUCT_TYPES.filter(t => !productMissingForStyle(t, sid).length).length;
    return [ready + "/" + PRODUCT_TYPES.length, ready === PRODUCT_TYPES.length];
  }
  return ["", false];
}
const ASSET_TYPES = [
  { id:"original", label:"原圖", use:"目前專案的參考照片（可多張）", keys:["original"] },
  { id:"portrait", label:"立繪", use:"各風格變體主圖", keys:["portrait"] },
  { id:"silhouette", label:"剪影", use:"SVG・雷切／列印底板", keys:["silhouette"] },
  { id:"depth", label:"深度圖", use:"黑白灰階・UV 浮雕高度", keys:["depth"] },
  { id:"views", label:"視圖", use:"合翅正背側／展翅五方向・3D 模型", keys:["viewFront","viewBack","viewSide"] },
  { id:"animation", label:"動畫", use:"影片抽幀播放", keys:["sheet"] },
];
function productNeeds() {
  if (stageId === "views") return viewFaces().map(f => viewFaceKey(f.side));
  const st = STAGES.find(x => x.id === stageId);
  return st ? st.keys.slice() : ["portrait"];
}
function assetKeyLabel(key) {
  if (key === "original") return "原圖";
  if (key.startsWith("viewSpread")) {
    const d = ASSET_DEFS.find(a => a.key === key);
    return d ? d.label : key;
  }
  if (isViewFaceKey(key) || isViewDerivedKey(key)) {
    const side = key.replace(/^view/, "").replace(/(Silhouette|Depth)$/, "").toLowerCase();
    const suffix = key.endsWith("Silhouette") ? "剪影" : key.endsWith("Depth") ? "深度圖" : "";
    return "視圖・" + (viewPose === "spread" ? "展翅" : "合翅") + viewFaceLabel(side) + suffix;
  }
  const d = ASSET_DEFS.find(a => a.key === key);
  return d ? d.label : key;
}
function assetTabLabel(key) {
  if (key === "original") return "原圖";
  if (isViewFaceKey(key))
    return viewFaceLabel(key.replace(/^view/, "").toLowerCase());
  const d = ASSET_DEFS.find(a => a.key === key);
  return d ? (d.tabLabel || d.label) : key;
}
function assetKeyHas(key) {
  if (!proj) return false;
  if (key === "original") return currentOriginals().length > 0;
  return !!assetValue(key);
}
function rigEnabledCountForStyle(sid) {
  const idx = variantIndexForStyle(sid);
  if (idx < 0) return 0;
  const r = variantRig(proj, projectVariants(proj)[idx]);
  return r ? rigEnabledActions(r).length : 0;
}
function productMissingForStyle(t, sid) {
  if (t.id === "anim-qr") {
    const missing = [];
    if (!assetValueForStyle("sheet", sid) && !rigEnabledCountForStyle(sid))
      missing.push(assetValueForStyle("rig", sid) ? "rig" : "sheet");
    if (!assetValueForStyle("qr", sid)) missing.push("qr");
    return missing;
  }
  return t.needs.filter(k => !assetValueForStyle(k, sid) ||
    (k === "rig" && !rigEnabledCountForStyle(sid)));
}
function productMissing(t) { return productMissingForStyle(t, stageStyleId("output")); }
function productState(t) {
  const missing = productMissing(t);
  return missing.length ? ["缺 " + missing.length + " 項", false] : ["已備齊", true];
}
function materialState(m) {
  if (m.id === "original") {
    const n = currentOriginals().length;
    return mode === "new"
      ? [n ? "已上傳 " + n + " 張" : "待上傳", n > 0]
      : [n ? "已有 " + n + " 張" : "未製作", n > 0];
  }
  const has = m.keys.filter(k => assetKeyHas(k)).length;
  if (m.keys.length > 1) return [has + "/" + m.keys.length, has === m.keys.length];
  return has ? ["已有", true] : ["未製作", false];
}
function renderTypeNav() {
  const box = document.getElementById("typeList");
  if (!box) return;
  box.innerHTML = "";
  STAGES.forEach((st, i) => {
    const [state, done] = stageState(st.id);
    const locked = stageLocked(st.id);
    const on = st.id === stageId;
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "tab");
    b.dataset.stage = st.id;
    const hasOutput = !/^0(\/|$)/.test(state);
    b.className = "typeItem stageItem" + (on ? " on" : "") + (done ? " has done" : "") +
      (hasOutput ? " hasOutput" : " empty") + (locked ? " locked" : "");
    b.setAttribute("aria-selected", on ? "true" : "false");
    if (locked) b.dataset.locked = "true";
    b.title = locked
      ? st.label + "：先製作立繪"
      : st.label + "（" + state + "）";
    b.title = st.label + "・" + st.use + "（" + state + "）" + (locked ? "；先製作立繪" : "") +
      (st.id !== "output" ? "；長按或右鍵刪除此階段產出" : "");
    b.innerHTML = iconSpan(STAGE_ICONS[st.id]) +
      '<span class="tName">' + st.label + '</span>' +
      '<span class="tState">' + state + "</span>";
    /* 手機階段卡只留名稱+徽章（2027-01-01 使用者：硬塞三個點好醜），
       刪除產出改階段列下方單一文字鈕＋長按/右鍵；桌機保留 ⋮ 選單入口
       （使用者補充：桌面版三個點別拿掉），CSS ≤900px 隱藏 .stageDots。 */
    let longPressTimer = 0, longPressed = false;
    b.onclick = () => { if (longPressed) { longPressed = false; return; } setStage(st.id); };
    if (st.id !== "output") {
      const openDelete = () => { if (window.__openStageMenu) window.__openStageMenu(st.id, st.label, b); };
      b.oncontextmenu = ev => { ev.preventDefault(); openDelete(); };
      b.addEventListener("pointerdown", ev => {
        if (ev.pointerType === "mouse" && ev.button !== 0) return;
        longPressed = false;
        clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => { longPressed = true; openDelete(); }, 550);
      });
      ["pointerup", "pointercancel", "pointerleave"].forEach(t =>
        b.addEventListener(t, () => clearTimeout(longPressTimer)));
    }
    const row = document.createElement("div");
    row.className = "stageRow";
    row.appendChild(b);
    if (st.id !== "output") {
      const dots = document.createElement("button");
      dots.type = "button";
      dots.className = "stageDots";
      dots.textContent = "⋮";
      dots.title = "刪除" + st.label + "產出";
      dots.setAttribute("aria-label", "刪除" + st.label + "產出（移至回收筒）");
      dots.onclick = ev => {
        ev.stopPropagation();
        if (window.__openStageMenu) window.__openStageMenu(st.id, st.label, dots);
      };
      row.appendChild(dots);
    } else {
      /* 商品輸出無 ⋮：桌機留等寬佔位，五張主卡同寬（UI大師驗收） */
      const spacer = document.createElement("span");
      spacer.className = "stageDotsSpacer";
      spacer.setAttribute("aria-hidden", "true");
      row.appendChild(spacer);
    }
    box.appendChild(row);
  });
  const delBtn = document.getElementById("stageDeleteBtn");
  if (delBtn) {
    const cur = STAGES.find(x => x.id === stageId);
    const [curState] = stageState(stageId);
    const show = mode === "edit" && !!proj && stageId !== "output" && !/^0(\/|$)/.test(curState);
    delBtn.hidden = !show;
    if (show && cur) {
      document.getElementById("stageDeleteLabel").textContent = "刪除" + cur.label + "產出";
      delBtn.setAttribute("aria-label", "刪除" + cur.label + "產出（移至回收筒）");
      delBtn.title = "刪除目前階段（" + cur.label + "）產出，移至回收筒可還原；也可長按或右鍵任一階段";
      delBtn.onclick = () => { if (window.__openStageMenu) window.__openStageMenu(stageId, cur.label, delBtn); };
    }
  }
}
let flowMsgTimer = 0;
window.__showFlowMsg = function(msg) {
  const el = document.getElementById("flowMsg");
  if (!el) return setStatus(msg, "err");
  clearTimeout(flowMsgTimer);
  if (!msg) { el.hidden = true; el.textContent = ""; return; }
  el.textContent = msg;
  el.hidden = false;
  flowMsgTimer = setTimeout(() => { el.hidden = true; }, 4500);
};
function setStage(id, keyOpt) {
  if (stageLocked(id)) {
    window.__showFlowMsg(mode === "new"
      ? "新製作先完成第一步：上傳原圖、選風格，按「製作立繪」送出；立繪完成後才能進後續階段。"
      : "先製作立繪後才能進後續階段。");
    renderTypeNav();
    return;
  }
  window.__showFlowMsg("");
  saveStrokeContext();
  stageId = id;
  document.body.dataset.stage = id;
  activateStageStyle(id);
  if (id !== "output") { /* setAssetKey 會再處理；output 直接隔離 */ }
  else clearStrokeContext();
  const st = STAGES.find(x => x.id === id);
  if (id === "output") {
    setProductView(true);
    assetKey = "portrait"; assetType = "portrait";
    document.body.dataset.asset = "portrait";
    showAssetKey(); renderTabs(); renderTypeNav(); renderProduct(); renderAssetAction(); syncAnimMethod();
    renderOrigThumbs(); redrawAnno(); updateSilhouette(); updateSteps(); updateSummary();
    setStatus("商品輸出檢核（目前風格：" + currentStyle().label + "）：備齊可下載，缺項點「去製作」跳回對應階段。", "ok");
    return;
  }
  setProductView(false);
  if (id === "original" && mode === "new") {
    assetKey = "original"; assetType = "original";
    document.body.dataset.asset = "original";
    renderTabs(); renderTypeNav(); renderOrigThumbs(); updateSteps(); updateSummary();
    return;
  }
  if (id === "views" && mode === "edit" && proj) {
    const sid = stageStyleId("views");
    const other = viewPose === "spread" ? "folded" : "spread";
    if (!viewsCountForStyle(sid, viewPose) && viewsCountForStyle(sid, other)) {
      viewPose = other; syncViewPoseSeg();
    }
    if (!viewFaces().some(f => f.side === viewSide)) viewSide = "front";
  }
  const keys = id === "views" ? productNeeds() : (st ? st.keys : ["portrait"]);
  const key = (keyOpt && keys.includes(keyOpt)) ? keyOpt
    : (keys.includes(assetKey) ? assetKey : keys[0]);
  setAssetKey(key, true);
}
window.__setStage = (id, key) => setStage(id, key);
window.__stageState = () => ({ stageId, assetKey, locked: STAGES.map(x => [x.id, stageLocked(x.id)]) });
function setNavMode(m) { renderTypeNav(); }
function setMaterial(id) {
  const map = { original:["original"], portrait:["portrait","portrait"],
    silhouette:["portrait","silhouette"], depth:["portrait","depth"],
    views:["views"], animation:["animation","sheet"] };
  const t = map[id] || ["portrait","portrait"];
  setStage(t[0], t[1]);
}
function stageTabBtn(label, on, fn, has, derived) {
  const b = document.createElement("button");
  b.type = "button";
  b.innerHTML = '<span class="tabDot" aria-hidden="true"></span>' +
    iconSpan({ "立繪":"portrait","展翅側面45°":"portrait","合翅正面45°":"portrait","剪影":"silhouette","深度圖":"depth","正圖":"viewFront",
      "背圖":"viewBack","頂圖":"viewTop","底圖":"viewBottom",
      "左/右圖":"viewSide","抽幀動畫":"animation","綁骨 3D":"animation","QR 頁":"qr" }[label] || "portrait", true) + label +
    (derived ? '<span class="derived">自動衍生</span>' : "");
  b.classList.toggle("missing", !has);
  b.title = label + (has ? "（已有）" : "（尚未製作）");
  b.setAttribute("aria-label", b.title);
  if (on) b.classList.add("on");
  b.onclick = fn;
  tabs.appendChild(b);
  return b;
}
function setViewKind(kind) {
  if (kind === viewKind) return;
  saveStrokeContext();
  if (annotating) setAnnotating(false);
  viewKind = kind;
  clearStrokeContext(); restoreStrokeContext();
  showAssetKey(); renderTabs(); renderAssetAction(); redrawAnno(); updateSilhouette();
  setStatus(assetStatusText(), "ok");
}
function syncViewPoseSeg() {
  document.querySelectorAll("#viewPoseSeg button").forEach(b => {
    const on = b.dataset.viewPose === viewPose;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
}
function setViewPose(pose) {
  if (!VIEW_POSES[pose] || pose === viewPose) { syncViewPoseSeg(); return; }
  saveStrokeContext();
  if (annotating) setAnnotating(false);
  viewPose = pose;
  if (!viewFaces().some(f => f.side === viewSide)) { viewSide = "front"; assetKey = "viewFront"; }
  else if (isViewFaceKey(assetKey)) assetKey = viewFaceKey(viewSide);
  syncViewPoseSeg();
  clearStrokeContext(); restoreStrokeContext();
  showAssetKey(); renderTabs(); renderTypeNav(); renderAssetAction(); redrawAnno(); updateSilhouette();
  const pd = missingProduceDef();
  setStatus(pd ? "「" + pd.label + "」尚未製作：寫批註後按下方「送出製作」送出「" + pd.produceType + "」單。"
               : assetStatusText(), "ok");
}
document.querySelectorAll("#viewPoseSeg button").forEach(b => {
  b.onclick = () => setViewPose(b.dataset.viewPose);
});
window.__setViewPose = pose => setViewPose(pose);
window.__viewPose = () => viewPose;
function setPortraitKind(kind) {
  if (!PORTRAIT_KINDS.some(k => k.id === kind)) return;
  saveStrokeContext();
  if (annotating) setAnnotating(false);
  portraitKind = kind; assetKey = "portrait"; assetType = "portrait";
  clearStrokeContext(); restoreStrokeContext();
  showAssetKey(); renderTabs(); renderAssetAction(); redrawAnno(); updateSilhouette();
  setStatus(assetStatusText(), "ok");
}
window.__setPortraitKind = kind => setPortraitKind(kind);
window.__portraitKind = () => portraitKind;
/* 頁籤 = 目前階段的資產（預覽框外上方一列）；階段 1–4 各自獨立選風格；動作下拉在同列右側 */
function renderTabs() {
  document.body.dataset.viewkind = stageId === "views" ? viewKind : "";
  tabs.innerHTML = "";
  const bar = document.getElementById("assetTabBar");
  if (mode === "new" || stageId === "output") {
    if (bar) bar.classList.add("empty");
    updateSilhouette(); return;
  }
  /* 分組小標題（立繪/衍生、類型/面向）已拿掉（2027-01-01 使用者：各佔一行浪費空間），只留分隔線分組 */
  if (stageId === "views") {
    const entry = currentViewEntry(viewSide);
    [["image","視圖",!!entry.image,false],
     ["silhouette","剪影",!!entry.silhouette,true],
     ["depth","深度圖",!!entry.depth,true]].forEach(([kind,label,has,derived]) => {
      const b = stageTabBtn(label, viewKind === kind, () => setViewKind(kind), has, derived);
      b.classList.add("subTab");
    });
    const sep = document.createElement("span"); sep.className = "tabSep"; tabs.appendChild(sep);
  }
  if (stageId === "portrait") {
    ensurePortraitKind();
    PORTRAIT_KINDS.forEach(k => {
      stageTabBtn(k.label, assetKey === "portrait" && portraitKind === k.id,
        () => setPortraitKind(k.id), !!portraitEntry(k.id).image && !pendingStyleId, false);
    });
    const sep = document.createElement("span"); sep.className = "tabSep"; tabs.appendChild(sep);
    [["silhouette","剪影"],["depth","深度圖"]].forEach(([key,label]) => {
      const b = stageTabBtn(label, assetKey === key, () => setAssetKey(key),
        !!assetValue(key), true);
      b.classList.add("subTab");
    });
  }
  const needs = stageId === "portrait" ? [] : productNeeds();
  if (needs.length > 1) needs.forEach(key => {
    stageTabBtn(assetTabLabel(key), key === assetKey,
      () => setAssetKey(key), assetKeyHas(key),
      key === "silhouette" || key === "depth");
  });
  if (bar) bar.classList.toggle("empty", tabs.children.length === 0 && assetKey !== "sheet");
  const as = document.getElementById("actionSel");
  if (as) as.value = ACTIONS[action];
  try { syncSheetControls(); } catch (e) {}
  updateSilhouette();
}
/* 風格切換：階段 1–4 各自獨立記住，互不同步。
   原圖=製作目標；立繪未製作=換風格重製；視圖/動畫預覽跟隨該階段所選風格 */
function activateStageStyle(id) {
  if (mode !== "edit" || !proj || id === "original") return;
  const sid = stageStyleId(id);
  const idx = variantIndexForStyle(sid);
  if (idx >= 0) {
    pendingStyleId = null; variantIdx = idx;
    const v = projectVariants(proj)[idx];
    ensurePortraitKind(); if (portraitEntry(portraitKind, v).image) portraitImg.src = portraitEntry(portraitKind, v).image;
  } else {
    pendingStyleId = sid;
    const v = projectVariants(proj)[Math.min(variantIdx, projectVariants(proj).length - 1)] || {};
    if (anyPortraitEntry(v).image || proj.portrait) portraitImg.src = anyPortraitEntry(v).image || proj.portrait;
  }
  const reqEl = document.getElementById("reqType");
  if (reqEl && id === "portrait")
    reqEl.value = pendingStyleId ? "換風格重製" : (reqEl.value === "換風格重製" ? "批註修改" : reqEl.value);
  try { syncRestyleType(); updateActionsLabel(); } catch (e) {}
}
function applyStyleSelection(styleId, forStage) {
  const target = forStage || stageId;
  (window.__userPickedStageStyle = window.__userPickedStageStyle || {})[target] = true;
  if (target === stageId) saveStrokeContext();
  stageStyle[target] = styleId;
  if (target === stageId && mode === "edit") { clearStrokeContext(); }
  if (annotating) setAnnotating(false);
  try { updateStyleDesc(); } catch (e) {}
  refreshStyleOptions();
  if (mode === "new" || !proj) {
    renderTypeNav(); updateSummary();
    setStatus("製作目標風格：「" + styleLabelSafe(styleId) + "」，上傳原圖後按「製作立繪」。", "ok");
    return;
  }
  if (target === "original") {
    renderTypeNav(); updateSummary();
    setStatus("原圖階段製作目標風格：「" + styleLabelSafe(styleId) +
      "」（只影響原圖階段），批註說明原圖後按「製作立繪」送出。", "ok");
    return;
  }
  if (target !== stageId) { renderTypeNav(); updateSummary(); return; }
  activateStageStyle(target);
  restoreStrokeContext();
  renderProduct(); renderTabs(); renderTypeNav(); renderAssetAction();
  showAssetKey(); redrawAnno(); updateSilhouette(); updateSummary();
  const label = styleLabelSafe(styleId);
  if (!pendingStyleId) {
    setStatus("本階段已切換到「" + label + "」風格，預覽顯示此風格資產（其他階段不受影響）。", "ok");
  } else if (target === "portrait") {
    setStatus("「" + label + "」尚未製作：需求類型已切換為「換風格重製」，寫批註說明後按「送出製作」即送出重製單。", "ok");
  } else {
    setStatus("本階段所選「" + label + "」尚無立繪，預覽為未製作；請先到立繪階段把風格選為「" +
      label + "」製作／換風格重製，完成後回本階段送出。", "err");
  }
}
function showEmptyAsset(title, hint) {
  document.getElementById("assetPreview").classList.remove("show");
  document.getElementById("assetBar").classList.remove("show");
  document.getElementById("emptyAssetTitle").textContent = title;
  document.getElementById("emptyAssetHint").textContent = hint;
  document.getElementById("emptyAsset").classList.add("show");
  previewDef = null;
}
function hideEmptyAsset() {
  document.getElementById("emptyAsset").classList.remove("show");
}
function showViewPreview() {
  const key = viewFaceKey(viewSide);
  const def = ASSET_DEFS.find(a => a.key === key);
  const entry = currentViewEntry(viewSide);
  const curKey = currentViewKey();
  const curDef = ASSET_DEFS.find(a => a.key === curKey);
  if (img && annoAssetKey === curKey && strokes.length && strokesBelongHere()) {
    view = curDef.label; closeAssetPreview(); hideEmptyAsset(); return;
  }
  if (viewKind === "silhouette") {
    closeAssetPreview(); view = "剪影";
    if (!entry.silhouette) showEmptyAsset(curDef.label + "・尚未製作",
      entry.image
        ? "此面剪影為自動衍生資產，製作端會由視圖透明圖描繪補產；也可先看「視圖」批註修改視圖本身。"
        : "視圖完成裁切後，每面會自動延伸產生剪影 SVG。先按下方「送出製作」送出「製作視圖」單。");
    else hideEmptyAsset();
    return;
  }
  if (viewKind === "depth") {
    if (entry.depth) { view = "立繪"; hideEmptyAsset(); previewAsset(curDef); }
    else { view = "立繪"; showEmptyAsset(curDef.label + "・尚未製作",
      entry.image
        ? "此面深度圖為自動衍生資產，製作端會由視圖產生黑白浮雕高度圖補產；也可先看「視圖」批註修改視圖本身。"
        : "視圖完成裁切後，每面會自動延伸產生深度灰階圖。先按下方「送出製作」送出「製作視圖」單。"); }
    return;
  }
  if (entry.image) { hideEmptyAsset(); previewAsset(def); return; }
  showEmptyAsset(assetKeyLabel(key) + "・尚未製作",
    pendingStyleId
      ? "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先送出換風格重製（需求類型已切換，寫批註後按右下「送出製作」），立繪完成後再產製視圖。"
      : "產製前會查 Wiki 比對形態特徵，同風格同個體、各面比例一致。可按右欄「批註編輯」以立繪為底圖圈選，說明視圖要注意的形態，再按右下「送出製作」送出「製作視圖」單（" +
        viewFaces().map(f => f.label).join("／") + viewFaces().length +
        "面同一張圖，面間留裁切間隙，製作端裁開，並為每面自動延伸產生剪影與深度圖）。");
}
function keyToAssetType(key) {
  if (isViewDerivedKey(key)) return "views";
  return { original:"original", portrait:"portrait", silhouette:"silhouette",
    depth:"depth", viewFront:"views", viewBack:"views", viewTop:"views", viewBottom:"views", viewSide:"views",
    sheet:"animation", rig:"rig", qr:"qr" }[key] || "portrait";
}
function enterNew() {
  /* 只有按「新製作」才進上傳空狀態：清空名稱與上傳圖，回到原圖階段 */
  sel.value = ""; /* 下拉回 placeholder，選同一專案也能觸發 change 回既有 */
  pendingStyleId = null;
  stageId = "original"; document.body.dataset.stage = "original";
  productId = "__original"; assetKey = "original"; assetType = "original"; document.body.dataset.asset = "original";
  modeState.new = null;
  if (mode !== "new") setMode("new");
  if (annotating) setAnnotating(false);
  img = null; strokes = []; baseProject = ""; targetAction = ""; annoView = "";
  editPaper = false; sessionOriginals = bgRestore("new:__draft__");
  removedOriginals = 0; origIdx = 0; modelFile = null;
  document.getElementById("project").value = "";
  document.getElementById("note").value = "";
  closeAssetPreview(); document.getElementById("rigWrap").classList.remove("show");
  hideEmptyAsset(); syncStageUpload();
  document.getElementById("loadForEditLabel").textContent = "批註編輯";
  refreshStyleOptions(); renderTabs(); renderTypeNav(); renderOrigThumbs(); redrawAnno(); updateSummary(); updateSteps();
  if (sessionOriginals.length) {
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => { img = im; syncStageUpload(); redrawAnno(); renderOrigThumbs(); };
    im.src = sessionOriginals[0].dataUrl;
    setStatus("新製作：已還原先前背景上傳的 " + sessionOriginals.length +
      " 張原圖（不重傳），可繼續加圖、圈選，填名稱後按「製作立繪」；不要的縮圖可刪除。", "ok");
  } else {
    setStatus("新製作：按舞台中央「上傳圖片」（或拖圖進來），在右欄選風格、填名稱後按「製作立繪」。", "ok");
  }
}
function showProjectOriginal() {
  /* 已選專案脈絡下進原圖階段：顯示該專案既有原圖，不進上傳空狀態 */
  stageId = "original"; document.body.dataset.stage = "original";
  productId = "__original"; assetKey = "original";
  setProductView(false);
  setAssetKey("original", true);
  refreshStyleOptions(); updateSummary();
}
function setProduct(id, fromNav) {
  /* 相容舊呼叫：商品對應到工作流階段 */
  if (id === "__original") {
    if (mode === "new" && !fromNav) { renderTypeNav(); renderOrigThumbs(); return; }
    return showProjectOriginal();
  }
  if (id === "__overview") return setStage("output");
  productId = id;
  const map = { "uv-relief":["portrait","portrait"], "print-3d":["views"],
    "anim-qr":["animation","sheet"] };
  const t = map[id] || ["portrait","portrait"];
  setStage(t[0], t[1]);
}
function setAssetKey(key, keepProduct) {
  if (mode !== "edit") setMode("edit");
  saveStrokeContext();
  if (annotating) setAnnotating(false);
  assetKey = key;
  stageId = stageForAssetKey(key);
  document.body.dataset.stage = stageId;
  activateStageStyle(stageId);
  clearStrokeContext(); restoreStrokeContext();
  assetType = keyToAssetType(key);
  document.body.dataset.asset = assetType;
  setProductView(false);
  showAssetKey();
  renderTabs(); renderTypeNav(); renderAssetAction(); redrawAnno(); updateSilhouette();
  renderOrigThumbs(); syncAnimMethod();
  try { updateSummary(); } catch (e) {}
  const pd = missingProduceDef();
  if (pd) setStatus("「" + pd.label + "」尚未製作：可按「批註編輯」以立繪為底圖圈選說明，寫批註後按下方「送出製作」將送出「" +
    pd.produceType + "」單。", "ok");
  else setStatus(assetStatusText(), "ok");
}
function assetStatusText() {
  const name = proj ? proj.name : "";
  const style = currentStyle().label;
  if (assetKey === "original") {
    const n = currentOriginals().length;
    return n ? "已選「" + name + "」，顯示既有原圖（" + n + " 張）；可按「批註編輯」在原圖圈選說明，選風格後按「製作立繪」。"
             : "已選「" + name + "」，此專案尚無原圖；右邊按「上傳參考圖」新增。";
  }
  if (pendingStyleId) return "「" + styleLabelSafe(pendingStyleId) + "」尚未製作：寫批註說明後按「送出製作」送出換風格重製單。";
  if (assetKey === "silhouette") return assetValue("silhouette")
    ? "目前是「" + name + "・" + style + "」剪影 SVG：可按右欄「批註編輯」在剪影上圈選修改，或下載 SVG。"
    : "剪影 SVG 尚未製作：立繪定稿後會自動由透明圖描繪衍生。";
  if (assetKey === "depth") return assetValue("depth")
    ? "目前是「" + name + "・" + style + "」深度灰階圖：可按右欄「批註編輯」在深度圖上圈選修改，或下載深度圖。"
    : "深度灰階圖尚未製作：按下方「送出製作」將送出「製作深度灰階圖」單。";
  if (assetKey === "portrait") return portraitEntry(portraitKind).image
    ? "目前是「" + name + "・" + style + "」" + portraitKindDef().label + "立繪（雙圖之一）：上方頁籤切換展翅側面45°／合翅正面45°，按「批註編輯」圈選修改此張，寫批註後按「送出製作」。"
    : "「" + portraitKindDef().label + "」立繪尚未製作：立繪一次生成二張（展翅側面45°＋合翅正面45°），送出製作單補齊雙圖。";
  if (isViewFaceKey(assetKey)) {
    const curKey = currentViewKey(), entry = currentViewEntry(viewSide);
    if (viewKind !== "image") return assetValue(curKey)
      ? "目前是「" + name + "・" + assetKeyLabel(curKey) + "」（自動衍生）：可按右欄「批註編輯」圈選修改，或下載" +
        (viewKind === "silhouette" ? " SVG。" : "深度圖。")
      : "「" + assetKeyLabel(curKey) + "」尚未製作：" +
        (entry.image ? "製作端會由該面視圖自動衍生補產。" : "視圖完成裁切後每面自動延伸產生。");
    return entry.image
      ? "目前是「" + name + "・" + assetKeyLabel(assetKey) + "」：可按右欄「批註編輯」直接在該視圖上圈選修改，或下載給外部工具生成 3D 模型；上方子頁籤可看此面自動衍生的剪影與深度圖。"
      : "「" + assetKeyLabel(assetKey) + "」尚未製作：可按右欄「批註編輯」以立繪為底圖圈選，說明視圖要注意的形態，寫批註後按「送出製作」。";
  }
  if (assetKey === "sheet") {
    if (animMethod === "rig3d")
      return "外部 3D 綁骨：按「開啟我的 Google Drive 資料夾」上傳模型，勾選動作、寫批註後按「送出製作」；送出時檢查資料夾是否有新增模型，沒有新增不會建單。";
    return assetValue("sheet")
      ? "目前是「" + name + "」動畫：標題列下拉切換動作，按「批註編輯」可圈選目前動作幀。"
      : "動畫尚未製作：可按「批註編輯」以立繪為底圖圈選說明動作需求，勾選動作、寫批註後按「送出製作」送出「確認定稿做動畫」單；也可切換右欄製作方式為「外部 3D 綁骨」用 Drive 資料夾送模型。";
  }
  if (assetKey === "rig") return ((currentRig()||{}).glb)
    ? "目前是「" + name + "」綁骨 3D：下方按鈕切換動作播放；要重綁新模型，按右欄開 Drive 資料夾上傳後送出。"
    : "綁骨 3D 尚未製作：開 Drive 資料夾上傳模型，寫批註、勾動作後按「送出製作」。";
  if (assetKey === "qr") return assetValue("qr")
    ? "QR 觀看頁已建置，右欄可開啟" + (currentQr().playback === "3d" ? "（播放 3D 綁骨動畫）。" : "。")
    : "QR 觀看頁規劃中：動畫（影片抽幀或 3D 綁骨）完成後建置，3D 綁骨完成後觀看頁播放 3D 動畫。";
  return "尚未送出。";
}

/* ===== 綁骨多版本：每動作挑來源版本＋啟用開關 =====
   rig.versions[] 保留多份 GLB；rig.actionSelection 為預設挑選，
   使用者調整存 localStorage 並經 /api/submit 寫回 Firestore 專案文件
   （rig.actionSelection），QR 頁讀 Firestore 同一份設定（免部署生效）。 */
function rigVersions(rig){
  if(rig&&Array.isArray(rig.versions)&&rig.versions.length)return rig.versions;
  return rig&&rig.glb?[{id:"default",label:"預設版",glb:rig.glb,actions:rig.actions||ACTIONS}]:[];
}
function rigSelectionKey(){return "rigActionSelection:"+(proj?proj.name:"")+":"+(currentVariantSafe().style||"");}
function rigActionSelection(rig){
  const vers=rigVersions(rig), acts=(rig&&rig.actions&&rig.actions.length)?rig.actions:ACTIONS;
  let saved=null; try{saved=JSON.parse(localStorage.getItem(rigSelectionKey())||"null");}catch(e){}
  const out={};
  acts.forEach(a=>{
    const d=(rig&&rig.actionSelection&&rig.actionSelection[a])||{};
    const v=(saved&&saved[a])||d;
    const ver=vers.find(x=>x.id===v.version&&(x.actions||acts).includes(a))
      ||vers.find(x=>(x.actions||acts).includes(a))||vers[0];
    out[a]={version:ver?ver.id:"",enabled:v.enabled!==false};
  });
  return out;
}
function rigEnabledActions(rig){
  const sel=rigActionSelection(rig);
  return ((rig&&rig.actions)||ACTIONS).filter(a=>sel[a]&&sel[a].enabled);
}
const rigSaveTimers = {};
function saveRigSelection(sel){
  const project = proj ? proj.name : "";
  const style = currentVariantSafe().style || "";
  const key = project + "|" + style;
  const localOk = safeStorageSet(rigSelectionKey(), JSON.stringify(sel), "動作挑選");
  clearTimeout(rigSaveTimers[key]);
  rigSaveTimers[key]=setTimeout(async()=>{
    delete rigSaveTimers[key];
    try{await postSubmit({rig_selection:{project, style, selection:sel}});
      if (proj && proj.name === project)
        setStatus("動作版本挑選已儲存，QR 頁部署後同步。","ok");
    }catch(err){
      if (proj && proj.name === project)
        setStatus("挑選已存本機，同步 QR 失敗："+err.message,"err");
    }
  },600);
}
function playRigAction(name){
  const rig=currentRig(), vers=rigVersions(rig), sel=rigActionSelection(rig);
  const ver=vers.find(x=>x.id===(sel[name]||{}).version)||vers[0];
  const mv=document.getElementById("rigViewer");
  if(ver&&mv.getAttribute("src")!==ver.glb)mv.setAttribute("src",ver.glb);
  mv.setAttribute("animation-name",name); mv.animationName=name; mv.currentTime=0;
  if(mv.play)mv.play();
  document.querySelectorAll("#rigActions button[data-action]").forEach(b=>
    b.classList.toggle("on",b.dataset.action===name));
}
function closeRigMenus(){document.querySelectorAll(".rigMenu").forEach(m=>m.remove());
  document.querySelectorAll(".rigCaret").forEach(c=>c.setAttribute("aria-expanded","false"));}
document.addEventListener("click",e=>{if(!e.target.closest(".rigAct")&&!e.target.closest(".rigMenu"))closeRigMenus();});
document.addEventListener("keydown",e=>{if(e.key==="Escape")closeRigMenus();});
function toggleRigMenu(wrap,name,rig,acts,vers){
  const old=document.querySelector(".rigMenu");
  const wasOpen=old&&old.dataset.action===name;closeRigMenus();if(wasOpen)return;
  const sel=rigActionSelection(rig);
  const menu=document.createElement("div");menu.className="rigMenu";menu.dataset.action=name;menu.setAttribute("role","menu");
  const title=document.createElement("b");title.textContent=name;menu.appendChild(title);
  vers.filter(v=>(v.actions||acts).includes(name)).forEach(v=>{
    const b=document.createElement("button");b.type="button";
    b.innerHTML='<span class="tick">'+(sel[name].version===v.id?"✓":"")+"</span>";
    b.appendChild(document.createTextNode(v.label||v.id));
    b.onclick=()=>{const cur=rigActionSelection(rig);cur[name].version=v.id;cur[name].enabled=true;
      saveRigSelection(cur);showRigPreview();playRigAction(name);
      try{renderProduct();renderTypeNav();renderTabs();updateSteps();}catch(e){}};
    menu.appendChild(b);
  });
  menu.appendChild(document.createElement("hr"));
  const t=document.createElement("button");t.type="button";
  t.innerHTML='<span class="tick">'+(sel[name].enabled?"✓":"")+"</span>使用此動作";
  t.onclick=()=>{const cur=rigActionSelection(rig);cur[name].enabled=!cur[name].enabled;
    saveRigSelection(cur);showRigPreview();
    try{renderProduct();renderTypeNav();renderTabs();updateSteps();}catch(e){}};
  menu.appendChild(t);document.body.appendChild(menu);
  const r=wrap.getBoundingClientRect(),mw=menu.offsetWidth;
  menu.style.left=Math.max(8,Math.min(innerWidth-mw-8,r.left+r.width/2-mw/2))+"px";
  menu.style.bottom=(innerHeight-r.top+8)+"px";
  const caret=wrap.querySelector(".rigCaret");
  if(caret)caret.setAttribute("aria-expanded","true");
}
let rigViewerLoaded = false;
function showRigPreview() {
  closeRigMenus();
  const wrap = document.getElementById("rigWrap");
  const rig = pendingStyleId ? null : currentRig(), vers = rigVersions(rig);
  if (!vers.length) {
    wrap.classList.remove("show");
    showEmptyAsset("綁骨 3D・尚未製作",
      pendingStyleId
        ? "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先到立繪階段換風格重製。"
        : "按右欄「開啟我的 Google Drive 資料夾」把 GLB / FBX 模型上傳進去，寫批註、勾動作後按「送出製作」送出綁骨單；送出時會檢查資料夾是否有新增模型。完成後這裡可直接播放 GLB 並切換動作。");
    return;
  }
  hideEmptyAsset();
  const mv = document.getElementById("rigViewer");
  const sel = rigActionSelection(rig);
  const acts = (rig.actions && rig.actions.length) ? rig.actions : ACTIONS;
  const enabled = acts.filter(a => sel[a].enabled);
  const first = enabled[0] || acts[0];
  const firstVer = vers.find(x => x.id === sel[first].version) || vers[0];
  if (!rigViewerLoaded) {
    rigViewerLoaded = true;
    const sc = document.createElement("script");
    sc.type = "module";
    sc.src = "assets/model-viewer.min.js";
    sc.onload = async () => {
      await customElements.whenDefined("model-viewer");
      const MV = customElements.get("model-viewer");
      if (MV) MV.dracoDecoderLocation = "assets/draco/";
      if (mv.getAttribute("src") !== firstVer.glb) mv.setAttribute("src", firstVer.glb);
      mv.setAttribute("animation-name", first);
    };
    document.head.appendChild(sc);
  } else if (mv.getAttribute("src") !== firstVer.glb) mv.setAttribute("src", firstVer.glb);
  const bar = document.getElementById("rigActions");
  bar.innerHTML = "";
  acts.forEach(name => {
    const wrap=document.createElement("span");
    wrap.className="rigAct"+(sel[name].enabled?"":" off");
    const btn=document.createElement("button");
    btn.type="button";btn.textContent=name;btn.dataset.action=name;
    if(name===first&&sel[name].enabled)btn.classList.add("on");
    btn.onclick=()=>{closeRigMenus();if(sel[name].enabled)playRigAction(name);};
    const caret=document.createElement("button");
    caret.type="button";caret.className="rigCaret";caret.textContent="▾";
    caret.setAttribute("aria-label",name+"版本與開關");caret.setAttribute("aria-haspopup","menu");caret.setAttribute("aria-expanded","false");
    caret.onclick=e=>{e.stopPropagation();toggleRigMenu(wrap,name,rig,acts,vers);};
    wrap.appendChild(btn);wrap.appendChild(caret);bar.appendChild(wrap);
  });
  if(!enabled.length){
    const span=document.createElement("span");
    span.textContent="所有動作已停用，點動作旁小三角重新啟用";
    span.style.cssText="color:var(--ink-soft);font-size:14px;padding:6px;width:100%;text-align:center";
    bar.appendChild(span);
  }
  if (enabled.length) {
    mv.setAttribute("animation-name", first);
    mv.setAttribute("autoplay", "");
    if (mv.play) mv.play();
  } else {
    mv.removeAttribute("autoplay"); mv.removeAttribute("auto-rotate");
    if (mv.pause) mv.pause();
  }
  wrap.classList.add("show");
}
function showAssetKey() {
  hideEmptyAsset();
  if (assetKey !== "rig") document.getElementById("rigWrap").classList.remove("show");
  const vs = projectVariants(proj);
  const v = vs[Math.min(variantIdx, vs.length - 1)] || {};
  const key = assetKey;
  if (key === "original") { closeAssetPreview(); view = "原圖";
    const origs = currentOriginals();
    if (!origs.length) showEmptyAsset("原圖・尚未上傳", "右邊按「上傳參考圖」可多選上傳，第一張為主圖、其餘為參考圖。");
    else { origIdx = Math.min(origIdx, origs.length - 1); originalImg.src = origs[origIdx].src; } }
  else if (key === "portrait") {
    closeAssetPreview(); view = "立繪";
    ensurePortraitKind();
    portraitImg.src = portraitEntry(portraitKind, v).image || anyPortraitEntry(v).image || proj.portrait;
    document.getElementById("loadForEditLabel").textContent = "批註編輯・" + portraitKindDef().label;
    if (pendingStyleId) showEmptyAsset(
      "「" + styleLabelSafe(pendingStyleId) + "」立繪・尚未製作",
      stageId === "output"
        ? "此風格尚無資產，右欄各卡皆為未製作；點「去製作」會帶目標風格跳回立繪階段換風格重製。"
        : "需求類型已切換為「換風格重製」。可按「批註編輯」在現有立繪上圈選要保留／強調的特徵，寫批註說明後按右下「送出製作」，完成後會新增這個風格變體。");
    else if (!portraitEntry(portraitKind, v).image) showEmptyAsset(
      portraitKindDef().label + "立繪・尚未製作",
      "立繪規格為一次二張（展翅側面45°＋合翅正面45°），此張尚未製作（舊專案單張相容顯示）。按右下「送出製作」送出立繪單補齊雙圖，各自衍生剪影與深度圖。");
  }
  else if (key === "silhouette") { closeAssetPreview(); view = "剪影";
    if (!curSilhouette()) showEmptyAsset("剪影 SVG・尚未製作",
      pendingStyleId
        ? "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先送出換風格重製，立繪完成後會自動描繪剪影。"
        : "立繪完成後會自動由透明圖描繪剪影，作為雷切／列印底板素材。"); }
  else if (key === "depth") {
    const def = ASSET_DEFS.find(a => a.key === "depth");
    if (assetValue("depth") && annoAssetKey === "depth" && strokes.length && strokesBelongHere()) {
      view = "深度圖"; closeAssetPreview(); /* 筆跡保留，直接顯示圈選合成 */
    } else if (assetValue("depth")) { view = "立繪"; previewAsset(def); }
    else if (img && annoAssetKey === "depth" && strokes.length && strokesBelongHere()) {
      view = "深度圖"; closeAssetPreview(); hideEmptyAsset(); /* 立繪底圖圈選保留 */
    }
    else { view = "立繪"; showEmptyAsset("深度灰階圖・尚未製作",
      pendingStyleId
        ? "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先送出換風格重製，立繪完成後再產製深度圖。"
        : "以目前風格變體立繪產生黑白浮雕高度圖。可按右欄「批註編輯」以立繪為底圖圈選說明，再按右下「送出製作」送出「製作深度灰階圖」單。"); }
  }
  else if (isViewFaceKey(key)) {
    view = "立繪";
    viewSide = key.replace(/^view/, "").toLowerCase();
    if (!viewFaces().some(f => f.side === viewSide)) viewSide = "front";
    showViewPreview();
  }
  else if (key === "sheet") {
    closeAssetPreview();
    if (!assetValue("sheet")) {
      if (img && annoAssetKey === "sheet" && strokes.length && strokesBelongHere()) {
        view = "動畫"; hideEmptyAsset(); /* 立繪底圖圈選保留 */
      } else {
        showEmptyAsset("動畫・尚未製作",
          pendingStyleId
            ? "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先到立繪階段換風格重製，完成後再做動畫。"
            : "兩種製作方式（在製作設定切換）：影片抽幀——按「批註編輯」以立繪為底圖圈選說明動作需求，送出「確認定稿做動畫」單；外部 3D 綁骨——開 Drive 資料夾上傳模型送出綁骨單，完成後 QR 觀看頁播放 3D 動畫。");
        if (!ACTIONS.includes(view)) { view = ACTIONS[0]; action = 0; }
      }
      document.getElementById("loadForEditLabel").textContent = "批註編輯・動畫需求";
    } else {
      if (!ACTIONS.includes(view)) { view = ACTIONS[0]; action = 0; }
      document.getElementById("loadForEditLabel").textContent = "批註編輯・" + view;
    }
    fps = FPS[action]; fpsEl.value = fps; fpsv.textContent = fps;
    const asEl = document.getElementById("actionSel");
    if (asEl) { asEl.disabled = !assetValue("sheet");
      asEl.title = assetValue("sheet") ? "選擇動作" : "動畫尚未製作，動作需求請在右欄勾選"; }
    syncSheetControls();
  }
  else if (key === "rig") {
    closeAssetPreview(); view = "立繪";
    animMethod = "rig3d";
    document.getElementById("loadForEditLabel").textContent = "批註編輯・綁骨需求";
    showRigPreview();
  }
  else if (key === "qr") {
    view = "立繪";
    if (assetValue("qr")) {
      document.getElementById("assetPreview").classList.remove("show");
      document.getElementById("assetBarLabel").textContent = proj.name + "・QR 觀看頁（右邊開啟）";
      document.getElementById("assetDownload").style.display = "none";
      document.getElementById("assetClose").hidden = (stageId !== "output");
      document.getElementById("assetBar").classList.add("show");
      previewDef = null;
    } else showEmptyAsset("QR 觀看頁・規劃中",
      "動畫（影片抽幀或外部 3D 綁骨）完成後建置觀看頁，再產生商品 QR Code；3D 綁骨完成後觀看頁播放 3D 動畫。");
  }
}
/* 相容舊呼叫：以資產類型切換到對應階段 */
function setAssetType(id) {
  const key = { original:"original", portrait:"portrait", silhouette:"silhouette",
    depth:"depth", views:"view" + viewSide[0].toUpperCase() + viewSide.slice(1),
    animation:"sheet", overview:"portrait", qr:"qr" }[id] || "portrait";
  if (id === "overview") return setStage("output");
  if (id === "original") return setProduct("__original");
  setStage(stageForAssetKey(key), key);
}
/* 第三欄：依類型顯示下載／產製等相關設定 */
function renderAssetAction() {
  syncViewPoseSeg();
  const card = document.getElementById("assetActionCard");
  if (!card || !proj) return;
  const title = document.getElementById("assetActionTitle");
  const desc = document.getElementById("assetActionDesc");
  const btns = document.getElementById("assetActionBtns");
  btns.innerHTML = "";
  const annoBtn = document.getElementById("assetAnnoEdit");
  const noteWrap = document.getElementById("assetNoteWrap");
  /* 可批註資產：已有資產（剪影／深度圖／視圖與其衍生）可直接圈選；未製作深度圖／視圖則以立繪為底圖 */
  const curViewK = assetType === "views" ? currentViewKey() : "";
  const canAnnoExisting =
    (assetType === "silhouette" && !!assetValue("silhouette")) ||
    (assetType === "depth" && !!assetValue("depth")) ||
    (assetType === "views" && !!assetValue(curViewK));
  const canAnnoFromPortrait = hasCurrentPortrait() &&
    (assetType === "depth" || (assetType === "views" && viewKind === "image"));
  const annoKind = (!pendingStyleId && (canAnnoExisting || canAnnoFromPortrait))
    ? (curViewK || assetKey) : "";
  if (annoBtn) annoBtn.hidden = !annoKind;
  if (noteWrap) {
    noteWrap.hidden = !annoKind;
    if (annoKind) {
      const an = document.getElementById("assetNote");
      if (an && document.activeElement !== an) an.value = document.getElementById("note").value;
      const missing = !assetValue(annoKind);
      if (an) an.placeholder =
        isSilhouetteKey(annoKind) ? "例：紅圈處尾羽尖端太鈍，請修尖；腳爪輪廓請平滑一點"
        : isDepthKey(annoKind) ? (missing
            ? "例：紅圈處翅膀浮雕請做高一點，頭部層次要分明"
            : "例：紅圈處翅膀浮雕太高，請降低；頭部對比請加強")
        : missing ? "例：紅圈處白尾羽是左右對稱一對，視圖背圖請畫兩根；喙是灰色"
                  : "例：紅圈處背圖尾羽少了一根，請補成左右對稱一對";
      const lbl = document.getElementById("assetNoteLabel");
      if (lbl) lbl.textContent =
        isSilhouetteKey(annoKind) ? "批註說明（剪影圈選處要怎麼改）"
        : isDepthKey(annoKind) ? (missing ? "批註說明（以立繪為底圖，說明深度圖需求）"
                                          : "批註說明（深度圖圈選處要怎麼改）")
        : missing ? "批註說明（以立繪為底圖，說明視圖要注意的形態）"
                  : "批註說明（" + assetKeyLabel(annoKind) + "圈選處要怎麼改）";
    }
  }
  const mk = (label, cls, fn) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = cls; b.textContent = label; b.onclick = fn;
    btns.appendChild(b); return b;
  };
  const v = currentVariant() || {};
  if (assetType === "original") {
    const origs = currentOriginals();
    title.textContent = "原圖參考（" + origs.length + " 張）";
    desc.textContent = "第一步先作立繪：可上傳多張（第一張主圖、其餘參考圖），批註後按「製作立繪」送出。";
    const on = document.getElementById("origNote");
    if (on && document.activeElement !== on) on.value = document.getElementById("note").value;
    mk("上傳參考圖（多選）", "filled", () => document.getElementById("file").click());
    if (origs.length) mk("下載目前原圖", "tonal", () =>
      triggerDownload(origs[Math.min(origIdx, origs.length - 1)].src,
        proj.name + "-原圖" + (origIdx + 1) + ".png"));
  } else if (assetType === "silhouette") {
    title.textContent = "剪影 SVG";
    if (pendingStyleId) {
      desc.textContent = "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先送出換風格重製，完成後自動衍生剪影。";
    } else {
      desc.textContent = "立繪定稿自動衍生（雷切／3D 列印底板用）。可切換填色／描邊或點「批註編輯」圈選修改。";
      mk("下載 SVG", "filled", () => document.getElementById("silDownload").click());
    }
  } else if (assetType === "depth") {
    const def = ASSET_DEFS.find(a => a.key === "depth");
    title.textContent = "深度灰階圖";
    desc.textContent = assetValue("depth")
      ? "立繪定稿自動衍生的浮雕高度圖（UV 印刷用）。可點「批註編輯」圈選調整對比與高度。"
      : pendingStyleId
        ? "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先送出換風格重製，完成後再產製深度圖。"
        : "尚未製作。點「批註編輯」以立繪為底圖圈選需求，寫批註後按「送出製作」。";
    if (assetValue("depth")) mk("下載深度圖", "filled", () => downloadAsset(def));
  } else if (assetType === "views") {
    const key = viewFaceKey(viewSide);
    const curKey = currentViewKey();
    const def = ASSET_DEFS.find(a => a.key === curKey);
    const entry = currentViewEntry(viewSide);
    title.textContent = assetKeyLabel(curKey) + (viewKind !== "image" ? "・衍生" : "");
    if (viewKind === "silhouette") {
      desc.textContent = entry.silhouette
        ? "此面視圖自動描繪的剪影 SVG（雷切／3D 列印用）。可點「批註編輯」圈選修改。"
        : entry.image
          ? "尚未衍生：製作端會由該面視圖自動描繪剪影補產。"
          : "視圖完成後將自動衍生此面剪影；請先送出「製作視圖」單。";
      if (entry.silhouette) mk("下載 SVG", "filled", () => document.getElementById("silDownload").click());
    } else if (viewKind === "depth") {
      desc.textContent = entry.depth
        ? "此面視圖自動衍生的浮雕高度圖（UV 印刷用）。可點「批註編輯」圈選調整。"
        : entry.image
          ? "尚未衍生：製作端會由該面視圖自動產生深度圖補產。"
          : "視圖完成後將自動衍生此面深度圖；請先送出「製作視圖」單。";
      if (entry.depth) mk("下載深度圖", "filled", () => downloadAsset(def));
    } else {
      desc.textContent = entry.image
        ? (viewPose === "spread"
          ? "展翅綁骨版（五方向）：翅膀完全展開，供生成可綁骨 3D 模型；已自動衍生剪影與深度圖。"
          : "合翅列印版（三面）：翅膀收摺，供生成站立 3D 列印模型；已自動衍生剪影與深度圖。")
        : pendingStyleId
          ? "「" + styleLabelSafe(pendingStyleId) + "」立繪尚未製作，請先送出換風格重製，完成後再產製視圖。"
          : "尚未製作。點「批註編輯」於立繪圈選形態重點後按「送出製作」（" +
            viewFaces().map(f => f.label).join("／") + "共 " + viewFaces().length + " 面）。";
      /* 打包下載已移至輸出區「下載」 split button（全部/合翅/展翅/標註圖） */
    }
  } else if (assetType === "qr") {
    title.textContent = "QR 觀看頁";
    desc.textContent = assetValue("qr")
      ? "掃描商品 QR Code 觀看動畫與解說" +
        (currentQr().playback === "3d" ? "（3D 綁骨動畫）。" : "。")
      : "規劃中：動畫（抽幀或 3D 綁骨）完成後建置觀看頁並產生 QR Code。";
    if (assetValue("qr")) mk("開啟觀看頁", "filled", () => window.open(assetValue("qr"), "_blank", "noopener"));
  }
  const ai = document.getElementById("assetActionInfo");
  if (ai) {
    ai.dataset.title = title.textContent;
    const tipMap = {
      original: "• 上傳多張：第 1 張為主圖，其餘為參考圖\n• 批註編輯：直接於原圖圈選特徵重點\n• 產製立繪：選好目標風格後按「製作立繪」",
      silhouette: "• 用途：立繪定稿自動衍生，雷切／3D 列印底板用\n• 工具：舞台下方可切換填色／描邊與顏色\n• 修改：點「批註編輯」圈選後送出修改",
      depth: "• 用途：立繪定稿自動衍生，UV 印刷立體浮雕用\n• 修改：點「批註編輯」圈選調整對比或浮雕高度",
      qr: "• 觀看頁：動畫（抽幀或 3D 綁骨）完成後自動建置\n• 3D 綁骨完成後，掃描 QR Code 直接播放 3D 動畫"
    };
    let tipBody = tipMap[assetType] || desc.textContent;
    if (assetType === "views") {
      tipBody = viewKind === "silhouette"
        ? "• 用途：此面視圖定稿自動衍生之剪影 SVG\n• 修改：舞台下方切換填色／描邊，或點「批註編輯」修改"
        : viewKind === "depth"
        ? "• 用途：此面視圖定稿自動衍生之浮雕高度圖\n• 修改：點「批註編輯」圈選調整對比或浮雕高度"
        : viewPose === "spread"
        ? "• 展翅綁骨版：正圖／背圖／頂圖／底圖／左/右圖 5 方向\n• 衍生：每面裁切後自動產生剪影與深度圖\n• 修改：點「批註編輯」可直接於該視圖圈選"
        : "• 合翅列印版：正圖／背圖／左/右圖 3 面，供 3D 列印模型用\n• 衍生：每面裁切後自動產生剪影與深度圖\n• 修改：點「批註編輯」可直接於該視圖圈選";
    }
    ai.dataset.body = tipBody;
  }
  updateSteps();
  try { syncDownloadMenu(); } catch (e) {}
}
renderTabs();
sel.onchange = ev => {
  if (ev && ev.isTrusted) window.__userPickedProject = true;
  if (sel.value === "") return;
  /* 選專案：直接進該專案原圖檢視（既有 originals），不顯示上傳空狀態 */
  proj = PROJECTS[+sel.value]; variantIdx = 0; pendingStyleId = null; frameF = 0;
  window.__userPickedStageStyle = {}; downloadChoice = "all";
  loadProjectAssets();
  modeState.edit = null; /* 不還原其他專案的編輯暫存 */
  if (mode !== "edit") setMode("edit");
  if (annotating) setAnnotating(false);
  origIdx = 0; sessionOriginals = bgRestore(); removedOriginals = 0; modelFile = null;
  img = null; strokes = []; baseProject = ""; targetAction = ""; annoView = "";
  editPaper = false;
  document.getElementById("note").value = "";
  syncStageUpload(); applyProjectStyle(); closeAssetPreview(); renderProduct();
  stageId = "original"; document.body.dataset.stage = "original";
  productId = "__original"; assetKey = "original";
  setProductView(false);
  refreshStyleOptions();
  setAssetKey("original", true);
  updateSummary();
  const n = currentOriginals().length;
  setStatus(n ? "已選「" + proj.name + "」，顯示既有原圖（" + n + " 張）；可按「批註編輯」在原圖圈選說明，選風格後按「製作立繪」。"
              : "已選「" + proj.name + "」，此專案尚無原圖；右邊按「上傳參考圖」新增。", "ok");
};
fpsEl.oninput = () => { fps = +fpsEl.value; fpsv.textContent = fps; };
const actionSel = document.getElementById("actionSel");
ACTIONS.forEach(name => {
  const o = document.createElement("option");
  o.value = name; o.textContent = name;
  actionSel.appendChild(o);
});
actionSel.onchange = () => {
  if (annotating) setAnnotating(false);
  const i = ACTIONS.indexOf(actionSel.value);
  if (i < 0) return;
  view = ACTIONS[i]; action = i; frameF = 0; fps = FPS[i];
  fpsEl.value = fps; fpsv.textContent = fps;
  document.getElementById("loadForEditLabel").textContent =
    (assetKey === "sheet" && !assetValue("sheet")) ? "批註編輯・動畫需求" : "批註編輯・" + view;
  redrawAnno(); updateSilhouette();
};
const ICON_PAUSE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>暫停';
const ICON_PLAY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5Z"/></svg>播放';
const playBtn = document.getElementById("play");
playBtn.innerHTML = ICON_PAUSE;
playBtn.onclick = () => {
  playing = !playing; playBtn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
};
document.getElementById("restart").onclick = () => { frameF = 0; };
function syncSheetControls() {
  const has = mode === "edit" && assetKey === "sheet" && !!assetValue("sheet") && !pendingStyleId;
  ["play", "restart", "fps"].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.disabled = !has; el.title = has ? "" : "抽幀動畫尚未製作"; }
  });
  try { syncDownloadMenu(); } catch (e) {}
}
document.querySelectorAll(".bgbtn").forEach(b => {
  b.onclick = () => {
    const sw = document.getElementById("stageWrap");
    sw.classList.remove("bg-paper", "bg-checker", "bg-night");
    sw.classList.add(b.dataset.bg);
    document.querySelectorAll(".bgbtn").forEach(x => x.classList.toggle("on", x === b));
  };
});
const stageWrap = document.getElementById("stageWrap");
const annoCanvas = document.getElementById("annoCanvas"), actx = annoCanvas.getContext("2d");
let stageW = 384, stageH = 320, dpr = 1;
function resizeStage() {
  const r = stageWrap.getBoundingClientRect();
  stageW = Math.max(50, r.width); stageH = Math.max(50, r.height);
  dpr = Math.min(2, window.devicePixelRatio || 1);
  for (const c of [stage, annoCanvas]) {
    c.width = Math.round(stageW * dpr); c.height = Math.round(stageH * dpr);
  }
  redrawAnno();
}
new ResizeObserver(resizeStage).observe(stageWrap);
function fitRect(nw, nh, pad) {
  pad = pad === undefined ? 20 : pad;
  const sc = Math.min((stageW - pad * 2) / nw, (stageH - pad * 2) / nh);
  const w = nw * sc, h = nh * sc;
  return { x: (stageW - w) / 2, y: (stageH - h) / 2, w, h };
}
function imgDims(im) { return [im.naturalWidth || im.width, im.naturalHeight || im.height]; }
function setAnnotating(on) {
  annotating = on;
  document.body.classList.toggle("annotating", on);
  stageWrap.classList.toggle("annotating", on);
  const origAnnoBtn = document.getElementById("origAnnoToolBtn");
  if (origAnnoBtn) {
    origAnnoBtn.classList.toggle("on", Boolean(on));
    origAnnoBtn.setAttribute("aria-selected", on ? "true" : "false");
  }
  const annoBarEl = document.querySelector(".annoBar");
  const annoExitEl = document.getElementById("annoExit");
  if (annoExitEl) annoExitEl.hidden = true;
  if (annoBarEl && on) {
    const noteWrap = document.getElementById("origEditNoteWrap");
    const editCard = document.getElementById("origEditCard");
    if (editCard && noteWrap) editCard.insertBefore(annoBarEl, noteWrap);
  }
  if (on) { wasPlaying = playing; playing = false; playBtn.innerHTML = ICON_PLAY; }
  else { playing = wasPlaying; playBtn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY; }
  redrawAnno();
}
function strokesVisible() {
  return !!img && strokes.length > 0 && (mode === "new" || (view === annoView && strokesBelongHere()));
}
function redrawAnno() {
  /* 筆跡增減（畫/復原/清除/切資產）即時同步下載選單可用性與主按鈕退回 */
  try { syncDownloadMenu(); } catch (e) {}
  actx.setTransform(dpr, 0, 0, dpr, 0, 0);
  actx.clearRect(0, 0, stageW, stageH);
  stageWrap.classList.toggle("hasStrokes", strokesVisible());
  if (!img || !(annotating || strokesVisible())) return;
  const dims = imgDims(img);
  const r = fitRect(dims[0], dims[1]);
  actx.lineCap = "round"; actx.lineJoin = "round";
  for (const st of strokes.concat(current ? [current] : [])) {
    actx.strokeStyle = st.color || "#e5322d";
    actx.lineWidth = Math.max(2, st.width * r.w / 800);
    actx.beginPath();
    st.points.forEach((pt, i) => {
      const x = r.x + pt[0] * r.w, y = r.y + pt[1] * r.h;
      i ? actx.lineTo(x, y) : actx.moveTo(x, y);
    });
    actx.stroke();
  }
}
let assetBarStrokeMode = false;
document.getElementById("annoExit").onclick = () => {
  setAnnotating(false);
  if (mode === "edit" && strokesBelongHere()) {
    assetBarStrokeMode = true;
    document.getElementById("assetBarLabel").textContent =
      (proj ? proj.name + "・" : "") +
      (stageId === "views" ? assetKeyLabel(currentViewKey()) : assetKeyLabel(assetKey)) +
      "（圈選 " + strokes.length + " 處）";
    document.getElementById("assetDownload").style.display = "";
    document.getElementById("assetClose").hidden = (stageId !== "output");
    document.getElementById("assetBar").classList.add("show");
  }
  /* 無筆跡離開批註：回到該資產原本預覽（未製作顯示空狀態，不留立繪底圖） */
  if (mode === "edit" && !strokes.length) showAssetKey();
  updateSilhouette();
  const pdExit = missingProduceDef();
  setStatus(strokes.length
    ? "已圈選 " + strokes.length + " 處" +
      (pdExit && annoMatchesProduceDef(pdExit) ? "（立繪底圖圈選，將附圈選圖＋立繪圖）" : "") +
      "，寫好批註說明後按「" + (isOriginalView() ? "製作立繪" : "送出製作") + "」。想再改可按「批註編輯」繼續圈。"
    : "尚未圈選。按「批註編輯」可在圖上圈出要說明的地方。", "ok");
};
function draw(t) {
  requestAnimationFrame(draw);
  if (playing && !annotating) frameF += (t - lastT) / 1000 * fps;
  lastT = t;
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sctx.clearRect(0, 0, stageW, stageH);
  /* 未製作空狀態：非批註時不畫立繪/分格圖充數，只留空狀態引導；
     批註時底圖完整 contain（fitRect）且不與「尚未製作」標題重疊 */
  if (document.getElementById("emptyAsset").classList.contains("show")) {
    if (!annotating) return;
    hideEmptyAsset();
  }
  /* 資產覆層（深度圖/視圖等 DOM img）顯示時，canvas 不再畫立繪，避免透明處疊出兩張圖 */
  if (document.getElementById("assetPreview").classList.contains("show") && !annotating) return;
  if (mode === "edit" && view === "剪影" && !(img && isSilhouetteKey(annoAssetKey))) return; /* SVG 剪影由 #silWrap 呈現；批註時改畫點陣剪影＋筆跡 */
  if (img && (mode === "new" || (strokesBelongHere() && (annotating || strokesVisible())) ||
      (annotating && annoView === view && annoStyleId === stageStyleId(stageId) &&
       (!annoProject || (proj && annoProject === proj.name))))) {
    const dims = imgDims(img);
    const r = fitRect(dims[0], dims[1]);
    if (editPaper) {
      sctx.fillStyle = "#f8f1de";
      sctx.fillRect(r.x, r.y, r.w, r.h);
    }
    sctx.drawImage(img, r.x, r.y, r.w, r.h);
    return;
  }
  if (mode === "new") return; /* 空狀態由舞台中央上傳按鈕呈現 */
  if (view === "立繪" || view === "原圖") {
    const im = view === "原圖" ? originalImg : portraitImg;
    if (im.complete && im.naturalWidth > 1) {
      const r = fitRect(im.naturalWidth, im.naturalHeight);
      sctx.drawImage(im, r.x, r.y, r.w, r.h);
    }
    return;
  }
  let f = Math.floor(frameF);
  f = LOOP[action] ? f % 12 : Math.min(f, 11);
  if (sheet.complete && sheet.naturalWidth >= CW * 12) {
    const r = fitRect(CW, CH);
    sctx.drawImage(sheet, f * CW + 1, action * CH + 1, CW - 2, CH - 2, r.x, r.y, r.w, r.h);
  }
}
requestAnimationFrame(draw);


/* ---------- 立繪風格（兩軸：造型 × 媒材；prompt 為製作端定義） ---------- */
const STYLES = [
  {id:"natural-history", label:"手繪自然史（預設）", form:"寫實", medium:"水彩＋色鉛筆",
   desc:"自然史插畫：細褐色輪廓、低飽和、辨識特徵準確，適合圖鑑與教學。",
   prompt:"手繪自然史插畫風：水彩與色鉛筆質感、細緻柔和的深褐色輪廓（不用粗黑邊）、低飽和自然色、細密排線與層疊暈染、暖象牙紙面感、物種辨識特徵精確寫實比例"},
  {id:"realistic-watercolor", label:"手繪寫實水彩", form:"寫實", medium:"水彩",
   desc:"透明水彩暈染、留白透氣，寫實比例，羽毛有水痕層次。",
   prompt:"手繪寫實水彩風：透明水彩層疊暈染、濕畫法邊緣與水痕、適度留白、寫實比例與羽毛結構、柔和光影、紙紋質感"},
  {id:"realistic-pencil", label:"手繪寫實色鉛筆", form:"寫實", medium:"色鉛筆",
   desc:"色鉛筆細密排線、紙紋明顯，寫實比例，色彩沉穩。",
   prompt:"手繪寫實色鉛筆風：細密交叉排線、可見紙紋與筆觸方向、寫實比例、沉穩低飽和色彩、羽毛一根根刻畫"},
  {id:"chibi-cartoon", label:"Q版卡通", form:"Q版", medium:"數位卡通",
   desc:"大頭小身體、圓潤造型、粗描邊平塗，可愛討喜。",
   prompt:"Q版卡通風：頭身比約1:1.5、大眼睛圓潤造型、保留物種辨識特徵但簡化、乾淨粗描邊、平塗色塊加簡單陰影"},
  {id:"chibi-figure-watercolor", label:"Q版公仔水彩", form:"Q版公仔", medium:"水彩",
   desc:"Q版公仔比例配水彩暈染，像手作收藏小公仔的插畫。",
   prompt:"Q版公仔水彩風：公仔般的圓潤Q版比例與立體感、水彩暈染上色、柔和高光、保留辨識特徵、手作收藏感"},
  {id:"chibi-pencil", label:"Q版色鉛筆", form:"Q版", medium:"色鉛筆",
   desc:"Q版造型配色鉛筆排線，溫暖手帳插畫感。",
   prompt:"Q版色鉛筆風：Q版圓潤造型、色鉛筆排線與紙紋、溫暖柔和色彩、手帳插畫感、保留辨識特徵"},
  {id:"ink-wash", label:"寫實水墨淡彩", form:"寫實", medium:"水墨淡彩",
   desc:"水墨線條勾勒加淡彩渲染，東方留白意境。",
   prompt:"寫實水墨淡彩風：水墨線條勾勒輪廓與羽毛、淡彩薄渲染、墨色濃淡層次、東方留白、寫實比例"},
  {id:"vintage-plate", label:"復古圖鑑版畫", form:"寫實", medium:"版畫",
   desc:"19世紀博物圖鑑銅版畫感，排線陰影、復古色調。",
   prompt:"復古圖鑑版畫風：19世紀博物學銅版畫、細密排線陰影、手工上色感、復古米黃紙色調、寫實比例與精確特徵"},
  {id:"papercraft", label:"紙雕立體", form:"立體紙藝", medium:"紙雕",
   desc:"層疊紙片剪貼的立體紙雕，邊緣與陰影有手工感。",
   prompt:"紙雕立體風：多層彩色紙片剪貼疊成立體造型、可見紙邊厚度與層間陰影、手工剪紙感、簡化但保留辨識特徵"},
  {id:"clay-figure", label:"黏土公仔", form:"公仔", medium:"黏土",
   desc:"黏土捏塑的立體公仔質感，圓潤霧面、手工痕跡。",
   prompt:"黏土公仔風：黏土捏塑立體造型、圓潤霧面質感、輕微指紋與手工痕跡、柔和棚拍光、比例略Q保留辨識特徵"},
  {id:"pixel-game", label:"像素遊戲風", form:"遊戲", medium:"像素",
   desc:"16-bit 像素精靈圖，色塊分明、復古遊戲感。",
   prompt:"像素遊戲風：16-bit像素精靈、清晰像素格與有限色盤、輪廓分明、保留辨識特徵的色塊配置"},
  {id:"sticker", label:"貼紙風", form:"Q版", medium:"貼紙",
   desc:"粗白邊模切貼紙感，亮麗配色、一眼吸睛。",
   prompt:"貼紙風：模切貼紙造型、粗白邊外框、亮麗飽和配色、簡化圓潤造型、保留辨識特徵"},
  {id:"american-comic", label:"美式漫畫", form:"卡通", medium:"漫畫",
   desc:"美式漫畫粗墨線、半調網點、動感誇張。",
   prompt:"美式漫畫風：粗獷墨線輪廓、半調網點陰影、鮮明對比配色、略誇張動感造型、保留辨識特徵"}
];
/* 階段 1–4 各自的風格下拉：● 已有變體、○ 尚未製作（新製作時不標記）；四處互不同步 */
function refreshStyleOptions() {
  document.querySelectorAll(".styleStageSel").forEach(sel => {
    const stage = sel.dataset.styleStage;
    sel.innerHTML = "";
    STYLES.forEach(st => {
      const o = document.createElement("option");
      o.value = st.id;
      o.textContent = (mode === "edit" && proj
        ? (variantIndexForStyle(st.id) >= 0 ? "● " : "○ ") : "") + st.label;
      sel.appendChild(o);
    });
    sel.value = stageStyleId(stage);
    sel.onchange = () => applyStyleSelection(sel.value, stage);
  });
  document.querySelectorAll("[data-current-style]").forEach(el => {
    el.textContent = currentStyle("portrait").label;
  });
  const lbl = document.getElementById("portraitStyleLabel");
  if (lbl) lbl.textContent = "重製目標風格";
}
refreshStyleOptions();
function currentStyle(stage) {
  return STYLES.find(st => st.id === stageStyleId(stage)) || STYLES[0];
}
function updateStyleDesc() {
  document.querySelectorAll("[data-current-style]").forEach(el => {
    el.textContent = currentStyle("portrait").label;
  });
}
updateStyleDesc();
/* 已載入既有專案且所選風格不同 → 自動切「換風格重製」；選回原風格 → 切回批註修改 */
function baseProjectObj() {
  return PROJECTS.find(p => p.name === baseProject) || null;
}
/* 送出按鈕智慧判斷（2026-12-28 使用者誤解按鈕送出空批註單 #90）：
   依階段＋資產是否存在＋需求類型判斷製作 vs 編輯，文字與送單類型一致。
   原圖/新製作=製作立繪；未製作資產/換風格=送出製作；
   已有資產（立繪/視圖/動畫/剪影/深度/QR）=送出編輯（批註修改）。
   綁骨以新模型為主輸入：已有 rig 且有圈選/批註才算編輯，否則製作。 */
function smartSubmitState() {
  if (mode === "new" || isOriginalView())
    return { label:"製作立繪", kind:"produce", type:"製作手繪立繪" };
  const reqEl = document.getElementById("reqType");
  const req = reqEl ? reqEl.value : "批註修改";
  if (pendingStyleId && stageId === "portrait")
    return { label:"送出製作", kind:"produce", type:"換風格重製" };
  const pd = missingProduceDef();
  if (pd) return { label:"送出製作", kind:"produce", type:pd.produceType };
  if (isRigAnim()) {
    const hasAnno = currentStrokeCount() > 0 ||
      !!(document.getElementById("note") || {}).value?.trim();
    return (assetValue("rig") && hasAnno)
      ? { label:"送出編輯", kind:"edit", type:"外部3D綁骨動畫" }
      : { label:"送出製作", kind:"produce", type:"外部3D綁骨動畫" };
  }
  if (stageId === "portrait" && req === "換風格重製")
    return { label:"送出製作", kind:"produce", type:"換風格重製" };
  let exists = false;
  if (stageId === "views") exists = !!assetValue(currentViewKey());
  else if (stageId === "output") exists = !!assetValue("portrait");
  else exists = !!assetValue(assetKey);
  if (exists) return { label:"送出編輯", kind:"edit", type:"批註修改" };
  return { label:"送出製作", kind:"produce", type:req };
}
window.__smartSubmitState = () => smartSubmitState();
function currentReqType() {
  /* 原圖檢視第一步一定先作立繪 */
  if (mode === "new" || isOriginalView()) return "製作手繪立繪";
  if (isRigAnim()) return "外部3D綁骨動畫";
  /* 未製作資產脈絡：下方「送出製作」直接送產製單，優先於需求類型下拉 */
  const pd = missingProduceDef();
  if (pd) return pd.produceType;
  if (pendingStyleId && stageId !== "portrait") return "待製作立繪";
  /* 已有資產一律批註修改（視圖/動畫不繼承立繪的換風格重製下拉值） */
  return smartSubmitState().type;
}
function syncRestyleType() {
  const on = mode === "edit" && stageId === "portrait" &&
    document.getElementById("reqType").value === "換風格重製";
  document.body.classList.toggle("restyle", on);
  document.querySelectorAll("[data-current-style]").forEach(el => {
    el.textContent = currentStyle("portrait").label;
  });
  const lbl = document.getElementById("portraitStyleLabel");
  if (lbl) lbl.textContent = "重製目標風格";
}

/* 前台看不見防再發：任何資料同步/回收套用/專案切換後統一 reconcile。
   原則：使用者手選的階段風格保留（pending 是刻意預覽）；未手選的階段
   若所選風格不存在或資產全空、但專案有資產，自動改選最完整風格；
   姿勢/面/立繪種類/索引一律夾回有效值；徽章舞台商品輸出重繪。 */
function reconcileProjectState(reason) {
  if (mode !== "edit" || !proj) return { ok:false, reason };
  const vs = projectVariants(proj);
  variantIdx = Math.max(0, Math.min(variantIdx, vs.length - 1));
  origIdx = Math.max(0, Math.min(origIdx, Math.max(0, currentOriginals().length - 1)));
  const manual = window.__userPickedStageStyle || {};
  const before = { ...stageStyle };
  applyProjectStyle(); /* 算出各階段最完整風格 */
  const best = { ...stageStyle };
  ["original","portrait","views","animation","output"].forEach(st => {
    if (manual[st] && before[st] && STYLES.some(x => x.id === before[st]))
      stageStyle[st] = before[st]; /* 手選保留，含刻意 pending 預覽 */
    else stageStyle[st] = best[st];
  });
  /* 視圖姿勢：目前姿勢全空、另一組有圖就切過去 */
  const vf = viewsCountForStyle(stageStyle.views, "folded");
  const vsp = viewsCountForStyle(stageStyle.views, "spread");
  if (viewPose === "folded" && !vf && vsp) viewPose = "spread";
  if (viewPose === "spread" && !vsp && vf) viewPose = "folded";
  if (!viewFaces().some(f => f.side === viewSide)) viewSide = "front";
  /* 目前面全空但同組其他面有圖：跳到第一個有圖的面，避免舞台空白 */
  if (stageId === "views" && viewKind === "image") {
    const idx = variantIndexForStyle(stageStyle.views);
    const v = idx >= 0 ? vs[idx] : {};
    if (!viewEntry(viewSide, v, viewPose).image) {
      const face = viewFaces().find(f => viewEntry(f.side, v, viewPose).image);
      if (face) viewSide = face.side;
    }
    assetKey = viewFaceKey(viewSide);
  }
  ensurePortraitKind();
  activateStageStyle(stageId);
  refreshStyleOptions(); syncViewPoseSeg();
  try { renderTabs(); renderTypeNav(); renderAssetAction(); renderProduct();
        showAssetKey(); renderOrigThumbs(); updateSummary(); updateSteps();
        syncDownloadMenu(); } catch (e) {}
  const state = { ok:true, reason, project: proj.name, stageStyle:{...stageStyle},
    pendingStyleId, viewPose, viewSide, portraitKind,
    badges: Object.fromEntries(STAGES.map(x => [x.id, stageState(x.id)[0]])) };
  window.__lastReconcile = state;
  return state;
}
window.__reconcileProjectState = reconcileProjectState;
window.__wbState = () => ({ project: proj ? proj.name : null, stageId, assetKey,
  stageStyle:{...stageStyle}, pendingStyleId, viewPose, viewSide, portraitKind,
  badges: Object.fromEntries(STAGES.map(x => [x.id, stageState(x.id)[0]])) });
/* 載入專案時四階段先各自以專案現有變體風格為起點，之後獨立切換互不影響 */
function applyProjectStyle() {
  if (!proj) { refreshStyleOptions(); return; }
  /* 載入/切專案時，各階段風格初值選「該階段資產最完整」的變體，
     不要只看第一個變體，否則資產在其它風格的階段徽章初載入會顯示 0。
     之後各階段仍可獨立切換，互不影響。 */
  const vs = projectVariants(proj);
  const base = (vs[Math.min(variantIdx, vs.length - 1)] || {}).style || proj.style || "natural-history";
  const score = {
    portrait: sid => ["portrait","silhouette","depth"].filter(k => assetValueForStyle(k, sid)).length,
    views: sid => Math.max(viewsCountForStyle(sid, "folded") / 3, viewsCountForStyle(sid, "spread") / 5),
    animation: sid => ["sheet","rig","qr"].filter(k => assetValueForStyle(k, sid)).length,
    output: sid => PRODUCT_TYPES.filter(t => !productMissingForStyle(t, sid).length).length
  };
  const pick = stage => {
    let best = base, bestN = -1;
    vs.forEach(v => { if (!v.style || !STYLES.some(st => st.id === v.style)) return;
      const n = score[stage](v.style);
      if (n > bestN || (n === bestN && v.style === base)) { best = v.style; bestN = n; } });
    return best;
  };
  stageStyle = { original:base, portrait:pick("portrait"), views:pick("views"),
                 animation:pick("animation"), output:pick("output") };
  /* 視圖姿勢初值選較完整的那組（合翅 /3、展翅 /5；只有展翅版就直接展翅） */
  const vf = viewsCountForStyle(stageStyle.views, "folded");
  const vsp = viewsCountForStyle(stageStyle.views, "spread");
  viewPose = (vsp / 5 > vf / 3 || (vsp / 5 === vf / 3 && vsp > vf)) ? "spread" : "folded";
  if (!viewFaces().some(f => f.side === viewSide)) viewSide = "front";
  try { syncViewPoseSeg(); } catch (e) {}
  updateStyleDesc(); refreshStyleOptions();
}

/* ---------- 動作勾選 ---------- */
const checksBox = document.getElementById("actionChecks");
ACTIONS.forEach(a => {
  const l = document.createElement("label");
  l.innerHTML = '<input type="checkbox" value="' + a + '" checked> ' + a;
  checksBox.appendChild(l);
});

/* ---------- 動畫製作方式：影片抽幀／外部 3D 綁骨 ---------- */
function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
  return n + " B";
}
function lastRigModel() {
  try { return JSON.parse(localStorage.getItem("rigLastModel:" + (proj ? proj.name : "")) || "null"); }
  catch (e) { return null; }
}
function driveLinkModel() {
  /* 實際檔名/格式由後端送單當下 list_models 檢查新增模型；baseline=上次已送出的模型，
     資料夾最新檔若仍是它（或沒有模型）後端明確退回、不建單 */
  return { name: null, size: null, format: null,
           source: "google-drive-folder", drive_folder: true,
           baseline: lastRigModel() };
}
function syncDriveLinkHint() {
  /* 說明文字收進開啟資料夾按鈕旁的 i tooltip，頁面不常駐顯示；
     hint 只留給開啟中／成功／錯誤等即時狀態 */
  const hint = document.getElementById("driveLinkHint");
  hint.className = ""; hint.textContent = ""; hint.hidden = true;
}
async function openDriveFolder() {
  const hint = document.getElementById("driveLinkHint");
  hint.className = ""; hint.hidden = false; hint.textContent = "取得資料夾連結中…";
  /* 先在點擊手勢內同步開新視窗，await 後才 window.open 會被瀏覽器擋下；
     noopener 會讓回傳值為 null 無法導向，改開窗後立刻切斷 opener（等同 rel=noopener noreferrer） */
  const win = window.open("about:blank", "_blank");
  if (win) { try { win.opener = null; } catch (_) {} }
  try {
    const r = await postSubmit({ drive_folder_url: true });
    if (!r || !r.url) throw new Error("後端未回傳資料夾連結");
    if (win && !win.closed) {
      win.location.href = r.url;
    } else {
      const a = document.createElement("a");
      a.href = r.url; a.target = "_blank"; a.rel = "noopener noreferrer";
      document.body.appendChild(a); a.click(); a.remove();
    }
    hint.className = "ok";
    hint.textContent = "已在新視窗開啟資料夾：把模型上傳進去，上傳完回來按「送出製作」，送出時會檢查是否有新增模型。";
  } catch (e) {
    if (win && !win.closed) win.close();
    hint.className = "err";
    hint.textContent = "開啟資料夾失敗：" + e.message + "（Apps Script 可能尚未更新部署版本）";
  }
}
function syncAnimMethod() {
  const wrap = document.getElementById("animMethod");
  if (!wrap) return;
  const show = mode === "edit" && stageId === "animation" && (assetKey === "sheet" || assetKey === "rig");
  wrap.hidden = !show;
  document.querySelectorAll("[data-anim-method]").forEach(b => {
    const on = b.dataset.animMethod === animMethod;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.getElementById("modelUpload").hidden = animMethod !== "rig3d";
  document.body.classList.toggle("driveRig", show && animMethod === "rig3d");
  const nl = document.getElementById("noteLabel");
  const note = document.getElementById("note");
  if (show && animMethod === "rig3d") {
    if (nl) nl.textContent = "批註說明（要綁骨的動作需求）";
    note.placeholder = "例：飛行時翅膀上下拍動幅度大一點，尾羽跟著擺；待機呼吸起伏輕微";
  } else {
    if (nl) nl.textContent = "批註說明（圈選處要怎麼改）";
    note.placeholder = "例：紅圈處眼罩綠色太淡，請加深；尾巴請加長";
  }
}
function setAnimMethod(m) {
  animMethod = m;
  if (m === "rig3d" && annotating) setAnnotating(false);
  syncAnimMethod(); updateActionsLabel(); updateSummary();
  if (stageId === "animation" && assetKey === "sheet") setStatus(assetStatusText(), "ok");
}
document.querySelectorAll("[data-anim-method]").forEach(b => {
  b.onclick = () => setAnimMethod(b.dataset.animMethod);
});
document.getElementById("driveFolderOpen").onclick = openDriveFolder;
window.__animMethodState = () => ({ animMethod, isRigAnim: isRigAnim(),
  driveLinkMode, driveLinkModel: driveLinkModel(),
  modelFile: modelFile ? { name: modelFile.name, size: modelFile.size,
    format: modelFile.format, drive: !!modelFile.drive,
    base64Len: (modelFile.contentBase64 || "").length } : null });

/* ---------- 上傳與畫筆圈選 ---------- */
const wrap = stageWrap;
let brushColor = "#e5322d";
const BRUSH_COLORS = ["#e5322d", "#1d6fd1", "#1e9e57", "#f59e0b"];
const swBox = document.getElementById("swatches");
BRUSH_COLORS.forEach(c => {
  const b = document.createElement("button");
  b.type = "button"; b.className = "swatch" + (c === brushColor ? " on" : "");
  b.style.background = c; b.title = "畫筆顏色"; b.setAttribute("aria-label", "畫筆顏色 " + c);
  b.onclick = () => {
    brushColor = c;
    [...swBox.children].forEach(x => x.classList.toggle("on", x === b));
  };
  swBox.appendChild(b);
});
document.getElementById("pickBtn").onclick = () => document.getElementById("file").click();
document.getElementById("replaceBtn").onclick = () => document.getElementById("file").click();
function syncStageUpload() {
  stageWrap.classList.toggle("hasImg", !!img);
}
document.getElementById("file").onchange = e => {
  const fs = [...e.target.files]; e.target.value = "";
  if (fs.length) loadFiles(fs);
};
["dragover","dragenter"].forEach(ev => wrap.addEventListener(ev, e => { e.preventDefault(); wrap.classList.add("drag"); }));
["dragleave","drop"].forEach(ev => wrap.addEventListener(ev, e => { e.preventDefault(); wrap.classList.remove("drag"); }));
wrap.addEventListener("drop", e => {
  const fs = [...(e.dataTransfer.files || [])].filter(f => f.type.startsWith("image/"));
  if (fs.length) loadFiles(fs);
});
function setEditorImage(im, paper, viewName) {
  img = im; strokes = []; editPaper = !!paper; annoView = viewName || view;
  annoAssetKey = ""; annoBaseExists = null;
  annoStyleId = mode === "edit" ? stageStyleId(stageId) : "";
  annoProject = proj ? proj.name : ""; annoPose = viewPose;
  syncStageUpload();
  setAnnotating(true);
}
let currentObjectUrl = "";
function readFileDataURL(file) {
  return new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result); r.onerror = () => res("");
    r.readAsDataURL(file);
  });
}
async function loadFiles(files) {
  const rejected = [];
  const imgs = [];
  let totalBytes = sessionOriginals.reduce((n, o) => n + (o.size || 0), 0);
  for (const f of files) {
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    if (!ORIG_OK_EXTS.includes(ext) || (f.type && !f.type.startsWith("image/"))) {
      rejected.push("「" + f.name + "」格式不支援（" + (ext || f.type || "未知") +
        "），只接受 PNG / JPG / WebP / GIF，請先轉檔再上傳");
      continue;
    }
    if (f.size > ORIG_MAX_BYTES) {
      rejected.push("「" + f.name + "」" + fmtMB(f.size) + " 超過單張上限 25 MB，" +
        "請先壓縮或縮小圖片再上傳");
      continue;
    }
    if (totalBytes + f.size > ORIG_TOTAL_MAX_BYTES) {
      rejected.push("「" + f.name + "」" + fmtMB(f.size) + " 會使原圖總量超過上限 60 MB" +
        "（目前已選 " + fmtMB(totalBytes) + "），請刪減張數或壓縮後再上傳");
      continue;
    }
    totalBytes += f.size;
    imgs.push(f);
  }
  if (rejected.length) {
    submitBlockReason = rejected.join("；");
    setStatus("有 " + rejected.length + " 張圖未加入：" + submitBlockReason, "err");
  } else {
    submitBlockReason = "";
  }
  if (!imgs.length) { syncSubmitGate(); return; }
  const items = [];
  for (const f of imgs) {
    const dataUrl = await readFileDataURL(f);
    if (dataUrl) items.push({ id: "bg" + (++bgSeq), name: f.name || "參考圖",
      dataUrl, source: "upload", size: f.size || null, ext: dataUrlExt(dataUrl) });
  }
  if (!items.length) return;
  if (mode === "new") {
    const base = sessionOriginals.length;
    items.forEach((it, i) => { it.role = (base + i === 0) ? "main" : "reference"; });
    sessionOriginals = sessionOriginals.concat(items);
    items.forEach(bgEnqueue);
    origIdx = base;
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => { baseProject = ""; targetAction = "";
      setEditorImage(im, false, ""); renderOrigThumbs(); renderTypeNav();
      setStatus("已選 " + sessionOriginals.length + " 張（第一張主圖、其餘參考圖），原檔背景逐張上傳中（縮圖看進度），圈選特徵後填名稱送出。" + (submitBlockReason ? "另有圖未加入：" + submitBlockReason : ""), submitBlockReason ? "err" : "ok"); };
    im.src = items[0].dataUrl;
  } else {
    items.forEach(it => { it.role = "reference"; });
    sessionOriginals = sessionOriginals.concat(items);
    items.forEach(bgEnqueue);
    origIdx = currentOriginals().length - items.length;
    setProduct("__original");
    renderOrigThumbs(); renderTypeNav(); renderAssetAction();
    setStatus("已新增 " + items.length + " 張參考圖（共 " + currentOriginals().length +
      " 張），原檔背景逐張上傳中（縮圖看進度），按「製作立繪」時一併附上。" +
      (submitBlockReason ? "另有圖未加入：" + submitBlockReason : ""),
      submitBlockReason ? "err" : "ok");
  }
}
function loadFile(file) { loadFiles([file]); }
/* 縮圖拖拉排序：第一張自動主圖、其餘參考；上傳佇列/已上傳路徑跟著圖片物件走，不重傳 */
let dragSessionIdx = -1;
function sessionIndexOf(overallIdx) {
  return mode === "new" ? overallIdx : overallIdx - projectOriginals(proj).length;
}
function reorderSessionOriginals(from, to, skipRender) {
  if (from === to || from < 0 || to < 0 ||
      from >= sessionOriginals.length || to >= sessionOriginals.length) return;
  const before = currentOriginals();
  const selected = before[origIdx] || null;
  const annoItem = annoOrigIdx >= 0 ? before[annoOrigIdx] : null;
  const [moved] = sessionOriginals.splice(from, 1);
  sessionOriginals.splice(to, 0, moved);
  const noProjectMain = mode === "new" || !projectOriginals(proj).length;
  sessionOriginals.forEach((o, j) =>
    o.role = (noProjectMain && j === 0) ? "main" : "reference");
  const after = currentOriginals();
  if (selected) {
    const ni = after.findIndex(o => o.item === selected.item && o.src === selected.src);
    if (ni >= 0) origIdx = ni;
  }
  if (annoItem) {
    const ni = after.findIndex(o => o.item === annoItem.item && o.src === annoItem.src);
    if (ni >= 0) annoOrigIdx = ni;
  }
  bgPersist();
  if (!skipRender) { renderOrigThumbs(); renderTypeNav(); }
  setStatus("已調整原圖順序：第一張為主圖、其餘參考圖，送單將依此順序附上（已上傳原檔不重傳）。", "ok");
}
function reorderProjectOriginals(from, to, skipRender) {
  if (!proj) return false;
  if (!Array.isArray(proj.originals) || !proj.originals.length) {
    if (!proj.original) return false;
    proj.originals = [{ src: proj.original, label: "主圖", role: "main" }];
  }
  const hidden = proj.__hiddenOriginals || [];
  const visibleIndices = [];
  proj.originals.forEach((o, idx) => {
    const src = typeof o === "string" ? o : (o.src || o.url || "");
    if (src && !hidden.includes(src)) visibleIndices.push(idx);
  });
  if (from < 0 || to < 0 || from >= visibleIndices.length || to >= visibleIndices.length || from === to) return false;
  const before = currentOriginals();
  const selected = before[origIdx] || null;
  const annoItem = annoOrigIdx >= 0 ? before[annoOrigIdx] : null;
  const rawFrom = visibleIndices[from], rawTo = visibleIndices[to];
  const [moved] = proj.originals.splice(rawFrom, 1);
  proj.originals.splice(rawTo, 0, moved);
  let visOrder = 0;
  proj.originals = proj.originals.map(o => {
    const src = typeof o === "string" ? o : (o.src || o.url || "");
    const obj = typeof o === "string" ? { src: o } : Object.assign({}, o);
    if (src && !hidden.includes(src)) {
      obj.role = visOrder === 0 ? "main" : "reference";
      if (!obj.label || /^(主圖|參考圖 \d+)$/.test(obj.label))
        obj.label = visOrder === 0 ? "主圖" : "參考圖 " + visOrder;
      visOrder++;
    }
    return obj;
  });
  const firstVis = proj.originals.find(o => !hidden.includes(o.src || o.url || ""));
  if (firstVis) proj.original = firstVis.src || firstVis.url || proj.original;
  const after = currentOriginals();
  if (selected) {
    const ni = after.findIndex(o => o.baseSrc === selected.baseSrc && o.src === selected.src);
    if (ni >= 0) origIdx = ni;
  }
  if (annoItem) {
    const ni = after.findIndex(o => o.baseSrc === annoItem.baseSrc && o.src === annoItem.src);
    if (ni >= 0) annoOrigIdx = ni;
  }
  if (!skipRender) { renderOrigThumbs(); renderTypeNav(); }
  setStatus("已調整原圖順序：第 1 張為主圖、其餘參考圖。", "ok");
  return true;
}
function reorderAnyOriginal(from, to, skipRender) {
  if (from === to) return false;
  if (mode === "new") { reorderSessionOriginals(from, to, skipRender); return true; }
  const projLen = projectOriginals(proj).length;
  if (from < projLen && to < projLen) return reorderProjectOriginals(from, to, skipRender);
  if (from >= projLen && to >= projLen) {
    reorderSessionOriginals(from - projLen, to - projLen, skipRender);
    return true;
  }
  return false;
}
function renderOrigThumbs() {
  const box = document.getElementById("origThumbs");
  if (!box) return;
  const show = (mode === "new" && sessionOriginals.length > 0) ||
               (mode === "edit" && assetKey === "original");
  document.getElementById("origThumbWrap").classList.toggle("show", show);
  box.innerHTML = "";
  if (!show) return;
  const origs = currentOriginals();
  origs.forEach((o, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "origThumb" + (i === origIdx ? " on" : "");
    b.dataset.origIdx = String(i);
    b.title = (i + 1) + ". " + o.label + "（" + (o.role === "main" ? "主圖" : "參考圖") + "）；可拖動調整順序";
    b.innerHTML = '<img alt=""><span class="origNum">' + (i + 1) + '</span>' +
      (i === 0 ? '<span class="role">主圖</span>' : "");
    b.querySelector("img").src = (o.item && o.item.thumb) || o.src;
    const up = o.item && o.item.upload;
    if (up) {
      const badge = document.createElement("span");
      badge.className = "upBadge " + up.state;
      badge.textContent = up.state === "done" ? "✓原檔"
        : up.state === "error" ? "重試"
        : up.state === "uploading"
          ? (up.progress ? "上傳 " + up.progress + "%" : "上傳中")
          : "等待上傳";
      badge.title = up.state === "done" ? "原檔已背景上傳，送單只帶路徑"
        : up.state === "error" ? "背景上傳失敗（" + (up.error || "") + "），點此重試；不重試送單時改壓縮附上"
        : "原檔背景逐張上傳中（不壓縮）";
      if (up.state === "error") badge.onclick = ev => {
        ev.stopPropagation(); bgEnqueue(o.item);
      };
      b.appendChild(badge);
    }
    b.onclick = () => { if (!b.dataset.justDragged) selectOriginal(i); };
    /* 滑鼠／觸控拖動調整順序（跟隨游標、含遲滯防抖與邊緣自動捲動） */
    b.addEventListener("pointerdown", e => {
      if (e.button !== 0 || e.target.closest(".del,.upBadge")) return;
      const startX = e.clientX, startY = e.clientY;
      let idx = Number(b.dataset.origIdx);
      let active = false, lastX = startX, anchorLeft = b.offsetLeft;
      const onMove = ev => {
        if (!active) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) <= 6) return;
          active = true;
          b.classList.add("dragging");
          anchorLeft = b.offsetLeft;
          lastX = ev.clientX;
        }
        ev.preventDefault();
        const box2 = document.getElementById("origThumbs");
        if (!box2) return;
        /* 靠近容器左右邊緣時自動捲動 */
        const boxRect = box2.getBoundingClientRect();
        if (ev.clientX < boxRect.left + 36) box2.scrollLeft -= 6;
        else if (ev.clientX > boxRect.right - 36) box2.scrollLeft += 6;
        const dx = ev.clientX - lastX;
        b.style.transform = "translateX(" + dx + "px) scale(1.06)";
        const prev = b.previousElementSibling && b.previousElementSibling.classList.contains("origThumb")
          ? b.previousElementSibling : null;
        const next = b.nextElementSibling && b.nextElementSibling.classList.contains("origThumb")
          ? b.nextElementSibling : null;
        let targetEl = null;
        if (prev) {
          const pr = prev.getBoundingClientRect();
          if (ev.clientX < pr.left + pr.width * 0.45) targetEl = prev;
        }
        if (!targetEl && next) {
          const nr = next.getBoundingClientRect();
          if (ev.clientX > nr.left + nr.width * 0.55) targetEl = next;
        }
        if (targetEl && targetEl.dataset.origIdx !== undefined) {
          const to = Number(targetEl.dataset.origIdx);
          const from = idx;
          if (to !== from && reorderAnyOriginal(from, to, true)) {
            idx = to;
            const beforeLeft = b.offsetLeft;
            box2.insertBefore(b, to > from ? targetEl.nextSibling : targetEl);
            const afterLeft = b.offsetLeft;
            lastX += (afterLeft - beforeLeft);
            b.style.transform = "translateX(" + (ev.clientX - lastX) + "px) scale(1.06)";
            const all = [...box2.querySelectorAll(".origThumb")];
            const cur = currentOriginals();
            all.forEach((x, j) => {
              x.dataset.origIdx = String(j);
              const num = x.querySelector(".origNum");
              if (num) num.textContent = String(j + 1);
              let role = x.querySelector(".role");
              if (j === 0) {
                if (!role) {
                  role = document.createElement("span");
                  role.className = "role";
                  x.appendChild(role);
                }
                role.textContent = "主圖";
              } else if (role) {
                role.remove();
              }
            });
          }
        }
      };
      const onEnd = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        b.style.transform = "";
        if (active) {
          b.dataset.justDragged = "1";
          setTimeout(() => { delete b.dataset.justDragged; }, 250);
          document.querySelectorAll(".origThumb").forEach(x =>
            x.classList.remove("dragging", "dragOver"));
          renderOrigThumbs();
        }
      };
      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    });
    const del = document.createElement("span");
    del.className = "del"; del.textContent = "×"; del.title = "刪除這張";
    del.onclick = ev => { ev.stopPropagation(); deleteOriginal(Number(b.dataset.origIdx)); };
    b.appendChild(del);
    box.appendChild(b);
  });
  const add = document.createElement("button");
  add.type = "button"; add.className = "origAdd"; add.textContent = "+";
  add.title = "再上傳參考圖（可多選）";
  add.onclick = () => document.getElementById("file").click();
  box.appendChild(add);
  requestAnimationFrame(updateThumbArrows);
  syncSubmitGate();
}
function updateThumbArrows() {
  const box = document.getElementById("origThumbs");
  const wrap = document.getElementById("origThumbWrap");
  if (!box || !wrap) return;
  const overflow = box.scrollWidth > box.clientWidth + 2;
  wrap.classList.toggle("overflow", overflow);
  document.getElementById("thumbPrev").disabled = box.scrollLeft <= 2;
  document.getElementById("thumbNext").disabled =
    box.scrollLeft + box.clientWidth >= box.scrollWidth - 2;
}
let thumbScrollRaf = 0;
function startThumbAutoScroll(dir) {
  stopThumbAutoScroll();
  const box = document.getElementById("origThumbs");
  if (!box) return;
  const step = () => {
    box.scrollLeft += dir * 5;
    updateThumbArrows();
    const atEdge = dir < 0 ? box.scrollLeft <= 0 : box.scrollLeft + box.clientWidth >= box.scrollWidth - 1;
    if (!atEdge) thumbScrollRaf = requestAnimationFrame(step);
    else thumbScrollRaf = 0;
  };
  thumbScrollRaf = requestAnimationFrame(step);
}
function stopThumbAutoScroll() {
  if (thumbScrollRaf) { cancelAnimationFrame(thumbScrollRaf); thumbScrollRaf = 0; }
}
const thumbPrevBtn = document.getElementById("thumbPrev");
const thumbNextBtn = document.getElementById("thumbNext");
thumbPrevBtn.onclick = () =>
  document.getElementById("origThumbs").scrollBy({ left: -160, behavior: "smooth" });
thumbNextBtn.onclick = () =>
  document.getElementById("origThumbs").scrollBy({ left: 160, behavior: "smooth" });
thumbPrevBtn.addEventListener("mouseenter", () => startThumbAutoScroll(-1));
thumbPrevBtn.addEventListener("mouseleave", stopThumbAutoScroll);
thumbPrevBtn.addEventListener("blur", stopThumbAutoScroll);
thumbNextBtn.addEventListener("mouseenter", () => startThumbAutoScroll(1));
thumbNextBtn.addEventListener("mouseleave", stopThumbAutoScroll);
thumbNextBtn.addEventListener("blur", stopThumbAutoScroll);
document.getElementById("origThumbs").addEventListener("scroll", updateThumbArrows);
window.addEventListener("resize", updateThumbArrows);
function selectOriginal(i) {
  const origs = currentOriginals();
  if (!origs[i]) return;
  origIdx = i;
  if (mode === "edit") {
    view = "原圖"; originalImg.src = origs[i].src;
    hideEmptyAsset();
    if (annotating || annoView === "原圖") {
      const im = new Image(); im.crossOrigin = "anonymous";
      im.onload = () => { img = im; strokes = []; annoView = "原圖"; annoOrigIdx = i;
        annoOrigSrc = srcFingerprint(origs[i].baseSrc || origs[i].src); editPaper = false; redrawAnno(); };
      im.src = origs[i].src;
    }
  } else {
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => { img = im; strokes = []; annoView = ""; syncStageUpload(); redrawAnno(); };
    im.src = origs[i].src;
  }
  renderOrigThumbs();
}
function deleteOriginal(i) {
  const origs = currentOriginals();
  const target = origs[i];
  if (!target) return;
  if (target.item && sessionOriginals.includes(target.item) &&
      window.__sessionTrashPush)
    window.__sessionTrashPush(target, i);
  if (target.source === "upload" || target.source === "edited") {
    if (target.item) target.item.deleted = true;
    const sIdx = target.item ? sessionOriginals.indexOf(target.item) : -1;
    if (sIdx >= 0) sessionOriginals.splice(sIdx, 1);
    if (target.baseSrc && proj && proj.__editedOriginals)
      delete proj.__editedOriginals[target.baseSrc];
    if (target.baseSrc && mode === "edit") {
      if (!proj.__hiddenOriginals) proj.__hiddenOriginals = [];
      proj.__hiddenOriginals.push(target.baseSrc);
      removedOriginals++;
    }
    bgPersist();
    if (mode === "new") sessionOriginals.forEach((o, j) => o.role = j === 0 ? "main" : "reference");
  } else {
    /* 專案既有原圖：本機隱藏並在送單 metadata 註記移除 */
    if (!proj.__hiddenOriginals) proj.__hiddenOriginals = [];
    proj.__hiddenOriginals.push(target.src);
    removedOriginals++;
  }
  const left = currentOriginals();
  origIdx = Math.max(0, Math.min(origIdx, left.length - 1));
  if (mode === "new") {
    if (left.length) selectOriginal(origIdx);
    else { img = null; strokes = []; syncStageUpload(); setAnnotating(false); }
  } else if (left.length) selectOriginal(origIdx);
  else { originalImg.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
    showEmptyAsset("原圖・尚未上傳", "右邊按「上傳參考圖」可多選上傳。"); }
  if (sessionOriginals.length) submitBlockReason = "";
  renderOrigThumbs(); renderTypeNav(); renderAssetAction(); syncSubmitGate();
}
function syncLoadLabel() {
  document.getElementById("loadForEditLabel").textContent =
    ACTIONS.includes(view) ? "批註編輯・" + view : "批註編輯・立繪";
}
function silhouetteRasterURL() {
  const sil = curSilhouette();
  if (!sil) return "";
  const scale = 1400 / Math.max(1, sil.width);
  const w = Math.round(sil.width * scale), h = Math.round(sil.height * scale);
  const bg = silColor === "#ffffff" ? "#20241f" : "#f8f1de";
  const fill = silMode === "fill" ? silColor : "none";
  const stroke = silMode === "fill" ? "none" : silColor;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + sil.viewBox +
    '" width="' + w + '" height="' + h + '"><rect width="100%" height="100%" fill="' + bg + '"/>' +
    '<path d="' + sil.path + '" fill-rule="evenodd" fill="' + fill + '" stroke="' + stroke +
    '" stroke-width="3.5" stroke-linejoin="round"/></svg>';
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
/* 資產批註編輯：剪影／深度圖／視圖／動畫。
   已製作資產直接在該資產上圈選；未製作資產（深度圖／視圖／動畫）以目前風格立繪為底圖圈選說明需求。 */
function annotateAsset(key) {
  const exists = !!assetValue(key);
  if (!proj || pendingStyleId || (!exists && !assetValue("portrait")))
    return setStatus("目前風格尚無立繪，無法批註；請先製作立繪。", "err");
  const def = ASSET_DEFS.find(a => a.key === key);
  const label = key === "silhouette" ? "剪影" : key === "depth" ? "深度圖"
    : key === "sheet" ? "動畫"
    : (isViewFaceKey(key) || isViewDerivedKey(key)) ? assetKeyLabel(key)
    : (def ? def.label : key);
  if (isSilhouetteKey(key) && !exists)
    return setStatus("剪影尚未製作，無法批註；立繪定稿後會自動衍生。", "err");
  const baseHint = exists ? "" : "以立繪為底圖圈選，";
  const needHint = exists ? "圈出要改的地方"
    : key === "sheet" ? "說明動作需求"
    : isViewFaceKey(key)
      ? "說明視圖要注意的形態"
    : isDepthKey(key) ? "說明深度圖浮雕需求" : "圈出要改的地方";
  if (img && annoAssetKey === key && annoView === label && annoBaseExists === exists &&
      annoStyleId === stageStyleId(stageId) && annoPose === viewPose &&
      annoProject === proj.name) {
    view = label; closeAssetPreview(); hideEmptyAsset(); updateSilhouette();
    setAnnotating(true);
    return setStatus(strokes.length
      ? "筆跡保留中（" + strokes.length + " 處），可繼續" + baseHint + needHint + "，寫批註後按「送出製作」。"
      : baseHint + needHint + "，寫批註後按「送出製作」。", "ok");
  }
  const src = !exists ? assetValue("portrait")
    : isSilhouetteKey(key) ? silhouetteRasterURL() : assetValue(key);
  if (!src) return setStatus(label + "載入失敗，請重新整理。", "err");
  const im = new Image(); im.crossOrigin = "anonymous";
  im.onload = () => {
    baseProject = proj.name; targetAction = "";
    view = label; closeAssetPreview(); hideEmptyAsset();
    setEditorImage(im, !exists || key.startsWith("view"), label);
    annoAssetKey = key; annoBaseExists = exists; annoPose = viewPose;
    document.getElementById("reqType").value = "批註修改";
    syncRestyleType(); updateActionsLabel(); updateSilhouette(); renderTabs();
    setStatus(exists
      ? "直接在「" + label + "」上圈出要改的地方，寫批註說明後按「送出製作」，將以「依批註修改」送出（asset=" + key + "）。"
      : "「" + label + "」尚未製作：舞台已切換為目前風格立繪底圖，" + needHint +
        "，寫批註說明後按「送出製作」，將附圈選圖＋立繪圖送出「" +
        (def && def.produceType ? def.produceType : "製作") + "」單。", "ok");
  };
  im.onerror = () => setStatus(label + "載入失敗，請重新整理。", "err");
  im.src = src;
}
function annotateDerived(kind) { annotateAsset(kind); }
document.getElementById("assetAnnoEdit").onclick = () => {
  if (annotating) return;
  if (assetType === "silhouette" || assetType === "depth") annotateAsset(assetKey);
  else if (assetType === "views") annotateAsset(currentViewKey());
};
/* 資產卡批註說明與主欄位雙向同步 */
document.getElementById("assetNote").addEventListener("input", e => {
  document.getElementById("note").value = e.target.value;
  const on = document.getElementById("origNote"); if (on) on.value = e.target.value;
});

/* 原圖檢視的批註編輯：在原圖本身圈選，輔助說明原圖（不載入立繪） */
function annotateOriginal() {
  const origs = currentOriginals();
  if (!origs.length) return setStatus("請先上傳參考圖，再批註說明。", "err");
  origIdx = Math.min(origIdx, origs.length - 1);
  if (img && annoView === "原圖" && annoOrigIdx === origIdx &&
      annoOrigSrc === srcFingerprint(origs[origIdx].baseSrc || origs[origIdx].src)) {
    setAnnotating(true);
    return setStatus(strokes.length
      ? "筆跡保留中（" + strokes.length + " 處），可繼續在原圖上圈選說明。"
      : "直接在原圖上圈出要說明的特徵，寫批註後按「製作立繪」。", "ok");
  }
  const im = new Image(); im.crossOrigin = "anonymous";
  im.onload = () => {
    baseProject = ""; targetAction = ""; annoOrigIdx = origIdx;
    view = "原圖";
    setEditorImage(im, false, "原圖");
    annoOrigSrc = srcFingerprint(origs[origIdx].baseSrc || origs[origIdx].src);
    setStatus("在原圖上圈出要說明的特徵（輔助說明原圖），寫批註、選風格後按「製作立繪」。", "ok");
  };
  im.onerror = () => setStatus("原圖載入失敗，請重新上傳。", "err");
  im.src = origs[origIdx].src;
}
const origAnnoToolBtn = document.getElementById("origAnnoToolBtn");
if (origAnnoToolBtn) origAnnoToolBtn.onclick = () => {
  if (annotating) { setAnnotating(false); return; }
  if (stageId === "original") {
    if (window.__cancelOrigTool) window.__cancelOrigTool();
    annotateOriginal();
  } else if (assetType === "silhouette" || assetType === "depth") {
    annotateAsset(assetKey);
  } else if (assetType === "views") {
    annotateAsset(currentViewKey());
  } else {
    document.getElementById("loadForEdit").click();
  }
};
/* 原圖卡風格/批註與主欄位雙向同步 */
document.getElementById("origNote").addEventListener("input", e => {
  document.getElementById("note").value = e.target.value;
});
document.getElementById("note").addEventListener("input", e => {
  try { updateSteps(); } catch (err) {}
  document.getElementById("origNote").value = e.target.value;
  const an = document.getElementById("assetNote"); if (an) an.value = e.target.value;
});
/* 已完成專案：把立繪載入批註區修改（原圖分頁也載入立繪，方便對照後批註） */
function loadPortraitForEdit(type) {
  if (!proj) return;
  if (img && baseProject === proj.name && !targetAction &&
      (annoAssetKey === "" || annoAssetKey === portraitAssetKey()) && annoView === "立繪" &&
      annoStyleId === stageStyleId("portrait")) {
    /* 已載入同一張立繪：保留筆跡，只更新類型後重開批註 */
    view = "立繪"; hideEmptyAsset(); renderTabs();
    document.getElementById("reqType").value = type;
    syncRestyleType(); updateActionsLabel();
    setAnnotating(true);
    setStatus(strokes.length
      ? "筆跡保留中（" + strokes.length + " 處），可繼續圈選，寫好批註說明後送出。"
      : "直接在圖上圈出要改的地方，寫批註後送出。", "ok");
    return;
  }
  const im = new Image(); im.crossOrigin = "anonymous";
  im.onload = () => {
    baseProject = proj.name; targetAction = "";
    view = "立繪"; hideEmptyAsset(); renderTabs();
    setEditorImage(im, true, "立繪");
    annoAssetKey = portraitAssetKey(); annoBaseExists = true;
    document.getElementById("reqType").value = type;
    syncRestyleType();
    setActionChecks(ACTIONS);
    updateActionsLabel();
    setStatus(type === "換風格重製"
      ? "已載入「" + proj.name + "」立繪，將以「" + currentStyle().label + "」重製，可圈選保留/強調的特徵，寫批註後按「送出製作」。"
      : "已載入「" + proj.name + "」" + portraitKindDef().label + "立繪到左側舞台，直接在圖上圈出要改的地方，寫批註後送出（只改此張）。", "ok");
  };
  const cv = projectVariants(proj)[Math.min(variantIdx, projectVariants(proj).length - 1)] || {};
  ensurePortraitKind();
  im.src = portraitEntry(portraitKind, cv).image || anyPortraitEntry(cv).image || proj.portrait;
}
document.getElementById("loadForEdit").onclick = () => {
  if (annotating) return;
  if (mode === "new") {
    if (img) return setAnnotating(true); /* 筆跡保留，繼續圈 */
    return document.getElementById("pickBtn").click();
  }
  if (!proj) return;
  if (assetKey === "sheet" && !assetValue("sheet") && !pendingStyleId)
    return annotateAsset("sheet"); /* 動畫未製作：以立繪為底圖圈選說明動作需求 */
  if (img && strokes.length && strokesBelongHere() && annoView && view !== annoView) {
    view = annoView; renderTabs(); syncLoadLabel();
    return setAnnotating(true);
  }
  if (pendingStyleId || document.getElementById("reqType").value === "換風格重製")
    return loadPortraitForEdit("換風格重製");
  if (ACTIONS.includes(view)) return loadActionForEdit();
  loadPortraitForEdit("批註修改");
};
/* 換風格重製：需求類型選「換風格重製」＋挑風格，送出即執行（無另外按鈕） */
/* 已完成動作：把目前分頁的動作幀載入批註區修改 */
function loadActionForEdit() {
  if (!proj) return;
  if (img && baseProject === proj.name && targetAction === view &&
      annoAssetKey === "sheet" && annoStyleId === stageStyleId("animation")) {
    setAnnotating(true);
    setStatus(strokes.length
      ? "筆跡保留中（" + strokes.length + " 處），可繼續圈選，寫好批註說明後送出。"
      : "圈出要改的地方，寫批註後送出。", "ok");
    return;
  }
  if (!sheet.complete || !sheet.naturalWidth) return setStatus("動作圖還在載入，稍等一下。", "err");
  let f = Math.floor(frameF);
  f = LOOP[action] ? f % 12 : Math.min(f, 11);
  const c = document.createElement("canvas");
  c.width = CW * 2; c.height = CH * 2;
  const x = c.getContext("2d");
  x.fillStyle = "#f3ecd9"; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(sheet, f * CW + 1, action * CH + 1, CW - 2, CH - 2, 0, 0, c.width, c.height);
  const im = new Image(); im.crossOrigin = "anonymous";
  im.onload = () => {
    baseProject = proj.name; targetAction = view;
    setEditorImage(im, true, view);
    annoAssetKey = "sheet"; annoBaseExists = true;
    document.getElementById("reqType").value = "批註修改";
    syncRestyleType();
    setActionChecks([view]);
    setStatus("已載入「" + proj.name + "・" + view + "」動作幀，圈出要改的地方，寫批註後送出，我會重做這個動作。", "ok");
  };
  im.src = c.toDataURL("image/png");
};
function setActionChecks(list) {
  checksBox.querySelectorAll("input").forEach(i => { i.checked = list.includes(i.value); });
  updateActionsLabel();
}
function updateActionsLabel() {
  if (typeof updateSummary === "function") updateSummary();
  const mt = document.getElementById("mainCardTitleEdit");
  if (mt) mt.textContent = stageId === "animation" ? "批註與動作" : "批註說明";
  const type = currentReqType();
  document.getElementById("actionsLabel").textContent =
    isRigAnim() ? "動作"
    : type === "批註修改" ? "有同樣問題、要一起修的動作"
    : type === "換風格重製" ? "重製後想要的動作" : "想要的動作";
}
document.getElementById("reqType").onchange = e => {
  if (e.target.value !== "換風格重製" && pendingStyleId && stageId === "portrait") {
    const v = projectVariants(proj)[Math.min(variantIdx, projectVariants(proj).length - 1)] || {};
    stageStyle.portrait = v.style || proj.style || "natural-history";
    pendingStyleId = null;
    refreshStyleOptions();
    showAssetKey(); renderTabs(); renderTypeNav(); renderAssetAction(); updateSilhouette();
    setStatus("已取消換風格重製，回到目前風格變體。", "ok");
  }
  syncRestyleType(); updateActionsLabel();
  const pd = missingProduceDef();
  if (pd) setStatus("「" + pd.label + "」尚未製作：可按「批註編輯」以立繪為底圖圈選說明，下方「送出製作」將送出「" +
    pd.produceType + "」單（以目前資產脈絡為準，不依需求類型下拉）。", "ok");
};
function pos(e) {
  const cr = annoCanvas.getBoundingClientRect();
  const dims = imgDims(img);
  const r = fitRect(dims[0], dims[1]);
  const x = (e.clientX - cr.left - r.x) / r.w;
  const y = (e.clientY - cr.top - r.y) / r.h;
  return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
}
annoCanvas.addEventListener("pointerdown", e => {
  if (!img || !annotating) return;
  annoCanvas.setPointerCapture(e.pointerId);
  const dims = imgDims(img);
  const r = fitRect(dims[0], dims[1]);
  current = {
    width: +document.getElementById("brush").value * 800 / Math.max(50, r.w),
    color: brushColor, points: [pos(e)]
  };
  redrawAnno();
});
annoCanvas.addEventListener("pointermove", e => {
  if (!current) return;
  current.points.push(pos(e)); redrawAnno();
});
["pointerup", "pointercancel"].forEach(ev => annoCanvas.addEventListener(ev, () => {
  if (current && current.points.length > 1) strokes.push(current);
  current = null; redrawAnno();
}));
document.getElementById("undo").onclick = () => { strokes.pop(); redrawAnno(); };
document.getElementById("clear").onclick = () => { strokes = []; redrawAnno(); };

function compositeDataURL() {
  const src = img || (!isOriginalView() && mode === "edit" && portraitImg.complete && portraitImg.naturalWidth > 1 ? portraitImg : null);
  if (!src) return null;
  const dims = imgDims(src);
  const scale = Math.min(1, 1600 / dims[0]);
  const c = document.createElement("canvas");
  c.width = Math.round(dims[0] * scale);
  c.height = Math.round(dims[1] * scale);
  const x = c.getContext("2d");
  if ((baseProject || src === portraitImg) && annoView !== "原圖") { x.fillStyle = "#f3ecd9"; x.fillRect(0, 0, c.width, c.height); }
  x.drawImage(src, 0, 0, c.width, c.height);
  x.lineCap = "round"; x.lineJoin = "round";
  const wScale = c.width / 800;
  for (const s of (img && (mode === "new" || strokesBelongHere() || annotating) ? strokes : [])) {
    x.strokeStyle = s.color || "#e5322d";
    x.lineWidth = Math.max(2, s.width * wScale);
    x.beginPath();
    s.points.forEach((p, i) => {
      const px = p[0] * c.width, py = p[1] * c.height;
      i ? x.lineTo(px, py) : x.moveTo(px, py);
    });
    x.stroke();
  }
  return c.toDataURL("image/png");
}
function downloadAnnotation() {
  if (!currentStrokeCount()) return setStatus("尚無標註圖，請先圈選批註。", "err");
  const url = compositeDataURL();
  if (!url) return setStatus(mode === "new" ? "請先上傳圖片。" : "請先選專案並按「批註編輯」。", "err");
  const a = document.createElement("a");
  a.href = url; a.download = "annotated.png"; a.click();
}
/* 輸出區下載 split button：主按鈕執行目前選項，小三角向上彈窗切換；
   沒有的選項反灰不可選；目前選項變不可用時自動退到第一個可用選項 */
let downloadChoice = "all";
const DOWNLOAD_OPTIONS = [
  { id:"all", label:"全部下載" },
  { id:"folded", label:"合翅視圖下載" },
  { id:"spread", label:"展翅視圖下載" },
  { id:"annotation", label:"標註圖下載" }
];
function downloadAvailability() {
  /* 標註圖 = 目前資產上真有圈選筆跡才算有；只有底圖、沒筆跡不可選 */
  const anno = currentStrokeCount() > 0;
  return {
    all: allPackEntries("all").length,
    folded: allPackEntries("folded").length,
    spread: allPackEntries("spread").length,
    annotation: anno ? 1 : 0
  };
}
function syncDownloadMenu() {
  const avail = downloadAvailability();
  if (!avail[downloadChoice]) {
    const first = DOWNLOAD_OPTIONS.find(o => avail[o.id]);
    if (first) downloadChoice = first.id;
  }
  const btn = document.getElementById("download");
  const menuBtn = document.getElementById("downloadMenuBtn");
  const any = DOWNLOAD_OPTIONS.some(o => avail[o.id]);
  if (btn) {
    btn.disabled = !any;
    const cur = DOWNLOAD_OPTIONS.find(o => o.id === downloadChoice);
    btn.title = any && cur ? "下載：" + cur.label : "尚無可下載內容";
  }
  if (menuBtn) menuBtn.disabled = !any;
  return avail;
}
window.__downloadState = () => ({ choice: downloadChoice, avail: downloadAvailability() });
function closeDownloadMenu() {
  document.querySelectorAll(".downloadMenu").forEach(m => m.remove());
  const b = document.getElementById("downloadMenuBtn");
  if (b) b.setAttribute("aria-expanded", "false");
}
document.addEventListener("click", e => {
  if (!e.target.closest(".downloadSplit") && !e.target.closest(".downloadMenu")) closeDownloadMenu();
});
document.addEventListener("keydown", e => { if (e.key === "Escape") closeDownloadMenu(); });
document.getElementById("downloadMenuBtn").onclick = () => {
  if (document.querySelector(".downloadMenu")) return closeDownloadMenu();
  const avail = syncDownloadMenu();
  const anchor = document.querySelector(".downloadSplit");
  const menu = document.createElement("div");
  menu.className = "downloadMenu"; menu.setAttribute("role", "menu");
  DOWNLOAD_OPTIONS.forEach(o => {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", downloadChoice === o.id ? "true" : "false");
    const n = avail[o.id];
    b.innerHTML = '<span class="tick">' + (downloadChoice === o.id ? "✓" : "") + "</span>" +
      o.label + (o.id !== "annotation" && n ? "（" + n + " 檔）" : "");
    b.disabled = !n;
    if (!n) b.title = o.id === "annotation" ? "尚無標註圖" : "尚未製作";
    b.onclick = () => { downloadChoice = o.id; closeDownloadMenu(); syncDownloadMenu(); };
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, r.top - menu.offsetHeight - 8) + "px";
  document.getElementById("downloadMenuBtn").setAttribute("aria-expanded", "true");
};
document.getElementById("download").onclick = () => {
  syncDownloadMenu();
  if (downloadChoice === "annotation") return downloadAnnotation();
  return downloadViewsZip(downloadChoice);
};

/* ---------- 專案下拉文字同步（新製作顯示草稿名稱） ---------- */
function updateSummary() {
  if (typeof placeholderOpt === "undefined") return;
  if (mode === "new") {
    const name = document.getElementById("project").value.trim();
    placeholderOpt.textContent = name ? "新製作：" + name : "新製作（選既有專案…）";
  } else {
    placeholderOpt.textContent = "選擇既有專案…";
  }
}
sel.addEventListener("change", updateSummary);
document.getElementById("project").addEventListener("input", updateSummary);
document.querySelectorAll(".styleStageSel").forEach(el => el.addEventListener("change", updateSummary));
document.getElementById("reqType").addEventListener("change", updateSummary);
updateSummary();

/* ---------- 送出 ---------- */
const statusEl = document.getElementById("status");
const submitInfo = document.getElementById("submitInfo");
const SUBMIT_INFO_BASE = "• 送出製作：依圈選與批註建立製作單\n• 下載標註圖：將圈選後的圖片存到本機";
/* 送出區不常駐狀態文字（僅錯誤／成功連結例外顯示），完整狀態收進靠右 i tooltip */
function shortStatus(msg, cls) {
  if (cls === "err") {
    if (msg.includes("未加入") || msg.includes("超過")) return msg;
    const t = msg.split("，")[0].split("。")[0];
    return t.length > 30 ? t.slice(0, 30) + "…" : t;
  }
  let m = msg.match(/將送出「([^」]+)」/) || msg.match(/送出「([^」]+)」製作單/) ||
          msg.match(/送出「([^」]+)」單/);
  if (m) return "將送出：" + m[1];
  if (msg.includes("換風格重製") && (msg.includes("送出") || msg.includes("切換")))
    return "將送出：換風格重製";
  if (msg.includes("製作立繪")) return "將送出：製作立繪";
  if (msg.includes("外部3D綁骨動畫")) return "將送出：外部3D綁骨動畫";
  if (msg.includes("確認定稿做動畫")) return "將送出：確認定稿做動畫";
  if (msg.includes("批註修改") || msg.includes("圈選修改") || msg.includes("依批註"))
    return "將送出：依批註修改";
  const t = msg.split("；")[0].split("。")[0].split("，")[0];
  return t.length > 26 ? t.slice(0, 26) + "…" : t;
}
function setStatus(msg, cls) {
  statusEl.textContent = shortStatus(msg, cls);
  statusEl.title = msg;
  statusEl.className = cls || "";
  if (submitInfo) {
    submitInfo.dataset.title = "送出製作";
    submitInfo.dataset.body = SUBMIT_INFO_BASE + "\n• 目前狀態：" + msg;
    if (window.__infoFor === submitInfo) showInfo(submitInfo);
  }
}
async function loadConfig() {
  try {
    const r = await fetch("config.json");
    if (r.ok) return await r.json();
  } catch (e) { /* 本機 file:// 開啟時讀不到，走預設 */ }
  return { github_owner: "bird-dwml", github_repo: "bird" };
}
/* 動畫送單自動附同風格視圖參考：已有面全附（展翅五方向／合翅三面），生成/QC 對照鎖形態 */
function viewsReferenceFaces() {
  if (mode !== "edit" || !proj) return [];
  const idx = variantIndexForStyle(stageStyleId("animation"));
  if (idx < 0) return [];
  const v = projectVariants(proj)[idx] || {};
  const pose = viewFaces("spread").some(f => viewEntry(f.side, v, "spread").image) ? "spread" : "folded";
  return viewFaces(pose)
    .map(f => ({ side: f.side, pose, label: f.label, image: viewEntry(f.side, v, pose).image }))
    .filter(f => f.image);
}
function viewsReferenceMetadata() {
  const faces = viewsReferenceFaces();
  return faces.length ? faces.map(f => f.side) : undefined;
}
function viewsReferenceNote() {
  const faces = viewsReferenceFaces();
  if (!faces.length) return "";
  return "\n附同風格視圖參考（" + faces.map(f => f.label).join("／") +
    "，kind=views-reference）：生成與 QC 時對照視圖鎖形態——羽色分布、比例、" +
    "各方向特徵須與視圖及立繪一致，換角度時不可漂移或長出視圖沒有的標記。";
}
function sessionOriginalExtras() {
  return sessionOriginals.map(o => {
    const up = o.upload;
    if (up && up.state === "done" && (up.path || up.parts))
      return { path: up.path || undefined, parts: up.parts || undefined,
        url: up.url || "", name: o.name, role: o.role, kind: "original",
        ext: o.ext || "png" };
    return { image_base64: (o.dataUrl || "").split(",")[1] || "",
      ext: dataUrlExt(o.dataUrl), name: o.name, role: o.role, kind: "original" };
  });
}
async function viewsReferenceExtras() {
  const extra = [];
  for (const f of viewsReferenceFaces()) {
    const du = await srcToDataURL(f.image);
    if (du) extra.push({ image_base64: du.split(",")[1] || "",
      name: "視圖參考-" + f.label + ".png",
      role: "views-reference-" + f.side, kind: "views-reference" });
  }
  return extra;
}
/* 圈選批註遮罩合成：送單附正規化筆跡座標，製作端以 tools/mask_composite.py
   在資產原圖上裁切修補、羽化合成，圈外像素零變化（不再整張重生成）。
   後端 checkDeep 限制任一陣列 ≤100、metadata ≤128KB，故每筆抽稀至 ≤90 點。 */
function annotationStrokesMetadata() {
  if (!currentStrokeCount()) return undefined;
  const round4 = v => Math.round(v * 10000) / 10000;
  return strokes.slice(0, 50).map(s => {
    const pts = s.points || [];
    const step = Math.max(1, Math.ceil(pts.length / 90));
    const out = [];
    for (let i = 0; i < pts.length; i += step) out.push([round4(pts[i][0]), round4(pts[i][1])]);
    if (pts.length > 1 && out.length < 90) {
      const last = [round4(pts[pts.length - 1][0]), round4(pts[pts.length - 1][1])];
      const prev = out[out.length - 1];
      if (!prev || prev[0] !== last[0] || prev[1] !== last[1]) out.push(last);
    }
    return { width: s.width, color: s.color, points: out };
  });
}
const MASK_COMPOSITE_NOTE = "\n遮罩合成流程（批註修改必走，禁止整張重生成）：metadata.annotation_strokes 為圈選筆跡正規化座標。製作端先核對 annotation_base_size 與資產庫原圖尺寸一致，再以 tools/mask_composite.py prepare 在資產原圖（非 annotated.png）上裁切（含上下文邊距），只對裁切區生成修補（同構圖同尺寸、只改圈內），再 composite 羽化合成回原圖；驗證報告 outside_mask_changed_pixels 與 outside_mask_max_abs_diff 必須皆為 0（pass=true）才可回填，之後只重衍生該張剪影與深度。剪影/深度批註維持修來源圖邏輯；筆跡未閉合或多處相距遠時逐筆處理並對照 overlay。";
function buildSubmitMetadata() {
  const project = mode === "new"
    ? document.getElementById("project").value.trim()
    : (proj ? proj.name : "");
  const reqType = currentReqType();
  const bp = baseProjectObj() || (mode === "edit" ? proj : null);
  const fromStyleId = bp
    ? ((projectVariants(bp)[Math.min(variantIdx, projectVariants(bp).length - 1)] || {}).style || bp.style)
    : null;
  const fromStyle = (reqType === "換風格重製" && fromStyleId)
    ? (() => { const st = STYLES.find(s2 => s2.id === fromStyleId);
        return st ? { id: st.id, label: st.label } : { id: fromStyleId, label: fromStyleId }; })()
    : undefined;
  if (isRigAnim()) {
    const v = currentVariant() || {};
    const st = currentStyle();
    const picked = [...checksBox.querySelectorAll("input:checked")].map(i => i.value);
    return {
      project,
      base_project: proj ? proj.name : undefined,
      type: "外部3D綁骨動畫",
      asset: "sheet",
      animation_method: "external-3d-rig",
      model_file: driveLinkModel(),
      variant_style: v.style || (proj && proj.style),
      style: { id: st.id, label: st.label, form: st.form, medium: st.medium, prompt: st.prompt },
      species: (proj && proj.species) || undefined,
      note: "外部 3D 綁骨動畫：模型檔在 Google Drive 資料夾（送出時後端已檢查為新增模型），請先下載校驗後以 Blender 減面綁骨製作勾選動作，"
        + "形態特徵查 Wiki 核對，並直接讀專案資產庫的立繪與視圖對照（本單不附參考圖）；完成後建置 QR 觀看頁播放 3D 動畫，並回填專案 qr.url 與 qr.playback=\"3d\"、animation_method=\"external-3d-rig\"。"
        + (document.getElementById("note").value.trim()
          ? "\n使用者批註（要綁骨的動作需求）：" + document.getElementById("note").value.trim() : ""),
      actions: picked,
      stroke_count: currentStrokeCount(),
      annotation_base: currentStrokeCount() ? "portrait" : undefined,
      submitted_at: new Date().toISOString()
    };
  }
  const pd = missingProduceDef();
  if (pd) return buildProduceMetadata(pd);
  const curAssetKey = assetType === "views" ? currentViewKey() : assetKey;
  const derivedKind = (mode === "edit" && !pendingStyleId &&
    ["silhouette","depth"].concat(VIEW_SIDES_ALL.map(sd => viewFaceKey(sd)),
      VIEW_SIDES_ALL.flatMap(sd => [viewDerivedKey(sd,"silhouette"), viewDerivedKey(sd,"depth")])
    ).includes(curAssetKey) && assetValue(curAssetKey)) ? curAssetKey : "";
  const variantStyle = derivedKind
    ? ((currentVariant() || {}).style || proj.style) : undefined;
  const isPortraitOrder = ["製作手繪立繪","換風格重製"].includes(reqType) ||
    (reqType === "批註修改" && stageId === "portrait" && assetKey === "portrait");
  const portraitTarget = reqType === "批註修改" && stageId === "portrait" ? portraitKind : "both";
  return {
    project,
    base_project: (mode === "edit" ? (baseProject || project) : baseProject) || undefined,
    target_action: targetAction || undefined,
    type: derivedKind ? "批註修改" : reqType,
    asset: derivedKind || (isPortraitOrder && portraitTarget !== "both" ? portraitAssetKey(portraitTarget) : undefined),
    portrait_layout: isPortraitOrder ? portraitLayoutMetadata(portraitTarget) : undefined,
    skeleton: {axis:"beak_to_tailtip=1",landmarks:["beak","eye","shoulder","elbow","wrist","wingtip","tailbase","tailtip","hip","knee","ankle"],rule:"物種基準(Wiki)×風格修正(自然史1.0/Q版頭約1.6);生成前軟約束附側面參考寫比例;生成後量化QC眼位/翼尖/尾長/軸線偏離>10%重製;綁骨以量測表核對骨骼起訖"},
    variant_style: variantStyle,
    annotation_base: derivedKind ? "asset" : undefined,
    derived_adjustment: isSilhouetteKey(derivedKind)
      ? "剪影為自動衍生（" + assetKeyLabel(derivedKind) + "）：依批註圈選調整描繪參數（平滑程度／節點密度／填色描邊）重新衍生；若問題源自來源圖輪廓，先修來源圖（立繪或該面視圖）再重新衍生剪影與深度圖。"
      : isDepthKey(derivedKind)
      ? "深度圖為自動衍生（" + assetKeyLabel(derivedKind) + "）：依批註圈選調整深度對比／浮雕高度重新衍生；若問題源自來源圖本身，先修來源圖（立繪或該面視圖）再重新衍生深度圖與剪影。"
      : derivedKind
      ? "視圖已製作：依批註圈選直接修改此視圖（" + assetKeyLabel(derivedKind) +
        "），保持同風格同個體、各面比例與形態特徵一致，修改前查 Wiki 核對；修改後該面剪影與深度圖同步重新衍生。"
      : undefined,
    from_style: fromStyle,
    style: (() => { const st = currentStyle();
      return { id: st.id, label: st.label, form: st.form, medium: st.medium, prompt: st.prompt }; })(),
    pose: stageId === "views" ? viewPose : undefined,
    views_reference: (stageId === "animation" && assetKey === "sheet")
      ? viewsReferenceMetadata() : undefined,
    note: document.getElementById("note").value.trim() +
      (isPortraitOrder ? "\n立繪雙圖規格：一次生成二張——展翅側面45度＋合翅正面45度，同風格同個體、形態查 Wiki 鎖定一致，每張各自衍生剪影 SVG＋深度灰階圖；回填 variants[].portraits.spreadSide45／foldedFront45 的 {image,silhouette,depth}，並同步 variant.portrait/silhouette/depth 為合翅正面45°相容別名。" +
        (portraitTarget !== "both" ? "本次批註只修改「" + portraitKindDef(portraitTarget).label + "」一張並重衍生其剪影/深度，另一張保留不動。" : "") : "") +
      (stageId === "views" ? "\n視圖姿勢：" + viewPoseLabel() + "（pose=" + viewPose +
        "，資產欄位 " + viewsField() + "；修改後該面剪影與深度圖同步重新衍生）" : "") +
      ((stageId === "animation" && assetKey === "sheet") ? viewsReferenceNote() : "") +
      ((derivedKind ? "批註修改" : reqType) === "批註修改" && currentStrokeCount() &&
        !isSilhouetteKey(derivedKind) && !isDepthKey(derivedKind) ? MASK_COMPOSITE_NOTE : ""),
    actions: (derivedKind || mode === "new" || stageId === "original" || (mode === "edit" && stageId === "portrait")) ? [] :
      [...checksBox.querySelectorAll("input:checked")].map(i => i.value),
    stroke_count: currentStrokeCount(),
    annotation_strokes: annotationStrokesMetadata(),
    annotation_base_size: (currentStrokeCount() && img) ? imgDims(img) : undefined,
    annotation_asset: currentStrokeCount() ? annoAssetKey : undefined,
    originals: originalsMetadata(),
    submitted_at: new Date().toISOString()
  };
}
window.__buildSubmitMetadata = () => buildSubmitMetadata();
function srcToDataURL(src) {
  if (!src) return Promise.resolve("");
  if (src.startsWith("data:")) return Promise.resolve(src);
  return new Promise(res => {
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => {
      const c = document.createElement("canvas");
      c.width = im.naturalWidth; c.height = im.naturalHeight;
      c.getContext("2d").drawImage(im, 0, 0);
      res(c.toDataURL("image/png"));
    };
    im.onerror = () => res("");
    im.src = src;
  });
}
document.getElementById("submit").onclick = async () => {
  /* 空批註擋下：編輯單無圈選無說明不建單（#90 誤送根因） */
  const smart = smartSubmitState();
  if (smart.kind === "edit" && !currentStrokeCount() &&
      !document.getElementById("note").value.trim()) {
    setStatus("尚未圈選、也沒寫批註說明：請先按「批註」圈出要改的地方，或在批註說明寫要改什麼，再按「送出編輯」。", "err");
    document.getElementById("note").focus();
    return;
  }
  if (bgPending().length) await bgWaitAll();
  if (pendingStyleId && (stageId === "views" || stageId === "animation"))
    return setStatus("本階段所選「" + styleLabelSafe(pendingStyleId) +
      "」尚無立繪：請先到立繪階段把風格選為此風格製作／換風格重製，完成後回本階段送出。", "err");
  const metadata = buildSubmitMetadata();
  const needsActions = isRigAnim() ||
    (stageId === "animation" && assetKey === "sheet" && animMethod === "frames");
  if (needsActions && !metadata.actions.length)
    return setStatus("請至少勾選一個動作（全不勾不會自動改成全部）。", "err");
  if (!metadata.project) return setStatus("請先填專案名稱。", "err");
  if (mode === "new" && !img) return setStatus("請先上傳圖片。", "err");
  if (mode === "edit" && !proj) return setStatus("請先選專案。", "err");
  if (isOriginalView() && !currentOriginals().length)
    return setStatus("請先上傳參考圖，再按「製作立繪」。", "err");
  if (metadata.type === "換風格重製" && proj && variantIndexForStyle(stageStyleId("portrait")) >= 0)
    return setStatus("「" + proj.name + "」已經有「" + currentStyle().label + "」變體，請在立繪階段選一個未製作（○）的風格再送出。", "err");
  if (isRigAnim()) {
    const effModel = driveLinkModel();
    if (!metadata.actions.length)
      return setStatus("請至少勾選一個要綁骨的動作。", "err");
    setStatus("檢查 Drive 資料夾是否有新增模型，並送出「外部3D綁骨動畫」製作單中…");
    /* 綁骨單不附參考圖（立繪/視圖/原圖製作端讀資產庫）；僅使用者有圈選批註時附批註圖 */
    const dataUrl = currentStrokeCount() ? compositeDataURL() : null;
    await submitOrder(metadata, dataUrl, document.getElementById("submit"), [], effModel);
    return;
  }
  const pd = missingProduceDef();
  if (pd) {
    /* 未製作資產：下方送出直接送產製單（附目前風格變體立繪） */
    setStatus("送出「" + pd.produceType + "」製作單中…");
    await produceAsset(pd, document.getElementById("submit"));
    return;
  }
  if (isOriginalView()) {
    /* 附圖 = 批註圈選圖（未圈選則目前原圖）；原圖多圖全部一併附上 */
    let dataUrl = currentStrokeCount() ? compositeDataURL() : null;
    const origs = currentOriginals();
    if (!dataUrl) dataUrl = await srcToDataURL(origs[Math.min(origIdx, origs.length - 1)].src);
    const extra = [];
    for (const o of origs) {
      const up = o.item && o.item.upload;
      if (up && up.state === "done" && (up.path || up.parts)) {
        extra.push({ path: up.path || undefined, parts: up.parts || undefined,
          url: up.url || "", name: o.label, role: o.role, kind: "original",
          ext: o.item.ext || "png" });
        continue;
      }
      const du = await srcToDataURL(o.src);
      if (du) extra.push({ image_base64: du.split(",")[1] || "", name: o.label,
                           role: o.role, kind: "original" });
    }
    await submitOrder(metadata, dataUrl, document.getElementById("submit"), extra);
    return;
  }
  let dataUrl;
  if (["silhouette","depth"].includes(metadata.asset) || isViewFaceKey(metadata.asset) ||
      isViewDerivedKey(metadata.asset)) {
    if (currentStrokeCount()) dataUrl = compositeDataURL();
    else if (isSilhouetteKey(metadata.asset)) {
      const im = new Image(); im.crossOrigin = "anonymous";
      await new Promise(res => { im.onload = res; im.onerror = res; im.src = silhouetteRasterURL(); });
      if (im.naturalWidth) {
        const c = document.createElement("canvas");
        c.width = im.naturalWidth; c.height = im.naturalHeight;
        c.getContext("2d").drawImage(im, 0, 0);
        dataUrl = c.toDataURL("image/png");
      }
    } else dataUrl = await srcToDataURL(assetValue(metadata.asset));
    if (!dataUrl) return setStatus("資產圖載入失敗，請重新整理後再送出。", "err");
  } else if (assetKey === "qr" || assetKey === "rig" || stageId === "output")
    dataUrl = await srcToDataURL(assetValue("portrait"));
  else dataUrl = currentStrokeCount() || !strokes.length
    ? compositeDataURL() : await srcToDataURL(assetValue("portrait"));
  await submitOrder(metadata, dataUrl, document.getElementById("submit"),
    (stageId === "animation" && assetKey === "sheet")
      ? (await viewsReferenceExtras()).concat(sessionOriginalExtras()) : undefined);
};
/* ---------- 送出大小防護（避免 Vercel 單次請求約 4.5 MB 上限回 413） ----------
   根源：手機原圖未壓縮直接 base64（膨脹約 33%），多張原圖＋標註圖擠在同一個
   請求，且舊版 image_base64 又與 images[0] 重複一份，總量很容易超過上限。
   對策（顧 Vercel 免費版用量，請求數與流量盡量少）：
   送出前圖片一律縮到長邊 1600、WebP/JPEG 0.85 壓縮，能合併就單一請求送完；
   估算 payload 超限先加強壓縮（長邊 1200／0.75）再試合併；仍超限才把圖片
   打包成接近上限的批次上傳（每批 JSON ≤ 約 4.2 MB），最終送單只帶路徑；
   模型檔分段每段約 2.8 MB binary（base64 約 3.9 MB）減少段數；
   收到 413 自動降級重試一次。 */
const SUBMIT_SAFE_CHARS = 4200000;   /* 單次 JSON 上限（字元≈bytes），接近但不超 4.5 MB */
const FILE_CHUNK_B64 = 3900000;      /* base64 字元數 ≈ 2.8 MB binary，請求約 3.9 MB 不超上限 */
function dataUrlExt(du) {
  const m = /^data:image\/([a-z0-9.+-]+)/i.exec(du || "");
  if (!m) return "png";
  const t = m[1].toLowerCase();
  return t === "jpeg" ? "jpg" : (["png", "webp", "jpg", "gif"].includes(t) ? t : "png");
}
function compressDataURL(du, maxEdge, quality) {
  maxEdge = maxEdge || 1600; quality = quality || 0.85;
  if (!du || !du.startsWith("data:image/")) return Promise.resolve(du || "");
  return new Promise(res => {
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => {
      try {
        const scale = Math.min(1, maxEdge / Math.max(im.naturalWidth, im.naturalHeight, 1));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(im.naturalWidth * scale));
        c.height = Math.max(1, Math.round(im.naturalHeight * scale));
        const x = c.getContext("2d");
        x.drawImage(im, 0, 0, c.width, c.height);
        let out = c.toDataURL("image/webp", quality);
        if (!out.startsWith("data:image/webp")) {
          const c2 = document.createElement("canvas");
          c2.width = c.width; c2.height = c.height;
          const x2 = c2.getContext("2d");
          x2.fillStyle = "#fff9f2"; x2.fillRect(0, 0, c2.width, c2.height);
          x2.drawImage(c, 0, 0);
          out = c2.toDataURL("image/jpeg", quality);
        }
        /* 壓縮後反而變大（小圖）就用原圖 */
        res(out.length < du.length ? out : du);
      } catch (e) { res(du); }
    };
    im.onerror = () => res(du);
    im.src = du;
  });
}
async function prepareSubmitImages(rawImages, maxEdge, quality) {
  const out = [], seen = new Set();
  for (const im of rawImages) {
    if (!im || !im.image_base64) continue;
    const du = await compressDataURL(
      "data:image/" + (im.ext || "png") + ";base64," + im.image_base64, maxEdge, quality);
    const b64 = du.split(",")[1] || "";
    if (!b64 || seen.has(b64)) continue;   /* 完全相同的圖只送一份 */
    seen.add(b64);
    const ext = dataUrlExt(du);
    out.push({ image_base64: b64, ext,
      name: String(im.name || "image").replace(/\.[a-z0-9]+$/i, "") + "." + ext,
      role: im.role || "reference", kind: im.kind || "original",
      bytes: Math.floor(b64.length * 3 / 4) });
  }
  return out;
}

/* Drive 大檔直傳：向 /api/submit 領 2 小時 token，4 MB 分段 POST Apps Script
   （text/plain 免 CORS preflight），localStorage 記已傳段可續傳；整檔 SHA-256 校驗 */
async function driveUploadModel(model, project) {
  const CHUNK = 4 * 1024 * 1024;
  const total = Math.ceil(model.size / CHUNK);
  const key = "driveup:" + model.name + ":" + model.size + ":" + model.file.lastModified;
  let sess = {};
  try { sess = JSON.parse(localStorage.getItem(key) || "{}"); } catch (e) {}
  if (!sess.upload_id) sess = { upload_id: "up-" + Date.now().toString(36) + "-" +
    Math.random().toString(36).slice(2, 10), done: [] };
  const done = new Set(sess.done || []);
  const save = () => { try { localStorage.setItem(key,
    JSON.stringify({ upload_id: sess.upload_id, done: [...done] })); } catch (e) {} };
  save();
  setStatus("計算模型檔校驗碼中…");
  const digest = await crypto.subtle.digest("SHA-256", await model.file.arrayBuffer());
  const sha256 = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  let auth = await postSubmit({ drive_upload_token: true });
  const post = async payload => {
    const r = await fetch(auth.url, { method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ token: auth.token, ...payload }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || ("Drive 上傳 HTTP " + r.status));
    return d;
  };
  for (let i = 0; i < total; i++) {
    if (done.has(i)) continue;
    if (Date.now() > auth.exp - 60000) auth = await postSubmit({ drive_upload_token: true });
    const buf = new Uint8Array(await model.file.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer());
    let bin = ""; for (let j = 0; j < buf.length; j += 32768)
      bin += String.fromCharCode.apply(null, buf.subarray(j, j + 32768));
    setStatus("Drive 直傳模型檔中 " + Math.round(done.size / total * 100) +
      "%（第 " + (i + 1) + "/" + total + " 段，中斷可續傳）…");
    await post({ action: "chunk", upload_id: sess.upload_id, index: i, total,
      name: model.name, project, content_base64: btoa(bin) });
    done.add(i); save();
  }
  const fin = await post({ action: "complete", upload_id: sess.upload_id, total,
    name: model.name, size: model.size, sha256, project });
  try { localStorage.removeItem(key); } catch (e) {}
  setStatus("Drive 直傳完成（" + fmtBytes(model.size) + "），送出製作單中…", "ok");
  return { name: model.name, size: model.size, format: model.format,
    drive: { upload_id: sess.upload_id, chunks: total, chunk_bytes: CHUNK,
             sha256, folder_name: fin.folder_name || "" } };
}

async function postSubmit(payload) {
  const r = await fetch("/api/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json",
      "X-Workbench-Auth": window.__wbAuth || "" },
    body: JSON.stringify(payload)
  });
  if (r.status === 401 && window.__wbLock) window.__wbLock();
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data.error || ("HTTP " + r.status));
    err.status = r.status;
    throw err;
  }
  return data;
}
async function uploadImagesBatched(metadata, images, stamp) {
  /* 貪婪打包：多張圖合併成接近上限的批次，請求數最少；
     單張壓縮後仍超過一批容量才切分段（每段約 2.8 MB binary） */
  const refs = new Array(images.length);
  let batch = [], batchChars = 0;
  const flush = async () => {
    if (!batch.length) return;
    const d = await postSubmit({ image_batch: {
      project: metadata.project, stamp,
      images: batch.map(({ im }) => ({ name: im.name, role: im.role,
        kind: im.kind, ext: im.ext, content_base64: im.image_base64 })) } });
    batch.forEach(({ idx }, k) => {
      refs[idx] = { path: d.images[k].path, url: d.images[k].url,
        name: images[idx].name, role: images[idx].role,
        kind: images[idx].kind, ext: images[idx].ext };
    });
    batch = []; batchChars = 0;
  };
  for (let i = 0; i < images.length; i++) {
    const im = images[i];
    if (im.image_base64.length > SUBMIT_SAFE_CHARS - 100000) {
      await flush();
      const parts = [];
      const n = Math.ceil(im.image_base64.length / FILE_CHUNK_B64);
      for (let k = 0; k < n; k++) {
        const d = await postSubmit({ file_chunk: {
          project: metadata.project, stamp, group: "img" + (i + 1),
          format: im.ext, index: k, total: n,
          content_base64: im.image_base64.slice(
            k * FILE_CHUNK_B64, (k + 1) * FILE_CHUNK_B64) } });
        parts.push(d.path);
      }
      refs[i] = { parts, name: im.name, role: im.role, kind: im.kind, ext: im.ext };
      continue;
    }
    if (batchChars + im.image_base64.length > SUBMIT_SAFE_CHARS - 100000)
      await flush();
    batch.push({ im, idx: i });
    batchChars += im.image_base64.length;
  }
  await flush();
  return refs;
}
async function submitOrder(metadata, dataUrl, btn, extraImages, model) {
  const project = metadata.project;
  if (btn) btn.disabled = true;
  setStatus("送出中…");
  const rawImages = dataUrl ? [{ image_base64: dataUrl.split(",")[1] || "",
                       ext: dataUrlExt(dataUrl), name: "annotated.png",
                       role: "annotated", kind: "annotated" }] : [];
  const refImages = [];   /* 已背景上傳原檔：只帶路徑，不重傳、不壓縮 */
  const pushRawOrRef = im => {
    if (im && (im.path || (im.parts && im.parts.length))) refImages.push(im);
    else if (im) rawImages.push(im);
  };
  if (extraImages) extraImages.forEach(pushRawOrRef);
  else sessionOriginals.forEach(o => {
    const up = o.upload;
    if (up && up.state === "done" && (up.path || up.parts))
      refImages.push({ path: up.path || undefined, parts: up.parts || undefined,
        url: up.url || "", name: o.name, role: o.role, kind: "original",
        ext: o.ext || "png" });
    else rawImages.push({
      image_base64: (o.dataUrl || "").split(",")[1] || "",
      ext: dataUrlExt(o.dataUrl), name: o.name, role: o.role, kind: "original" });
  });
  let largest = null;
  try {
    /* 模型檔先分段上傳（每段約 1 MB），最終送單只帶分段路徑 */
    let modelPayload = null;
    if (model && model.drive_folder) {
      modelPayload = { name: model.name, size: model.size, format: model.format,
        source: "google-drive-folder", drive_folder: true,
        baseline: model.baseline || null };
      metadata.model_file = modelPayload;
    } else if (model && model.drive && model.file) {
      modelPayload = await driveUploadModel(model, metadata.project);
      metadata.model_file = modelPayload;
    } else if (model && model.contentBase64) {
      const total = Math.ceil(model.contentBase64.length / FILE_CHUNK_B64);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const parts = [];
      for (let i = 0; i < total; i++) {
        setStatus("上傳模型檔中（" + (i + 1) + "/" + total + "，每段約 2.8 MB）…");
        try {
          const d = await postSubmit({ file_chunk: {
            project: metadata.project, stamp, group: "model",
            name: model.name, format: model.format, index: i, total,
            content_base64: model.contentBase64.slice(
              i * FILE_CHUNK_B64, (i + 1) * FILE_CHUNK_B64) } });
          parts.push(d.path);
        } catch (e) {
          throw new Error("模型檔「" + model.name + "」（" + fmtBytes(model.size) +
            "）第 " + (i + 1) + "/" + total + " 段上傳失敗：" + e.message);
        }
      }
      modelPayload = { name: model.name, size: model.size,
                       format: model.format, parts };
      metadata.model_file = modelPayload;
    }
    let data = null, lastErr = null;
    for (let attempt = 0; attempt < 2 && !data; attempt++) {
      const strong = attempt > 0;   /* 413 後降級：更強壓縮＋批次上傳 */
      if (strong) setStatus("檔案太大被伺服器退回，已自動加強壓縮並改批次上傳重試中…");
      let images = await prepareSubmitImages(rawImages, 1600, 0.85);
      let payload = { metadata, images: images.concat(refImages), model_file: modelPayload };
      let estChars = JSON.stringify(payload).length;
      if (estChars > SUBMIT_SAFE_CHARS) {
        /* 先加強壓縮試著合併成單一請求，省請求數；不行才批次上傳 */
        const smaller = await prepareSubmitImages(rawImages, 1200, 0.75);
        const est2 = JSON.stringify(
          { metadata, images: smaller.concat(refImages), model_file: modelPayload }).length;
        if (est2 < estChars) { images = smaller; estChars = est2; }
      }
      largest = images.slice().sort((a, b) => b.bytes - a.bytes)[0] || null;
      const chunked = strong || estChars > SUBMIT_SAFE_CHARS;
      window.__lastSubmitStats = { attempt, images: images.length + refImages.length,
        inlineImages: images.length, refImages: refImages.length,
        imageBytes: images.map(i => i.bytes), estChars, chunked,
        modelChunkB64: FILE_CHUNK_B64 };
      try {
        if (chunked) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          setStatus("圖片較大，已自動壓縮並打包批次上傳中…");
          const refs = await uploadImagesBatched(metadata, images, stamp);
          data = await postSubmit({ metadata, images: refs.concat(refImages),
                                    model_file: modelPayload });
        } else {
          data = await postSubmit(
            { metadata, images: images.concat(refImages), model_file: modelPayload });
        }
      } catch (e) {
        lastErr = e;
        if (e.status !== 413 || attempt > 0) throw e;
        /* 413：不直接失敗，降級重試一次 */
      }
    }
    if (!data) throw lastErr || new Error("送出失敗");
    if (data.model_file && data.model_file.drive_folder) {
      try { localStorage.setItem("rigLastModel:" + project, JSON.stringify({
        name: data.model_file.name, size: data.model_file.size,
        updated: data.model_file.updated || null })); } catch (e) {}
    }
    bgClearPersisted();   /* 已送單：清暫存避免下次還原重複附上 */
    statusEl.innerHTML = '已送出，<a href="' + data.issue_url +
      '" target="_blank" rel="noopener">查看製作單</a>';
    statusEl.title = "已送出，製作單：" + data.issue_url;
    statusEl.className = "ok";
    /* 送單後立刻查進度，左欄進度面板馬上出現這單（之後每 10 秒輪詢） */
    if (window.__wbNotifyPoll) setTimeout(window.__wbNotifyPoll, 800);
    if (submitInfo) submitInfo.dataset.body =
      SUBMIT_INFO_BASE + "\n• 目前狀態：已送出（" + data.issue_url + "）";
  } catch (err) {
    if (err.status === 401) {
      setStatus("登入已失效，請重新輸入密碼後再送出（未開 GitHub 預填頁）。", "err");
      return;
    }
    if (err.status === 400) { /* 後端明確退回（如 Drive 無新增模型）：不建單、不開預填頁 */
      setStatus("未送出：" + err.message, "err");
      const hint = document.getElementById("driveLinkHint");
      if (hint && metadata.type === "外部3D綁骨動畫") {
        hint.className = "err"; hint.hidden = false; hint.textContent = err.message;
      }
      return;
    }
    const cfg = await loadConfig();
    const title = "[" + metadata.type + "] " + project;
    const body = metadata.note + "\n\n立繪風格：" + metadata.style.label +
      (metadata.from_style ? "\n風格變更：" + metadata.from_style.label + " → " + metadata.style.label : "") +
      (metadata.actions && metadata.actions.length ? "\n想要的動作：" + metadata.actions.join("、") : "") +
      (metadata.model_file ? "\n外部 3D 模型檔：" + metadata.model_file.name +
        "（" + metadata.model_file.format + "，" + metadata.model_file.size + " bytes）" +
        (metadata.model_file.parts ? "，分段路徑：" + metadata.model_file.parts.join("、") : "") +
        (metadata.model_file.drive_folder ? "，在使用者 Google Drive 資料夾（製作端經授權腳本下載、校驗後刪除原始檔；本單不附連結）" : "") : "") +
      (metadata.originals ? "\n原圖參考：" + metadata.originals.count + " 張（" +
        metadata.originals.items.map(o => o.name + "/" + o.role).join("、") + "）" : "") +
      "\n\n（請把下載的標註圖拖進這個 issue 附上）\n\n```json\n" +
      JSON.stringify(metadata, null, 2) + "\n```";
    const url = "https://github.com/" + cfg.github_owner + "/" + cfg.github_repo +
      "/issues/new?title=" + encodeURIComponent(title) + "&body=" + encodeURIComponent(body);
    window.open(url, "_blank");
    const plain = err.status === 413
      ? "送出失敗：圖片或模型檔太大，超過伺服器單次上傳上限（約 4.5 MB）" +
        (largest ? "，最大一張是「" + largest.name + "」約 " + fmtBytes(largest.bytes) : "") +
        "。系統已自動壓縮圖片並分段重試仍失敗，請減少原圖張數或改用較小的圖，再重新送出；" +
        "已開啟 GitHub issue 預填頁，也可按「下載標註圖」把圖拖進 issue 附上。"
      : "自動送出失敗（" + err.message + "），已開啟 GitHub issue 預填頁，" +
        "請按「下載標註圖」後把圖拖進 issue 附上再送出。";
    setStatus(plain, "err");
  } finally {
    if (btn) btn.disabled = false;
    syncSubmitGate();
  }
}
/* ---------- 模式切換：新製作 / 編輯既有（各自保留圈選狀態） ---------- */
const modeState = { new: null, edit: null };
function snapshotMode() {
  return { img, strokes, baseProject, targetAction, annoView, editPaper, view,
           sessionOriginals, origIdx,
           note: document.getElementById("note").value };
}
function setMode(next) {
  if (next === mode) return;
  modeState[mode] = snapshotMode();
  if (annotating) setAnnotating(false);
  mode = next;
  document.body.dataset.mode = next;
  const st = modeState[next];
  if (st) {
    img = st.img; strokes = st.strokes; baseProject = st.baseProject;
    targetAction = st.targetAction; annoView = st.annoView;
    editPaper = st.editPaper; view = st.view;
    sessionOriginals = st.sessionOriginals || []; origIdx = st.origIdx || 0;
    document.getElementById("note").value = st.note;
  } else {
    img = null; strokes = []; baseProject = ""; targetAction = "";
    annoView = ""; editPaper = false; sessionOriginals = []; origIdx = 0;
    if (next === "edit") { view = "立繪"; }
    document.getElementById("note").value = "";
  }
  if (next === "edit") {
    renderTabs();
    document.getElementById("loadForEditLabel").textContent =
      ACTIONS.includes(view) ? "批註編輯・" + view : "批註編輯・立繪";
  }
  document.getElementById("stepMain").textContent = next === "new" ? "1" : "2";
  document.getElementById("stepSubmit").textContent = next === "new" ? "2" : "3";
  hideEmptyAsset();
  syncStageUpload();
  syncRestyleType(); updateActionsLabel(); redrawAnno(); updateSilhouette(); renderOrigThumbs(); updateSteps();
  if (next === "edit") { renderTypeNav(); renderAssetAction(); }
  else { document.body.dataset.asset = "original";
    stageId = "original"; document.body.dataset.stage = "original"; renderTypeNav(); }
  refreshStyleOptions();
  setStatus(next === "new"
    ? (img ? "新製作：圖已在舞台，可圈選特徵，填名稱與風格後送出。"
           : "新製作：按左側舞台中央「上傳圖片」（或拖圖進來），再填名稱、選風格與動作。")
    : "編輯既有：選專案後按「批註編輯」圈選修改，或選需求類型後送出。", "ok");
}
document.getElementById("newBtn").onclick = () => enterNew();
document.getElementById("project").addEventListener("input", updateSummary);
applyProjectStyle(); syncRestyleType(); updateActionsLabel();


/* ---------- 商品資產管線（文創商品：靜態 + 動態） ----------
   新增商品類型只需在 PRODUCT_TYPES 加一筆設定（名稱 + 需要的資產 key），
   資產矩陣與備齊狀態自動計算；新資產種類在 ASSET_DEFS 加定義。 */
function projectVariants(p) {
  if (!p) return [];
  if (Array.isArray(p.variants) && p.variants.length) return p.variants;
  /* 相容舊單風格欄位 */
  return [{ style: p.style || "natural-history", portrait: p.portrait, portraits: p.portraits || {},
            silhouette: p.silhouette, depth: p.depth || "",
            views: p.views || { front: "", back: "", side: "" },
            viewsSpread: p.viewsSpread || { front: "", back: "", top: "", bottom: "", side: "" } }];
}
function currentVariant() {
  const vs = projectVariants(proj);
  return vs[Math.min(variantIdx, vs.length - 1)] || null;
}
function assetValue(key) {
  if (!proj) return "";
  if (pendingStyleId && VARIANT_ASSET_KEYS.includes(key)) return "";
  const v = currentVariant() || {};
  switch (key) {
    case "portrait": return portraitEntry(portraitKind, v).image || anyPortraitEntry(v).image || proj.portrait || "";
    case "portraitSpreadSide45": return portraitEntry("spreadSide45", v).image;
    case "portraitFoldedFront45": return portraitEntry("foldedFront45", v).image;
    case "silhouette": return portraitEntry(portraitKind, v).silhouette || "";
    case "depth": return portraitEntry(portraitKind, v).depth || "";
    case "viewFront": return viewEntry("front", v, stageId === "output" ? "folded" : viewPose).image;
    case "viewBack": return viewEntry("back", v, stageId === "output" ? "folded" : viewPose).image;
    case "viewSide": return viewEntry("side", v, stageId === "output" ? "folded" : viewPose).image;
    case "viewTop": return viewEntry("top", v, "spread").image;
    case "viewBottom": return viewEntry("bottom", v, "spread").image;
    case "viewSpreadFront": return viewEntry("front", v, "spread").image;
    case "viewSpreadBack": return viewEntry("back", v, "spread").image;
    case "viewSpreadTop": return viewEntry("top", v, "spread").image;
    case "viewSpreadBottom": return viewEntry("bottom", v, "spread").image;
    case "viewSpreadSide": return viewEntry("side", v, "spread").image;
    case "viewFrontSilhouette": return viewEntry("front", v, viewPose).silhouette || "";
    case "viewBackSilhouette": return viewEntry("back", v, viewPose).silhouette || "";
    case "viewTopSilhouette": return viewEntry("top", v, "spread").silhouette || "";
    case "viewBottomSilhouette": return viewEntry("bottom", v, "spread").silhouette || "";
    case "viewSideSilhouette": return viewEntry("side", v, viewPose).silhouette || "";
    case "viewFrontDepth": return viewEntry("front", v, viewPose).depth;
    case "viewBackDepth": return viewEntry("back", v, viewPose).depth;
    case "viewTopDepth": return viewEntry("top", v, "spread").depth;
    case "viewBottomDepth": return viewEntry("bottom", v, "spread").depth;
    case "viewSideDepth": return viewEntry("side", v, viewPose).depth;
    case "sheet": return variantSheet(proj,v);
    case "rig": return ((variantRig(proj,v)||{}).glb) || "";
    case "qr": return variantQr(proj,v).url || "";
    default: return "";
  }
}
function styleLabel(id) {
  const st = STYLES.find(x => x.id === id);
  return st ? st.label : id;
}
/* 商品輸出檢核：百葉窗折疊（同時只開一個），備齊可下載、缺項跳回對應階段；
   說明文字收進 i tooltip */
let openCheckId = null; /* 目前展開的商品 id；null=尚未決定（預設第一個備齊，否則第一個） */
function renderProduct() {
  if (!proj) return;
  document.querySelectorAll("[data-current-style]").forEach(el => {
    el.textContent = currentStyle().label;
  });
  const mx = document.getElementById("assetMatrix");
  mx.innerHTML = "";
  if (openCheckId === null) {
    const ready = PRODUCT_TYPES.find(t => !productMissing(t).length);
    openCheckId = (ready || PRODUCT_TYPES[0]).id;
  }
  const mkCard = (id, icon, name, stateText, isReady, infoBody, buildBody) => {
    const card = document.createElement("div");
    card.className = "checkCard" + (isReady ? " ready" : "") + (openCheckId === id ? " open" : "");
    card.dataset.checkId = id;
    const head = document.createElement("div");
    head.className = "accHead";
    const toggle = document.createElement("button");
    toggle.type = "button"; toggle.className = "accToggle";
    toggle.setAttribute("aria-expanded", openCheckId === id ? "true" : "false");
    toggle.innerHTML = iconSpan(icon) + '<span class="cName">' + name + '</span>' +
      '<span class="cState">' + stateText + '</span>' +
      '<span class="accChevron">' + ICONS.chevron + "</span>";
    toggle.onclick = () => {
      openCheckId = (openCheckId === id) ? "" : id;
      renderProduct();
    };
    head.appendChild(toggle);
    const ib = document.createElement("span");
    ib.innerHTML = infoBtnHTML(name, infoBody);
    head.appendChild(ib.firstChild);
    card.appendChild(head);
    const body = document.createElement("div");
    body.className = "accBody";
    const inner = document.createElement("div");
    inner.className = "accInner";
    buildBody(inner);
    body.appendChild(inner);
    card.appendChild(body);
    mx.appendChild(card);
  };
  PRODUCT_TYPES.forEach(t => {
    const missing = productMissing(t);
    const uses = t.needs.map(k => {
      const d = ASSET_DEFS.find(a => a.key === k);
      return "• " + d.label + "：" + d.use;
    }).join("\n");
    mkCard(t.id, PRODUCT_ICONS[t.id] || "output", t.label,
      missing.length ? "缺 " + missing.length + " 項" : "已備齊", !missing.length,
      "目前風格：" + currentStyle().label + "\n" + uses +
        "\n備齊可下載，缺項點「去製作」跳回對應階段。",
      inner => {
        t.needs.forEach(key => {
          const def = ASSET_DEFS.find(a => a.key === key);
          const val = assetValue(key);
          const row = document.createElement("div");
          row.className = "checkRow" + (val ? " has" : "");
          let state = val ? "已有" : "未製作";
          if (key === "qr" && !val && !pendingStyleId) state = currentQr().status || "規劃中";
          if (key === "qr" && val && currentQr().playback === "3d") state = "已有（3D）";
          if (key === "sheet" && !val && rigEnabledCountForStyle(stageStyleId("output")))
            state = "不需抽幀（3D 播放）";
          if (key === "sheet" && val && proj.animation_method === "external-3d-rig") state = "已有（3D 綁骨）";
          if (key === "rig" && val && currentRig()) {
            const en = rigEnabledActions(currentRig()).length;
            const tot = (currentRig().actions || ACTIONS).length;
            state = en ? "已有（" + rigVersions(currentRig()).length + " 版本・啟用 " + en + "/" + tot + "）"
                       : "動作全停用";
          }
          row.innerHTML = iconSpan(def.key, true) +
            '<span class="cAsset">' + def.label + "</span>" +
            '<span class="cStateChip">' + state + "</span>";
          row.title = def.label + "：" + def.use + "（" + state + "）";
          row.onclick = ev => {
            if (ev.target.closest("button")) return;
            document.querySelectorAll(".checkRow.sel").forEach(x => x.classList.remove("sel"));
            row.classList.add("sel");
            if (val && def.kind !== "link" && def.kind !== "svg") previewAsset(def);
            else if (val && def.kind === "svg") previewAsset(def);
            else showEmptyAsset(def.label + "・" + state,
              "目前風格「" + currentStyle().label + "」" +
              (state.includes("不需") ? "以 3D 綁骨播放，不需抽幀圖。" : "尚無此資產，點「去製作」跳回對應階段。"));
          };
          const b = document.createElement("button");
          b.type = "button";
          if (key === "sheet" && !val && rigEnabledCountForStyle(stageStyleId("output"))) {
            b.className = "tonal"; b.innerHTML = ICONS.make + "查看 3D";
            b.onclick = () => { stageStyle.animation = stageStyleId("output");
              refreshStyleOptions(); setStage("animation", "rig"); setAnimMethod("rig3d"); };
          } else if (key === "rig" && val && /\.glb$/i.test(val)) {
            b.className = "tonal"; b.innerHTML = ICONS.make + "查看";
            b.onclick = () => { setStage("animation", "rig"); setAnimMethod("rig3d"); };
          } else if (key === "rig" && val && val !== "rig") {
            b.className = "tonal"; b.innerHTML = ICONS.external + "開啟";
            b.onclick = () => window.open(val, "_blank", "noopener");
          } else if (key === "rig" && val) {
            b.className = "tonal"; b.innerHTML = ICONS.make + "查看";
            b.onclick = () => { setStage("animation", "rig"); setAnimMethod("rig3d"); };
          } else if (val && def.kind === "link") {
            b.className = "tonal"; b.innerHTML = ICONS.external + "開啟";
            b.onclick = () => window.open(val, "_blank", "noopener");
          } else if (val) {
            b.className = "tonal"; b.innerHTML = ICONS.download + "下載";
            b.onclick = () => downloadAsset(def);
          } else {
            b.className = "outlined"; b.innerHTML = ICONS.make + "去製作";
            b.onclick = () => {
              const targetStyle = stageStyleId("output");
              const target = key === "rig" ? "animation" : stageForAssetKey(key);
              stageStyle[target] = targetStyle;
              if (key.startsWith("viewSpread")) viewPose = "spread";
              else if (isViewFaceKey(key)) viewPose = "folded";
              syncViewPoseSeg(); refreshStyleOptions();
              if (variantIndexForStyle(targetStyle) < 0) {
                stageStyle.portrait = targetStyle; refreshStyleOptions();
                setStage("portrait", "portrait");
                setStatus("「" + styleLabelSafe(targetStyle) + "」尚無立繪：已帶目標風格到立繪階段，寫批註後按「送出製作」換風格重製，完成後再做「" + def.label + "」。", "err");
                return;
              }
              if (key === "rig") { setStage("animation", "rig"); setAnimMethod("rig3d");
                setStatus("外部 3D 綁骨（" + styleLabelSafe(targetStyle) + "）：開 Drive 資料夾上傳模型、勾選動作後送出製作。", "ok"); return; }
              setStage(target, key.startsWith("viewSpread")
                ? "view" + key.slice("viewSpread".length) : key);
              setStatus("已帶目標風格「" + styleLabelSafe(targetStyle) + "」到對應階段製作「" + def.label + "」。", "ok");
            };
          }
          row.appendChild(b);
          inner.appendChild(row);
        });
        if (!missing.length) {
          const dl = document.createElement("button");
          dl.type = "button"; dl.className = "filled dlAll";
          dl.innerHTML = ICONS.download + "下載全部資產";
          dl.onclick = () => {
            t.needs.filter(key => assetValue(key)).forEach((key, i) => {
              const def = ASSET_DEFS.find(a => a.key === key);
              if (def.kind !== "link") setTimeout(() => downloadAsset(def), i * 400);
            });
            setStatus("開始下載「" + t.label + "」資產（" + t.needs.length + " 項）。", "ok");
          };
          inner.appendChild(dl);
        }
      });
  });
}
function setProductView(on) {
  document.body.classList.toggle("productView", on);
  if (on) { if (annotating) setAnnotating(false); renderProduct(); }
  updateSteps();
}
sel.addEventListener("change", () => { renderProduct(); updateSummary(); });
/* 資產預覽（左舞台） */
let previewDef = null;
function previewAsset(def) {
  if (pendingStyleId && VARIANT_ASSET_KEYS.includes(def.key)) {
    showEmptyAsset(def.label + "・尚未製作",
      "「" + styleLabelSafe(pendingStyleId) + "」尚未製作，請先到立繪階段換風格重製。");
    return;
  }
  if (!assetValue(def.key)) {
    showEmptyAsset(def.label + "・尚未製作", "此資產尚未製作，點「去製作」跳回對應階段。");
    return;
  }
  hideEmptyAsset();
  if (def.key === "silhouette") {
    closeAssetPreview();
    view = "剪影"; renderTabs();
    return;
  }
  if (def.key === "sheet") {
    closeAssetPreview();
    view = ACTIONS[0]; action = 0; renderTabs();
    return;
  }
  previewDef = def;
  document.getElementById("assetDownload").style.display = "";
  const _pimg = document.getElementById("assetPreviewImg");
  const _psrc = assetValue(def.key);
  /* 同 src 但圖已破（CDN 傳播失敗快取）時，重新點頁籤要強制重載，不可因 src 相同不動作 */
  if ((_pimg.getAttribute("src") || "").split("?")[0] === _psrc.split("?")[0] &&
      _pimg.complete && !_pimg.naturalWidth && /^https?:/.test(_psrc)) {
    _pimg.__retryN = 0; _pimg.__retryFor = "";
    _pimg.src = _psrc + "?r=" + Date.now();
  } else _pimg.src = _psrc;
  document.getElementById("assetPreview").classList.add("show");
  document.getElementById("assetBarLabel").textContent =
    proj.name + "・" + assetKeyLabel(def.key) + "（" +
    currentStyle().label.replace(/[（(]預設[）)]/g, "") + "）";
  document.getElementById("assetClose").hidden = (stageId !== "output");
  document.getElementById("assetBar").classList.add("show");
}
function closeAssetPreview() {
  previewDef = null; assetBarStrokeMode = false;
  document.getElementById("assetPreview").classList.remove("show");
  document.getElementById("assetBar").classList.remove("show");
}
document.getElementById("assetClose").onclick = () => {
  assetBarStrokeMode = false; closeAssetPreview();
  if (mode === "edit") showAssetKey();
};
document.getElementById("assetDownload").onclick = () => {
  if (assetBarStrokeMode && strokesBelongHere()) {
    const url = compositeDataURL();
    if (url) triggerDownload(url, (proj ? proj.name : "annotated") + "-圈選.png");
    return;
  }
  if (previewDef) downloadAsset(previewDef);
};
function triggerDownload(href, name) {
  const a = document.createElement("a");
  a.href = href; a.download = name; a.click();
}
function downloadAsset(def) {
  const val = assetValue(def.key);
  if (!val) { setStatus("目前風格尚無「" + def.label + "」，無法下載。", "err"); return; }
  const base = proj.name + "-" + (def.key === "portrait" ? portraitKindDef().file
      : def.key === "depth" ? portraitKindDef().file + "-深度圖"
      : assetKeyLabel(def.key).replace(/[・／/]/g, "-")) +
    (stageId === "views" && def.key.startsWith("view") ? "-" + viewPoseLabel().replace("・", "-") : "");
  if (def.kind === "svg") {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + val.viewBox +
      '" width="' + val.width + '" height="' + val.height + '">' +
      '<path d="' + val.path + '" fill-rule="evenodd" fill="#2e5a4c" stroke="none" stroke-linejoin="round"/></svg>';
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    triggerDownload(url, base + ".svg");
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return;
  }
  if (def.ext === "png") {
    /* 統一轉 PNG 下載（印刷／建模工具相容） */
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => {
      const c = document.createElement("canvas");
      c.width = im.naturalWidth; c.height = im.naturalHeight;
      c.getContext("2d").drawImage(im, 0, 0);
      triggerDownload(c.toDataURL("image/png"), base + ".png");
    };
    im.src = val;
    return;
  }
  triggerDownload(val, base + "." + def.ext);
}
/* 視圖打包下載：前端產生 zip（STORE 不壓縮，PNG 本身已壓縮），
   合翅三面／展翅五面各轉 PNG 入包，檔名含專案與風格；預覽單張下載仍走 downloadAsset */
const _crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++)
    c = _crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function makeZipBlob(files) { /* files: [{name, bytes:Uint8Array}] */
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) |
    ((Math.floor(now.getSeconds() / 2)) & 31);
  const dosDate = (((now.getFullYear() - 1980) & 127) << 9) |
    (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
  files.forEach(f => {
    const nameBytes = enc.encode(f.name);
    const crc = crc32(f.bytes), size = f.bytes.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);            /* version needed */
    local.setUint16(6, 0x0800, true);        /* UTF-8 檔名 */
    local.setUint16(8, 0, true);             /* STORE */
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, f.bytes);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, dosTime, true);
    cen.setUint16(14, dosDate, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, size, true);
    cen.setUint32(24, size, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + size;
  });
  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)],
    { type: "application/zip" });
}
function imageToPngBytes(src) {
  return new Promise((resolve, reject) => {
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => {
      const c = document.createElement("canvas");
      c.width = im.naturalWidth; c.height = im.naturalHeight;
      c.getContext("2d").drawImage(im, 0, 0);
      c.toBlob(b => b ? b.arrayBuffer().then(ab => resolve(new Uint8Array(ab)))
                      : reject(new Error("png")), "image/png");
    };
    im.onerror = reject;
    im.src = src;
  });
}
function silhouetteSvgBytes(sil) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + sil.viewBox +
    '" width="' + sil.width + '" height="' + sil.height + '">' +
    '<path d="' + sil.path + '" fill-rule="evenodd" fill="#2e5a4c" stroke="none" stroke-linejoin="round"/></svg>';
  return new TextEncoder().encode(svg);
}
/* 全包清單：合翅三面＋展翅五面＋雙立繪，每項含圖/剪影/深度（有才入包，舊單張容錯） */
function allPackEntries(scope) {
  if (!proj || pendingStyleId) return [];
  const v = currentVariant() || {};
  const out = [];
  if (!scope || scope === "all") PORTRAIT_KINDS.forEach(k => {
    const e = portraitEntry(k.id, v);
    if (e.image) out.push({ path:"立繪/" + k.file + ".png", image:e.image });
    if (e.silhouette) out.push({ path:"立繪/" + k.file + "-剪影.svg", silhouette:e.silhouette });
    if (e.depth) out.push({ path:"立繪/" + k.file + "-深度圖.png", image:e.depth });
  });
  [["folded","合翅"],["spread","展翅"]].filter(([pose]) => !scope || scope === "all" || scope === pose)
    .forEach(([pose, poseLabel]) => {
    viewFaces(pose).forEach(f => {
      const e = viewEntry(f.side, v, pose);
      const base = poseLabel + "/" + poseLabel + "-" + f.label.replace(/\//g, "-");
      if (e.image) out.push({ path:base + ".png", image:e.image });
      if (e.silhouette) out.push({ path:base + "-剪影.svg", silhouette:e.silhouette });
      if (e.depth) out.push({ path:base + "-深度圖.png", image:e.depth });
    });
  });
  return out;
}
window.__allPackEntries = () => allPackEntries().map(e => e.path);
async function downloadViewsZip(scope) {
  if (!proj || pendingStyleId) { setStatus("目前風格尚未製作，沒有資產可打包下載。", "err"); return; }
  const entries = allPackEntries(scope || "all");
  if (!entries.length) { setStatus("尚無視圖或立繪可打包下載。", "err"); return; }
  const style = styleLabel((currentVariant() || {}).style || proj.style)
    .replace(/[（(]預設[）)]/g, "").trim();
  const scopeLabel = scope === "folded" ? "合翅視圖" : scope === "spread" ? "展翅視圖" : "視圖立繪全包";
  const base = proj.name + "-" + style + "-" + scopeLabel;
  try {
    const files = [];
    for (const e of entries)
      files.push({ name: base + "/" + e.path,
                   bytes: e.silhouette ? silhouetteSvgBytes(e.silhouette)
                                        : await imageToPngBytes(e.image) });
    const url = URL.createObjectURL(makeZipBlob(files));
    triggerDownload(url, base + ".zip");
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setStatus("已打包下載「" + base + ".zip」（共 " + files.length + " 檔）。", "ok");
  } catch (e) {
    setStatus("打包失敗，請改用預覽單張下載。", "err");
  }
}
/* 產製送單（深度灰階圖／視圖／動畫） */
function viewsProduceNote(pose) {
  const spread = (pose || viewPose) === "spread";
  const field = viewsField(pose);
  const faces = viewFaces(pose || viewPose);
  const faceList = faces.map(f => f.label).join("／");
  if (spread) return "展翅視圖生成順序（側圖先行）：先生成左/右圖定版（姿態/身體軸線/尾翅/比例基準），再以定版側圖為參考依序生成正圖／背圖／頂圖／底圖；嚴禁五面各憑想像生成，姿態以側圖為準。" +
  "【展翅綁骨版 pose=spread・空中展翅飛行五方向】鳥在空中展翅飛行、翅膀完全展開左右對稱平伸，與身體明確分離（翼根與軀幹之間留可辨識間隔、飛羽逐根分開不黏連），尾羽展開、雙腳自然收起或下垂；" +
  "尾翅一致性鎖定（五面同一隻個體，任一不符整組重製）：尾形/尾長/尾羽標記、翼形/翼展比例/飛羽標記依該物種 Wiki 形態鎖定五面一致，嚴禁各面尾長或標記不同；猛禽範本參數（翼展2.35倍、五指飛羽、尾六橫帶、白腰）僅適用猛禽，不可套用到其他物種。QC須做五面尾與翼尖放大並排對照。" +
  "相機高度規格（所有鳥適用）：正圖/背圖/左/右圖相機與鳥同高度水平正對、elevation 0度；頂圖垂直俯視90度；底圖垂直仰視。QC查仰/俯角跡象：正圖露腹下或腳底＝仰角不合格，背圖露完整背部或翼面＝俯角不合格，任一不符重製該面。" +
  "五視角定義（相機位置決定畫面，嚴禁把正圖/背圖畫成俯視或仰視的長身體）：正圖＝相機與鳥同高度在鳥正圖水平正對（elevation 0度）、鳥朝相機飛來，雙翼水平成薄刃，不可仰角露腹下/腳底，臉朝鏡頭雙眼喙可見、雙翼水平展開，身體強烈透視縮短而緊湊，尾沿身體軸線水平向後延伸、被身體遮住，至多白尾尖在腹下中央微露，嚴禁尾下垂如降落；" +
  "背圖＝相機與鳥同高度在鳥背圖水平正對（elevation 0度）、鳥背對相機飛離，雙翼水平成薄刃，不可俯角露完整背部/翼面，雙翼水平展開、身體同樣透視縮短緊湊、不露臉、頭小且多被身體遮住，尾沿身體軸線水平朝相機延伸、強烈透視縮短成中央前景的緊湊扇形（尾形標記與側圖一致），嚴禁尾下垂成垂直長條，絕不可畫成長條垂直背部；正圖與背圖的區別只在看臉與看尾扇前景，兩者都不是俯仰視。" +
  "頂圖＝相機頂圖垂直俯視90度，完整背部與全翼展，頭朝畫面上方、白腰與完整長尾朝下，頭到尾整隻齊全不可缺下半；底圖＝相機底圖垂直仰視，完整腹面與全翼展、頭朝上、完整尾朝下；" +
  "左/右圖相機與鳥同高度水平、頭與身體同方向、喙朝身體前方、不轉頭不回望，一翼展開不遮身體；不要俯衝、不要拍翅動態模糊，目的是給 3D 工具生成翅膀與身體分離、可綁骨的模型。" +
  "柔和立體塑形（不要平面立繪式塗色）：上方漫射光，明暗只表現形體轉折——胸腹圓弧、翅膀疊層、頭頸轉折；無投影、無強高光、羽色標記保持清晰，五面光影方向與強度一致，給 3D 工具深度線索又不把假陰影烘進貼圖。立繪維持平面手繪感，只有視圖加塑形。" +
  "白或透明底。製作端先定版左/右圖、再依側圖生成其餘四面，分別回填 viewsSpread.front／viewsSpread.back／viewsSpread.top／viewsSpread.bottom／viewsSpread.side 的 image；QC五面身體軸線與尾姿須與側圖一致（水平飛行、尾不下垂），不一致重製該面；" +
  "裁切後每面自動延伸產生剪影與深度圖（tools/silhouette.py＋tools/depthmap.py），回填 viewsSpread 各面 silhouette／depth。";
  return "合翅視圖生成順序（側圖先行）：先生成左/右圖定版（站姿/身體軸線/尾角/比例基準），再以定版側圖為參考生成正圖／背圖；同風格、同個體、同比例、同一基準線，姿態以側圖為準。" +
  "【合翅列印版 pose=folded】翅膀收摺貼身、站立姿勢，目的是給 3D 工具生成站立列印公仔。" +
  "工程圖中性姿勢（給 3D 工具讀）：左/右圖相機與鳥同高度水平、頭與身體同方向、喙朝身體前方、不轉頭不回望；正圖頭正中朝前、身體左右對稱；背圖頭背對鏡頭、不露臉。" +
  "柔和立體塑形（不要平面立繪式塗色）：上方漫射光，明暗只表現形體轉折——胸腹圓弧、翅膀疊層、頭頸轉折；無投影、無強高光、羽色標記保持清晰，三面光影方向與強度一致，給 3D 工具深度線索又不把假陰影烘進貼圖。立繪維持平面手繪感，只有視圖加塑形。" +
  "白或透明底。製作端先定版左/右圖、再依側圖生成正圖/背圖，分別回填 views.front／views.back／views.side 的 image；QC三面站姿/尾角/基準線須與側圖一致（背圖尾角與側圖相同、尾尖高度一致，不得垂到地面），不一致重製該面；" +
  "裁切後每面自動延伸產生剪影與深度圖（tools/silhouette.py＋tools/depthmap.py），回填 views 各面 silhouette／depth。";
}
const VIEWS_PRODUCE_NOTE = viewsProduceNote("folded");
function annoMatchesProduceDef(def) {
  return def.key === "views"
    ? isViewFaceKey(annoAssetKey)
    : annoAssetKey === def.key;
}
function buildProduceMetadata(def) {
  const v = currentVariant() || {};
  const st = STYLES.find(x => x.id === v.style) || currentStyle();
  return {
    project: proj.name,
    base_project: proj.name,
    type: def.produceType,
    asset: def.key,
    variant_style: pendingStyleId || v.style || proj.style,
    style: { id: st.id, label: st.label, form: st.form, medium: st.medium, prompt: st.prompt },
    species: proj.species || undefined,
    views_reference: def.key === "sheet" ? viewsReferenceMetadata() : undefined,
    pose: def.key === "views" ? viewPose : undefined,
    views_layout: def.key === "views" ? {
      pose: viewPose, pose_label: viewPoseLabel(),
      single_image: true, order: viewFaces().map(f => f.side),
      faces: viewFaces().map(f => ({ side: f.side, label: f.label })),
      arrangement: "horizontal", crop_gap: "每面之間留足裁切間隙，純色背景分隔",
      crop_to: viewFaces().map(f => viewsField() + "." + f.side + ".image"),
      neutral_pose: viewPose === "spread"
        ? "展翅綁骨版五視角（相機高度規格，所有鳥適用）：正圖/背圖/左/右圖相機與鳥同高度水平正對 elevation 0度；頂圖垂直俯視90度；底圖垂直仰視。生成順序側圖先行：先左/右圖定版再依側圖生成其餘四面。正圖臉雙眼喙可見、身體透視縮短緊湊、雙翼水平薄刃、尾水平向後被身體遮住至多露白尾尖，禁尾下垂、禁仰角露腹下/腳底、禁長條垂直身體；背圖不露臉頭小被遮、身體透視縮短、雙翼水平薄刃、尾水平朝相機透視縮短成中央扇形，禁尾下垂、禁俯角露完整背部/翼面、禁長條垂直背部；頂圖完整背部全翼展、頭朝上完整尾朝下，整隻齊全不可缺半；底圖完整腹面全翼展、頭朝上完整尾朝下；左/右圖水平頭朝前不回望。尾翅規格依物種 Wiki 鎖定五面一致，猛禽範本參數不套其他物種。翅膀完全展開與身體分離、飛羽分開、不要俯衝或拍翅動態。QC逐面對照側圖身體軸線/尾姿並查仰/俯角跡象，任一不符重製"
        : "合翅列印版中性姿勢（生成順序側圖先行：先左/右圖定版再依側圖生成正圖/背圖）：翅膀收摺貼身站立；左/右圖相機與鳥同高度水平、頭與身體同方向、喙朝身體前方、不轉頭不回望；正圖頭正中朝前、身體對稱；背圖頭背對鏡頭、不露臉、尾角與尾尖高度與側圖一致不得垂到地面；三面同站姿同基準線",
      volumetric: "柔和立體塑形：上方漫射光、明暗只表現形體轉折（胸腹圓弧/翅膀疊層/頭頸轉折）、無投影無強高光、羽色標記清晰、各面光影一致；立繪維持平面手繪感",
      derived: "裁切後每面自動衍生剪影+深度圖，回填 " + viewsField() + ".<面>.silhouette/depth" } : undefined,
    note: "產製「" + def.label + "」（" + def.use + "）。" +
      (def.key === "views" ? viewsProduceNote() : "") +
      (def.key === "sheet" ? viewsReferenceNote() : "") +
      "形態正確性最重要：製作前上網搜 Wiki 比對" +
      (proj.species && proj.species.scientific ? " " + proj.species.scientific : "") +
      " 形態特徵，核對結果填回專案 species 欄位。" +
      (document.getElementById("note").value.trim()
        ? "\n使用者批註：" + document.getElementById("note").value.trim() : ""),
    actions: def.key === "sheet"
      ? [...checksBox.querySelectorAll("input:checked")].map(i => i.value) : [],
    originals: originalsMetadata(),
    stroke_count: (annoMatchesProduceDef(def) && strokesBelongHere()) ? strokes.length : 0,
    annotation_base: (annoMatchesProduceDef(def) && strokesBelongHere()) ? "portrait" : undefined,
    annotation_instruction: (annoMatchesProduceDef(def) && strokesBelongHere())
      ? "附圖第一張為立繪底圖圈選批註（說明「" + def.label + "」要注意的形態／需求），第二張為乾淨立繪圖；製作時依圈選與使用者批註執行，形態特徵查 Wiki 核對。"
      : undefined,
    submitted_at: new Date().toISOString()
  };
}
window.__originalsMetadata = () => originalsMetadata();
window.__loadFiles = files => loadFiles(files);
window.__buildProduceMetadata = key => {
  if (key === "views") return buildProduceMetadata({ key: "views",
    label: "視圖（" + viewPoseLabel() + "）",
    use: viewFaces().map(f => f.label).join("／") + viewFaces().length + "面同一張圖・" +
      (viewPose === "spread" ? "展翅綁骨 3D 模型" : "合翅列印 3D 模型"),
    produceType: "製作視圖" });
  const def = ASSET_DEFS.find(a => a.key === key);
  return def ? buildProduceMetadata(def) : null;
};
async function produceAsset(def, btn) {
  if (!proj) return;
  const metadata = buildProduceMetadata(def);
  /* 附圖：有立繪底圖圈選時，第一張圈選合成、第二張乾淨立繪；無圈選只附乾淨立繪 */
  const im = new Image(); im.crossOrigin = "anonymous";
  await new Promise(res => { im.onload = res; im.onerror = res;
    im.src = assetValue("portrait"); });
  let cleanUrl = "";
  if (im.naturalWidth) {
    const c = document.createElement("canvas");
    c.width = im.naturalWidth; c.height = im.naturalHeight;
    const x = c.getContext("2d");
    x.fillStyle = "#f3ecd9"; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(im, 0, 0);
    cleanUrl = c.toDataURL("image/png");
  }
  const annotated = (annoMatchesProduceDef(def) && strokesBelongHere())
    ? compositeDataURL() : null;
  const viewsExtra = def.key === "sheet" ? await viewsReferenceExtras() : [];
  if (annotated && cleanUrl) {
    await submitOrder(metadata, annotated, btn,
      [{ image_base64: cleanUrl.split(",")[1] || "", name: "portrait.png",
         role: "portrait", kind: "portrait" }].concat(
        sessionOriginals.map(o => ({ image_base64: (o.dataUrl || "").split(",")[1] || "",
          name: o.name, role: o.role, kind: "original" })), viewsExtra));
  } else {
    await submitOrder(metadata, cleanUrl || compositeDataURL(), btn,
      viewsExtra.length ? viewsExtra.concat(sessionOriginalExtras()) : undefined);
  }
  renderProduct();
}
renderProduct();
setAssetType("portrait");
sessionOriginals = bgRestore();
renderOrigThumbs();

/* ---------- 說明彈窗（i 圖示，hover / 點按） ---------- */
const infoPop = document.getElementById("infoPop");
window.__infoFor = null;
function appendTipText(parent, str) {
  const parts = str.split(/(「[^」]+」)/g);
  parts.forEach(part => {
    if (!part) return;
    if (part.startsWith("「") && part.endsWith("」")) {
      const sp = document.createElement("span");
      sp.className = "tipHl";
      sp.textContent = part;
      parent.appendChild(sp);
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  });
}
function renderInfoBody(container, raw) {
  container.innerHTML = "";
  const lines = String(raw || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return;
  const list = document.createElement("div");
  list.className = "tipList";
  lines.forEach(line => {
    const numM = line.match(/^(\d+)\.\s*(.+)$/);
    const bulM = line.match(/^•\s*(.+)$/);
    if (numM || bulM) {
      const row = document.createElement("div");
      row.className = "tipRow";
      const mark = document.createElement("span");
      if (numM) { mark.className = "tipNum"; mark.textContent = numM[1]; }
      else { mark.className = "tipBullet"; mark.textContent = "•"; }
      row.appendChild(mark);
      const body = numM ? numM[2] : bulM[1];
      const textWrap = document.createElement("span");
      textWrap.className = "tipText";
      const tagM = body.match(/^([^：]{1,10})：(.+)$/);
      if (tagM) {
        if (/^(目前狀態|目前風格|狀態)$/.test(tagM[1])) row.classList.add("is-warn");
        const tag = document.createElement("span");
        tag.className = "tipTag";
        tag.textContent = tagM[1];
        textWrap.appendChild(tag);
        appendTipText(textWrap, tagM[2]);
      } else {
        appendTipText(textWrap, body);
      }
      row.appendChild(textWrap);
      list.appendChild(row);
    } else {
      const plain = document.createElement("div");
      plain.className = "tipPlain";
      const tagM = line.match(/^([^：]{1,10})：(.+)$/);
      if (tagM) {
        if (/^(目前狀態|目前風格|狀態)$/.test(tagM[1])) plain.classList.add("is-warn");
        const tag = document.createElement("span");
        tag.className = "tipTag";
        tag.textContent = tagM[1];
        plain.appendChild(tag);
        appendTipText(plain, tagM[2]);
      } else {
        appendTipText(plain, line);
      }
      list.appendChild(plain);
    }
  });
  container.appendChild(list);
}
function showInfo(btn) {
  window.__infoFor = btn;
  infoPop.querySelector("h3").textContent = btn.dataset.title || "說明";
  renderInfoBody(infoPop.querySelector("p"), btn.dataset.body || "");
  infoPop.classList.add("show");
  btn.setAttribute("aria-expanded", "true");
  const r = btn.getBoundingClientRect();
  const pw = infoPop.offsetWidth, ph = infoPop.offsetHeight;
  let x = Math.min(Math.max(12, r.left + r.width / 2 - pw / 2), innerWidth - pw - 12);
  let y = r.bottom + 10;
  if (y + ph > innerHeight - 12) y = Math.max(12, r.top - ph - 10);
  infoPop.style.left = x + "px"; infoPop.style.top = y + "px";
}
function hideInfo() {
  if (window.__infoFor) window.__infoFor.setAttribute("aria-expanded", "false");
  window.__infoFor = null;
  infoPop.classList.remove("show");
}
/* 事件委派：動態產生的 i（折疊列／資產列）也適用 */
document.addEventListener("mouseover", e => {
  const btn = e.target.closest && e.target.closest(".infoBtn");
  if (btn && window.__infoFor !== btn) showInfo(btn);
});
document.addEventListener("mouseout", e => {
  const btn = e.target.closest && e.target.closest(".infoBtn");
  if (btn && !btn.dataset.pinned && !(e.relatedTarget && btn.contains(e.relatedTarget))) hideInfo();
});
document.addEventListener("focusin", e => {
  const btn = e.target.closest && e.target.closest(".infoBtn");
  if (btn) showInfo(btn);
});
document.addEventListener("focusout", e => {
  const btn = e.target.closest && e.target.closest(".infoBtn");
  if (btn && !btn.dataset.pinned) hideInfo();
});
document.addEventListener("click", e => {
  const btn = e.target.closest && e.target.closest(".infoBtn");
  if (!btn) return;
  e.preventDefault(); e.stopPropagation();
  if (btn.dataset.pinned) { delete btn.dataset.pinned; hideInfo(); }
  else {
    document.querySelectorAll(".infoBtn").forEach(x => delete x.dataset.pinned);
    btn.dataset.pinned = "1"; showInfo(btn);
  }
}, true);
document.addEventListener("click", e => {
  if (!infoPop.contains(e.target)) {
    document.querySelectorAll(".infoBtn").forEach(x => delete x.dataset.pinned);
    hideInfo();
  }
});
document.addEventListener("keydown", e => { if (e.key === "Escape") hideInfo(); });
document.getElementById("infoPopClose").onclick = () => {
  document.querySelectorAll(".infoBtn").forEach(x => delete x.dataset.pinned);
  hideInfo();
};
addEventListener("resize", hideInfo);
