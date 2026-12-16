// Vercel serverless function: POST /api/submit
// 把標註圖 commit 到 repo 的 inbox/，再開 GitHub issue 當製作單。
// 需要環境變數：GITHUB_TOKEN、GITHUB_OWNER、GITHUB_REPO（可選 GITHUB_BRANCH，預設 main）
// 外部 3D 綁骨：model_chunk 分段上傳 GLB/FBX 至 inbox/（前端分段避開單次請求大小上限，
// 支援至 20 MB），最後送單 model_file 帶分段路徑；也支援 model_file.content_base64 直接 binary。
export const config = { maxDuration: 60 };
const MODEL_MAX_BYTES = 20 * 1024 * 1024;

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

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "method_not_allowed" });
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

  // 外部 3D 模型分段上傳：只 commit 分段檔，不開 issue
  if (body.model_chunk) {
    const mc = body.model_chunk;
    const ext = String(mc.format || "").toLowerCase();
    const total = Number(mc.total) || 0;
    const index = Number(mc.index);
    if (!["glb", "fbx"].includes(ext) || !mc.content_base64 ||
        !(total >= 1 && total <= 64) || !(index >= 0 && index < total) ||
        mc.content_base64.length > 4000000) {
      return res.status(400).json({ error: "model_chunk 參數不正確（格式須 glb/fbx、分段大小過大或序號錯誤）" });
    }
    try {
      const stamp = String(mc.stamp || new Date().toISOString())
        .replace(/[^0-9A-Za-z-]/g, "-").slice(0, 40);
      const part = String(index + 1).padStart(2, "0");
      const path = "inbox/" + stamp + "-" + slugify(mc.project) +
        "-model." + ext + ".part" + part;
      await gh(
        "/repos/" + owner + "/" + repo + "/contents/" +
          encodeURIComponent(path).replace(/%2F/g, "/"),
        token,
        { method: "PUT", body: JSON.stringify({
            message: "inbox: 外部3D模型 " + (mc.project || "") +
              " (" + (index + 1) + "/" + total + ")",
            content: mc.content_base64, branch }) }
      );
      return res.status(200).json({ ok: true, path, index, total });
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
    .filter(im => im && im.image_base64);
  if (!metadata.project || !images.length) {
    return res.status(400).json({ error: "缺少 metadata.project 或 image_base64" });
  }

  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");

    // 1) 全部圖片 commit 到 inbox/（標註圖 + 原圖參考多張）
    const committed = [];
    for (let i = 0; i < images.length; i++) {
      const im = images[i];
      const suffix = images.length > 1 ? "-" + (i + 1) : "";
      const path = "inbox/" + stamp + "-" + slugify(metadata.project) + suffix + ".png";
      const put = await gh(
        "/repos/" + owner + "/" + repo + "/contents/" + encodeURIComponent(path).replace(/%2F/g, "/"),
        token,
        {
          method: "PUT",
          body: JSON.stringify({
            message: "inbox: " + (metadata.type || "製作") + " " + metadata.project +
              (images.length > 1 ? " (" + (i + 1) + "/" + images.length + ")" : ""),
            content: im.image_base64,
            branch,
          }),
        }
      );
      committed.push({
        path,
        url: (put.content && put.content.download_url) ||
          "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" + branch + "/" + path,
        name: im.name || path.split("/").pop(),
        role: im.role || (i === 0 ? "annotated" : "reference"),
        kind: im.kind || (i === 0 ? "annotated" : "original"),
      });
    }
    const path = committed[0].path;
    const imageUrl = committed[0].url;

    // 外部 3D 模型檔：分段路徑（前端已分段上傳）或直接 binary 欄位
    let modelInfo = null;
    const mf = body.model_file || metadata.model_file;
    if (mf && (mf.parts || mf.content_base64)) {
      const ext = String(mf.format || "").toLowerCase();
      if (!["glb", "fbx"].includes(ext)) {
        return res.status(400).json({ error: "model_file 格式須為 glb 或 fbx" });
      }
      if (mf.size && Number(mf.size) > MODEL_MAX_BYTES) {
        return res.status(400).json({ error: "model_file 超過 20 MB 上限，請壓縮模型後再上傳" });
      }
      if (Array.isArray(mf.parts) && mf.parts.length) {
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
      "想要的動作：" + ((metadata.actions || []).join("、") || "未指定"),
      ...(modelInfo ? ["外部 3D 模型檔：" + modelInfo.name + "（" +
        modelInfo.format.toUpperCase() +
        (modelInfo.size ? "，" + modelInfo.size + " bytes" : "") + "）",
        ...(modelInfo.parts
          ? ["模型分段檔（依序串接還原）：" + modelInfo.parts.join("、")]
          : ["模型檔路徑：" + modelInfo.path])] : []),
      "",
      ...(metadata.originals
        ? ["原圖參考：" + metadata.originals.count + " 張（" +
           (metadata.originals.items || []).map(o => o.name + "/" + o.role).join("、") + "）"]
        : []),
      "",
      ...committed.flatMap(c => [
        (c.kind === "original" ? "原圖參考（" + c.role + "）：" + c.name : "標註圖"),
        "![" + metadata.project + " " + c.name + "](" + c.url + ")",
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

    return res.status(200).json({
      ok: true,
      issue_url: issue.html_url,
      issue_number: issue.number,
      image_path: path,
      image_paths: committed.map(c => c.path),
    });
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
}
