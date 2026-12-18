/* ===== 製作完成通知：輪詢 job 終態 → toast＋提示音＋瀏覽器通知 =====
   登入後每 20 秒查 /api/submit {job_status:{since}}；首次只記基準不跳舊通知，
   已通知 job_id 存 localStorage 去重（重整/多分頁不重跳）。 */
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
  var audioCtx = null;
  function beep(isError) {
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
  if (btn) btn.addEventListener("click", function () {
    beep(false); /* 同時解鎖 AudioContext，之後提示音才播得出 */
    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission().then(function () {
        refreshBtn();
        toast(Notification.permission === "granted"
          ? "完成通知已開啟：製作完成會跳提示並響鈴"
          : "未允許瀏覽器通知，仍會以 toast＋聲音提示", false);
      });
    } else {
      refreshBtn();
      toast(btn.title, false);
    }
  });
  refreshBtn();

  function label(job) {
    var name = [job.project, job.type].filter(Boolean).join("・") || "製作單";
    var no = job.issue_number ? "（#" + job.issue_number + "）" : "";
    return name + no;
  }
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
      var jobs = (data.jobs || []).slice().sort(function (a, b) {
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
  setInterval(poll, 20000);
  setTimeout(poll, 1500);
  window.__wbNotifyPoll = poll; /* 測試/手動觸發 */
})();
