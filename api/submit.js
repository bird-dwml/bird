// Vercel serverless function: POST /api/submit
// 把標註圖 commit 到 repo 的 inbox/，再開 GitHub issue 當製作單。
// 需要環境變數：GITHUB_TOKEN、GITHUB_OWNER、GITHUB_REPO（可選 GITHUB_BRANCH，預設 main）
// 大檔防 413＋顧免費版用量：Vercel 單次請求約 4.5 MB 上限。能合併就單次送完；
// 超限時 image_batch 把多張圖打包成接近上限的批次上傳，file_chunk 分段上傳
// （每段約 2.8 MB binary，GLB/FBX 模型與過大圖片共用，model_chunk 為舊名相容），
// 最終送單 images[] 只帶已上傳路徑；也支援舊版單次 images[] base64 與
// model_file.content_base64 直接 binary。
//
// 密碼門（S1）：server env 優先，前端不再需要內嵌可重放的 hash。
//   WORKBENCH_PASSWORD      使用者在 Vercel 設定的密碼（只存 env，不進 repo）
//   WORKBENCH_PASSWORD_HASH 或密碼的 SHA-256 hex（64 字元，二選一，PASSWORD 優先）
//   WORKBENCH_SESSION_SECRET 可選，auth_login 發 session token 的簽章密鑰
// 前端改版後應改走 {auth_login:{password}} 換 session token，再以
// X-Workbench-Auth: <token> 呼叫；也接受 X-Workbench-Password 明文 header（HTTPS）。
// env 未設定時 fallback 舊 hash 相容現有前端（不鎖死使用者），但舊 hash 已公開在
// 前端、仍可重放——真正修復需「Vercel 設 env 新密碼＋前端移除內嵌 hash 改
// auth_login」兩步都完成；只設與舊密碼相同的 env 不增加安全性。
export const config = { maxDuration: 60 };
const MODEL_MAX_BYTES = 20 * 1024 * 1024; /* repo 分段路徑上限 */
const DRIVE_MODEL_MAX_BYTES = 600 * 1024 * 1024; /* Drive 直傳上限 */
const IMAGE_MAX_BYTES = 25 * 1024 * 1024; /* 單張原圖上限（與前端一致） */
const CHUNK_B64_MAX = 4000000; /* 每段 base64 字元上限（前端送 3.9M） */
const CHUNK_BYTES_MAX = Math.floor(CHUNK_B64_MAX * 3 / 4);
const INLINE_B64_MAX = 4100000; /* 單次請求 inline base64 總量上限 */
const IMAGE_EXTS = ["png", "webp", "jpg", "jpeg", "gif"];
const MODEL_EXTS = ["glb", "fbx"];
const DELETE_TYPES = ["移至回收筒", "還原", "刪除專案", "刪除產出"];
const KNOWN_TYPES = new Set([
  "製作手繪立繪", "批註修改", "換風格重製", "待製作立繪", "製作深度灰階圖",
  "製作視圖", "確認定稿做動畫", "外部3D綁骨動畫", ...DELETE_TYPES,
]);
const BASELINE_PATH = "inbox/drive-model-baseline.json";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/* ---------- 錯誤型別：HTTP 狀態碼區分 ----------
   400 格式錯誤（JSON/參數型別）／401 未授權／403 來源不符／409 衝突或歧義
   413 過大／422 語意驗證不過（type、綁骨無模型、路徑不存在、無新增模型…）
   429 rate limit／501 未設定／502 上游（GitHub/Drive）失敗 */
class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status; this.code = code; this.extra = extra || {};
  }
}
const bad = (code, msg, extra) => new ApiError(400, code, msg, extra);
const unproc = (code, msg, extra) => new ApiError(422, code, msg, extra);

const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const rand = (n = 8) => randomBytes(n).toString("hex").slice(0, n);
function slugify(s) {
  const slug = String(s || "project")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "project";
}
const safeStamp = v => String(v || new Date().toISOString())
  .replace(/[^0-9A-Za-z-]/g, "-").slice(0, 60);
const sha256hex = s => createHash("sha256").update(String(s), "utf8").digest("hex");
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || "")), bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

/* ---------- rate limit（基本防護；serverless 實例內記憶體，跨實例不共享） ---------- */
const RL = new Map();
function rateCheck(key, limit, windowMs) {
  const now = Date.now();
  const arr = (RL.get(key) || []).filter(t => now - t < windowMs);
  RL.set(key, arr);
  if (arr.length >= limit)
    return Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
  return 0;
}
function rateHit(key) {
  const arr = RL.get(key) || [];
  arr.push(Date.now());
  RL.set(key, arr);
  if (RL.size > 5000) { /* 防 Map 無限長大 */
    const now = Date.now();
    for (const [k, v] of RL) if (!v.length || now - v[v.length - 1] > 3600000) RL.delete(k);
  }
}
function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xff || String(req.headers["x-real-ip"] || "") || "unknown";
}
function enforceRate(req, bucket, limit, windowMs) {
  const key = bucket + ":" + clientIp(req);
  const retry = rateCheck(key, limit, windowMs);
  if (retry) throw new ApiError(429, "rate_limited",
    "請求太頻繁，請稍後再試（約 " + retry + " 秒）", { retry_after: retry });
  rateHit(key);
}

/* ---------- 密碼門 ---------- */
/* 舊 hash：已公開在前端原始碼，僅作 env 未設定時的相容 fallback。 */
const LEGACY_AUTH_HASH =
  "4fc53e8e2a35743bf0c215ac06b8be4c148af19baf3815ee4790ec8b5e3da94e";
function expectedAuth() {
  const pw = process.env.WORKBENCH_PASSWORD;
  if (pw) return { hash: sha256hex(pw), mode: "env" };
  const h = String(process.env.WORKBENCH_PASSWORD_HASH || "").trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(h)) return { hash: h, mode: "env" };
  if (h) console.warn("WORKBENCH_PASSWORD_HASH 格式不正確（需 64 字元 hex），fallback 舊密碼門");
  return { hash: LEGACY_AUTH_HASH, mode: "legacy-fallback" };
}
function sessionSecret(expected) {
  return process.env.WORKBENCH_SESSION_SECRET || expected.hash;
}
function issueToken(expected) {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  const sig = createHmac("sha256", sessionSecret(expected))
    .update("v1." + exp).digest("hex");
  return { token: "v1." + exp + "." + sig, exp };
}
function verifyToken(token, expected) {
  const m = /^v1\.(\d{10,16})\.([a-f0-9]{64})$/.exec(String(token || ""));
  if (!m || Number(m[1]) <= Date.now()) return false;
  const sig = createHmac("sha256", sessionSecret(expected))
    .update("v1." + m[1]).digest("hex");
  return safeEqual(sig, m[2]);
}
function checkAuth(req, expected) {
  const pwHeader = req.headers["x-workbench-password"];
  if (pwHeader) return safeEqual(sha256hex(pwHeader), expected.hash);
  const auth = String(req.headers["x-workbench-auth"] || "");
  if (!auth) return false;
  if (auth.startsWith("v1.")) return verifyToken(auth, expected);
  return safeEqual(auth.toLowerCase(), expected.hash);
}

/* ---------- GitHub ---------- */
async function gh(path, token, options = {}) {
  const res = await fetch("https://api.github.com" + path, {
    ...options,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "handdrawn-workbench",
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      "GitHub API " + path + " 失敗（HTTP " + res.status + "）：" +
        (data.message || "unknown"));
    err.status = res.status;
    err.rateLimited = res.status === 429 ||
      (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" ||
        /rate limit/i.test(data.message || "")));
    throw err;
  }
  return data;
}
function upstreamError(err, prefix) {
  if (err instanceof ApiError) return err;
  if (err && err.rateLimited)
    return new ApiError(429, "upstream_rate_limited",
      (prefix || "上游服務") + "被 rate limit，請稍後再試：" + err.message,
      { retry_after: 60 });
  return new ApiError(502, "upstream_failed",
    (prefix ? prefix + "：" : "") + String((err && err.message) || err));
}

/* ---------- 輸入驗證工具（全部在任何 commit 之前） ---------- */
function reqString(v, field, max, opts = {}) {
  if (typeof v !== "string" || (!opts.allowEmpty && !v.trim()))
    throw unproc("invalid_field", field + " 必須是非空字串");
  const s = opts.trim === false ? v : v.trim();
  if (s.length > max)
    throw unproc("invalid_field", field + " 太長（上限 " + max + " 字）");
  if (/[\u0000-\u001f\u007f]/.test(s))
    throw unproc("invalid_field", field + " 含控制字元");
  return s;
}
function optString(v, field, max) {
  if (v === undefined || v === null || v === "") return undefined;
  return reqString(v, field, max);
}
function checkBase64(v, field, maxChars) {
  if (typeof v !== "string" || !v)
    throw unproc("invalid_base64", field + " 缺少 base64 內容");
  if (v.length > maxChars)
    throw new ApiError(413, "payload_too_large",
      field + " 太大（base64 上限 " + maxChars + " 字元）");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v) || v.length % 4 === 1)
    throw unproc("invalid_base64", field + " 不是合法 base64");
  return v;
}
function b64Bytes(v) {
  const pad = v.endsWith("==") ? 2 : v.endsWith("=") ? 1 : 0;
  return Math.floor(v.length * 3 / 4) - pad;
}
function checkInboxPath(p, field) {
  if (typeof p !== "string" || p.length > 300 ||
      !/^inbox\/[A-Za-z0-9._-]+$/.test(p) || p.includes("..") ||
      p.startsWith("inbox/.") || p.endsWith("/"))
    throw unproc("invalid_path", field + " 路徑不正確（須為 inbox/ 下的檔案路徑）");
  return p;
}
/* 分段路徑：序號須由 part01 連續遞增、副檔名一致、同一批 stamp 前綴一致 */
function checkParts(parts, field, exts, maxParts) {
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
function checkDeep(v, field, depth = 0) {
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

function validateMetadata(raw) {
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

function validateImages(body) {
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
function validateModel(mf) {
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

export default async function handler(req, res) {
  const send = (status, obj) => res.status(status).json(obj);
  try {
    if (req.method !== "POST")
      throw new ApiError(405, "method_not_allowed", "method_not_allowed");
    /* 來源檢查：瀏覽器跨站 POST 帶 Origin 且 host 不符 → 403；
       無 Origin 的製作端工具（drive_fetch）不受影響 */
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try { originHost = new URL(origin).host; } catch (e) { /* 壞 Origin 視同不符 */ }
      if (!originHost || originHost !== req.headers.host)
        throw new ApiError(403, "origin_forbidden", "來源網站不符，拒絕請求");
    }
    enforceRate(req, "global", 900, 10 * 60 * 1000);

    /* JSON parse 前置：壞 JSON 回 400，不再 500 崩潰 */
    let body;
    if (typeof req.body === "string") {
      if (req.body.length > 4500000)
        throw new ApiError(413, "payload_too_large", "請求太大（上限約 4.5 MB）");
      try { body = JSON.parse(req.body); }
      catch (e) { throw bad("invalid_json", "請求內容不是合法 JSON"); }
    } else body = req.body || {};
    if (!isObj(body)) throw bad("invalid_body", "請求內容必須是 JSON 物件");

    const expected = expectedAuth();

    /* 登入換 token：前端改版後密碼只送 server 驗證，不再內嵌 hash */
    if (body.auth_login !== undefined) {
      enforceRate(req, "login", 30, 10 * 60 * 1000);
      if (!isObj(body.auth_login) ||
          typeof body.auth_login.password !== "string" ||
          !body.auth_login.password || body.auth_login.password.length > 200)
        throw bad("invalid_login", "auth_login.password 不正確");
      const failKey = "authfail:" + clientIp(req);
      const retry = rateCheck(failKey, 15, 10 * 60 * 1000);
      if (retry) throw new ApiError(429, "rate_limited",
        "密碼錯誤次數太多，請稍後再試（約 " + retry + " 秒）",
        { retry_after: retry });
      if (!safeEqual(sha256hex(body.auth_login.password), expected.hash)) {
        rateHit(failKey);
        throw new ApiError(401, "unauthorized", "密碼錯誤，請再試一次");
      }
      const { token, exp } = issueToken(expected);
      return send(200, { ok: true, token, exp, auth_mode: expected.mode,
        ...(expected.mode !== "env" ? { warning:
          "server 尚未設定 WORKBENCH_PASSWORD，仍使用舊密碼門 fallback" } : {}) });
    }

    /* 密碼門 */
    const failKey = "authfail:" + clientIp(req);
    const failRetry = rateCheck(failKey, 15, 10 * 60 * 1000);
    if (failRetry) throw new ApiError(429, "rate_limited",
      "授權失敗次數太多，請稍後再試（約 " + failRetry + " 秒）",
      { retry_after: failRetry });
    if (!checkAuth(req, expected)) {
      rateHit(failKey);
      throw new ApiError(401, "unauthorized",
        "unauthorized：請先在工作台輸入密碼登入" +
        (expected.mode === "env"
          ? "（server 已改用 env 密碼，若剛換密碼請重新登入）" : ""));
    }

    const token = process.env.GITHUB_TOKEN;
    const owner = process.env.GITHUB_OWNER;
    const repo = process.env.GITHUB_REPO;
    const branch = process.env.GITHUB_BRANCH || "main";
    const missing = [
      ["GITHUB_TOKEN", token], ["GITHUB_OWNER", owner], ["GITHUB_REPO", repo],
    ].filter(([, v]) => !v).map(([k]) => k);
    if (missing.length)
      throw new ApiError(500, "missing_env",
        "missing_env: " + missing.join(", ") + "（請在 Vercel 專案設定環境變數）",
        { missing });

    /* 一次請求只能有一種操作，避免參數混雜繞過驗證 */
    const ops = ["drive_upload_token", "drive_folder_url", "drive_list_models",
      "drive_delete_model", "rig_selection", "file_chunk", "model_chunk",
      "image_upload", "image_batch", "metadata"]
      .filter(k => body[k] !== undefined && body[k] !== false && body[k] !== null);
    if (ops.length > 1)
      throw bad("ambiguous_request", "一次請求只能包含一種操作：" + ops.join("、"));
    if (!ops.length)
      throw bad("empty_request", "請求缺少操作內容");

    const ghRepo = "/repos/" + owner + "/" + repo;
    const commitFile = async (path, message, contentB64, sha) => {
      const put = await gh(ghRepo + "/contents/" +
        encodeURIComponent(path).replace(/%2F/g, "/"), token,
        { method: "PUT", body: JSON.stringify({
          message, content: contentB64, branch, ...(sha ? { sha } : {}) }) });
      return (put.content && put.content.download_url) ||
        "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" +
        branch + "/" + path;
    };
    /* 已上傳路徑存在性＋大小核對（commit/建單前）：404→422，其他上游錯誤→502 */
    const repoFileSize = async path => {
      try {
        const cur = await gh(ghRepo + "/contents/" +
          encodeURIComponent(path).replace(/%2F/g, "/") +
          "?ref=" + encodeURIComponent(branch), token);
        if (Array.isArray(cur) || typeof cur.size !== "number")
          throw unproc("invalid_path", "路徑不是檔案：" + path);
        return cur.size;
      } catch (e) {
        if (e instanceof ApiError) throw e;
        if (e.status === 404)
          throw unproc("path_not_found",
            "已上傳檔案不存在，請重新上傳：" + path);
        throw upstreamError(e, "核對已上傳檔案失敗");
      }
    };
    const ensureLabels = async () => {
      for (const [name, color] of [["workbench", "0e8a16"], ["待處理", "fbca04"]]) {
        try {
          await gh(ghRepo + "/labels", token,
            { method: "POST", body: JSON.stringify({ name, color }) });
        } catch (e) { /* 422=已存在；其他錯誤建 issue 時降級不帶標籤 */ }
      }
    };
    const createIssue = async (title, issueBody) => {
      const payload = { title, body: issueBody, labels: ["workbench", "待處理"] };
      try {
        return await gh(ghRepo + "/issues", token,
          { method: "POST", body: JSON.stringify(payload) });
      } catch (e) {
        if (e.rateLimited) throw upstreamError(e, "建立製作單失敗");
        delete payload.labels;
        try {
          return await gh(ghRepo + "/issues", token,
            { method: "POST", body: JSON.stringify(payload) });
        } catch (e2) { throw upstreamError(e2, "建立製作單失敗"); }
      }
    };

    /* Drive Apps Script 通道：secret 只在 Vercel env */
    const driveScript = async payload => {
      const url = process.env.DRIVE_UPLOAD_URL;
      const secret = process.env.DRIVE_UPLOAD_SECRET;
      if (!url || !secret)
        throw new ApiError(501, "drive_not_configured",
          "Drive 尚未設定（缺 DRIVE_UPLOAD_URL / DRIVE_UPLOAD_SECRET），請先完成 Apps Script 部署授權");
      const exp = Date.now() + 2 * 3600 * 1000;
      const sig = createHmac("sha256", secret).update(String(exp)).digest("hex");
      let r, d;
      try {
        r = await fetch(url, { method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, token: exp + "." + sig }) });
        d = await r.json().catch(() => ({}));
      } catch (e) { throw upstreamError(e, "Drive 腳本連線失敗"); }
      if (!r.ok || d.error)
        throw new ApiError(502, "drive_failed",
          d.error || ("Apps Script HTTP " + r.status));
      return d;
    };
    const normUpdated = v => {
      const n = Number(v);
      if (!(n > 0)) return null;
      return n < 1e12 ? Math.round(n * 1000) : Math.round(n); /* 秒→毫秒 */
    };
    const listDriveModels = async () => {
      const d = await driveScript({ action: "list_models" });
      return (Array.isArray(d.files) ? d.files : [])
        .filter(f => isObj(f) && /\.(glb|fbx)$/i.test(String(f.name || "")) &&
          Number.isInteger(Number(f.size)) && Number(f.size) > 0)
        .map(f => ({ name: String(f.name), size: Number(f.size),
          updated: f.updated === undefined ? null : f.updated,
          updated_ms: normUpdated(f.updated), id: f.id }))
        .sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0) ||
          b.size - a.size || a.name.localeCompare(b.name));
    };

    /* Drive 大檔直傳 token */
    if (body.drive_upload_token) {
      enforceRate(req, "drive", 60, 10 * 60 * 1000);
      const url = process.env.DRIVE_UPLOAD_URL;
      const secret = process.env.DRIVE_UPLOAD_SECRET;
      if (!url || !secret)
        throw new ApiError(501, "drive_not_configured",
          "Drive 大檔直傳尚未設定（缺 DRIVE_UPLOAD_URL / DRIVE_UPLOAD_SECRET），請先完成 Apps Script 部署授權");
      const exp = Date.now() + 2 * 3600 * 1000;
      const sig = createHmac("sha256", secret).update(String(exp)).digest("hex");
      return send(200, { ok: true, url, token: exp + "." + sig, exp });
    }
    if (body.drive_folder_url) {
      enforceRate(req, "drive", 60, 10 * 60 * 1000);
      const d = await driveScript({ action: "folder_url" });
      if (!d.url)
        throw new ApiError(502, "drive_failed",
          "腳本未回傳資料夾網址，請更新 Apps Script 部署版本");
      return send(200, { ok: true, url: d.url });
    }
    if (body.drive_list_models) {
      enforceRate(req, "drive", 60, 10 * 60 * 1000);
      const files = await listDriveModels();
      return send(200, { ok: true, files });
    }
    /* L5 drive_delete 比對加強：先 list 核對恰一筆完全吻合（name+size，
       有給 updated/id 須一併吻合；多筆同名同大小但 updated 不同→409 拒刪），
       刪後再 list 確認已消失。 */
    if (body.drive_delete_model) {
      enforceRate(req, "drive", 60, 10 * 60 * 1000);
      const dm = body.drive_delete_model;
      if (!isObj(dm))
        throw bad("invalid_delete", "drive_delete_model 必須是物件");
      const name = reqString(dm.name, "drive_delete_model.name", 200);
      if (/[/\\]/.test(name) || !/\.(glb|fbx)$/i.test(name))
        throw unproc("invalid_delete", "drive_delete_model.name 須為 GLB/FBX 檔名");
      const size = Number(dm.size);
      if (!Number.isInteger(size) || size <= 0 || size > DRIVE_MODEL_MAX_BYTES)
        throw unproc("invalid_delete", "drive_delete_model.size 不正確");
      const wantUpdated = dm.updated === undefined || dm.updated === null
        ? null : normUpdated(dm.updated);
      const wantId = dm.id === undefined || dm.id === null
        ? null : reqString(String(dm.id), "drive_delete_model.id", 200);
      const matches = (await listDriveModels()).filter(f =>
        f.name === name && f.size === size &&
        (wantUpdated === null || f.updated_ms === wantUpdated) &&
        (wantId === null || String(f.id || "") === wantId));
      if (!matches.length)
        throw unproc("drive_file_not_found",
          "Drive 資料夾找不到完全吻合的模型（" + name + "，" + size +
          " bytes），未刪除任何檔案");
      const distinctUpdated = new Set(matches.map(f => f.updated_ms));
      if (matches.length > 1 && wantUpdated === null && wantId === null &&
          distinctUpdated.size > 1)
        throw new ApiError(409, "drive_delete_ambiguous",
          "Drive 有 " + matches.length + " 個同名同大小但更新時間不同的模型，" +
          "請帶 updated 或 id 指定要刪的那一筆，未刪除任何檔案",
          { matches: matches.map(f => ({ name: f.name, size: f.size,
            updated: f.updated })) });
      const d = await driveScript({ action: "delete_file", name, size,
        ...(wantUpdated !== null ? { updated: dm.updated } : {}),
        ...(wantId !== null ? { id: wantId } : {}) });
      const after = (await listDriveModels()).filter(f =>
        f.name === name && f.size === size &&
        (wantUpdated === null || f.updated_ms === wantUpdated) &&
        (wantId === null || String(f.id || "") === wantId));
      if (after.length >= matches.length)
        throw new ApiError(502, "drive_delete_unverified",
          "已要求刪除 Drive 原始檔，但複查仍存在（" + name +
          "），請人工確認 Drive 資料夾", { deleted: false });
      return send(200, { ok: true, deleted: d.deleted !== false,
        verified: true, remaining_matches: after.length });
    }

    /* 動作版本挑選同步：寫回 public/assets/rig-selections.json，QR 頁讀同一份。
       M6：既有檔解析失敗絕不覆寫清空；並發衝突（409/422）重讀合併重試。 */
    if (body.rig_selection) {
      enforceRate(req, "rig_selection", 120, 10 * 60 * 1000);
      const rs = body.rig_selection;
      if (!isObj(rs)) throw bad("invalid_rig_selection", "rig_selection 必須是物件");
      const project = reqString(rs.project, "rig_selection.project", 80);
      const style = rs.style === undefined || rs.style === null || rs.style === ""
        ? "" : reqString(rs.style, "rig_selection.style", 60);
      if (style && !/^[a-z0-9][a-z0-9-]*$/.test(style))
        throw unproc("invalid_rig_selection", "rig_selection.style 不正確");
      if (!isObj(rs.selection) || !Object.keys(rs.selection).length ||
          Object.keys(rs.selection).length > 24)
        throw unproc("invalid_rig_selection", "rig_selection.selection 不正確");
      const clean = {};
      for (const [action, v] of Object.entries(rs.selection)) {
        reqString(action, "rig_selection 動作名", 20);
        if (!isObj(v))
          throw unproc("invalid_rig_selection", "rig_selection 動作內容不正確");
        const version = String(v.version || "");
        if (!/^[a-zA-Z0-9_-]{0,40}$/.test(version))
          throw unproc("invalid_rig_selection", "rig_selection.version 不正確");
        if (v.enabled !== undefined && typeof v.enabled !== "boolean")
          throw unproc("invalid_rig_selection", "rig_selection.enabled 必須是布林值");
        clean[action] = { version, enabled: v.enabled !== false };
      }
      const path = "public/assets/rig-selections.json";
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        let existing = {}, sha;
        try {
          const cur = await gh(ghRepo + "/contents/" + path +
            "?ref=" + encodeURIComponent(branch), token);
          sha = cur.sha;
          const text = Buffer.from(
            String(cur.content || "").replace(/\s/g, ""), "base64")
            .toString("utf8");
          try { existing = JSON.parse(text || "{}"); }
          catch (e) {
            throw new ApiError(502, "rig_selection_corrupt",
              "rig-selections.json 現有內容無法解析，為避免覆寫清空已中止儲存，請人工檢查該檔");
          }
          if (!isObj(existing))
            throw new ApiError(502, "rig_selection_corrupt",
              "rig-selections.json 現有內容不是物件，為避免覆寫清空已中止儲存");
        } catch (e) {
          if (e instanceof ApiError) throw e;
          if (e.status !== 404) throw upstreamError(e, "讀取動作版本挑選失敗");
          existing = {}; sha = undefined; /* 檔案不存在才新建 */
        }
        existing[project + "|" + style] = clean;
        try {
          await commitFile(path, "rig: 動作版本挑選 " + project,
            Buffer.from(JSON.stringify(existing, null, 2) + "\n", "utf8")
              .toString("base64"), sha);
          return send(200, { ok: true, selection: clean });
        } catch (e) {
          lastErr = e;
          if (e.status === 409 || e.status === 422) continue; /* 並發衝突重試 */
          throw upstreamError(e, "儲存動作版本挑選失敗");
        }
      }
      throw upstreamError(lastErr, "儲存動作版本挑選失敗（並發衝突重試仍失敗）");
    }

    /* 分段上傳（模型或過大圖片）：只 commit 分段檔，不開 issue。
       M5：總段數依類型封頂（模型 20MB→8 段、原圖 25MB→12 段），
       路徑加隨機碼防 slug/同秒碰撞。 */
    const chunkReq = body.file_chunk || body.model_chunk;
    if (chunkReq) {
      enforceRate(req, "upload", 400, 10 * 60 * 1000);
      const mc = chunkReq;
      if (!isObj(mc)) throw bad("invalid_chunk", "file_chunk 必須是物件");
      const ext = String(mc.format || "").toLowerCase();
      const isModel = MODEL_EXTS.includes(ext);
      if (!isModel && !IMAGE_EXTS.includes(ext))
        throw unproc("invalid_chunk", "分段上傳格式不支援：" + ext);
      const total = Number(mc.total), index = Number(mc.index);
      const maxTotal = isModel ? 8 : 12;
      if (!Number.isInteger(total) || total < 1 || total > maxTotal ||
          !Number.isInteger(index) || index < 0 || index >= total)
        throw unproc("invalid_chunk",
          "分段序號不正確（" + ext + " 上限 " + maxTotal + " 段）");
      checkBase64(mc.content_base64, "file_chunk.content_base64", CHUNK_B64_MAX);
      const bytes = b64Bytes(mc.content_base64);
      const cap = isModel ? MODEL_MAX_BYTES : IMAGE_MAX_BYTES;
      if (bytes > CHUNK_BYTES_MAX)
        throw unproc("invalid_chunk", "單段內容超過上限");
      if (mc.total_size !== undefined && mc.total_size !== null) {
        const ts = Number(mc.total_size);
        if (!Number.isInteger(ts) || ts <= 0 || ts > cap ||
            ts > total * CHUNK_BYTES_MAX ||
            ts <= (total - 1) * 1024) /* 明顯與段數不符 */
          throw unproc("chunk_size_mismatch",
            "file_chunk.total_size 與分段數不一致或超過上限");
      }
      const project = reqString(mc.project || "project", "file_chunk.project", 80);
      const group = slugify(mc.group || "model");
      const stamp = safeStamp(mc.stamp);
      if (!/^[A-Za-z0-9-]{1,60}$/.test(stamp))
        throw unproc("invalid_chunk", "file_chunk.stamp 不正確");
      const part = String(index + 1).padStart(2, "0");
      const path = "inbox/" + stamp + "-" + slugify(project) + "-" + group +
        "-" + rand(8) + "." + ext + ".part" + part;
      try {
        const url = await commitFile(path,
          "upload: " + group + " " + project + " (" + (index + 1) + "/" + total + ")",
          mc.content_base64);
        return send(200, { ok: true, path, url, index, total, bytes });
      } catch (e) { throw upstreamError(e, "分段上傳失敗"); }
    }

    /* 原圖背景逐張上傳原檔：只 commit，不開 issue */
    if (body.image_upload) {
      enforceRate(req, "upload", 400, 10 * 60 * 1000);
      const iu = body.image_upload;
      if (!isObj(iu)) throw bad("invalid_upload", "image_upload 必須是物件");
      const ext = String(iu.ext || "png").toLowerCase();
      if (!IMAGE_EXTS.includes(ext))
        throw unproc("invalid_upload", "圖片格式不支援：" + ext);
      const total = iu.total === undefined ? 1 : Number(iu.total);
      const index = iu.index === undefined ? 0 : Number(iu.index);
      if (!Number.isInteger(total) || total < 1 || total > 50 ||
          !Number.isInteger(index) || index < 0 || index >= total)
        throw unproc("invalid_upload", "圖片上傳序號不正確");
      checkBase64(iu.content_base64, "image_upload.content_base64", CHUNK_B64_MAX);
      const project = reqString(iu.project || "project", "image_upload.project", 80);
      const path = "inbox/" + safeStamp(iu.stamp) + "-" + slugify(project) +
        "-orig-" + rand(8) + "." + ext;
      try {
        const url = await commitFile(path,
          "upload: 圖片 " + project + " (" + (index + 1) + "/" + total + ")",
          iu.content_base64);
        return send(200, { ok: true, path, url, index, total,
          bytes: b64Bytes(iu.content_base64) });
      } catch (e) { throw upstreamError(e, "圖片上傳失敗"); }
    }

    /* 批次圖片上傳：全部驗證通過才開始 commit；部分失敗回已成功路徑，
       呼叫端可只重傳失敗的那幾張，不必整批重來。 */
    if (body.image_batch) {
      enforceRate(req, "upload", 400, 10 * 60 * 1000);
      const ib = body.image_batch;
      if (!isObj(ib) || !Array.isArray(ib.images) ||
          !ib.images.length || ib.images.length > 24)
        throw unproc("invalid_batch", "image_batch.images 不正確（1–24 張）");
      const project = reqString(ib.project || "project", "image_batch.project", 80);
      let totalChars = 0;
      const list = ib.images.map((im, i) => {
        if (!isObj(im))
          throw unproc("invalid_batch", "image_batch.images[" + i + "] 必須是物件");
        const ext = String(im.ext || "png").toLowerCase();
        if (!IMAGE_EXTS.includes(ext))
          throw unproc("invalid_batch", "批次圖片格式不支援：" + ext);
        checkBase64(im.content_base64,
          "image_batch.images[" + i + "].content_base64", INLINE_B64_MAX);
        totalChars += im.content_base64.length;
        return { ext, content_base64: im.content_base64 };
      });
      if (totalChars > INLINE_B64_MAX)
        throw new ApiError(413, "payload_too_large",
          "批次圖片總量太大，請減少原圖張數或改用較小的圖");
      const stamp = safeStamp(ib.stamp);
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const path = "inbox/" + stamp + "-" + slugify(project) +
          "-" + (i + 1) + "-" + rand(8) + "." + list[i].ext;
        try {
          const url = await commitFile(path,
            "upload: 圖片批次 " + project + " (" + (i + 1) + "/" + list.length + ")",
            list[i].content_base64);
          out.push({ path, url });
        } catch (e) {
          const up = upstreamError(e, "批次圖片上傳中斷");
          up.extra = { ...up.extra, partial: true, images: out,
            failed_index: i, total: list.length };
          up.message += "（已成功 " + out.length + "/" + list.length +
            " 張，成功路徑在 images 欄位）";
          throw up;
        }
      }
      return send(200, { ok: true, images: out });
    }

    /* ---------- 最終送單（metadata） ----------
       M4：所有驗證（metadata/actions/originals/images/model 結構、
       已上傳路徑存在與大小、Drive 新增模型挑選）都在第一個 commit 之前完成。 */
    enforceRate(req, "order", 30, 10 * 60 * 1000);
    const metadata = validateMetadata(body.metadata);
    const images = validateImages(body);
    const modelPlan = validateModel(
      body.model_file ?? metadata.model_file);
    const isDeleteOrder = DELETE_TYPES.includes(metadata.type);
    const isRigOrder = metadata.type === "外部3D綁骨動畫";
    if (isRigOrder && !modelPlan)
      throw unproc("rig_model_required",
        "外部3D綁骨動畫必須附模型檔（Drive 資料夾／Drive 直傳／分段／直接上傳），未建單");
    if (isRigOrder && !metadata.actions.length)
      throw unproc("rig_actions_required", "外部3D綁骨動畫至少勾選一個動作，未建單");
    if (!images.length && !isDeleteOrder && !isRigOrder)
      throw unproc("images_required", "缺少圖片，未建單");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const warnings = [];

    /* 刪除/回收筒單：無附圖，commit inbox 標記觸發自動接單，再開 issue。
       標記已 commit 但 issue 失敗時明確回報 marker_path（接單端可能已處理）。 */
    if (isDeleteOrder && !images.length) {
      const markerPath = "inbox/" + stamp + "-" + slugify(metadata.project) +
        "-delete-" + rand(8) + ".json";
      const fullMeta = { ...metadata, image_path: markerPath,
        image_paths: [markerPath], images: [] };
      delete fullMeta.model_file;
      try {
        await commitFile(markerPath,
          "inbox: " + metadata.type + " " + metadata.project,
          Buffer.from(JSON.stringify({ metadata: fullMeta }, null, 2))
            .toString("base64"));
      } catch (e) { throw upstreamError(e, "寫入刪除標記失敗"); }
      await ensureLabels();
      const issueBody = [metadata.note || "", "",
        "類型：" + metadata.type,
        "範圍 scope：" + (metadata.scope || "") + "／stage：" + (metadata.stage || "") +
          "／asset：" + (metadata.asset || "") + "／pose：" + (metadata.pose || "") +
          "／variant_style：" + (metadata.variant_style || ""),
        "連帶 cascade：" + metadata.cascade +
          (metadata.orphan_downstream ? "（只刪本體，下游標示孤兒）" : ""),
        "", "```json",
        JSON.stringify(fullMeta, null, 2).replace(/```/g, "``\\`"), "```"].join("\n");
      let issue;
      try {
        issue = await createIssue(
          "[" + metadata.type + "] " + metadata.project, issueBody);
      } catch (e) {
        e.extra = { ...e.extra, marker_committed: true, marker_path: markerPath };
        e.message += "（刪除標記已寫入 " + markerPath +
          "，自動接單可能已處理，請勿重複送出，先確認回收筒狀態）";
        throw e;
      }
      return send(200, { ok: true, issue_url: issue.html_url,
        issue_number: issue.number, image_path: markerPath,
        image_paths: [markerPath], marker_ok: true });
    }

    /* 已上傳路徑存在性＋大小核對（圖片與模型分段，commit 前） */
    const refPaths = [...new Set([
      ...images.flatMap(im => im.parts || (im.path ? [im.path] : [])),
      ...(modelPlan && modelPlan.kind === "parts" ? modelPlan.parts : []),
    ])];
    if (refPaths.length > 128)
      throw unproc("invalid_images", "已上傳路徑太多");
    const sizeByPath = new Map();
    await Promise.all(refPaths.map(async p =>
      sizeByPath.set(p, await repoFileSize(p))));
    for (const im of images) {
      if (im.path) {
        im.bytes = sizeByPath.get(im.path);
        if (im.bytes > IMAGE_MAX_BYTES)
          throw unproc("image_too_large", "已上傳圖片超過 25 MB 上限：" + im.path);
      } else if (im.parts) {
        im.bytes = im.parts.reduce((n, p) => n + sizeByPath.get(p), 0);
        if (im.bytes > IMAGE_MAX_BYTES + CHUNK_BYTES_MAX)
          throw unproc("image_too_large", "分段圖片總量超過上限");
      }
    }
    let modelInfo = null;
    let drivePicked = null, driveOtherFresh = [];
    if (modelPlan) {
      if (modelPlan.kind === "parts") {
        const total = modelPlan.parts.reduce((n, p) => n + sizeByPath.get(p), 0);
        if (total > MODEL_MAX_BYTES)
          throw unproc("model_too_large", "model_file 分段總量超過 20 MB 上限");
        if (modelPlan.claimedSize !== null && modelPlan.claimedSize !== total)
          throw unproc("model_size_mismatch",
            "model_file.size（" + modelPlan.claimedSize +
            "）與分段實際總量（" + total + " bytes）不一致，請重新上傳，未建單");
        modelInfo = { name: modelPlan.name, size: total,
          format: modelPlan.ext, parts: modelPlan.parts };
      } else if (modelPlan.kind === "drive") {
        modelInfo = { name: modelPlan.name, size: modelPlan.claimedSize,
          format: modelPlan.ext, drive: modelPlan.drive };
      } else if (modelPlan.kind === "content") {
        modelInfo = { name: modelPlan.name, size: modelPlan.bytes,
          format: modelPlan.ext, _content: modelPlan.content_base64 };
      }
    }

    /* M3 Drive 資料夾新增模型：依更新時間排序挑最新；
       baseline 後端化（inbox/drive-model-baseline.json 記已送出指紋清單），
       與前端 baseline 任一吻合都算已送出；多個新增檔挑最新、其餘明確回報。 */
    let baselineState = null; /* {data, sha, corrupt} */
    const readBaseline = async () => {
      try {
        const cur = await gh(ghRepo + "/contents/" + BASELINE_PATH +
          "?ref=" + encodeURIComponent(branch), token);
        const text = Buffer.from(
          String(cur.content || "").replace(/\s/g, ""), "base64").toString("utf8");
        const data = JSON.parse(text || "{}");
        if (!isObj(data) || (data.projects !== undefined && !isObj(data.projects)))
          return { data: { projects: {} }, sha: cur.sha, corrupt: true };
        if (!data.projects) data.projects = {};
        return { data, sha: cur.sha, corrupt: false };
      } catch (e) {
        if (e.status === 404)
          return { data: { projects: {} }, sha: undefined, corrupt: false };
        if (e instanceof SyntaxError)
          return { data: { projects: {} }, sha: undefined, corrupt: true };
        warnings.push("讀取 Drive baseline 失敗，改用前端紀錄判斷新增模型：" + e.message);
        return { data: { projects: {} }, sha: undefined, corrupt: true };
      }
    };
    if (modelPlan && modelPlan.kind === "drive_folder") {
      const files = await listDriveModels(); /* 已依 updated 由新到舊排序 */
      if (!files.length)
        throw unproc("drive_folder_empty",
          "Drive 資料夾裡還沒有 GLB/FBX 模型，請先按「開啟我的 Google Drive 資料夾」上傳完成再送出（未建單）");
      baselineState = await readBaseline();
      const history = Array.isArray(baselineState.data.projects[metadata.project])
        ? baselineState.data.projects[metadata.project] : [];
      const fingerprints = [...history,
        ...(modelPlan.baseline ? [modelPlan.baseline] : [])];
      const isSubmitted = f => fingerprints.some(b =>
        b && f.name === b.name && f.size === Number(b.size) &&
        (b.updated === undefined || b.updated === null ||
         f.updated_ms === null || f.updated_ms === normUpdated(b.updated)));
      const fresh = files.filter(f => !isSubmitted(f));
      if (!fresh.length)
        throw unproc("no_new_drive_model",
          "Drive 資料夾沒有新增的 GLB/FBX 模型（最新仍是上次送出的「" +
          files[0].name + "」），請上傳新模型後再送出（未建單）");
      drivePicked = fresh[0];
      driveOtherFresh = fresh.slice(1);
      if (drivePicked.size > DRIVE_MODEL_MAX_BYTES)
        throw unproc("model_too_large", "Drive 模型檔超過 600 MB 上限，請先減面／壓縮");
      if (driveOtherFresh.length)
        warnings.push("Drive 資料夾另有 " + driveOtherFresh.length +
          " 個新增模型未送出（" +
          driveOtherFresh.map(f => f.name).join("、") +
          "），本次只送最新的一個；其餘保留，下次送單會再挑選");
      modelInfo = { name: drivePicked.name.slice(0, 160),
        size: drivePicked.size, updated: drivePicked.updated,
        format: drivePicked.name.split(".").pop().toLowerCase(),
        source: "google-drive-folder", drive_folder: true };
    }

    /* 驗證全過才開始 commit：inline 圖片、直接上傳模型。
       中途失敗回已 commit 路徑，呼叫端可改帶路徑重送不重傳。 */
    const committed = [];
    try {
      for (let i = 0; i < images.length; i++) {
        const im = images[i];
        const base = { name: im.name, role: im.role, kind: im.kind, ext: im.ext };
        if (im.parts) {
          committed.push({ ...base, path: im.parts[0], parts: im.parts, url: "" });
        } else if (im.path) {
          committed.push({ ...base, path: im.path,
            url: "https://raw.githubusercontent.com/" + owner + "/" + repo +
              "/" + branch + "/" + im.path });
        } else {
          const suffix = images.length > 1 ? "-" + (i + 1) : "";
          const path = "inbox/" + stamp + "-" + slugify(metadata.project) +
            suffix + "-" + rand(8) + "." + im.ext;
          const url = await commitFile(path,
            "inbox: " + metadata.type + " " + metadata.project +
              (images.length > 1 ? " (" + (i + 1) + "/" + images.length + ")" : ""),
            im.image_base64);
          committed.push({ ...base, path, url });
        }
      }
      if (modelInfo && modelInfo._content) {
        const modelPath = "inbox/" + stamp + "-" + slugify(metadata.project) +
          "-model-" + rand(8) + "." + modelInfo.format;
        const url = await commitFile(modelPath,
          "inbox: " + metadata.type + " " + metadata.project + " 模型檔",
          modelInfo._content);
        delete modelInfo._content;
        modelInfo.path = modelPath;
        modelInfo.url = url;
      }
    } catch (e) {
      const up = upstreamError(e, "上傳圖片/模型失敗");
      up.extra = { ...up.extra, partial: true,
        committed_paths: committed.map(c => c.path) };
      throw up;
    }
    const path = committed.length ? committed[0].path
      : "inbox/" + stamp + "-" + slugify(metadata.project) + "-order.json";
    const imageUrl = committed.length ? committed[0].url : "";

    await ensureLabels();
    const metaClone = { ...metadata };
    delete metaClone.model_file; /* baseline 等前端欄位不進公開製作單 */
    const fullMeta = { ...metaClone, image_path: path, image_url: imageUrl,
      image_paths: committed.map(c => c.path), images: committed,
      ...(modelInfo ? { model_file: modelInfo } : {}) };
    const issueBody = [
      metadata.note || "（無批註說明）",
      "",
      "立繪風格：" + (metadata.style.label || metadata.style.id),
      ...(metadata.type === "換風格重製" && metadata.from_style
        ? ["風格變更：" + (metadata.from_style.label || metadata.from_style.id) +
           " → " + (metadata.style.label || metadata.style.id) +
           (metadata.base_project ? "（原專案：" + metadata.base_project + "）" : "")]
        : []),
      ...(metadata.pose
        ? ["視圖姿勢 pose：" + metadata.pose + (metadata.pose === "spread"
            ? "（展翅・綁骨版，資產欄位 viewsSpread；空中展翅飛行五方向正前方/正後方/正上方/正下方/側面，翅膀完全展開與身體分離、中性飛行姿勢、整組一張生成裁五面、每面衍生剪影+深度）"
            : "（合翅・列印版，資產欄位 views；翅膀收摺站立、整組一張生成裁三面、每面衍生剪影+深度）")]
        : []),
      ...(metadata.actions.length
        ? ["想要的動作：" + metadata.actions.join("、")] : []),
      ...(modelInfo ? ["外部 3D 模型檔：" + modelInfo.name + "（" +
        modelInfo.format.toUpperCase() +
        (modelInfo.size ? "，" + modelInfo.size + " bytes" : "") + "）",
        ...(modelInfo.drive_folder
          ? ["模型檔在使用者 Google Drive 資料夾（未開共用；本單不附 folder/file id 或連結）。",
             "製作端取檔流程：用 ~/workspace/drive-big-upload/drive_fetch.py <檔名> <大小bytes> <輸出路徑> 一次完成" +
               "下載+大小校驗+刪除 Drive 原始檔（經正式站 API 密碼門通道，secret 不經製作端）；" +
               "禁止繞過該工具直接下載，否則原始檔不會被刪。校驗 Blender 可開啟後再減面綁骨；原始大檔不要 commit 進 repo。" +
               "刪檔失敗必須寫入看板錯誤欄並回報，不得默默略過。",
             ...(driveOtherFresh.length
               ? ["注意：Drive 資料夾另有新增模型未送出：" +
                  driveOtherFresh.map(f => f.name + "（" + f.size + " bytes）")
                    .join("、") + "，本次只處理上面最新的一個。"]
               : [])]
          : modelInfo.drive
          ? ["模型檔在 Google Drive 直傳資料夾：upload_id=" + modelInfo.drive.upload_id +
             "，共 " + modelInfo.drive.chunks + " 段，SHA-256=" + modelInfo.drive.sha256 +
             "（下載分段依序串接、校驗後處理，處理完刪除原始分段）"]
          : modelInfo.parts
          ? ["模型分段檔（依序串接還原）：" + modelInfo.parts.join("、")]
          : ["模型檔路徑：" + modelInfo.path])] : []),
      "",
      ...(metadata.originals && !isRigOrder
        ? ["原圖參考：" + metadata.originals.count + " 張（" +
           (metadata.originals.items || []).map(o => o.name + "/" + o.role).join("、") + "）"]
        : []),
      ...(isRigOrder ? ["參考圖：不附圖，製作端直接讀專案資產庫的立繪與視圖對照形態。"] : []),
      "",
      ...committed.flatMap(c => [
        (c.kind === "original" ? "原圖參考（" + c.role + "）：" + c.name : "標註圖"),
        ...(c.parts
          ? ["圖片分段檔（依序串接還原）：" + c.parts.join("、")]
          : ["![" + metadata.project + " " + c.name + "](" + c.url + ")"]),
        "",
      ]),
      "",
      "```json",
      JSON.stringify(fullMeta, null, 2).replace(/```/g, "``\\`"),
      "```",
    ].join("\n");
    let issue;
    try {
      issue = await createIssue(
        "[" + metadata.type + "] " + metadata.project, issueBody);
    } catch (e) {
      e.extra = { ...e.extra, partial: true,
        committed_paths: committed.map(c => c.path) };
      e.message += "（圖片已上傳，路徑在 committed_paths，可帶路徑重送不重傳）";
      throw e;
    }

    /* 逐圖/分段先上傳時前面只有 upload: commit，補 inbox: 標記觸發自動接單。
       L2：標記失敗明確回報 marker_ok:false＋warning，不假裝全成功。 */
    let markerOk = true;
    if (!images.length || images.some(im => !im.image_base64)) {
      try {
        const markerPath = "inbox/" + stamp + "-" + slugify(metadata.project) +
          "-order-" + rand(8) + ".json";
        await commitFile(markerPath,
          "inbox: " + metadata.type + " " + metadata.project,
          Buffer.from(JSON.stringify({ metadata: fullMeta,
            issue_number: issue.number, issue_url: issue.html_url }, null, 2))
            .toString("base64"));
      } catch (e) {
        markerOk = false;
        warnings.push("製作單已建立（#" + issue.number +
          "），但自動接單標記寫入失敗：" + e.message +
          "，製作端可能不會自動接單，請人工確認");
      }
    }

    /* Drive baseline 後端寫入（建單成功後才記，避免失敗的單吃掉新增模型）；
       並發衝突重讀合併重試；寫入失敗回 warning，前端 baseline 仍可擋重送。 */
    if (drivePicked && baselineState && !baselineState.corrupt) {
      const entry = { name: drivePicked.name, size: drivePicked.size,
        updated: drivePicked.updated, submitted_at: new Date().toISOString(),
        issue_number: issue.number };
      let written = false, lastErr = null;
      for (let attempt = 0; attempt < 3 && !written; attempt++) {
        const state = attempt === 0 ? baselineState : await readBaseline();
        if (state.corrupt) break;
        const list = Array.isArray(state.data.projects[metadata.project])
          ? state.data.projects[metadata.project] : [];
        if (!list.some(b => b.name === entry.name && b.size === entry.size &&
            normUpdated(b.updated) === normUpdated(entry.updated)))
          list.push(entry);
        state.data.projects[metadata.project] = list.slice(-20);
        try {
          await commitFile(BASELINE_PATH,
            "baseline: Drive 模型已送出 " + metadata.project,
            Buffer.from(JSON.stringify(state.data, null, 2) + "\n", "utf8")
              .toString("base64"), state.sha);
          written = true;
        } catch (e) {
          lastErr = e;
          if (e.status !== 409 && e.status !== 422) break;
        }
      }
      if (!written)
        warnings.push("Drive baseline 後端寫入失敗：" +
          ((lastErr && lastErr.message) || "現有 baseline 無法解析") +
          "（前端仍有紀錄，下次送單仍會檢查新增模型）");
    } else if (drivePicked && baselineState && baselineState.corrupt) {
      warnings.push("Drive baseline 現有內容無法解析，未覆寫；" +
        "本次靠前端紀錄判斷，請人工檢查 " + BASELINE_PATH);
    }

    return send(200, {
      ok: true,
      marker_ok: markerOk,
      ...(warnings.length ? { warning: warnings.join("；"), warnings } : {}),
      issue_url: issue.html_url,
      issue_number: issue.number,
      image_path: path,
      image_paths: committed.map(c => c.path),
      ...(driveOtherFresh.length
        ? { drive_other_fresh_files: driveOtherFresh.map(f =>
            ({ name: f.name, size: f.size, updated: f.updated })) } : {}),
      ...(modelInfo ? { model_file: modelInfo } : {}),
    });
  } catch (err) {
    const e = err instanceof ApiError ? err : upstreamError(err);
    if (e.extra && e.extra.retry_after && res.setHeader)
      res.setHeader("Retry-After", String(e.extra.retry_after));
    return send(e.status, { error: e.message, code: e.code, ...e.extra });
  }
}
