// Vercel serverless function: POST /api/submit
// 把標註圖 commit 到 repo 的 inbox/，再開 GitHub issue 當製作單。
// 需要環境變數：GITHUB_TOKEN、GITHUB_OWNER、GITHUB_REPO（可選 GITHUB_BRANCH，預設 main）
// Maker endpoint（製作端直寫 Firestore，不經 GitHub）：
//   env MAKER_API_SECRET（獨立密鑰，至少 16 字元；未設定時 maker 回 501，
//   不影響工作台其他功能）。請求帶 header x-maker-secret，body 二選一：
//   {maker_get:{project_id}} / {maker_get:{name}} / {maker_get:{list:true}} /
//   {maker_get:{jobs:true, job_limit?, job_status?}}
//   {maker_upsert:{project_id, project:{...欄位}, expected_updated_at?}}
//   upsert 為 partial patch（只寫有給的頂層欄位；新專案須帶 name），
//   expected_updated_at 與現有文件不符回 409（null=預期新建）；
//   server 蓋 updated_at；maker 不可刪專案/移回收筒。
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
import { createHmac } from 'node:crypto';
import { ApiError, bad, unproc, upstreamError } from './_lib/errors.js';
import { rateCheck, rateHit, clientIp, enforceRate, expectedAuth, issueToken, checkAuth, sha256hex, safeEqual } from './_lib/auth.js';
import { gh, batchDeleteGitPaths } from './_lib/github.js';
import { PURGE_THRESHOLD, hasFirestore, fsFindProjectByName, fsGetProjectById, fsListProjects, fsListJobs, fsSaveProject, fsPatchProject, fsDeleteProject, fsSaveJob, fsGetJob, fsPatchJob, fsGetPurgeQueue, fsSavePurgeQueue, applyDeleteOrderToProjectDoc } from './_lib/firestore.js';
import { MODEL_MAX_BYTES, DRIVE_MODEL_MAX_BYTES, IMAGE_MAX_BYTES, CHUNK_B64_MAX, CHUNK_BYTES_MAX, INLINE_B64_MAX, IMAGE_EXTS, MODEL_EXTS, DELETE_TYPES, KNOWN_TYPES, BASELINE_PATH, isObj, rand, slugify, safeStamp, reqString, optString, checkBase64, b64Bytes, checkInboxPath, checkParts, checkDeep, validateMetadata, validateImages, validateModel, validateMakerProject } from './_lib/validate.js';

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

    /* ---------- Maker endpoint（製作端直寫 Firestore） ----------
       checkAuth 前分流：獨立 MAKER_API_SECRET，不需工作台密碼、不需 GITHUB env。
       未設定 secret 只讓 maker 回 501，其他功能照常。 */
    if (body.maker_get !== undefined || body.maker_upsert !== undefined ||
        body.maker_job !== undefined || body.maker_delete !== undefined) {
      enforceRate(req, "maker", 240, 10 * 60 * 1000);
      const makerSecret = String(process.env.MAKER_API_SECRET || "");
      if (makerSecret.length < 16)
        throw new ApiError(501, "maker_not_configured",
          "maker endpoint 尚未設定（Vercel env 缺 MAKER_API_SECRET 或太短，至少 16 字元）");
      const makerFailKey = "makerfail:" + clientIp(req);
      const makerRetry = rateCheck(makerFailKey, 15, 10 * 60 * 1000);
      if (makerRetry) throw new ApiError(429, "rate_limited",
        "maker 授權失敗次數太多，請稍後再試（約 " + makerRetry + " 秒）",
        { retry_after: makerRetry });
      const givenSecret = String(req.headers["x-maker-secret"] || "");
      if (!safeEqual(sha256hex(givenSecret), sha256hex(makerSecret))) {
        rateHit(makerFailKey);
        throw new ApiError(401, "unauthorized", "maker secret 不正確");
      }
      if (body.maker_delete !== undefined)
        throw new ApiError(403, "maker_delete_forbidden",
          "maker 不可刪除專案（刪除/回收走工作台刪除單）");
      const makerOps = ["maker_get", "maker_upsert", "maker_job"]
        .filter(k => body[k] !== undefined);
      const extraKeys = Object.keys(body).filter(k => !makerOps.includes(k));
      if (makerOps.length !== 1 || extraKeys.length)
        throw bad("ambiguous_request",
          "maker 請求只能包含一種操作（maker_get、maker_upsert 或 maker_job）");
      if (!hasFirestore())
        throw new ApiError(501, "firestore_not_configured",
          "Firestore 尚未設定（缺 FIREBASE_SERVICE_ACCOUNT），maker 無法讀寫專案");
      const checkProjectId = v => {
        const id = reqString(v, "project_id", 80);
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id))
          throw unproc("invalid_project_id",
            "project_id 只准英數、-、_（例：harrier）");
        return id;
      };
      try {
        if (body.maker_get !== undefined) {
          const g = body.maker_get === true ? {} : body.maker_get;
          if (!isObj(g)) throw bad("invalid_maker_get", "maker_get 必須是物件");
          if (g.jobs) {
            const limit = g.job_limit === undefined ? 50 : Number(g.job_limit);
            if (!Number.isInteger(limit) || limit < 1 || limit > 100)
              throw unproc("invalid_maker_get", "maker_get.job_limit 須為 1–100");
            const status = g.job_status === undefined || g.job_status === null
              ? "" : reqString(String(g.job_status), "maker_get.job_status", 30);
            const jobs = await fsListJobs(limit, status);
            return send(200, { ok: true, jobs });
          }
          if (g.project_id !== undefined && g.project_id !== null) {
            const id = checkProjectId(g.project_id);
            const doc = await fsGetProjectById(id);
            if (!doc) throw new ApiError(404, "project_not_found",
              "Firestore 找不到專案文件：" + id);
            return send(200, { ok: true, project_id: id, project: doc });
          }
          if (g.name !== undefined && g.name !== null) {
            const name = reqString(g.name, "maker_get.name", 80);
            const doc = await fsFindProjectByName(name);
            if (!doc) throw new ApiError(404, "project_not_found",
              "Firestore 找不到專案：" + name);
            return send(200, { ok: true, project_id: doc.__docId, project: doc });
          }
          const projects = (await fsListProjects()).map(d => ({
            project_id: d.__docId, name: d.name || "",
            updated_at: d.updated_at || null, trashed: !!d.trashed,
          }));
          return send(200, { ok: true, projects });
        }
        /* maker_job：製作進度與完成/失敗事件（通知去重）。
           {maker_job:{issue_number|job_id, status:"received"|"processing"|"done"|"error"|"cancelled",
                       progress?:0-100, step?, summary?, project?, type?}}
           里程碑更新 progress/step 供前端進度條；已是同一終態回 deduped:true，
           製作端據此決定是否寄 email，避免重掃重複通知。終態後進度更新不倒退。 */
        if (body.maker_job !== undefined) {
          const j = body.maker_job;
          if (!isObj(j)) throw bad("invalid_maker_job", "maker_job 必須是物件");
          const status = reqString(j.status, "maker_job.status", 10);
          if (!["received", "processing", "done", "error", "cancelled"].includes(status))
            throw unproc("invalid_maker_job",
              "maker_job.status 須為 received、processing、done、error 或 cancelled");
          const progress = j.progress === undefined || j.progress === null ? null
            : Math.max(0, Math.min(100, Math.round(Number(j.progress))));
          if (progress !== null && !Number.isFinite(progress))
            throw unproc("invalid_maker_job", "maker_job.progress 須為 0–100 數字");
          const step = j.step === undefined || j.step === null
            ? "" : reqString(String(j.step), "maker_job.step", 120);
          const summary = j.summary === undefined || j.summary === null
            ? "" : reqString(String(j.summary), "maker_job.summary", 300);
          let job = null;
          if (j.job_id !== undefined && j.job_id !== null) {
            job = await fsGetJob(reqString(String(j.job_id), "maker_job.job_id", 200));
          } else if (j.issue_number !== undefined && j.issue_number !== null) {
            const num = Number(j.issue_number);
            if (!Number.isInteger(num) || num < 1)
              throw unproc("invalid_maker_job", "maker_job.issue_number 須為正整數");
            job = (await fsListJobs(100)).find(x => Number(x.issue_number) === num) || null;
          } else {
            throw unproc("invalid_maker_job", "maker_job 須帶 issue_number 或 job_id");
          }
          const nowIso = new Date().toISOString();
          if (!job) {
            /* 無對應 job（舊單/同步失敗）：建一筆完成事件，前端與 email 照常通知 */
            const jobId = "evt-" + nowIso.replace(/[:.]/g, "-") + "-" +
              (j.issue_number ? "issue" + Number(j.issue_number) : "job") + "-" +
              Math.random().toString(36).slice(2, 8);
            await fsSaveJob(jobId, {
              job_id: jobId, issue_number: Number(j.issue_number) || null,
              issue_url: typeof j.issue_url === "string" ? j.issue_url.slice(0, 300) : "",
              status, summary,
              progress: status === "done" ? 100 : (progress ?? 5),
              step: step || (status === "done" ? "完成" : "已收單"),
              updated_at: nowIso,
              metadata: { project: typeof j.project === "string" ? j.project.slice(0, 80) : "",
                          type: typeof j.type === "string" ? j.type.slice(0, 40) : "" },
              created_at: nowIso,
              finished_at: ["done", "error", "cancelled"].includes(status) ? nowIso : null,
            });
            return send(200, { ok: true, job_id: jobId, status, deduped: false, created: true });
          }
          if (job.status === status && job.finished_at)
            return send(200, { ok: true, job_id: job.__docId, status, deduped: true });
          /* 使用者已取消：製作端任何後續更新（進度/完成/失敗）一律回 cancelled，
             製作端據此立即停止、不回填、不寄完成信 */
          if (job.status === "cancelled")
            return send(200, { ok: true, job_id: job.__docId,
              status: "cancelled", deduped: true, cancelled: true });
          if (["done", "error"].includes(job.status) && job.finished_at &&
              !["done", "error"].includes(status))
            return send(200, { ok: true, job_id: job.__docId,
              status: job.status, deduped: true });
          const patch = { status, updated_at: nowIso };
          if (summary) patch.summary = summary;
          if (step) patch.step = step;
          else if (status === "done") patch.step = "完成";
          else if (status === "received" && !job.step) patch.step = "已收單，等待製作";
          if (status === "done") patch.progress = 100;
          else if (progress !== null)
            patch.progress = Math.max(Number(job.progress) || 0, progress);
          else if (status === "received" && !(Number(job.progress) > 0)) patch.progress = 5;
          if (["done", "error", "cancelled"].includes(status)) patch.finished_at = nowIso;
          await fsPatchJob(job.__docId, patch);
          return send(200, { ok: true, job_id: job.__docId, status, deduped: false });
        }
        /* maker_upsert：partial patch，未給欄位保留；新專案須帶 name */
        const u = body.maker_upsert;
        if (!isObj(u)) throw bad("invalid_maker_upsert", "maker_upsert 必須是物件");
        const id = checkProjectId(u.project_id);
        const project = validateMakerProject(u.project);
        const existing = await fsGetProjectById(id);
        if (u.expected_updated_at !== undefined) {
          const expectedAt = u.expected_updated_at;
          if (expectedAt !== null && typeof expectedAt !== "string")
            throw unproc("invalid_maker_upsert",
              "expected_updated_at 須為字串或 null");
          const currentAt = existing ? (existing.updated_at || null) : null;
          if (expectedAt !== currentAt)
            throw new ApiError(409, "version_conflict",
              "專案已被更新（現有 updated_at=" + currentAt +
              "，預期 " + expectedAt + "），請重新 maker_get 後再寫",
              { current_updated_at: currentAt });
        }
        if (existing) {
          if (project.name !== undefined && project.name !== existing.name)
            throw unproc("name_mismatch",
              "project.name（" + project.name + "）與現有文件 name（" +
              existing.name + "）不一致，maker 不可改名");
        } else if (!project.name) {
          throw unproc("invalid_project",
            "新建專案 maker_upsert.project 必須帶 name");
        }
        const nowIso = new Date().toISOString();
        /* 資產分組時間戳蓋章：內容有變的資產組蓋現在時間，前端靠它判定
           「回收後重製」使舊本機回收紀錄失效（否則新立繪/剪影被舊紀錄藏掉）。
           分組避免做視圖時誤還原已回收立繪；只改時間戳本身（回填）不蓋章。 */
        if (Array.isArray(project.variants)) {
          const oldVars = (existing && Array.isArray(existing.variants)) ? existing.variants : [];
          const GROUPS = { portrait_at: ["portrait", "portraits", "silhouette", "depth"],
                           views_at: ["views"], views_spread_at: ["viewsSpread"],
                           animation_at: ["sheet", "rig", "qr"] };
          const pick = (v, keys) => JSON.stringify(keys.map(k => (v || {})[k] ?? null));
          project.variants = project.variants.map(v => {
            if (!v || typeof v !== "object") return v;
            const old = oldVars.find(o => o && o.style === v.style);
            const stamps = { ...((old && old.asset_updated_at) || {}), ...(v.asset_updated_at || {}) };
            let changed = false;
            for (const [g, keys] of Object.entries(GROUPS)) {
              if (!old || pick(old, keys) !== pick(v, keys)) { stamps[g] = nowIso; changed = true; }
            }
            return changed ? { ...v, asset_updated_at: stamps, updated_at: nowIso } : v;
          });
        }
        const fields = { ...project, updated_at: nowIso };
        if (!existing && !fields.created_at) fields.created_at = nowIso;
        await fsPatchProject(id, fields);
        return send(200, { ok: true, project_id: id,
          created: !existing, updated_at: nowIso,
          fields: Object.keys(fields) });
      } catch (e) {
        if (e instanceof ApiError) throw e;
        throw upstreamError(e, "maker Firestore 讀寫失敗");
      }
    }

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
    /* 製作端 drive 取檔：drive_list_models/drive_delete_model 亦接受
       x-maker-secret（MAKER_API_SECRET），drive_fetch.py 不需工作台密碼。 */
    const makerDriveOps = ["drive_list_models", "drive_delete_model"];
    const makerSecretEnv = String(process.env.MAKER_API_SECRET || "");
    const isMakerDrive = makerSecretEnv.length >= 16 &&
      Object.keys(body).length === 1 && makerDriveOps.includes(Object.keys(body)[0]) &&
      safeEqual(sha256hex(String(req.headers["x-maker-secret"] || "")),
        sha256hex(makerSecretEnv));
    if (!isMakerDrive && !checkAuth(req, expected)) {
      rateHit(failKey);
      throw new ApiError(401, "unauthorized",
        "unauthorized：請先在工作台輸入密碼登入" +
        (expected.mode === "env"
          ? "（server 已改用 env 密碼，若剛換密碼請重新登入）" : ""));
    }

    /* 取消製作單：前端進度面板取消鈕。job 設 cancelled 終態；
       製作端下次 maker_job 更新會收到 cancelled 並停止/不回填。
       有 GitHub env 時一併留言關閉 issue（失敗不擋取消）。 */
    if (body.job_cancel !== undefined) {
      enforceRate(req, "jobcancel", 60, 10 * 60 * 1000);
      if (!hasFirestore())
        throw new ApiError(501, "firestore_not_configured", "Firestore 尚未設定，無法取消");
      const c = body.job_cancel;
      if (!isObj(c)) throw bad("invalid_job_cancel", "job_cancel 必須是物件");
      const jobId = reqString(String(c.job_id || ""), "job_cancel.job_id", 200);
      try {
        const job = await fsGetJob(jobId);
        if (!job) throw new ApiError(404, "job_not_found", "找不到製作單");
        if (["done", "error", "cancelled"].includes(job.status))
          return send(200, { ok: true, job_id: jobId, status: job.status, deduped: true });
        const nowIso = new Date().toISOString();
        await fsPatchJob(jobId, { status: "cancelled", finished_at: nowIso,
          cancelled_at: nowIso, updated_at: nowIso,
          summary: "使用者取消", step: "已取消" });
        let issueClosed = false;
        const token = process.env.GITHUB_TOKEN, owner = process.env.GITHUB_OWNER,
              repo = process.env.GITHUB_REPO;
        if (token && owner && repo && Number(job.issue_number) > 0) {
          try {
            const base = "/repos/" + owner + "/" + repo + "/issues/" + Number(job.issue_number);
            await gh(base + "/comments", token, { method: "POST",
              body: JSON.stringify({ body: "使用者在工作台取消此製作單，停止製作、不回填。" }) });
            await gh(base, token, { method: "PATCH",
              body: JSON.stringify({ state: "closed" }) });
            issueClosed = true;
          } catch (e) { /* issue 關閉失敗不擋取消，製作端靠 cancelled 狀態停止 */ }
        }
        return send(200, { ok: true, job_id: jobId, status: "cancelled",
          deduped: false, issue_closed: issueClosed });
      } catch (e) {
        if (e instanceof ApiError) throw e;
        throw upstreamError(e, "取消製作單失敗");
      }
    }

    /* 完成通知輪詢：前端登入後查最近 jobs 終態（不需 GitHub env） */
    if (body.job_status !== undefined) {
      enforceRate(req, "jobpoll", 180, 10 * 60 * 1000);
      if (!hasFirestore())
        return send(200, { ok: true, jobs: [] });
      const since = isObj(body.job_status) && typeof body.job_status.since === "string"
        ? body.job_status.since : "";
      try {
        const recentCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
        const allJobs = await fsListJobs(100);
        /* 預估剩餘時間用：過去完成單實際耗時（created→finished）依類型統計
           中位數與 p25/p75（分鐘）；前端結合已用時間與目前進度推估約剩時間。 */
        const etaStats = (() => {
          const byType = {};
          for (const x of allJobs) {
            if (x.status !== "done" || !x.created_at || !x.finished_at) continue;
            const mins = (Date.parse(x.finished_at) - Date.parse(x.created_at)) / 60000;
            if (!(mins > 0.5 && mins < 900)) continue;
            const t = (x.metadata && x.metadata.type) || "";
            (byType[t] = byType[t] || []).push(mins);
            (byType[""] = byType[""] || []).push(mins);
          }
          const out = {};
          for (const [t, v] of Object.entries(byType)) {
            v.sort((a, b) => a - b);
            const q = p => Math.round(v[Math.min(v.length - 1,
              Math.floor(p * v.length))] * 10) / 10;
            out[t] = { n: v.length, p25: q(0.25), median: q(0.5), p75: q(0.75) };
          }
          return out;
        })();
        /* 進行中單只回傳近期有活動的：舊時代未結案的 pending 殘留
           （無進度更新、擱置數天）不是現正製作，不可出現在進度面板。
           製作端里程碑必更新 updated_at，6 小時無活動視為殘留。 */
        const activeCutoff = Date.now() - 6 * 60 * 60 * 1000;
        const isFreshActive = x => {
          const t = Date.parse(x.updated_at || x.created_at || "");
          return t > 0 && t > activeCutoff;
        };
        const jobs = allJobs
          .filter(x => (["pending", "received", "processing"].includes(x.status) &&
              isFreshActive(x)) ||
            (["done", "error", "cancelled"].includes(x.status) && x.finished_at &&
             ((!since || x.finished_at > since) || x.finished_at > recentCutoff)))
          .map(x => ({
            job_id: x.__docId, issue_number: x.issue_number || null,
            issue_url: x.issue_url || "", status: x.status,
            summary: x.summary || "", finished_at: x.finished_at || null,
            progress: typeof x.progress === "number" ? x.progress
              : (x.status === "done" ? 100 : 0),
            step: x.step || (x.status === "pending" ? "已送出，等待收單" : ""),
            created_at: x.created_at || null, updated_at: x.updated_at || null,
            project: (x.metadata && x.metadata.project) || "",
            type: (x.metadata && x.metadata.type) || "",
          }));
        return send(200, { ok: true, jobs, eta_stats: etaStats });
      } catch (e) {
        throw upstreamError(e, "job 狀態查詢失敗");
      }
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
      "image_upload", "image_batch", "delete_inbox_files", "metadata"]
      .filter(k => body[k] !== undefined && body[k] !== false && body[k] !== null);
    if (ops.length > 1)
      throw bad("ambiguous_request", "一次請求只能包含一種操作：" + ops.join("、"));
    if (!ops.length)
      throw bad("empty_request", "請求缺少操作內容");

    const ghRepo = "/repos/" + owner + "/" + repo;
    const assetsOwner = process.env.GITHUB_ASSETS_OWNER || owner;
    const assetsRepo = process.env.GITHUB_ASSETS_REPO || repo;
    const assetsBranch = process.env.GITHUB_ASSETS_BRANCH || branch;
    const ghAssetsRepo = "/repos/" + assetsOwner + "/" + assetsRepo;
    const commitFile = async (path, message, contentB64, sha) => {
      const put = await gh(ghRepo + "/contents/" +
        encodeURIComponent(path).replace(/%2F/g, "/"), token,
        { method: "PUT", body: JSON.stringify({
          message, content: contentB64, branch, ...(sha ? { sha } : {}) }) });
      return (put.content && put.content.download_url) ||
        "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" +
        branch + "/" + path;
    };
    const commitAssetFile = async (path, message, contentB64, sha) => {
      const put = await gh(ghAssetsRepo + "/contents/" +
        encodeURIComponent(path).replace(/%2F/g, "/"), token,
        { method: "PUT", body: JSON.stringify({
          message, content: contentB64, branch: assetsBranch, ...(sha ? { sha } : {}) }) });
      return (put.content && put.content.download_url) ||
        "https://raw.githubusercontent.com/" + assetsOwner + "/" + assetsRepo + "/" +
        assetsBranch + "/" + path;
    };
    /* 已上傳路徑存在性＋大小核對（commit/建單前）：404→422，其他上游錯誤→502 */
    const repoFileSize = async path => {
      try {
        const cur = await gh(ghAssetsRepo + "/contents/" +
          encodeURIComponent(path).replace(/%2F/g, "/") +
          "?ref=" + encodeURIComponent(assetsBranch), token);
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

    /* 動作版本挑選同步：寫回 Firestore 專案文件 rig.actionSelection，
       QR 頁讀 Firestore 同一份（rig-selections.json 影子檔已退役，
       僅 Firestore 未設定時才 fallback 寫該檔）。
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
      if (hasFirestore()) {
        try {
          const doc = await fsFindProjectByName(project);
          if (doc && doc.__docId) {
            const nowIso = new Date().toISOString();
            if (!doc.rig) doc.rig = {};
            doc.rig.actionSelection = clean;
            doc.rig.updated_at = nowIso;
            if (Array.isArray(doc.variants)) {
              const v = style
                ? doc.variants.find(x => x && x.style === style)
                : doc.variants[0];
              if (v) {
                if (!v.rig) v.rig = {};
                v.rig.actionSelection = clean;
                v.rig.updated_at = nowIso;
              }
            }
            doc.updated_at = nowIso;
            await fsSaveProject(doc.__docId, doc);
            return send(200, { ok: true, selection: clean, store: "firestore" });
          }
          /* Firestore 已設定但找不到專案：不寫 rig-selections.json 影子檔
             （QR 頁只讀 Firestore，寫了也看不到），明確回報。 */
          throw new ApiError(404, "project_not_found",
            "Firestore 找不到專案「" + project + "」，動作挑選未儲存");
        } catch (e) {
          if (e instanceof ApiError) throw e;
          throw upstreamError(e, "儲存動作版本挑選至 Firestore 失敗");
        }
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
        const url = await commitAssetFile(path,
          "upload: " + group + " " + project + " (" + (index + 1) + "/" + total + ")",
          mc.content_base64);
    return send(200, { ok: true, path, url, index, total, bytes });
      } catch (e) { throw upstreamError(e, "分段上傳失敗"); }
    }

    const enqueueOrPurgePaths = async newPaths => {
      const clean = [...new Set((newPaths || []).filter(Boolean))];
      if (!clean.length) return { purged: false, queued: 0, threshold: PURGE_THRESHOLD };
      const cur = await fsGetPurgeQueue();
      const merged = [...new Set([...cur, ...clean])];
      if (merged.length < PURGE_THRESHOLD) {
        await fsSavePurgeQueue(merged);
        return { purged: false, queued: merged.length, threshold: PURGE_THRESHOLD };
      }
      const resAssets = await batchDeleteGitPaths(ghAssetsRepo, assetsBranch, token, merged);
      let totalDeleted = resAssets.deleted.length;
      if (ghAssetsRepo !== ghRepo && resAssets.skipped.length) {
        const resMain = await batchDeleteGitPaths(ghRepo, branch, token, resAssets.skipped);
        totalDeleted += resMain.deleted.length;
      }
      await fsSavePurgeQueue([]);
      return { purged: true, deleted_count: totalDeleted, queued: 0, threshold: PURGE_THRESHOLD };
    };

    /* 永久刪除本機未送單暫存圖：Firestore 累積達 100 筆才整批用 Git Trees 砍 */
    if (body.delete_inbox_files) {
      enforceRate(req, "upload", 400, 10 * 60 * 1000);
      const dif = body.delete_inbox_files;
      if (!isObj(dif) || !Array.isArray(dif.paths) || !dif.paths.length || dif.paths.length > 40)
        throw bad("invalid_delete_paths", "delete_inbox_files.paths 不正確（1–40 筆）");
      const paths = [...new Set(dif.paths.map((p, i) => checkInboxPath(p, "paths[" + i + "]")))];
      if (hasFirestore()) {
        try {
          const pq = await enqueueOrPurgePaths(paths);
          return send(200, { ok: true, ...pq });
        } catch (e) { throw upstreamError(e, "暫存檔刪除排程失敗"); }
      }
      const delOne = async (repoBase, br, p) => {
        const enc = encodeURIComponent(p).replace(/%2F/g, "/");
        const cur = await gh(repoBase + "/contents/" + enc + "?ref=" + encodeURIComponent(br), token);
        if (Array.isArray(cur) || !cur.sha) return false;
        await gh(repoBase + "/contents/" + enc, token, {
          method: "DELETE",
          body: JSON.stringify({ message: "trash: 清理未送單暫存 " + p, sha: cur.sha, branch: br }),
        });
        return true;
      };
      const deleted = [], skipped = [];
      for (const p of paths) {
        try {
          if (await delOne(ghAssetsRepo, assetsBranch, p)) { deleted.push(p); continue; }
        } catch (e) { if (e.status !== 404) throw upstreamError(e, "刪除暫存檔失敗"); }
        if (ghAssetsRepo !== ghRepo) {
          try {
            if (await delOne(ghRepo, branch, p)) { deleted.push(p); continue; }
          } catch (e) { if (e.status !== 404) throw upstreamError(e, "刪除暫存檔失敗"); }
        }
        skipped.push(p);
      }
      return send(200, { ok: true, deleted, skipped });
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
        const url = await commitAssetFile(path,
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
          const url = await commitAssetFile(path,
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

    /* Firestore 同步（一般單與刪除單共用）：寫 jobs、刪除單套用到專案文件
       （移回收筒/還原/刪產出/刪專案）並把資產路徑排入 purge。
       P1：刪除單以前 early return 繞過這段，Firestore 文件不更新、種子復活；
       現在刪除分支 return 前也呼叫。失敗降級 warning，不把已建單變 500。 */
    const syncFirestore = async (fullMeta, issue, imagePaths) => {
      if (!hasFirestore()) return;
      try {
        const jobId = stamp + "-" + slugify(metadata.project) + "-" + rand(6);
        await fsSaveJob(jobId, {
          job_id: jobId,
          issue_number: issue.number,
          issue_url: issue.html_url,
          status: "pending", progress: 0, step: "已送出，等待收單",
          updated_at: new Date().toISOString(),
          metadata: fullMeta,
          images: imagePaths,
          created_at: new Date().toISOString(),
        });
        if (isDeleteOrder) {
          const doc = await fsFindProjectByName(metadata.project);
          if (doc && doc.__docId) {
            const res = applyDeleteOrderToProjectDoc(doc, metadata, rand, assetsOwner, assetsRepo);
            if (res.action === "delete") await fsDeleteProject(doc.__docId);
            else if (res.action === "save") await fsSaveProject(doc.__docId, doc);
            if (Array.isArray(res.deletePaths) && res.deletePaths.length) {
              try {
                await enqueueOrPurgePaths(res.deletePaths);
              } catch (delErr) {
                warnings.push("加入批次清理佇列失敗：" + delErr.message);
              }
            }
          } else {
            warnings.push("Firestore 找不到專案「" + metadata.project +
              "」，刪除單未套用到專案文件（jobs 已記錄）");
          }
        }
      } catch (e) {
        warnings.push("Firestore 同步寫入失敗：" + e.message);
      }
    };

    /* 移至回收筒/還原：只同步 Firestore，不建 issue、不寫 inbox 標記
       （2026-12-18 使用者同意；狀態同步本來就在後端完成，製作單屬冗餘）。
       無製作單當後備，Firestore 失敗必須明確報錯，不可假成功。
       永久刪除（刪除專案/刪除產出）維持下方建單流程。 */
    if ((metadata.type === "移至回收筒" || metadata.type === "還原") &&
        !images.length) {
      if (!hasFirestore())
        throw new ApiError(503, "firestore_unavailable",
          "Firestore 未設定，" + metadata.type + "未同步，請稍後再試");
      let doc;
      try {
        doc = await fsFindProjectByName(metadata.project);
      } catch (e) {
        throw new ApiError(502, "firestore_sync_failed",
          metadata.type + "同步失敗：" + e.message);
      }
      if (!doc || !doc.__docId)
        throw unproc("project_not_found",
          "Firestore 找不到專案「" + metadata.project + "」，" +
          metadata.type + "未同步");
      const res = applyDeleteOrderToProjectDoc(
        doc, metadata, rand, assetsOwner, assetsRepo);
      try {
        if (res.action === "save") await fsSaveProject(doc.__docId, doc);
      } catch (e) {
        throw new ApiError(502, "firestore_sync_failed",
          metadata.type + "同步失敗：" + e.message);
      }
      return send(200, { ok: true, synced: true, type: metadata.type,
        project: metadata.project });
    }

    /* 永久刪除單：無附圖，commit inbox 標記觸發自動接單，再開 issue。
       標記已 commit 但 issue 失敗時明確回報 marker_path（接單端可能已處理）。 */
    if (isDeleteOrder && !images.length) {
      const markerPath = "inbox/" + stamp + "-" + slugify(metadata.project) +
        "-delete-" + rand(8) + ".json";
      const fullMeta = { ...metadata, image_path: markerPath,
        image_paths: [markerPath], images: [] };
      delete fullMeta.model_file;
      try {
        await commitAssetFile(markerPath,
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
      await syncFirestore(fullMeta, issue, [markerPath]);
    return send(200, { ok: true, issue_url: issue.html_url,
        issue_number: issue.number, image_path: markerPath,
        image_paths: [markerPath], marker_ok: true,
        ...(warnings.length ? { warning: warnings.join("；"), warnings } : {}) });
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
          const url = await commitAssetFile(path,
            "inbox: " + metadata.type + " " + metadata.project +
              (images.length > 1 ? " (" + (i + 1) + "/" + images.length + ")" : ""),
            im.image_base64);
          committed.push({ ...base, path, url });
        }
      }
      if (modelInfo && modelInfo._content) {
        const modelPath = "inbox/" + stamp + "-" + slugify(metadata.project) +
          "-model-" + rand(8) + "." + modelInfo.format;
        const url = await commitAssetFile(modelPath,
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
      ...(metadata.portrait_layout
        ? ["立繪雙圖規格：一次生成二張——展翅側面45度（spreadSide45）＋合翅正面45度（foldedFront45），同風格同個體、形態查 Wiki 鎖定一致，每張各自衍生剪影 SVG＋深度灰階圖；回填 variants[].portraits.{spreadSide45,foldedFront45}.{image,silhouette,depth}，同步 variant.portrait/silhouette/depth 為合翅正面45°相容別名。" +
           (metadata.portrait_layout.target && metadata.portrait_layout.target !== "both"
             ? "本次只修改 target=" + metadata.portrait_layout.target + " 一張，另一張保留。" : "")]
        : []),
      ...(metadata.type === "換風格重製" && metadata.from_style
        ? ["風格變更：" + (metadata.from_style.label || metadata.from_style.id) +
           " → " + (metadata.style.label || metadata.style.id) +
           (metadata.base_project ? "（原專案：" + metadata.base_project + "）" : "")]
        : []),
      ...(metadata.pose
        ? ["視圖姿勢 pose：" + metadata.pose + (metadata.pose === "spread"
            ? "（展翅・綁骨版，資產欄位 viewsSpread；空中展翅飛行五方向正圖/背圖/頂圖/底圖/左/右圖，翅膀完全展開與身體分離、中性飛行姿勢、側圖先行定版再依側圖生成其餘四面、每面衍生剪影+深度）"
            : "（合翅・列印版，資產欄位 views；翅膀收摺站立、側圖先行定版再依側圖生成正圖/背圖、每面衍生剪影+深度）")]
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
        await commitAssetFile(markerPath,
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

    await syncFirestore(fullMeta, issue, committed.map(c => c.path));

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
