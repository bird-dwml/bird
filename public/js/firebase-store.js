/* ===== Firebase Firestore 唯讀載入 + bird-assets jsDelivr CDN 整合 ===== */
(function () {
  "use strict";
  const FIREBASE_CONFIG = {
    projectId: "bird-dwml-studio",
    appId: "1:1059872672227:web:182d65298d6393082ff8d6",
    apiKey: "AIzaSyDXKc3XXEUHwRIbH-nO43CzqImOJLw2DwQ",
    authDomain: "bird-dwml-studio.firebaseapp.com",
  };
  const CDN_BASE = "https://cdn.jsdelivr.net/gh/bird-dwml/bird-assets@main/";

  function resolveAssetUrl(u) {
    if (typeof u !== "string" || !u) return u;
    /* jsDelivr 釘版 SHA 新檔傳播延遲會回 403（黑鳶合翅 2026-12-29），
       @main 較早可達；資產路徑本身即版本化命名，統一改走 @main。 */
    const pinned = u.match(/^https:\/\/cdn\.jsdelivr\.net\/gh\/bird-dwml\/bird-assets@[0-9a-f]{7,40}\/(.+)$/);
    if (pinned) return CDN_BASE + pinned[1];
    if (/^(https?:|data:|blob:)/.test(u)) return u;
    if (u.startsWith("assets/harrier-rig-spread.glb"))
      return CDN_BASE + "projects/harrier/variants/natural-history/animation/rig-spread.glb";
    if (u.startsWith("assets/harrier/")) {
      const f = u.slice("assets/harrier/".length);
      if (/^original\d*\.webp$/.test(f)) return CDN_BASE + "projects/harrier/originals/" + f;
      if (f === "portrait.webp" || f === "depth.webp")
        return CDN_BASE + "projects/harrier/variants/natural-history/portrait/" + f;
      if (f.startsWith("view-"))
        return CDN_BASE + "projects/harrier/variants/natural-history/views-folded/" + f.slice(5);
      if (f.startsWith("viewspread-"))
        return CDN_BASE + "projects/harrier/variants/natural-history/views-spread/" + f.slice(11);
      return CDN_BASE + "projects/harrier/" + f;
    }
    if (u.startsWith("bird-assets:")) return CDN_BASE + u.slice("bird-assets:".length);
    return u;
  }

  function normalizeProjectUrls(p) {
    if (!p || typeof p !== "object") return p;
    if (p.portrait) p.portrait = resolveAssetUrl(p.portrait);
    if (p.depth) p.depth = resolveAssetUrl(p.depth);
    const normPortraits = portraits => {
      if (!portraits || typeof portraits !== "object") return;
      Object.values(portraits).forEach(e => {
        if (!e || typeof e !== "object") return;
        if (e.image) e.image = resolveAssetUrl(e.image);
        if (e.depth) e.depth = resolveAssetUrl(e.depth);
      });
    };
    normPortraits(p.portraits);
    if (p.original) p.original = resolveAssetUrl(p.original);
    if (p.sheet) p.sheet = resolveAssetUrl(p.sheet);
    if (Array.isArray(p.originals)) {
      p.originals.forEach(o => {
        if (o && o.src) o.src = resolveAssetUrl(o.src);
        if (o && o.url) o.url = resolveAssetUrl(o.url);
      });
    }
    const normRig = r => {
      if (!r || typeof r !== "object") return;
      if (r.glb) r.glb = resolveAssetUrl(r.glb);
      if (Array.isArray(r.versions)) r.versions.forEach(v => { if (v && v.glb) v.glb = resolveAssetUrl(v.glb); });
    };
    normRig(p.rig);
    if (Array.isArray(p.variants)) {
      p.variants.forEach(v => {
        if (!v) return;
        if (v.portrait) v.portrait = resolveAssetUrl(v.portrait);
        normPortraits(v.portraits);
        if (v.depth) v.depth = resolveAssetUrl(v.depth);
        if (v.sheet) v.sheet = resolveAssetUrl(v.sheet);
        normRig(v.rig);
        [v.views, v.viewsSpread].forEach(group => {
          if (!group || typeof group !== "object") return;
          Object.values(group).forEach(face => {
            if (!face || typeof face !== "object") return;
            if (face.image) face.image = resolveAssetUrl(face.image);
            if (face.depth) face.depth = resolveAssetUrl(face.depth);
          });
        });
      });
    }
    return p;
  }

  if (Array.isArray(window.PROJECTS)) {
    window.PROJECTS.forEach(normalizeProjectUrls);
  }

  let dbPromise = null;
  function getDb() {
    if (dbPromise) return dbPromise;
    dbPromise = Promise.all([
      import("https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js"),
    ]).then(([appMod, fsMod]) => {
      const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
      return { db: fsMod.getFirestore(app), fsMod };
    }).catch(() => null);
    return dbPromise;
  }

  /* 回傳約定：陣列（含空陣列）= 讀取成功，呼叫端信任結果（清空就是清空）；
     null = 讀取失敗，呼叫端才可用種子 fallback。 */
  async function fetchFirestoreProjects() {
    const ctx = await getDb();
    if (!ctx) return null;
    try {
      const snap = await ctx.fsMod.getDocs(ctx.fsMod.collection(ctx.db, "projects"));
      if (snap.empty) return [];
      const list = [];
      snap.forEach(doc => {
        const d = doc.data() || {};
        d.__docId = doc.id;
        list.push(normalizeProjectUrls(d));
      });
      return list.sort((a, b) => Date.parse(b.updated_at || 0) - Date.parse(a.updated_at || 0));
    } catch (e) {
      return null;
    }
  }

  async function fetchFirestoreProject(docId) {
    const ctx = await getDb();
    if (!ctx) return null;
    try {
      const snap = await ctx.fsMod.getDoc(ctx.fsMod.doc(ctx.db, "projects", docId));
      if (!snap.exists()) return null;
      const d = snap.data() || {};
      d.__docId = snap.id;
      return normalizeProjectUrls(d);
    } catch (e) {
      return null;
    }
  }

  window.__birdStore = {
    projectId: FIREBASE_CONFIG.projectId,
    cdnBase: CDN_BASE,
    resolveAssetUrl,
    normalizeProjectUrls,
    fetchFirestoreProjects,
    fetchFirestoreProject,
  };
})();
