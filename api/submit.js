// Vercel serverless function: POST /api/submit
// 把標註圖 commit 到 repo 的 inbox/，再開 GitHub issue 當製作單。
// 需要環境變數：GITHUB_TOKEN、GITHUB_OWNER、GITHUB_REPO（可選 GITHUB_BRANCH，預設 main）
// 大檔防 413＋顧免費版用量：Vercel 單次請求約 4.5 MB 上限。能合併就單次送完；
// 超限時 image_batch 把多張圖打包成接近上限的批次上傳，file_chunk 分段上傳
// （每段約 2.8 MB binary，GLB/FBX 模型與過大圖片共用，model_chunk 為舊名相容），
// 最終送單 images[] 只帶已上傳路徑；也支援舊版單次 images[] base64 與
// model_file.content_base64 直接 binary。
export const config = { maxDuration: 60 };
const MODEL_MAX_BYTES = 20 * 1024 * 1024; /* repo 分段路徑上限 */
const DRIVE_MODEL_MAX_BYTES = 600 * 1024 * 1024; /* Drive 直傳上限 */
import { createHmac } from "node:crypto";

function slugify(s) {
  const slug = String(s || "project")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "project";
}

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
    throw new Error(
      "GitHub API " + path + " 失敗（HTTP " + res.status + "）：" +
        (data.message || "unknown")
    );
  }
  return data;
}

const AUTH_HASH =
  "4fc53e8e2a35743bf0c215ac06b8be4c148af19baf3815ee4790ec8b5e3da94e";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if ((req.headers["x-workbench-auth"] || "") !== AUTH_HASH) {
    return res.status(401).json({ error: "unauthorized：請先在工作台輸入密碼登入" });
  }
  const token = process.env.GITHUB_TOKEN;
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const branch = process.env.GITHUB_BRANCH || "main";
  const missing = [
    ["GITHUB_TOKEN", token],
    ["GITHUB_OWNER", owner],
    ["GITHUB_REPO", repo],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    return res.status(500).json({
      error: "missing_env: " + missing.join(", ") + "（請在 Vercel 專案設定環境變數）",
      missing,
    });
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};

  /* Drive 大檔直傳：密碼門通過後發 2 小時 HMAC token，前端直傳 Apps Script。
     需 Vercel env：DRIVE_UPLOAD_URL（Apps Script /exec）、DRIVE_UPLOAD_SECRET（與腳本屬性相同） */
  if (body.drive_upload_token) {
    const url = process.env.DRIVE_UPLOAD_URL, secret = process.env.DRIVE_UPLOAD_SECRET;
    if (!url || !secret) return res.status(501).json({
      error: "Drive 大檔直傳尚未設定（缺 DRIVE_UPLOAD_URL / DRIVE_UPLOAD_SECRET），請先完成 Apps Script 部署授權" });
    const exp = Date.now() + 2 * 3600 * 1000;
    const sig = createHmac("sha256", secret).update(String(exp)).digest("hex");
    return res.status(200).json({ ok: true, url, token: exp + "." + sig, exp });
  }

  /* Drive 資料夾：folder id 只存在 Apps Script 指令碼屬性，經 token 向腳本取得
     資料夾網址，只回給已通過密碼門的前端；不寫進 repo、不附公開製作單。 */
  const driveScript = async (payload) => {
    const url = process.env.DRIVE_UPLOAD_URL, secret = process.env.DRIVE_UPLOAD_SECRET;
    if (!url || !secret) throw new Error("Drive 尚未設定（缺 DRIVE_UPLOAD_URL / DRIVE_UPLOAD_SECRET）");
    const exp = Date.now() + 2 * 3600 * 1000;
    const sig = createHmac("sha256", secret).update(String(exp)).digest("hex");
    const r = await fetch(url, { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, token: exp + "." + sig }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || ("Apps Script HTTP " + r.status));
    return d;
  };
  if (body.drive_folder_url) {
    try {
      const d = await driveScript({ action: "folder_url" });
      if (!d.url) throw new Error("腳本未回傳資料夾網址，請更新 Apps Script 部署版本");
      return res.status(200).json({ ok: true, url: d.url });
    } catch (err) {
      return res.status(502).json({ error: "取得 Drive 資料夾連結失敗：" + err.message +
        "（請確認 Apps Script 已貼新版 Code.gs 並更新部署版本）" });
    }
  }

  /* 製作端取檔/刪檔通道（密碼門保護）：secret 只在 Vercel env，製作端不持有。
     下載校驗通過後必須呼叫 drive_delete_model，否則原始檔留在 Drive（2026-12-17 教訓：
     製作端繞過 drive_fetch 直接下載、delete_file 從未執行）。只刪檔名+大小完全吻合者。 */
  if (body.drive_list_models) {
    try {
      const d = await driveScript({ action: "list_models" });
      return res.status(200).json({ ok: true,
        files: (d.files || []).map(f => ({ name: f.name, size: f.size, updated: f.updated, id: f.id })) });
    } catch (err) {
      return res.status(502).json({ error: "列出 Drive 模型失敗：" + err.message });
    }
  }
  if (body.drive_delete_model) {
    const dm = body.drive_delete_model;
    if (!dm.name || !Number(dm.size))
      return res.status(400).json({ error: "drive_delete_model 需 name 與 size（完全吻合才刪）" });
    try {
      const d = await driveScript({ action: "delete_file",
        name: String(dm.name), size: Number(dm.size) });
      return res.status(200).json({ ok: true, deleted: d.deleted });
    } catch (err) {
      return res.status(502).json({ error: "刪除 Drive 原始檔失敗：" + err.message });
    }
  }

  /* 動作版本挑選同步：工作台每動作選來源版本＋啟用開關，寫回
     public/assets/rig-selections.json，QR 頁讀同一份（部署後生效）。 */
  if (body.rig_selection) {
    const rs = body.rig_selection;
    const project = String(rs.project || "").slice(0, 60);
    const style = String(rs.style || "").slice(0, 60);
    const sel = rs.selection;
    if (!project || !sel || typeof sel !== "object" || Array.isArray(sel))
      return res.status(400).json({ error: "rig_selection 參數不正確" });
    const clean = {};
    for (const [action, v] of Object.entries(sel).slice(0, 24)) {
      if (!v || typeof v !== "object") continue;
      clean[String(action).slice(0, 20)] = {
        version: String(v.version || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40),
        enabled: v.enabled !== false };
    }
    if (!Object.keys(clean).length)
      return res.status(400).json({ error: "rig_selection 無有效動作" });
    try {
      const path = "public/assets/rig-selections.json";
      let existing = {}, sha;
      try {
        const cur = await gh("/repos/" + owner + "/" + repo + "/contents/" + path +
          "?ref=" + encodeURIComponent(branch), token);
        sha = cur.sha;
        existing = JSON.parse(Buffer.from(cur.content || "", "base64").toString("utf8"));
      } catch (e) { /* 檔案不存在則新建 */ }
      existing[project + "|" + style] = clean;
      const content = Buffer.from(JSON.stringify(existing, null, 2) + "\n", "utf8")
        .toString("base64");
      await gh("/repos/" + owner + "/" + repo + "/contents/" + path, token,
        { method: "PUT", body: JSON.stringify({
          message: "rig: 動作版本挑選 " + project, content, branch,
          ...(sha ? { sha } : {}) }) });
      return res.status(200).json({ ok: true, selection: clean });
    } catch (err) {
      return res.status(502).json({ error: "儲存動作版本挑選失敗：" + err.message });
    }
  }

  const commitFile = async (path, message, contentB64) => {
    const put = await gh(
      "/repos/" + owner + "/" + repo + "/contents/" +
        encodeURIComponent(path).replace(/%2F/g, "/"),
      token,
      { method: "PUT", body: JSON.stringify({ message, content: contentB64, branch }) }
    );
    return (put.content && put.content.download_url) ||
      "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" + branch + "/" + path;
  };
  const safeStamp = v => String(v || new Date().toISOString())
    .replace(/[^0-9A-Za-z-]/g, "-").slice(0, 40);

  // 分段上傳（模型 GLB/FBX 或過大圖片）：只 commit 分段檔，不開 issue。
  // 每段 base64 上限 4.0M 字元（前端送 3.9M ≈ 2.8 MB binary），接近但不超 4.5 MB。
  const chunkReq = body.file_chunk || body.model_chunk;
  if (chunkReq) {
    const mc = chunkReq;
    const ext = String(mc.format || "").toLowerCase();
    const total = Number(mc.total) || 0;
    const index = Number(mc.index);
    const group = slugify(mc.group || "model");
    if (!["glb", "fbx", "png", "webp", "jpg", "jpeg", "gif"].includes(ext) ||
        !mc.content_base64 ||
        !(total >= 1 && total <= 64) || !(index >= 0 && index < total) ||
        mc.content_base64.length > 4000000) {
      return res.status(400).json({ error: "分段上傳參數不正確（格式不支援、分段太大或序號錯誤），請重新送出" });
    }
    try {
      const part = String(index + 1).padStart(2, "0");
      const path = "inbox/" + safeStamp(mc.stamp) + "-" + slugify(mc.project) +
        "-" + group + "." + ext + ".part" + part;
      const url = await commitFile(path,
        "upload: " + group + " " + (mc.project || "") +
          " (" + (index + 1) + "/" + total + ")",
        mc.content_base64);
      return res.status(200).json({ ok: true, path, url, index, total });
    } catch (err) {
      return res.status(502).json({ error: String(err.message || err) });
    }
  }

  // 原圖背景逐張上傳原檔（不壓縮；大圖前端改 file_chunk 分段）：只 commit，不開 issue。
  // 最終送單 images[] 只帶已上傳路徑，請求小而快。
  if (body.image_upload) {
    const iu = body.image_upload;
    const ext = String(iu.ext || "png").toLowerCase();
    const total = Number(iu.total) || 1;
    const index = Number(iu.index) || 0;
    if (!["png", "webp", "jpg", "jpeg", "gif"].includes(ext) ||
        !iu.content_base64 || iu.content_base64.length > 4100000 ||
        !(index >= 0 && index < Math.max(total, 1))) {
      return res.status(400).json({ error: "圖片上傳參數不正確或單張太大，請減少原圖張數或改用較小的圖" });
    }
    try {
      const path = "inbox/" + safeStamp(iu.stamp) + "-" + slugify(iu.project) +
        "-orig-" + Math.random().toString(36).slice(2, 8) + "." + ext;
      const url = await commitFile(path,
        "upload: 圖片 " + (iu.project || "") + " (" + (index + 1) + "/" + total + ")",
        iu.content_base64);
      return res.status(200).json({ ok: true, path, url, index, total });
    } catch (err) {
      return res.status(502).json({ error: String(err.message || err) });
    }
  }

  // 批次圖片上傳：多張圖合併成接近上限的一次請求，逐張 commit 後回路徑
  if (body.image_batch) {
    const ib = body.image_batch;
    const list = Array.isArray(ib.images) ? ib.images : [];
    const totalB64 = list.reduce((n, im) => n + ((im && im.content_base64) || "").length, 0);
    if (!list.length || list.length > 24 || totalB64 > 4100000 ||
        list.some(im => !im || !im.content_base64 ||
          !["png", "webp", "jpg", "jpeg", "gif"]
            .includes(String(im.ext || "png").toLowerCase()))) {
      return res.status(400).json({ error: "批次圖片參數不正確或總量太大，請減少原圖張數或改用較小的圖" });
    }
    try {
      const stamp = safeStamp(ib.stamp);
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const im = list[i];
        const ext = String(im.ext || "png").toLowerCase();
        const path = "inbox/" + stamp + "-" + slugify(ib.project) +
          "-" + (i + 1) + "-" + Math.random().toString(36).slice(2, 7) + "." + ext;
        const url = await commitFile(path,
          "upload: 圖片批次 " + (ib.project || "") + " (" + (i + 1) + "/" + list.length + ")",
          im.content_base64);
        out.push({ path, url });
      }
      return res.status(200).json({ ok: true, images: out });
    } catch (err) {
      return res.status(502).json({ error: String(err.message || err) });
    }
  }

  const metadata = body.metadata || {};
  // 立繪風格：向後相容，沒帶就預設手繪自然史
  if (!metadata.style || !metadata.style.id) {
    metadata.style = { id: "natural-history", label: "手繪自然史（預設）" };
  }
  const imageBase64 = body.image_base64;
  // 多圖：images[]（標註圖 + 原圖參考多張）；相容舊單圖 image_base64
  const images = (Array.isArray(body.images) && body.images.length
    ? body.images
    : [{ image_base64: imageBase64, name: "annotated.png", role: "annotated", kind: "annotated" }])
    .filter(im => im && (im.image_base64 || im.path ||
      (Array.isArray(im.parts) && im.parts.length)));
  const isDeleteOrder = ["移至回收筒", "還原", "刪除專案", "刪除產出"].includes(metadata.type);
  const isRigOrder = metadata.type === "外部3D綁骨動畫";
  if (!metadata.project || (!images.length && !isDeleteOrder && !isRigOrder)) {
    return res.status(400).json({ error: "缺少 metadata.project 或圖片" });
  }
  if (isDeleteOrder && !images.length) {
    /* 刪除/回收筒單：無附圖，commit inbox 標記觸發自動接單，再開 issue */
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const markerPath = "inbox/" + stamp + "-" + slugify(metadata.project) + "-delete.json";
      const fullMeta = { ...metadata, image_path: markerPath, image_paths: [markerPath], images: [] };
      await commitFile(markerPath, "inbox: " + metadata.type + " " + metadata.project,
        Buffer.from(JSON.stringify({ metadata: fullMeta }, null, 2)).toString("base64"));
      for (const [name, color] of [["workbench", "0e8a16"], ["待處理", "fbca04"]]) {
        try { await gh("/repos/" + owner + "/" + repo + "/labels", token,
          { method: "POST", body: JSON.stringify({ name, color }) }); } catch (e) {}
      }
      const issueBody = [metadata.note || "", "",
        "類型：" + metadata.type,
        "範圍 scope：" + (metadata.scope || "") + "／stage：" + (metadata.stage || "") +
          "／asset：" + (metadata.asset || "") + "／pose：" + (metadata.pose || "") +
          "／variant_style：" + (metadata.variant_style || ""),
        "連帶 cascade：" + metadata.cascade + (metadata.orphan_downstream ? "（只刪本體，下游標示孤兒）" : ""),
        "", "```json", JSON.stringify(fullMeta, null, 2).replace(/```/g, "``\\`"), "```"].join("\n");
      let issue;
      try {
        issue = await gh("/repos/" + owner + "/" + repo + "/issues", token,
          { method: "POST", body: JSON.stringify({
            title: "[" + metadata.type + "] " + metadata.project,
            body: issueBody, labels: ["workbench", "待處理"] }) });
      } catch (e) {
        issue = await gh("/repos/" + owner + "/" + repo + "/issues", token,
          { method: "POST", body: JSON.stringify({
            title: "[" + metadata.type + "] " + metadata.project, body: issueBody }) });
      }
      return res.status(200).json({ ok: true, issue_url: issue.html_url,
        issue_number: issue.number, image_path: markerPath, image_paths: [markerPath] });
    } catch (err) {
      return res.status(502).json({ error: String(err.message || err) });
    }
  }
  const inlineB64 = images.reduce((n, im) => n + (im.image_base64 || "").length, 0);
  if (inlineB64 > 4100000) {
    return res.status(413).json({
      error: "圖片總量太大，超過伺服器單次上傳上限（約 4.5 MB），請改分段上傳或減少原圖張數" });
  }

  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");

    // 1) 圖片 commit 到 inbox/（標註圖 + 原圖參考多張）；
    //    已逐圖/分段先上傳的只帶路徑，不重複上傳
    const committed = [];
    for (let i = 0; i < images.length; i++) {
      const im = images[i];
      const ext = ["png", "webp", "jpg", "jpeg", "gif"]
        .includes(String(im.ext || "").toLowerCase())
        ? String(im.ext).toLowerCase() : "png";
      const base = { name: im.name || ("image-" + (i + 1) + "." + ext),
        role: im.role || (i === 0 ? "annotated" : "reference"),
        kind: im.kind || (i === 0 ? "annotated" : "original"), ext };
      if (Array.isArray(im.parts) && im.parts.length) {
        const parts = im.parts.filter(x =>
          typeof x === "string" && x.startsWith("inbox/") && !x.includes(".."));
        if (parts.length !== im.parts.length) {
          return res.status(400).json({ error: "圖片分段路徑不正確，請重新送出" });
        }
        committed.push({ ...base, path: parts[0], parts, url: "" });
        continue;
      }
      if (im.path) {
        if (!String(im.path).startsWith("inbox/") || String(im.path).includes("..")) {
          return res.status(400).json({ error: "圖片路徑不正確，請重新送出" });
        }
        committed.push({ ...base, path: im.path,
          url: im.url || ("https://raw.githubusercontent.com/" + owner + "/" +
            repo + "/" + branch + "/" + im.path) });
        continue;
      }
      const suffix = images.length > 1 ? "-" + (i + 1) : "";
      const path = "inbox/" + stamp + "-" + slugify(metadata.project) + suffix + "." + ext;
      const url = await commitFile(path,
        "inbox: " + (metadata.type || "製作") + " " + metadata.project +
          (images.length > 1 ? " (" + (i + 1) + "/" + images.length + ")" : ""),
        im.image_base64);
      committed.push({ ...base, path, url });
    }
    const path = committed.length ? committed[0].path
      : "inbox/" + stamp + "-" + slugify(metadata.project) + "-order.json";
    const imageUrl = committed.length ? committed[0].url : "";

    // 外部 3D 模型檔：分段路徑（前端已分段上傳）或直接 binary 欄位
    let modelInfo = null;
    const mf = body.model_file || metadata.model_file;
    if (mf && (mf.parts || mf.content_base64 || mf.drive || mf.drive_folder)) {
      const ext = String(mf.format || "").toLowerCase();
      if (!mf.drive_folder && !["glb", "fbx"].includes(ext)) {
        return res.status(400).json({ error: "model_file 格式須為 glb 或 fbx" });
      }
      if (mf.size && Number(mf.size) > (mf.drive || mf.drive_folder
          ? DRIVE_MODEL_MAX_BYTES : MODEL_MAX_BYTES)) {
        return res.status(400).json({ error: "model_file 超過上限（repo 路徑 20 MB／Drive 600 MB）" });
      }
      if (mf.drive_folder) {
        // 使用者手動上傳到自己的 Drive 資料夾（不開共用、不貼連結）：
        // 送單當下經授權腳本快照資料夾內最新模型檔，只記檔名/大小/格式進公開製作單，
        // folder id、file id、連結一律不外洩；製作端再經腳本 list/download/delete 取檔。
        let listed;
        try { listed = await driveScript({ action: "list_models" }); }
        catch (err) {
          return res.status(502).json({ error: "讀取 Drive 資料夾失敗：" + err.message +
            "（請確認 Apps Script 已貼新版 Code.gs 並更新部署版本）" });
        }
        const files = (listed.files || []).filter(f => /\.(glb|fbx)$/i.test(f.name || ""));
        if (!files.length) return res.status(400).json({ error:
          "Drive 資料夾裡還沒有 GLB/FBX 模型，請先按「開啟我的 Google Drive 資料夾」上傳完成再送出（未建單）" });
        /* 新增檢查：baseline=前端記錄的上次已送出模型（name/size/updated）。
           最新檔若仍是同一檔，視為沒有新增，明確退回不建單。 */
        const base = mf.baseline || (metadata.model_file && metadata.model_file.baseline) || null;
        const isBase = f => base && f.name === base.name &&
          Number(f.size) === Number(base.size) &&
          (!base.updated || Number(f.updated) === Number(base.updated));
        const fresh = files.filter(f => !isBase(f));
        if (!fresh.length) return res.status(400).json({ error:
          "Drive 資料夾沒有新增的 GLB/FBX 模型（最新仍是上次送出的「" + files[0].name +
          "」），請上傳新模型後再送出（未建單）" });
        const picked = fresh[0];
        if (Number(picked.size) > DRIVE_MODEL_MAX_BYTES)
          return res.status(400).json({ error: "Drive 模型檔超過 600 MB 上限，請先減面／壓縮" });
        modelInfo = { name: String(picked.name).slice(0, 160),
          size: Number(picked.size) || null,
          updated: Number(picked.updated) || null,
          format: String(picked.name).split(".").pop().toLowerCase(),
          source: "google-drive-folder", drive_folder: true };
      } else if (mf.drive) {
        const d = mf.drive;
        if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(d.upload_id || "")) ||
            !(Number(d.chunks) >= 1 && Number(d.chunks) <= 200) ||
            !/^[a-f0-9]{64}$/.test(String(d.sha256 || ""))) {
          return res.status(400).json({ error: "model_file.drive 參數不正確" });
        }
        modelInfo = { name: mf.name || ("model." + ext), size: Number(mf.size) || null,
          format: ext, drive: { upload_id: d.upload_id, chunks: Number(d.chunks),
            chunk_bytes: Number(d.chunk_bytes) || null, sha256: d.sha256,
            folder_name: String(d.folder_name || "").slice(0, 80) } };
      } else if (Array.isArray(mf.parts) && mf.parts.length) {
        const parts = mf.parts.filter(x =>
          typeof x === "string" && x.startsWith("inbox/") && !x.includes(".."));
        if (parts.length !== mf.parts.length) {
          return res.status(400).json({ error: "model_file.parts 路徑不正確" });
        }
        modelInfo = { name: mf.name || ("model." + ext), size: Number(mf.size) || null,
                      format: ext, parts };
      } else if (mf.content_base64) {
        if (mf.content_base64.length > Math.ceil(MODEL_MAX_BYTES * 4 / 3) + 1024) {
          return res.status(400).json({ error: "model_file 超過 20 MB 上限，請壓縮模型後再上傳" });
        }
        const modelPath = "inbox/" + stamp + "-" + slugify(metadata.project) +
          "-model." + ext;
        const put = await gh(
          "/repos/" + owner + "/" + repo + "/contents/" +
            encodeURIComponent(modelPath).replace(/%2F/g, "/"),
          token,
          { method: "PUT", body: JSON.stringify({
              message: "inbox: " + (metadata.type || "外部3D綁骨動畫") + " " +
                metadata.project + " 模型檔",
              content: mf.content_base64, branch }) }
        );
        modelInfo = { name: mf.name || ("model." + ext),
                      size: Number(mf.size) || null, format: ext,
                      path: modelPath,
                      url: (put.content && put.content.download_url) || "" };
      }
    }

    // 2) 確保標籤存在（新 repo 沒有自訂標籤，帶不存在的標籤建 issue 會回 422）
    for (const [name, color] of [["workbench", "0e8a16"], ["待處理", "fbca04"]]) {
      try {
        await gh("/repos/" + owner + "/" + repo + "/labels", token, {
          method: "POST",
          body: JSON.stringify({ name, color }),
        });
      } catch (e) {
        // 422 = 標籤已存在，正常；其他錯誤也不擋送出，下面建 issue 失敗會再降級
      }
    }

    // 3) 開 issue 當製作單
    if (metadata.model_file) delete metadata.model_file.baseline;
    const fullMeta = { ...metadata, image_path: path, image_url: imageUrl,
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
      ...((metadata.actions || []).length ? ["想要的動作：" + metadata.actions.join("、")] : []),
      ...(modelInfo ? ["外部 3D 模型檔：" + modelInfo.name + "（" +
        modelInfo.format.toUpperCase() +
        (modelInfo.size ? "，" + modelInfo.size + " bytes" : "") + "）",
        ...(modelInfo.drive_folder
          ? ["模型檔在使用者 Google Drive 資料夾（未開共用；本單不附 folder/file id 或連結）。",
             "製作端取檔流程：用 ~/workspace/drive-big-upload/drive_fetch.py <檔名> <大小bytes> <輸出路徑> 一次完成" +
               "下載+大小校驗+刪除 Drive 原始檔（經正式站 API 密碼門通道，secret 不經製作端）；" +
               "禁止繞過該工具直接下載，否則原始檔不會被刪。校驗 Blender 可開啟後再減面綁骨；原始大檔不要 commit 進 repo。" +
               "刪檔失敗必須寫入看板錯誤欄並回報，不得默默略過。"]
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
    const issuePayload = {
      title: "[" + (metadata.type || "製作") + "] " + metadata.project,
      body: issueBody,
      labels: ["workbench", "待處理"],
    };
    let issue;
    try {
      issue = await gh("/repos/" + owner + "/" + repo + "/issues", token, {
        method: "POST",
        body: JSON.stringify(issuePayload),
      });
    } catch (e) {
      // 標籤仍有問題時降級：不帶標籤也要把製作單開出來，圖已 commit 不能讓送出整筆失敗
      delete issuePayload.labels;
      issue = await gh("/repos/" + owner + "/" + repo + "/issues", token, {
        method: "POST",
        body: JSON.stringify(issuePayload),
      });
    }

    // 逐圖/分段先上傳時前面只有 upload: commit，補一個 inbox: 標記 commit
    // 觸發自動接單（標記內容含製作單編號與圖片路徑）
    let markerWarning = "";
    if (!images.length || images.some(im => !im.image_base64)) {
      try {
        const markerPath = "inbox/" + stamp + "-" + slugify(metadata.project) + "-order.json";
        await commitFile(markerPath,
          "inbox: " + (metadata.type || "製作") + " " + metadata.project,
          Buffer.from(JSON.stringify({ metadata: fullMeta,
            issue_number: issue.number, issue_url: issue.html_url }, null, 2))
            .toString("base64"));
      } catch (e) {
        markerWarning = "製作單已建立，但自動接單標記寫入失敗：" + e.message;
      }
    }

    return res.status(200).json({
      ok: true,
      ...(markerWarning ? { warning: markerWarning } : {}),
      issue_url: issue.html_url,
      issue_number: issue.number,
      image_path: path,
      image_paths: committed.map(c => c.path),
      ...(modelInfo ? { model_file: modelInfo } : {}),
    });
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
}
