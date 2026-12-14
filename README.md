# 里山動物動畫工作台

里山動物風的動物動畫製作工作台：網頁上預覽動作、上傳圖像、畫筆圈選批註；
送出後自動開 GitHub issue 當製作單，Muse 這邊監聽 issue、抓回製作，
成品推送回 repo 觸發 Vercel 重新部署，預覽自動更新。

## 整體流程

```
使用者（Vercel 網頁）
  上傳圖像 → 畫筆圈選批註 → 填專案名稱/需求類型/想要動作 → 送出
        │
        ▼  POST /api/submit（Vercel serverless function）
GitHub repo
  標註圖 commit 到 inbox/<timestamp>-<slug>.png
  開 issue（labels: workbench, 待處理），body 含圖片與 metadata JSON
        │
        ▼  listener/listen.py 輪詢 open + label=workbench 的 issues
Muse 本機
  下載圖片到 jobs/<issue-number>/，寫 job.json
  issue 留言「已接收」+ 加 label「處理中」
  Muse agent 依 job.json 製作：
    製作里山立繪 / 依圈選批註修改 / 確認定稿後生成影片抽幀動畫
        │
        ▼
  成品 commit 到 public/projects/<專案>/ 並 push
  → Vercel 自動重新部署，網頁預覽更新
  → issue 回覆成品連結、加 label「已完成」、關閉 issue
```

注意：`listener/listen.py` 只負責同步抓回與標記狀態；
製作/修改本身由 Muse agent 依 `jobs/<issue-number>/job.json` 執行。

## 部署到 Vercel

1. 把本專案 push 到 GitHub repo（新 repo 即可）。
2. 到 [vercel.com](https://vercel.com) 用 GitHub 帳號登入，
   **Add New → Project**，選擇這個 repo。
3. Framework Preset 選 **Other**，不需要 build command，
   Root Directory 用 repo 根目錄，直接 Deploy。
   - `index.html` 是靜態前端，資產在 `public/assets/`。
   - `api/submit.js` 會自動變成 serverless function（`POST /api/submit`）。
4. 設定環境變數（Project → Settings → Environment Variables）：

   | 變數 | 說明 |
   |---|---|
   | `GITHUB_TOKEN` | fine-grained personal access token（見下） |
   | `GITHUB_OWNER` | repo 擁有者帳號 |
   | `GITHUB_REPO` | repo 名稱 |
   | `GITHUB_BRANCH` | 可選，預設 `main` |

5. 把 `public/config.json` 的 `github_owner` / `github_repo` 改成實際值並 push
   （這是自動送出失敗時，開啟 GitHub issue 預填頁 fallback 用的）。

### GitHub token 權限

GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token：

- Repository access：只選這個工作台 repo。
- Permissions：
  - **Contents: Read and write**（把標註圖 commit 到 `inbox/`、推送成品）
  - **Issues: Read and write**（開製作單、留言、加 label、關閉）

token 只放 Vercel 環境變數與本機 listener 的環境變數，不要 commit 進 repo。

## 本機跑 listener

```bash
export GITHUB_TOKEN=github_pat_xxx
export GITHUB_OWNER=你的帳號
export GITHUB_REPO=你的repo

python3 listener/listen.py --once        # 只跑一輪
python3 listener/listen.py --interval 60 # 每 60 秒輪詢
```

- 已處理的 issue 記錄在 `listener/state.json`，不會重複抓。
- 每件製作單抓到 `jobs/<issue-number>/`：圖片 + `job.json`
  （含專案名稱、需求類型、批註說明、想要動作、圖片路徑）。
- `jobs/` 與 `listener/state.json` 已列入 `.gitignore`。

## 製作與回覆（Muse agent）

1. 讀 `jobs/<issue-number>/job.json` 與圖片，依需求類型製作：
   - 製作里山立繪：照原圖辨識特徵，畫里山動物年曆風立繪（綠幕）。
   - 批註修改：依紅圈位置與批註文字修改立繪。
   - 確認定稿做動畫：逐支生成綠幕影片、抽 12 幀、跨動作校色，
     組成分格圖（12 欄，格 384×320）。
2. 成品放 `public/projects/<專案slug>/`（立繪、分格圖等），commit 並 push，
   Vercel 自動重新部署。
3. 在 issue 回覆成品連結與預覽圖，加 label「已完成」，關閉 issue。

## 檔案結構

```
index.html                  前端（動作預覽 + 上傳 + 畫筆圈選批註）
api/submit.js               Vercel serverless：圖片入 inbox/ + 開 issue
public/assets/              分格圖等靜態資產（小水鴨里山 6 動作）
public/config.json          fallback 用的 GitHub owner/repo
public/projects/            成品（agent 推送，觸發重新部署）
inbox/                      使用者送出的標註圖（api 自動 commit）
listener/listen.py          issue 監聽與同步
jobs/                       抓回的製作單（本機，不進 repo）
```
