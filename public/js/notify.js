/* ===== 製作進度＋完成通知：輪詢 jobs → 左欄進度面板；終態 toast＋提示音＋瀏覽器通知 =====
   登入後每 10 秒查 /api/submit {job_status:{since}}（回進行中單＋近期終態）；
   首次只記基準不跳舊通知，已通知 job_id 存 localStorage 去重（重整/多分頁不重跳）。 */
(function () {
  var SEEN_KEY = "handdrawn-notified-jobs";
  var SINCE_KEY = "handdrawn-notify-since";
  var btn = document.getElementById("notifyBtn");
  var seen = {};
  try { (JSON.parse(localStorage.getItem(SEEN_KEY) || "[]")).forEach(function (id) { seen[id] = 1; }); } catch (e) {}
  var since = "";
  try { since = localStorage.getItem(SINCE_KEY) || ""; } catch (e) {}
  var firstPoll = !since;

  function saveSeen() {
    try {
      var ids = Object.keys(seen).slice(-200);
      localStorage.setItem(SEEN_KEY, JSON.stringify(ids));
      if (since) localStorage.setItem(SINCE_KEY, since);
    } catch (e) {}
  }
  function toast(text, isError) {
    var t = document.getElementById("jobToast");
    if (!t) return;
    document.getElementById("jobToastText").textContent = text;
    t.classList.toggle("err", !!isError);
    t.classList.add("show");
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.remove("show"); }, 9000);
  }
  document.getElementById("jobToastClose").onclick = function () {
    document.getElementById("jobToast").classList.remove("show");
  };
  var SOUND_KEY = "handdrawn-notify-sound";
  var soundOn = true;
  try { soundOn = localStorage.getItem(SOUND_KEY) !== "off"; } catch (e) {}
  var audioCtx = null;
  function beep(isError, force) {
    if (!soundOn && !force) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") audioCtx.resume();
      var notes = isError ? [392, 311] : [784, 1047];
      notes.forEach(function (freq, i) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = "sine"; o.frequency.value = freq;
        var t0 = audioCtx.currentTime + i * 0.16;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
        o.connect(g).connect(audioCtx.destination);
        o.start(t0); o.stop(t0 + 0.36);
      });
    } catch (e) {}
  }
  function sysNotify(title, body) {
    try {
      if ("Notification" in window && Notification.permission === "granted") {
        var n = new Notification(title, { body: body, tag: "handdrawn-job" });
        n.onclick = function () { window.focus(); n.close(); };
      }
    } catch (e) {}
  }
  function refreshBtn() {
    if (!btn) return;
    var p = ("Notification" in window) ? Notification.permission : "unsupported";
    btn.classList.toggle("on", p === "granted");
    btn.title = p === "granted" ? "完成通知已開啟（toast＋聲音＋瀏覽器通知）"
      : p === "denied" ? "瀏覽器通知已被封鎖，請在瀏覽器網站設定允許；toast 與聲音仍會提示"
      : "開啟完成通知（製作完成跳 toast＋聲音＋瀏覽器通知）";
    btn.setAttribute("aria-label", btn.title);
  }
  /* 鈴鐺彈窗：說明用途、權限狀態、允許按鈕、聲音開關與測試 */
  var modal = document.getElementById("notifyModal");
  var stateEl = document.getElementById("notifyState");
  var blockedEl = document.getElementById("notifyBlocked");
  var allowBtn = document.getElementById("notifyAllow");
  var soundToggle = document.getElementById("notifySoundToggle");
  function perm() { return ("Notification" in window) ? Notification.permission : "unsupported"; }
  function refreshModal() {
    var p = perm();
    if (stateEl) {
      stateEl.className = "notifyState" + (p === "granted" ? " ok" : p === "denied" ? " bad" : "");
      stateEl.textContent = p === "granted" ? "目前狀態：已允許瀏覽器通知 ✓"
        : p === "denied" ? "目前狀態：已被瀏覽器封鎖"
        : p === "unsupported" ? "目前狀態：此瀏覽器不支援系統通知（toast＋聲音仍會提示）"
        : "目前狀態：尚未授權，按下方「允許瀏覽器通知」";
    }
    if (blockedEl) blockedEl.hidden = p !== "denied";
    if (allowBtn) {
      allowBtn.disabled = p !== "default";
      allowBtn.textContent = p === "granted" ? "已允許 ✓" : "允許瀏覽器通知";
    }
    if (soundToggle) soundToggle.checked = soundOn;
    refreshBtn();
  }
  function openModal() { if (modal) { refreshModal(); modal.classList.add("open"); } }
  function closeModal() { if (modal) modal.classList.remove("open"); }
  if (btn) btn.addEventListener("click", openModal);
  ["notifyClose", "notifyCloseX"].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener("click", closeModal);
  });
  if (modal) modal.addEventListener("click", function (e) { if (e.target === modal) closeModal(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeModal(); });
  if (allowBtn) allowBtn.addEventListener("click", function () {
    beep(false, true); /* 同時解鎖 AudioContext，之後提示音才播得出 */
    if (perm() !== "default") { refreshModal(); return; }
    Notification.requestPermission().then(function () {
      refreshModal();
      toast(perm() === "granted"
        ? "完成通知已開啟：製作完成會跳提示並響鈴"
        : "未允許瀏覽器通知，仍會以 toast＋聲音提示", false);
    }).catch(function () { refreshModal(); });
  });
  if (soundToggle) soundToggle.addEventListener("change", function () {
    soundOn = soundToggle.checked;
    try { localStorage.setItem(SOUND_KEY, soundOn ? "on" : "off"); } catch (e) {}
    if (soundOn) beep(false, true);
  });
  var testSoundBtn = document.getElementById("notifyTestSound");
  if (testSoundBtn) testSoundBtn.addEventListener("click", function () { beep(false, true); });
  var testBtn = document.getElementById("notifyTest");
  if (testBtn) testBtn.addEventListener("click", function () {
    toast("測試通知：製作完成會像這樣跳提示", false);
    beep(false);
    if (perm() === "granted") sysNotify("測試通知・手繪動物動畫工作台", "製作完成會像這樣跳系統通知");
    else toast("尚未允許瀏覽器通知，先按「允許瀏覽器通知」", false);
  });
  refreshBtn();

  function label(job) {
    var name = [job.project, job.type].filter(Boolean).join("・") || "製作單";
    var no = job.issue_number ? "（#" + job.issue_number + "）" : "";
    return name + no;
  }

  function esc(t) {
    return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  /* 預估剩餘時間：該類型過去完成單實際耗時（後端 eta_stats 中位/p25/p75）
     結合已用時間與目前進度推估；進度越後段越倚重「已用÷進度」的外推。
     不確定（進度低/區間寬）給範圍，確定給單一約數。無歷史的類型用全體
     統計，綁骨等長作業無歷史時用保守預設。 */
  var ETA_FALLBACK = { "外部3D綁骨動畫": { p25: 30, median: 50, p75: 80 } };
  function etaText(job, pct, stats) {
    var created = Date.parse(job.created_at || "");
    if (!created) return "";
    var elapsed = Math.max(0, (Date.now() - created) / 60000);
    var st = (stats && stats[job.type]) || ETA_FALLBACK[job.type] ||
      (stats && stats[""]) || { p25: 10, median: 16, p75: 28 };
    function remain(base) {
      var total = base;
      if (pct >= 15) {
        var progTotal = Math.min(Math.max(elapsed * 100 / pct, base * 0.5), base * 3);
        var w = pct >= 50 ? 0.7 : 0.5;
        total = progTotal * w + base * (1 - w);
      }
      var r = total - elapsed;
      /* 已超時但進度未滿：至少留「剩餘進度比例×基準一半」，不給負數/假即將完成 */
      var floor = base * (100 - pct) / 100 * 0.5;
      return Math.max(r, Math.min(floor, 30), pct >= 95 ? 0.5 : 1);
    }
    var lo = remain(st.p25), mid = remain(st.median), hi = remain(st.p75);
    function fmt(m) {
      m = Math.max(1, Math.round(m));
      return m >= 60 ? Math.floor(m / 60) + " 小時" +
        (m % 60 ? " " + (m % 60) + " 分" : "") : m + " 分鐘";
    }
    if (mid <= 1.5 && pct >= 90) return "即將完成";
    if (hi - lo >= 4 || pct < 15) {
      var a = Math.max(1, Math.round(lo)), b = Math.max(a + 1, Math.round(hi));
      return "約剩 " + (b >= 60 ? fmt(a) + "–" + fmt(b) : a + "–" + b + " 分鐘");
    }
    return "約剩 " + fmt(mid);
  }
  /* 面板每單三行：標題／進度條／百分比＋預估剩餘時間（使用者 2027-01-01）；
     有錯誤才多一行紅字說明，多的說明不要。 */
  function renderProgress(jobs, stats) {
    var panel = document.getElementById("jobProgress");
    var list = document.getElementById("jobProgressList");
    if (!panel || !list) return;
    /* 只出現現正製作的（使用者 2027-01-01）：面板只顯示進行中且
       近期有活動的單；完成/錯誤/取消不上面板（toast＋通知照舊），
       擱置逾 6 小時無進度更新的舊殘留單也不顯示。最多 3 單。 */
    var cutoff = Date.now() - 6 * 60 * 60 * 1000;
    var show = jobs.filter(function (j) {
      if (["pending", "received", "processing"].indexOf(j.status) < 0) return false;
      var t = Date.parse(j.updated_at || j.created_at || "");
      return t > 0 && t > cutoff;
    }).sort(function (a, b) {
      return (a.created_at || "") < (b.created_at || "") ? 1 : -1;
    }).slice(0, 3);
    panel.hidden = !show.length;
    list.innerHTML = show.map(function (job) {
      var pct = Math.max(0, Math.min(100, Math.round(Number(job.progress) || 0)));
      if (job.status === "done") pct = 100;
      var activeJob = ["pending", "received", "processing"].indexOf(job.status) >= 0;
      var errText = job.status === "error" ? (job.summary || job.step || "製作失敗") : "";
      var eta = activeJob ? etaText(job, pct, stats) : "";
      /* 面板標題用短類型名，一行看得完不截斷 */
      var shortType = { "製作視圖": "視圖", "製作手繪立繪": "立繪",
        "外部3D綁骨動畫": "3D綁骨", "確認定稿做動畫": "動畫" }[job.type] || job.type;
      var shortLabel = [job.project, shortType].filter(Boolean).join("・") +
        (job.issue_number ? "（#" + job.issue_number + "）" : "");
      return '<div class="jobItem' + (job.status === "error" ? " err" : job.status === "done" ? " done" : job.status === "cancelled" ? " cancelled" : "") + '">' +
        '<div class="jobItemTop"><span class="jobName">' + esc(shortLabel || "製作單") + "</span>" +
        (activeJob ? '<button type="button" class="jobCancel" data-job-id="' + esc(job.job_id) +
          '" data-job-label="' + esc(label(job)) + '">取消</button>' : "") + "</div>" +
        '<div class="jobBar" role="progressbar" aria-valuenow="' + pct +
        '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + pct + '%"></i></div>' +
        '<div class="jobMeta"><span class="jobPct">' + pct + "%</span>" +
        (eta ? '<span class="jobEta">' + esc(eta) + "</span>" : "") + "</div>" +
        (errText ? '<div class="jobError">' + esc(errText) + "</div>" : "") + "</div>";
    }).join("");
  }
  document.addEventListener("click", async function (e) {
    var b = e.target.closest ? e.target.closest(".jobCancel") : null;
    if (!b || b.disabled) return;
    if (!window.confirm("取消「" + (b.dataset.jobLabel || "製作單") + "」？製作會停止、不回填。")) return;
    b.disabled = true; b.textContent = "取消中";
    try {
      var r = await fetch("/api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Auth": window.__wbAuth },
        body: JSON.stringify({ job_cancel: { job_id: b.dataset.jobId } })
      });
      var data = await r.json().catch(function () { return {}; });
      if (!r.ok || !data.ok) throw new Error(data.message || "取消失敗");
      toast(data.status === "cancelled" ? "已取消製作單" : "此單已結束，無需取消", false);
    } catch (err) {
      toast("取消失敗：" + (err.message || err), true);
      b.disabled = false; b.textContent = "取消";
    }
    poll();
  });
  async function poll() {
    if (!window.__wbAuth) return;
    try {
      var r = await fetch("/api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Auth": window.__wbAuth },
        body: JSON.stringify({ job_status: { since: since } })
      });
      if (!r.ok) return;
      var data = await r.json().catch(function () { return {}; });
      var all = data.jobs || [];
      renderProgress(all, data.eta_stats || {});
      var jobs = all.filter(function (j) {
        return ["done", "error"].indexOf(j.status) >= 0 && j.finished_at;
      }).slice().sort(function (a, b) {
        return a.finished_at < b.finished_at ? -1 : 1;
      });
      jobs.forEach(function (job) {
        if (job.finished_at > since) since = job.finished_at;
        if (seen[job.job_id]) return;
        seen[job.job_id] = 1;
        if (firstPoll) return; /* 首次載入只記基準，舊完成不跳 */
        var isError = job.status === "error";
        var title = isError ? "製作失敗" : "製作完成";
        var body = label(job) + (job.summary ? "：" + job.summary : "");
        toast(title + "：" + body, isError);
        beep(isError);
        sysNotify(title + "・手繪動物動畫工作台", body);
      });
      if (!since) since = new Date().toISOString();
      firstPoll = false;
      saveSeen();
    } catch (e) {}
  }
  setInterval(poll, 10000);
  setTimeout(poll, 1500);
  window.__wbNotifyPoll = poll; /* 測試/手動觸發 */
})();
