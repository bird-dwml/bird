#!/usr/bin/env python3
"""回歸測試：種子→同步後前台看不見防再發 + 輸出區下載 split button。
情境：最新專案風格與種子不同、未手選風格失效自動修復、手選 pending 保留、
下載選項可用性/反灰/切換。用法: playwright-venv/bin/python tools/test_frontend_reconcile.py
"""
import functools, http.server, json, pathlib, threading
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent / "public"
IMG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII="
SIL = {"viewBox": "0 0 10 10", "width": 10, "height": 10, "path": "M1 1h8v8H1z"}
def entry(): return {"image": IMG, "silhouette": SIL, "depth": IMG}
PROJECTS = [
  {"name": "舊種子鳥", "style": "natural-history", "updated_at": "2026-12-01T00:00:00Z",
   "originals": [{"src": IMG, "label": "主圖", "role": "main"}],
   "variants": [{"style": "natural-history", "portraits": {"foldedFront45": entry()},
                 "views": {"front": entry(), "back": entry(), "side": entry()}, "viewsSpread": {}}]},
  {"name": "東方白鸛", "style": "realistic-pencil", "updated_at": "2026-12-19T00:00:00Z",
   "originals": [{"src": IMG, "label": "主圖", "role": "main"}],
   "variants": [{"style": "realistic-pencil",
                 "portraits": {"spreadSide45": entry(), "foldedFront45": entry()},
                 "views": {"front": entry(), "back": entry(), "side": entry()},
                 "viewsSpread": {}}]},
]

def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}/index.html"
    fails = []
    def check(name, cond, extra=""):
        print(("PASS " if cond else "FAIL ") + name, extra)
        if not cond: fails.append(name)
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        page = b.new_page(viewport={"width": 1440, "height": 900})
        page.add_init_script("localStorage.setItem('handdrawn-auth-token','test')")
        page.route("**/assets/projects-data.js*", lambda r: r.fulfill(
            content_type="application/javascript",
            body="window.PROJECTS=" + json.dumps(PROJECTS) + ";"))
        page.route("https://www.gstatic.com/**", lambda r: r.abort())
        page.route("https://cdn.jsdelivr.net/**", lambda r: r.abort())
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url); page.wait_for_timeout(1200)
        # 登入門若出現，注入假 token 後重載（本機測試不驗證 server）
        if page.locator("#pwGate.open, .pwGate.open").count():
            page.evaluate("localStorage.setItem('handdrawn-auth-token','test')")
            page.reload(); page.wait_for_timeout(800)
        page.evaluate("document.getElementById('pwGate')?.remove()")
        st = page.evaluate("window.__wbState && window.__wbState()")
        check("預設最新專案", st and st["project"] == "東方白鸛", str(st))
        check("立繪徽章非0", st and st["badges"]["portrait"] == "6/6", str(st and st["badges"]))
        check("視圖徽章非0", st and st["badges"]["views"] == "3/3", str(st and st["badges"]))
        check("風格 realistic-pencil", st and st["stageStyle"]["views"] == "realistic-pencil")
        # 未手選風格失效 -> reconcile 自動修復
        page.evaluate("""() => { const s=document.querySelector('.styleStageSel[data-style-stage="views"]');
          window.__userPickedStageStyle={}; }""")
        st2 = page.evaluate("window.__reconcileProjectState('test')")
        check("reconcile 保持正確風格", st2["stageStyle"]["views"] == "realistic-pencil", str(st2))
        # 手選未製作風格 -> pending 保留不被 reconcile 沖掉
        page.evaluate("""() => { const s=document.querySelector('.styleStageSel[data-style-stage="views"]');
          s.value='chibi-cartoon'; s.dispatchEvent(new Event('change')); }""")
        page.wait_for_timeout(300)
        st3 = page.evaluate("window.__reconcileProjectState('test-manual')")
        check("手選風格保留", st3["stageStyle"]["views"] == "chibi-cartoon", str(st3))
        # 切回正確風格
        page.evaluate("""() => { const s=document.querySelector('.styleStageSel[data-style-stage="views"]');
          s.value='realistic-pencil'; s.dispatchEvent(new Event('change')); }""")
        page.wait_for_timeout(300)
        # 下載 split button
        check("下載鈕文字", page.locator("#download").inner_text().strip() == "下載")
        check("無打包下載按鈕殘留", page.locator("button:has-text('打包下載全部')").count() == 0)
        dl = page.evaluate("window.__downloadState()")
        check("全部可用30檔級", dl["avail"]["all"] == 15, str(dl))  # 立繪6+合翅9
        check("合翅可用", dl["avail"]["folded"] == 9, str(dl))
        check("展翅不可用", dl["avail"]["spread"] == 0, str(dl))
        check("無筆跡標註圖不可用", dl["avail"]["annotation"] == 0, str(dl))
        page.locator("#downloadMenuBtn").dispatch_event("click"); page.wait_for_timeout(300)
        opts = page.locator(".downloadMenu button")
        check("選項4個", opts.count() == 4)
        check("展翅反灰", opts.nth(2).is_disabled())
        check("無標註圖反灰", opts.nth(3).is_disabled())
        check("標註圖未打勾", "✓" not in opts.nth(3).inner_text())
        check("全部可選", not opts.nth(0).is_disabled())
        page.screenshot(path=str(ROOT.parent / "ui-download-split-desktop-20261219.png"))
        opts.nth(1).dispatch_event("click"); page.wait_for_timeout(200)
        dl2 = page.evaluate("window.__downloadState()")
        check("切換合翅", dl2["choice"] == "folded", str(dl2))
        check("主按鈕title同步", "合翅" in (page.locator("#download").get_attribute("title") or ""))
        # 畫一筆批註 -> 標註圖變可用；選它後清除 -> 反灰且主按鈕自動退回
        page.locator("#origAnnoToolBtn").dispatch_event("click"); page.wait_for_timeout(300)
        box = page.locator("#annoCanvas").bounding_box()
        page.mouse.move(box["x"] + box["width"] * .4, box["y"] + box["height"] * .4)
        page.mouse.down()
        page.mouse.move(box["x"] + box["width"] * .6, box["y"] + box["height"] * .5, steps=5)
        page.mouse.up(); page.wait_for_timeout(300)
        dl3 = page.evaluate("window.__downloadState()")
        check("有筆跡標註圖可用", dl3["avail"]["annotation"] == 1, str(dl3))
        page.locator("#downloadMenuBtn").dispatch_event("click"); page.wait_for_timeout(300)
        opts = page.locator(".downloadMenu button")
        check("有標註圖可選", not opts.nth(3).is_disabled())
        opts.nth(3).dispatch_event("click"); page.wait_for_timeout(200)
        check("選標註圖", page.evaluate("window.__downloadState()")["choice"] == "annotation")
        page.locator("#clear").dispatch_event("click"); page.wait_for_timeout(300)
        dl4 = page.evaluate("window.__downloadState()")
        check("清除後標註圖不可用", dl4["avail"]["annotation"] == 0, str(dl4))
        check("清除後自動退回可用選項", dl4["choice"] == "all", str(dl4))
        page.locator("#downloadMenuBtn").dispatch_event("click"); page.wait_for_timeout(300)
        opts = page.locator(".downloadMenu button")
        check("清除後標註圖反灰未打勾", opts.nth(3).is_disabled() and "✓" not in opts.nth(3).inner_text())
        page.screenshot(path=str(ROOT.parent / "ui-download-annotation-disabled-20261219.png"))
        page.keyboard.press("Escape")
        # 送出按鈕智慧判斷：已有資產=送出編輯、未製作=送出製作、空批註擋下
        page.set_viewport_size({"width": 1440, "height": 900}); page.wait_for_timeout(300)
        page.evaluate("window.__setStage('portrait','portrait')"); page.wait_for_timeout(300)
        sm = page.evaluate("window.__smartSubmitState()")
        check("立繪已有=送出編輯", sm["label"] == "送出編輯" and sm["type"] == "批註修改", str(sm))
        check("按鈕文字送出編輯", page.locator("#submitLabel").inner_text().strip() == "送出編輯")
        page.evaluate("document.getElementById('note').value=''")
        page.locator("#submit").dispatch_event("click"); page.wait_for_timeout(300)
        check("空批註擋下提示", "尚未圈選" in (page.locator("#status").get_attribute("title") or ""))
        page.evaluate("window.__setStage('views','viewFront')"); page.wait_for_timeout(300)
        sm = page.evaluate("window.__smartSubmitState()")
        check("視圖已有=送出編輯", sm["label"] == "送出編輯", str(sm))
        page.evaluate("window.__setStage('animation','sheet')"); page.wait_for_timeout(300)
        sm = page.evaluate("window.__smartSubmitState()")
        check("動畫未製作=送出製作", sm["label"] == "送出製作", str(sm))
        page.evaluate("window.__setStage('original','original')"); page.wait_for_timeout(300)
        sm = page.evaluate("window.__smartSubmitState()")
        check("原圖=製作立繪", sm["label"] == "製作立繪", str(sm))
        page.evaluate("window.__setStage('output')"); page.wait_for_timeout(300)
        sm = page.evaluate("window.__smartSubmitState()")
        check("商品輸出已有立繪=送出編輯", sm["label"] == "送出編輯", str(sm))
        page.evaluate("window.__setStage('portrait','portrait')"); page.wait_for_timeout(300)
        page.screenshot(path=str(ROOT.parent / "ui-smart-submit-edit-20261228.png"))
        # CDN 釘版 SHA 傳播延遲 403（黑鳶合翅）：URL 改 @main + 載入失敗重試
        rw = page.evaluate("window.__birdStore.resolveAssetUrl('https://cdn.jsdelivr.net/gh/bird-dwml/bird-assets@a1245df311919c8396e223d0e9a4eb9d37440efb/projects/black-kite/variants/natural-history/portrait/portrait-folded-front45.webp')")
        check("釘版SHA改@main", rw == "https://cdn.jsdelivr.net/gh/bird-dwml/bird-assets@main/projects/black-kite/variants/natural-history/portrait/portrait-folded-front45.webp", rw)
        check("圖片重試機制", page.evaluate("typeof window.__armImgRetry === 'function'"))
        # 黑鳶頂圖 2026-12-30：CDN 傳播數分鐘，5 次/22 秒重試窗口不夠，須拉長且破圖重點頁籤強制重載
        js_txt = page.evaluate("fetch('js/workbench.js').then(r=>r.text())")
        check("重試窗口拉長20次", "__retryN > 20" in js_txt)
        check("破圖重點強制重載", "naturalWidth" in js_txt and "__retryFor = \"\"" in js_txt)
        # 手機截圖
        page.set_viewport_size({"width": 390, "height": 844}); page.wait_for_timeout(400)
        page.evaluate("document.querySelector('.submitBar').scrollIntoView()")
        page.locator("#downloadMenuBtn").dispatch_event("click"); page.wait_for_timeout(300)
        page.screenshot(path=str(ROOT.parent / "ui-download-split-mobile-20261219.png"))
        check("無 pageerror", not errors, "; ".join(errors[:3]))
        b.close()
    srv.shutdown()
    print("RESULT", "FAIL " + ",".join(fails) if fails else "ALL PASS")
    raise SystemExit(1 if fails else 0)

if __name__ == "__main__":
    main()
