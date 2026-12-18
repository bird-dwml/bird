#!/usr/bin/env python3
"""手繪工作台 issue 監聽程式。

輪詢 GitHub repo 中 open 且 label=workbench 的 issues，把製作單同步抓回本機：
下載 issue 內的圖片到 jobs/<issue-number>/，寫 job.json（含批註 metadata），
並在 issue 留言「已接收」、加 label「處理中」。

製作/修改本身由 Muse agent 依 job.json 執行；本程式只負責同步與標記。
成品完成後由 agent commit 到 public/projects/（觸發 Vercel 重新部署），
再回覆並關閉 issue。流程見 README.md。

環境變數：GITHUB_TOKEN、GITHUB_OWNER、GITHUB_REPO
用法：
  python3 listener/listen.py --once
  python3 listener/listen.py --interval 60
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

API = "https://api.github.com"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def gh(path, token, method="GET", payload=None, accept="application/vnd.github+json"):
    req = urllib.request.Request(API + path, method=method)
    req.add_header("Accept", accept)
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    req.add_header("User-Agent", "handdrawn-workbench-listener")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, data=data) as resp:
        raw = resp.read()
    if accept == "application/vnd.github.raw+json":
        return raw
    return json.loads(raw.decode("utf-8")) if raw else {}


def parse_metadata(body):
    """從 issue body 的 ```json code block 取出 metadata。"""
    m = re.search(r"```json\s*(.*?)```", body or "", re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return {}


def image_urls(body):
    urls = re.findall(r"!\[[^\]]*\]\((https?://[^)\s]+)\)", body or "")
    urls += re.findall(r"(https://github\.com/user-attachments/assets/[^\s)]+)", body or "")
    return list(dict.fromkeys(urls))


def download(url, dest, token):
    req = urllib.request.Request(url)
    req.add_header("User-Agent", "handdrawn-workbench-listener")
    if token and "raw.githubusercontent.com" in url:
        req.add_header("Authorization", "Bearer " + token)
    with urllib.request.urlopen(req) as resp:
        data = resp.read()
    with open(dest, "wb") as f:
        f.write(data)
    return len(data)


def ensure_label(owner, repo, token, name, color="d4a017"):
    try:
        gh(f"/repos/{owner}/{repo}/labels", token, "POST",
           {"name": name, "color": color})
    except urllib.error.HTTPError as e:
        if e.code != 422:  # 422 = label 已存在
            raise


def process_issue(issue, owner, repo, token, jobs_dir):
    number = issue["number"]
    body = issue.get("body") or ""
    metadata = parse_metadata(body)
    job_dir = os.path.join(jobs_dir, str(number))
    os.makedirs(job_dir, exist_ok=True)

    saved = []
    # 優先用 metadata 的 image_path 經 Contents API 抓（支援 bird-assets 倉庫或主倉庫）
    image_path = metadata.get("image_path")
    if image_path:
        dest = os.path.join(job_dir, os.path.basename(image_path))
        assets_repo = os.environ.get("GITHUB_ASSETS_REPO") or repo
        try:
            raw = gh(f"/repos/{owner}/{assets_repo}/contents/{image_path}", token,
                     accept="application/vnd.github.raw+json")
        except urllib.error.HTTPError:
            raw = gh(f"/repos/{owner}/{repo}/contents/{image_path}", token,
                     accept="application/vnd.github.raw+json")
        with open(dest, "wb") as f:
            f.write(raw)
        saved.append(dest)
    # 再抓 body 裡其他圖片連結（手動附圖的 fallback 情況）
    for i, url in enumerate(image_urls(body)):
        if metadata.get("image_url") == url:
            continue
        ext = os.path.splitext(url.split("?")[0])[1] or ".png"
        dest = os.path.join(job_dir, f"attachment-{i}{ext}")
        try:
            download(url, dest, token)
            saved.append(dest)
        except Exception as e:  # noqa: BLE001 - 單張失敗不擋整單
            print(f"  下載失敗 {url}: {e}", file=sys.stderr)

    job = {
        "issue_number": number,
        "issue_url": issue.get("html_url"),
        "title": issue.get("title"),
        "metadata": metadata,
        "images": [os.path.relpath(p, ROOT) for p in saved],
        "received_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "status": "received",
    }
    with open(os.path.join(job_dir, "job.json"), "w", encoding="utf-8") as f:
        json.dump(job, f, ensure_ascii=False, indent=2)

    if token:
        ensure_label(owner, repo, token, "處理中")
        gh(f"/repos/{owner}/{repo}/issues/{number}/labels", token, "POST",
           {"labels": ["處理中"]})
        gh(f"/repos/{owner}/{repo}/issues/{number}/comments", token, "POST",
           {"body": "已接收，製作中。成品完成後會回覆在這裡並更新工作台預覽。"})
    return job


def poll_once(owner, repo, token, state_path, jobs_dir):
    state = {"processed": []}
    if os.path.exists(state_path):
        with open(state_path, encoding="utf-8") as f:
            state = json.load(f)
    processed = set(state.get("processed", []))

    issues = gh(
        f"/repos/{owner}/{repo}/issues?state=open&labels=workbench&per_page=50",
        token,
    )
    new = 0
    for issue in issues:
        if "pull_request" in issue:
            continue
        labels = {l["name"] for l in issue.get("labels", [])}
        if issue["number"] in processed or "處理中" in labels or "已完成" in labels:
            continue
        print(f"新製作單 #{issue['number']}: {issue.get('title')}")
        process_issue(issue, owner, repo, token, jobs_dir)
        processed.add(issue["number"])
        new += 1

    state["processed"] = sorted(processed)
    os.makedirs(os.path.dirname(state_path), exist_ok=True)
    with open(state_path, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    print(f"本輪處理 {new} 件（累計 {len(processed)} 件）")
    return new


def main():
    ap = argparse.ArgumentParser(description="手繪工作台 issue 監聽")
    ap.add_argument("--once", action="store_true", help="只跑一輪就結束")
    ap.add_argument("--interval", type=int, default=60, help="輪詢間隔秒數（預設 60）")
    ap.add_argument("--state", default=os.path.join(ROOT, "listener", "state.json"))
    ap.add_argument("--jobs", default=os.path.join(ROOT, "jobs"))
    args = ap.parse_args()

    owner = os.environ.get("GITHUB_OWNER")
    repo = os.environ.get("GITHUB_REPO")
    token = os.environ.get("GITHUB_TOKEN")
    if not owner or not repo:
        sys.exit("請設定環境變數 GITHUB_OWNER 與 GITHUB_REPO")
    if not token:
        print("警告：未設定 GITHUB_TOKEN，只能讀 public repo，無法留言/加 label",
              file=sys.stderr)

    while True:
        try:
            poll_once(owner, repo, token, args.state, args.jobs)
        except Exception as e:  # noqa: BLE001 - 輪詢不因單輪失敗停下
            print(f"輪詢失敗：{e}", file=sys.stderr)
            if args.once:
                raise
        if args.once:
            break
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
