import { createSign } from "node:crypto";

let cachedAuth = { token: "", exp: 0, projectId: "" };

function parseServiceAccount() {
  const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
  } catch (e) {
    return null;
  }
}

export function hasFirestore() {
  return !!parseServiceAccount();
}

function b64url(input) {
  return Buffer.from(input).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function getAccessToken() {
  const sa = parseServiceAccount();
  if (!sa || !sa.client_email || !sa.private_key || !sa.project_id) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT 格式不完整");
  }
  const now = Math.floor(Date.now() / 1000);
  if (cachedAuth.token && cachedAuth.exp - 60 > now && cachedAuth.projectId === sa.project_id) {
    return cachedAuth;
  }
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const signer = createSign("RSA-SHA256");
  signer.update(header + "." + claim);
  const sig = signer.sign(sa.private_key, "base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" +
      encodeURIComponent(header + "." + claim + "." + sig),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error("Firebase OAuth2 取得權杖失敗：" + (data.error_description || data.error || res.status));
  }
  cachedAuth = { token: data.access_token, exp: now + (Number(data.expires_in) || 3600), projectId: sa.project_id };
  return cachedAuth;
}

export function encodeFsVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeFsVal) } };
  if (typeof v === "object") {
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) fields[k] = encodeFsVal(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

export function decodeFsVal(v) {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("stringValue" in v) return v.stringValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeFsVal);
  if ("mapValue" in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = decodeFsVal(val);
    return out;
  }
  return null;
}

function decodeDoc(doc) {
  const out = {};
  for (const [k, val] of Object.entries((doc && doc.fields) || {})) out[k] = decodeFsVal(val);
  out.__docId = doc && doc.name ? doc.name.split("/").pop() : "";
  return out;
}

async function fsFetch(path, options = {}) {
  const { token, projectId } = await getAccessToken();
  const base = "https://firestore.googleapis.com/v1/projects/" + projectId + "/databases/(default)/documents";
  const res = await fetch(base + path, {
    ...options,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error("Firestore " + path + " 失敗（HTTP " + res.status + "）：" + (data.error?.message || "unknown"));
  }
  return data;
}

export async function fsFindProjectByName(name) {
  const res = await fsFetch("/projects?pageSize=100");
  const docs = (res && res.documents) || [];
  for (const d of docs) {
    const obj = decodeDoc(d);
    if (obj.name === name) return obj;
  }
  return null;
}

/* 依 docId 直接讀專案；不存在回 null（與讀取失敗 throw 區分） */
export async function fsGetProjectById(docId) {
  try {
    const doc = await fsFetch("/projects/" + encodeURIComponent(docId));
    return decodeDoc(doc);
  } catch (e) {
    if (String(e.message || "").includes("HTTP 404")) return null;
    throw e;
  }
}

export async function fsListProjects() {
  const res = await fsFetch("/projects?pageSize=100");
  return ((res && res.documents) || []).map(decodeDoc)
    .sort((a, b) => Date.parse(b.updated_at || 0) - Date.parse(a.updated_at || 0));
}

/* 製作端讀製作單：jobs 僅 server 可讀，經 maker endpoint 轉交。
   status 有給時前端過濾（量小，不建 composite index），新到舊排序。 */
export async function fsListJobs(limit = 50, status = "") {
  const n = Math.min(100, Math.max(1, Number(limit) || 50));
  const res = await fsFetch("/jobs?pageSize=100");
  let list = ((res && res.documents) || []).map(decodeDoc);
  if (status) list = list.filter(j => j.status === status);
  list.sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  return list.slice(0, n);
}

/* Partial patch：updateMask 只寫有給的頂層欄位，未給欄位保留原值。
   值為 null 的欄位會寫成 Firestore null（例如 rig 清空），不是刪欄位。 */
export async function fsPatchProject(docId, obj) {
  const fields = {};
  for (const [k, val] of Object.entries(obj)) {
    if (k === "__docId" || val === undefined) continue;
    fields[k] = encodeFsVal(val);
  }
  const mask = Object.keys(fields)
    .map(k => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&");
  return fsFetch("/projects/" + encodeURIComponent(docId) + (mask ? "?" + mask : ""), {
    method: "PATCH",
    body: JSON.stringify({ fields }),
  });
}

export async function fsSaveProject(docId, obj) {
  const fields = {};
  for (const [k, val] of Object.entries(obj)) {
    if (k === "__docId" || val === undefined) continue;
    fields[k] = encodeFsVal(val);
  }
  return fsFetch("/projects/" + encodeURIComponent(docId), {
    method: "PATCH",
    body: JSON.stringify({ fields }),
  });
}

export async function fsSaveJob(jobId, obj) {
  const fields = {};
  for (const [k, val] of Object.entries(obj)) {
    if (val === undefined) continue;
    fields[k] = encodeFsVal(val);
  }
  return fsFetch("/jobs/" + encodeURIComponent(jobId), {
    method: "PATCH",
    body: JSON.stringify({ fields }),
  });
}

export async function fsDeleteProject(docId) {
  return fsFetch("/projects/" + encodeURIComponent(docId), { method: "DELETE" });
}

function clearAssetInDoc(doc, meta) {
  const casc = meta.cascade !== false;
  const scope = meta.scope || "asset";
  if (scope === "original") {
    const origs = Array.isArray(doc.originals) ? doc.originals : [];
    const fp = meta.original_src_fingerprint || "";
    const filtered = origs.filter((o, idx) => {
      const s = typeof o === "string" ? o : (o && (o.src || o.url)) || "";
      if (fp && s.slice(-48) === fp) return false;
      if (!fp && typeof meta.original_index === "number" && idx === meta.original_index) return false;
      return true;
    });
    doc.originals = filtered;
    const first = filtered[0];
    doc.original = first ? (typeof first === "string" ? first : (first.src || first.url || "")) : "";
    return;
  }
  const variants = Array.isArray(doc.variants) ? doc.variants : [];
  const v = variants.find(x => x && x.style === meta.variant_style) || variants[0];
  if (!v && scope !== "animation") return;
  const clearViews = (derivedToo, pose) => {
    const field = pose === "spread" ? "viewsSpread" : "views";
    if (!v[field]) return;
    for (const sd of Object.keys(v[field])) {
      const e = v[field][sd];
      if (typeof e === "string") v[field][sd] = derivedToo ? "" : { image: "", silhouette: null, depth: "" };
      else if (e && typeof e === "object") {
        e.image = "";
        if (derivedToo) { e.silhouette = null; e.depth = ""; }
      }
    }
  };
  if (scope === "variant") {
    if (casc) {
      v.portrait = ""; v.portraits = {}; v.silhouette = null; v.depth = "";
      clearViews(true, "folded"); clearViews(true, "spread");
      v.sheet = ""; v.rig = null; v.qr = { url: "", status: "規劃中" };
      if (v.style === doc.style) { doc.sheet = ""; doc.rig = null; doc.qr = { url: "", status: "規劃中" }; }
    } else {
      v.portrait = "";
      if (v.portraits && v.portraits.foldedFront45)
        v.portraits.foldedFront45 = { image: "", silhouette: null, depth: "" };
    }
    if (variants[0] === v && !v.portrait) { doc.portrait = ""; if (casc) doc.silhouette = null; }
  } else if (scope === "views") {
    clearViews(casc, meta.pose || "folded");
  } else if (scope === "animation" && v) {
    v.sheet = ""; v.rig = null;
    if (v.style === doc.style) { doc.sheet = ""; doc.rig = null; }
    if (casc) {
      v.qr = { url: "", status: "規劃中" };
      if (v.style === doc.style) doc.qr = { url: "", status: "規劃中" };
    }
  } else if (scope === "asset" && v) {
    const k = meta.asset || "";
    if (k === "portraitSpreadSide45" || k === "portraitFoldedFront45") {
      const kind = k === "portraitSpreadSide45" ? "spreadSide45" : "foldedFront45";
      if (!v.portraits) v.portraits = {};
      const e = v.portraits[kind] || {}; e.image = "";
      if (casc) { e.silhouette = null; e.depth = ""; }
      v.portraits[kind] = e;
      if (kind === "foldedFront45") { v.portrait = ""; if (casc) { v.silhouette = null; v.depth = ""; } }
    }
    else if (k === "silhouette") { v.silhouette = null; if (v.portraits && v.portraits.foldedFront45) v.portraits.foldedFront45.silhouette = null; if (variants[0] === v) doc.silhouette = null; }
    else if (k === "depth") { v.depth = ""; if (v.portraits && v.portraits.foldedFront45) v.portraits.foldedFront45.depth = ""; }
    else if (k === "qr") { v.qr = { url: "", status: "規劃中" }; if (v.style === doc.style) doc.qr = { url: "", status: "規劃中" }; }
    else if (k === "sheet") { v.sheet = ""; if (v.style === doc.style) doc.sheet = ""; }
    else if (k === "rig") { v.rig = null; if (v.style === doc.style) doc.rig = null; }
    else if (/^view(Front|Back|Top|Bottom|Side)(Silhouette|Depth)?$/.test(k)) {
      const side = k.includes("Front") ? "front" : k.includes("Back") ? "back" : k.includes("Top") ? "top" : k.includes("Bottom") ? "bottom" : "side";
      const field = meta.pose === "spread" ? "viewsSpread" : "views";
      const e = v[field] && v[field][side];
      if (e && typeof e === "object") {
        if (k.endsWith("Silhouette")) e.silhouette = null;
        else if (k.endsWith("Depth")) e.depth = "";
        else { e.image = ""; if (casc) { e.silhouette = null; e.depth = ""; } }
      } else if (typeof e === "string") {
        v[field][side] = casc ? "" : { image: "", silhouette: null, depth: "" };
      }
    }
  }
}

export function collectAssetRepoPaths(obj, assetsOwner, assetsRepo) {
  const out = new Set();
  const prefix = "https://cdn.jsdelivr.net/gh/" + assetsOwner + "/" + assetsRepo + "@";
  const walk = v => {
    if (!v) return;
    if (typeof v === "string") {
      if (v.startsWith(prefix)) {
        const rest = v.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash > 0) out.add(rest.slice(slash + 1).split("?")[0]);
      }
      return;
    }
    if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(obj);
  return out;
}

export function applyDeleteOrderToProjectDoc(doc, meta, randFn, assetsOwner = "bird-dwml", assetsRepo = "bird-assets") {
  const nowIso = new Date().toISOString();
  if (meta.type === "刪除專案") {
    return { action: "delete", deletePaths: [...collectAssetRepoPaths(doc, assetsOwner, assetsRepo)] };
  }
  if (meta.type === "移至回收筒") {
    if (meta.scope === "project") {
      doc.trashed = true;
      doc.trash_id = meta.trash_id || randFn(8);
      doc.deleted_at = meta.deleted_at || nowIso;
    } else {
      const list = Array.isArray(doc.trashed_assets) ? doc.trashed_assets : [];
      const tid = meta.trash_id || randFn(8);
      if (!list.some(t => t && t.trash_id === tid)) {
        list.push({
          trashed: true,
          scope: meta.scope || "asset",
          stage: meta.stage || "",
          asset: meta.asset || "",
          pose: meta.pose || "",
          variant_style: meta.variant_style || "",
          cascade: meta.cascade !== false,
          orphan_downstream: !!meta.orphan_downstream,
          trash_id: tid,
          deleted_at: meta.deleted_at || nowIso,
          ...(typeof meta.original_index === "number" ? { original_index: meta.original_index } : {}),
          ...(meta.original_src_fingerprint ? { original_src_fingerprint: meta.original_src_fingerprint } : {}),
          ...(meta.original_label ? { original_label: meta.original_label } : {}),
        });
      }
      doc.trashed_assets = list;
    }
    doc.updated_at = nowIso;
    return { action: "save" };
  }
  if (meta.type === "還原") {
    if (meta.scope === "project") {
      delete doc.trashed;
      delete doc.trash_id;
      delete doc.deleted_at;
    } else if (Array.isArray(doc.trashed_assets)) {
      doc.trashed_assets = doc.trashed_assets.filter(t => t && t.trash_id !== meta.trash_id);
    }
    doc.updated_at = nowIso;
    return { action: "save" };
  }
  if (meta.type === "刪除產出") {
    const before = collectAssetRepoPaths(doc, assetsOwner, assetsRepo);
    if (Array.isArray(doc.trashed_assets) && meta.trash_id) {
      doc.trashed_assets = doc.trashed_assets.filter(t => t && t.trash_id !== meta.trash_id);
    }
    clearAssetInDoc(doc, meta);
    const after = collectAssetRepoPaths(doc, assetsOwner, assetsRepo);
    const deletePaths = [...before].filter(p => !after.has(p));
    doc.updated_at = nowIso;
    return { action: "save", deletePaths };
  }
  return { action: "none" };
}

export const PURGE_THRESHOLD = 100;

export async function fsGetPurgeQueue() {
  try {
    const doc = await fsFetch("/meta/purge_queue");
    const obj = decodeDoc(doc);
    return Array.isArray(obj.paths) ? obj.paths.filter(p => typeof p === "string" && p) : [];
  } catch (e) {
    if (String(e.message || "").includes("HTTP 404")) return [];
    throw e;
  }
}

export async function fsSavePurgeQueue(paths) {
  const clean = [...new Set((paths || []).filter(p => typeof p === "string" && p))];
  return fsFetch("/meta/purge_queue", {
    method: "PATCH",
    body: JSON.stringify({
      fields: {
        paths: encodeFsVal(clean),
        count: encodeFsVal(clean.length),
        updated_at: encodeFsVal(new Date().toISOString()),
      },
    }),
  });
}

/* 完成通知：依 jobId 讀單一 job；不存在回 null */
export async function fsGetJob(jobId) {
  try {
    const doc = await fsFetch("/jobs/" + encodeURIComponent(jobId));
    return decodeDoc(doc);
  } catch (e) {
    if (String(e.message || "").includes("HTTP 404")) return null;
    throw e;
  }
}

/* Partial patch job（updateMask 只寫有給欄位） */
export async function fsPatchJob(jobId, obj) {
  const fields = {};
  for (const [k, val] of Object.entries(obj)) {
    if (k === "__docId" || val === undefined) continue;
    fields[k] = encodeFsVal(val);
  }
  const mask = Object.keys(fields)
    .map(k => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&");
  return fsFetch("/jobs/" + encodeURIComponent(jobId) + (mask ? "?" + mask : ""), {
    method: "PATCH",
    body: JSON.stringify({ fields }),
  });
}
