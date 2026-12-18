import { randomBytes } from 'node:crypto';
import { ApiError, unproc } from './errors.js';
export const MODEL_MAX_BYTES = 20 * 1024 * 1024; /* repo 分段路徑上限 */
export const DRIVE_MODEL_MAX_BYTES = 600 * 1024 * 1024; /* Drive 直傳上限 */
export const IMAGE_MAX_BYTES = 25 * 1024 * 1024; /* 單張原圖上限（與前端一致） */
export const CHUNK_B64_MAX = 4000000; /* 每段 base64 字元上限（前端送 3.9M） */
export const CHUNK_BYTES_MAX = Math.floor(CHUNK_B64_MAX * 3 / 4);
export const INLINE_B64_MAX = 4100000; /* 單次請求 inline base64 總量上限 */
export const IMAGE_EXTS = ["png", "webp", "jpg", "jpeg", "gif"];
export const MODEL_EXTS = ["glb", "fbx"];
export const DELETE_TYPES = ["移至回收筒", "還原", "刪除專案", "刪除產出"];
export const KNOWN_TYPES = new Set([
  "製作手繪立繪", "批註修改", "換風格重製", "待製作立繪", "製作深度灰階圖",
  "製作視圖", "確認定稿做動畫", "外部3D綁骨動畫", ...DELETE_TYPES,
]);
export const BASELINE_PATH = "inbox/drive-model-baseline.json";
export const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
export const rand = (n = 8) => randomBytes(n).toString("hex").slice(0, n);
export function slugify(s) {
  const slug = String(s || "project")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "project";
}
export const safeStamp = v => String(v || new Date().toISOString())
  .replace(/[^0-9A-Za-z-]/g, "-").slice(0, 60);
export function reqString(v, field, max, opts = {}) {
  if (typeof v !== "string" || (!opts.allowEmpty && !v.trim()))
    throw unproc("invalid_field", field + " 必須是非空字串");
  const s = opts.trim === false ? v : v.trim();
  if (s.length > max)
    throw unproc("invalid_field", field + " 太長（上限 " + max + " 字）");
  if (/[\u0000-\u001f\u007f]/.test(s))
    throw unproc("invalid_field", field + " 含控制字元");
  return s;
}
export function optString(v, field, max) {
  if (v === undefined || v === null || v === "") return undefined;
  return reqString(v, field, max);
}
export function checkBase64(v, field, maxChars) {
  if (typeof v !== "string" || !v)
    throw unproc("invalid_base64", field + " 缺少 base64 內容");
  if (v.length > maxChars)
    throw new ApiError(413, "payload_too_large",
      field + " 太大（base64 上限 " + maxChars + " 字元）");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v) || v.length % 4 === 1)
    throw unproc("invalid_base64", field + " 不是合法 base64");
  return v;
}
export function b64Bytes(v) {
  const pad = v.endsWith("==") ? 2 : v.endsWith("=") ? 1 : 0;
  return Math.floor(v.length * 3 / 4) - pad;
}
export function checkInboxPath(p, field) {
  if (typeof p !== "string" || p.length > 300 ||
      !/^inbox\/[A-Za-z0-9._-]+$/.test(p) || p.includes("..") ||
      p.startsWith("inbox/.") || p.endsWith("/"))
    throw unproc("invalid_path", field + " 路徑不正確（須為 inbox/ 下的檔案路徑）");
  return p;
}
/* 分段路徑：序號須由 part01 連續遞增、副檔名一致、同一批 stamp 前綴一致 */
export function checkParts(parts, field, exts, maxParts) {
  if (!Array.isArray(parts) || !parts.length || parts.length > maxParts)
    throw unproc("invalid_parts", field + " 分段清單不正確（1–" + maxParts + " 段）");
  const seen = new Set();
  let ext0 = null, stamp0 = null;
  parts.forEach((p, i) => {
    checkInboxPath(p, field);
    if (seen.has(p)) throw unproc("invalid_parts", field + " 有重複分段路徑");
    seen.add(p);
    const m = /\.([a-z0-9]+)\.part(\d{2,3})$/.exec(p);
    if (!m || !exts.includes(m[1]))
      throw unproc("invalid_parts", field + " 分段副檔名不正確：" + p);
    if (Number(m[2]) !== i + 1)
      throw unproc("invalid_parts",
        field + " 分段序號不連續（第 " + (i + 1) + " 段應為 part" +
        String(i + 1).padStart(2, "0") + "，收到 " + p + "）");
    if (ext0 === null) ext0 = m[1];
    else if (m[1] !== ext0)
      throw unproc("invalid_parts", field + " 分段副檔名不一致");
    const sm = /^inbox\/(\d{4}-\d{2}-\d{2}T[0-9-]+Z)-/.exec(p);
    const stamp = sm ? sm[1] : p.split("-")[0];
    if (stamp0 === null) stamp0 = stamp;
    else if (stamp !== stamp0)
      throw unproc("invalid_parts", field + " 分段不屬於同一批上傳");
  });
  return parts;
}
/* 通用深度/長度檢查：metadata 允許未知欄位透傳給製作端，但不得無限膨脹 */
export function checkDeep(v, field, depth = 0) {
  if (depth > 6) throw unproc("invalid_field", field + " 巢狀太深");
  if (typeof v === "string") {
    if (v.length > 30000) throw unproc("invalid_field", field + " 字串太長");
  } else if (Array.isArray(v)) {
    if (v.length > 100) throw unproc("invalid_field", field + " 陣列太長");
    v.forEach((x, i) => checkDeep(x, field + "[" + i + "]", depth + 1));
  } else if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length > 60) throw unproc("invalid_field", field + " 欄位太多");
    keys.forEach(k => checkDeep(v[k], field + "." + k, depth + 1));
  } else if (v !== null && v !== undefined &&
             !["number", "boolean"].includes(typeof v)) {
    throw unproc("invalid_field", field + " 型別不正確");
  }
}

export function validateMetadata(raw) {
  if (!isObj(raw)) throw unproc("invalid_metadata", "metadata 必須是物件");
  if (JSON.stringify(raw).length > 131072)
    throw new ApiError(413, "payload_too_large", "metadata 太大（上限 128 KB）");
  checkDeep(raw, "metadata");
  const md = { ...raw };
  md.project = reqString(md.project, "metadata.project", 80);
  if (/[/\\]/.test(md.project) || md.project === "." || md.project === "..")
    throw unproc("invalid_field", "metadata.project 不可含路徑字元");
  if (md.base_project !== undefined)
    md.base_project = optString(md.base_project, "metadata.base_project", 80);
  if (md.type === undefined || md.type === null || md.type === "")
    md.type = "製作";
  md.type = reqString(md.type, "metadata.type", 40);
  if (!KNOWN_TYPES.has(md.type) &&
      !/^[\u4e00-\u9fffA-Za-z0-9][\u4e00-\u9fffA-Za-z0-9 _-]{0,29}$/.test(md.type))
    throw unproc("invalid_type", "metadata.type 不正確：" + md.type);
  if (md.note !== undefined && md.note !== null) {
    if (typeof md.note !== "string" || md.note.length > 30000)
      throw unproc("invalid_field", "metadata.note 必須是字串（上限 30000 字）");
  }
  if (md.actions !== undefined) {
    if (!Array.isArray(md.actions) || md.actions.length > 24)
      throw unproc("invalid_field", "metadata.actions 必須是陣列（上限 24 個）");
    md.actions = [...new Set(md.actions.map((a, i) =>
      reqString(a, "metadata.actions[" + i + "]", 20)))];
  } else md.actions = [];
  if (md.originals !== undefined && md.originals !== null) {
    const o = md.originals;
    if (!isObj(o) || !Array.isArray(o.items) || o.items.length > 50)
      throw unproc("invalid_field", "metadata.originals.items 必須是陣列（上限 50 張）");
    if (o.count !== undefined &&
        (!Number.isInteger(o.count) || o.count !== o.items.length))
      throw unproc("invalid_field", "metadata.originals.count 與 items 張數不一致");
    o.count = o.items.length;
    o.items.forEach((it, i) => {
      if (!isObj(it))
        throw unproc("invalid_field", "metadata.originals.items[" + i + "] 必須是物件");
      optString(it.name, "originals.items.name", 200);
      optString(it.role, "originals.items.role", 30);
      if (it.path !== undefined) checkInboxPath(it.path, "originals.items.path");
      if (it.parts !== undefined) checkParts(it.parts, "originals.items.parts", IMAGE_EXTS, 12);
    });
    if (o.removed !== undefined &&
        (!Array.isArray(o.removed) || o.removed.length > 50))
      throw unproc("invalid_field", "metadata.originals.removed 必須是陣列（上限 50）");
  }
  if (md.style !== undefined && md.style !== null) {
    if (!isObj(md.style))
      throw unproc("invalid_field", "metadata.style 必須是物件");
    if (md.style.id !== undefined &&
        !/^[a-z0-9][a-z0-9-]{0,59}$/.test(String(md.style.id)))
      throw unproc("invalid_field", "metadata.style.id 不正確");
    optString(md.style.label, "metadata.style.label", 80);
  }
  if (!md.style || !md.style.id)
    md.style = { id: "natural-history", label: "手繪自然史（預設）" };
  for (const k of ["asset", "stage", "scope", "pose", "variant_style",
                   "animation_method", "annotation_base", "target_action",
                   "trash_id", "deleted_at", "submitted_at"])
    if (md[k] !== undefined && md[k] !== null)
      optString(String(md[k]), "metadata." + k, 80);
  if (md.cascade !== undefined && typeof md.cascade !== "boolean")
    throw unproc("invalid_field", "metadata.cascade 必須是布林值");
  if (md.stroke_count !== undefined &&
      (!Number.isInteger(md.stroke_count) || md.stroke_count < 0 ||
       md.stroke_count > 100000))
    throw unproc("invalid_field", "metadata.stroke_count 不正確");
  return md;
}

export function validateImages(body) {
  let raw;
  if (body.images !== undefined) {
    if (!Array.isArray(body.images) || body.images.length > 32)
      throw unproc("invalid_images", "images 必須是陣列（上限 32 張）");
    raw = body.images;
  } else if (body.image_base64 !== undefined) {
    raw = [{ image_base64: body.image_base64, name: "annotated.png",
             role: "annotated", kind: "annotated" }];
  } else raw = [];
  let inlineChars = 0;
  const images = raw.map((im, i) => {
    if (!isObj(im))
      throw unproc("invalid_images", "images[" + i + "] 必須是物件");
    const sources = [im.image_base64, im.path,
      Array.isArray(im.parts) && im.parts.length ? im.parts : null]
      .filter(Boolean).length;
    if (sources !== 1)
      throw unproc("invalid_images",
        "images[" + i + "] 須恰有一種來源（image_base64／path／parts）");
    const ext = String(im.ext || "png").toLowerCase();
    if (!IMAGE_EXTS.includes(ext))
      throw unproc("invalid_images", "images[" + i + "].ext 不支援：" + ext);
    const out = {
      name: optString(im.name, "images.name", 200) ||
        ("image-" + (i + 1) + "." + ext),
      role: optString(im.role, "images.role", 30) ||
        (i === 0 ? "annotated" : "reference"),
      kind: optString(im.kind, "images.kind", 30) ||
        (i === 0 ? "annotated" : "original"),
      ext,
    };
    if (im.image_base64) {
      checkBase64(im.image_base64, "images[" + i + "].image_base64", INLINE_B64_MAX);
      inlineChars += im.image_base64.length;
      out.image_base64 = im.image_base64;
      out.bytes = b64Bytes(im.image_base64);
    } else if (im.path) {
      out.path = checkInboxPath(im.path, "images[" + i + "].path");
      if (!new RegExp("\\.(" + IMAGE_EXTS.join("|") + ")$").test(out.path))
        throw unproc("invalid_path", "images[" + i + "].path 副檔名不是圖片");
    } else {
      out.parts = checkParts(im.parts, "images[" + i + "].parts", IMAGE_EXTS, 12);
    }
    return out;
  });
  if (inlineChars > INLINE_B64_MAX)
    throw new ApiError(413, "payload_too_large",
      "圖片總量太大，超過伺服器單次上傳上限（約 4.5 MB），請改分段上傳或減少原圖張數");
  const refs = images.flatMap(im => im.parts || (im.path ? [im.path] : []));
  if (new Set(refs).size !== refs.length)
    throw unproc("invalid_images", "images 有重複的已上傳路徑");
  return images;
}

/* model_file 結構驗證（commit 前）；回傳正規化 plan，size 一律後端核對後填入 */
export function validateModel(mf) {
  if (mf === undefined || mf === null) return null;
  if (!isObj(mf)) throw unproc("invalid_model", "model_file 必須是物件");
  const kinds = [mf.drive_folder, mf.drive,
    Array.isArray(mf.parts) && mf.parts.length ? mf.parts : null,
    mf.content_base64].filter(Boolean).length;
  if (kinds !== 1)
    throw unproc("invalid_model",
      "model_file 須恰有一種來源（drive_folder／drive／parts／content_base64）");
  const name = mf.name === undefined || mf.name === null
    ? null : reqString(mf.name, "model_file.name", 200);
  if (name && /[/\\]/.test(name))
    throw unproc("invalid_model", "model_file.name 不可含路徑字元");
  let claimedSize = null;
  if (mf.size !== undefined && mf.size !== null) {
    claimedSize = Number(mf.size);
    if (!Number.isInteger(claimedSize) || claimedSize <= 0)
      throw unproc("invalid_model", "model_file.size 不正確");
  }
  if (mf.drive_folder) {
    let baseline = null;
    if (mf.baseline !== undefined && mf.baseline !== null) {
      const b = mf.baseline;
      if (!isObj(b)) throw unproc("invalid_model", "model_file.baseline 必須是物件");
      baseline = {
        name: reqString(b.name, "baseline.name", 200),
        size: Number(b.size),
        updated: b.updated === undefined || b.updated === null
          ? null : Number(b.updated),
      };
      if (!Number.isInteger(baseline.size) || baseline.size <= 0 ||
          (baseline.updated !== null && !(baseline.updated > 0)))
        throw unproc("invalid_model", "model_file.baseline 內容不正確");
    }
    return { kind: "drive_folder", name, claimedSize, baseline };
  }
  const ext = String(mf.format || "").toLowerCase();
  if (!MODEL_EXTS.includes(ext))
    throw unproc("invalid_model", "model_file 格式須為 glb 或 fbx");
  if (mf.drive) {
    const d = mf.drive;
    if (!isObj(d) ||
        !/^[A-Za-z0-9_-]{8,80}$/.test(String(d.upload_id || "")) ||
        !Number.isInteger(Number(d.chunks)) ||
        !(Number(d.chunks) >= 1 && Number(d.chunks) <= 200) ||
        !/^[a-f0-9]{64}$/.test(String(d.sha256 || "")))
      throw unproc("invalid_model", "model_file.drive 參數不正確");
    const chunkBytes = Number(d.chunk_bytes) || 4 * 1024 * 1024;
    if (!(chunkBytes >= 1024 && chunkBytes <= 8 * 1024 * 1024))
      throw unproc("invalid_model", "model_file.drive.chunk_bytes 不正確");
    /* L6：宣告大小須落在分段數可容納的範圍內 */
    if (claimedSize !== null &&
        (claimedSize > Number(d.chunks) * chunkBytes ||
         claimedSize <= (Number(d.chunks) - 1) * chunkBytes ||
         claimedSize > DRIVE_MODEL_MAX_BYTES))
      throw unproc("model_size_mismatch",
        "model_file.size 與 Drive 分段數不一致，請重新上傳");
    return { kind: "drive", name: name || ("model." + ext), ext, claimedSize,
      drive: { upload_id: d.upload_id, chunks: Number(d.chunks),
        chunk_bytes: chunkBytes, sha256: d.sha256,
        folder_name: optString(d.folder_name, "drive.folder_name", 80) || "" } };
  }
  if (Array.isArray(mf.parts) && mf.parts.length) {
    const parts = checkParts(mf.parts, "model_file.parts", [ext], 8);
    if (claimedSize !== null && claimedSize > MODEL_MAX_BYTES)
      throw unproc("model_too_large", "model_file 超過上限（repo 路徑 20 MB）");
    return { kind: "parts", name: name || ("model." + ext), ext, claimedSize, parts };
  }
  checkBase64(mf.content_base64, "model_file.content_base64",
    Math.ceil(MODEL_MAX_BYTES * 4 / 3) + 1024);
  const bytes = b64Bytes(mf.content_base64);
  if (bytes > MODEL_MAX_BYTES)
    throw unproc("model_too_large", "model_file 超過 20 MB 上限，請壓縮模型後再上傳");
  if (claimedSize !== null && claimedSize !== bytes)
    throw unproc("model_size_mismatch",
      "model_file.size（" + claimedSize + "）與實際內容大小（" + bytes +
      " bytes）不一致，請重新送出");
  return { kind: "content", name: name || ("model." + ext), ext,
    claimedSize, bytes, content_base64: mf.content_base64 };
}

/* ---------- Maker endpoint 專案文件驗證 ----------
   製作端經 MAKER_API_SECRET 寫 Firestore projects；validator 是最後防線：
   頂層欄位 allowlist、資產 URL 只准 jsDelivr bird-assets 或 assets/ 相對路徑、
   文件 ≤900KB（Firestore 單文件上限 1MiB，留餘裕）、禁止刪專案/移回收筒。
   name 一致與 expected_updated_at 樂觀鎖由呼叫端對照現有文件檢查。 */
export const MAKER_PROJECT_FIELDS = new Set([
  "name", "style", "portrait", "original", "originals", "silhouette",
  "depth", "sheet", "actions", "variants", "species", "qr", "rig",
  "animation_method", "actionSelection", "trashed", "trash_id",
  "deleted_at", "trashed_assets", "created_at", "updated_at",
]);
export const MAKER_DOC_MAX_BYTES = 900 * 1024;
const ASSET_URL_KEYS = new Set([
  "portrait", "original", "src", "glb", "image", "depth", "sheet", "silhouette",
]);
const JSDELIVR_ASSETS_RE =
  /^https:\/\/cdn\.jsdelivr\.net\/gh\/bird-dwml\/bird-assets@[A-Za-z0-9._-]+\/[A-Za-z0-9._~/-]+$/;
function checkMakerAssetUrl(v, field) {
  if (v === "") return; /* 空字串 = 資產已清除 */
  if (JSDELIVR_ASSETS_RE.test(v) && !v.includes("..")) return;
  if (/^assets\/[A-Za-z0-9._~/-]+$/.test(v) && !v.includes("..") &&
      !v.endsWith("/")) return;
  throw unproc("invalid_asset_url",
    field + " 資產 URL 不允許（只准 jsDelivr bird-assets 或 assets/ 相對路徑）：" +
    v.slice(0, 120));
}
function checkMakerDeep(v, field, key, depth) {
  if (depth > 10) throw unproc("invalid_field", field + " 巢狀太深");
  if (typeof v === "string") {
    if (v.length > 400000)
      throw unproc("invalid_field", field + " 字串太長");
    if (ASSET_URL_KEYS.has(key)) checkMakerAssetUrl(v, field);
    else if (key === "url") {
      /* qr.url 只准自家 QR 頁；其他 url 欄位不准外連 */
      if (v !== "" && !/^https:\/\/bird-dwml\.vercel\.app\/qr\/[A-Za-z0-9._~/?=&-]+$/.test(v))
        throw unproc("invalid_asset_url", field + " url 不允許：" + v.slice(0, 120));
    } else if (key === "wiki") {
      if (v !== "" && !/^https:\/\/[a-z-]+\.wikipedia\.org\/[^\s"'<>]+$/.test(v))
        throw unproc("invalid_asset_url", field + " wiki 連結不允許");
    } else if (/^(https?:|data:|blob:|javascript:)/i.test(v)) {
      throw unproc("invalid_asset_url",
        field + " 不允許的 URL 內容：" + v.slice(0, 120));
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v))
      throw unproc("invalid_field", field + " 含控制字元");
  } else if (Array.isArray(v)) {
    if (v.length > 200) throw unproc("invalid_field", field + " 陣列太長");
    v.forEach((x, i) => checkMakerDeep(x, field + "[" + i + "]", key, depth + 1));
  } else if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length > 80) throw unproc("invalid_field", field + " 欄位太多");
    for (const k of keys) {
      if (k.startsWith("__") || k === "constructor" || k === "prototype")
        throw unproc("invalid_field", field + "." + k + " 欄位不允許");
      checkMakerDeep(v[k], field + "." + k, k, depth + 1);
    }
  } else if (v !== null && v !== undefined &&
             !["number", "boolean"].includes(typeof v)) {
    throw unproc("invalid_field", field + " 型別不正確");
  } else if (typeof v === "number" && !Number.isFinite(v)) {
    throw unproc("invalid_field", field + " 數值不正確");
  }
}
export function validateMakerProject(raw) {
  if (!isObj(raw)) throw unproc("invalid_project", "maker_upsert.project 必須是物件");
  const keys = Object.keys(raw);
  if (!keys.length) throw unproc("invalid_project", "maker_upsert.project 不可為空");
  for (const k of keys) {
    if (!MAKER_PROJECT_FIELDS.has(k))
      throw unproc("invalid_project_field",
        "maker_upsert.project." + k + " 不在允許欄位清單");
  }
  if (raw._delete !== undefined || raw.delete !== undefined)
    throw unproc("maker_delete_forbidden", "maker 不可刪除專案");
  if (raw.trashed === true)
    throw unproc("maker_delete_forbidden",
      "maker 不可把專案移至回收筒（刪除/回收走工作台刪除單）");
  if (raw.name !== undefined) {
    reqString(raw.name, "maker_upsert.project.name", 80);
    if (/[/\\]/.test(raw.name))
      throw unproc("invalid_field", "maker_upsert.project.name 不可含路徑字元");
  }
  if (raw.style !== undefined && raw.style !== null && raw.style !== "" &&
      !/^[a-z0-9][a-z0-9-]{0,59}$/.test(String(raw.style)))
    throw unproc("invalid_field", "maker_upsert.project.style 不正確");
  if (raw.actions !== undefined &&
      (!Array.isArray(raw.actions) || raw.actions.length > 24 ||
       raw.actions.some(a => typeof a !== "string" || !a || a.length > 20)))
    throw unproc("invalid_field", "maker_upsert.project.actions 不正確");
  if (raw.variants !== undefined && !Array.isArray(raw.variants))
    throw unproc("invalid_field", "maker_upsert.project.variants 必須是陣列");
  if (raw.originals !== undefined && !Array.isArray(raw.originals))
    throw unproc("invalid_field", "maker_upsert.project.originals 必須是陣列");
  checkMakerDeep(raw, "maker_upsert.project", "", 0);
  const bytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
  if (bytes > MAKER_DOC_MAX_BYTES)
    throw new ApiError(413, "payload_too_large",
      "專案文件太大（" + bytes + " bytes，上限 900 KB）");
  return raw;
}
