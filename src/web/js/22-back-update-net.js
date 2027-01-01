/* ===== v1.1.71：安卓返回键——只用 history 哨兵，不依赖插件是否注册成功 =====
   教训：v1.1.70 同时挂 backButton 与 popstate，且"有插件就不补哨兵"。
   一旦插件的原生部分没注册成功，backButton 永不触发，popstate 消费掉哨兵后
   下一次返回就是栈空 → 直接退出。现在只保留一条通道：
     每次返回 → 先哨兵弹栈触发 popstate → 能处理就再压一条哨兵；
     处理不了且两次内再按 → exitApp() 退出。
   插件仅用于"退出"这一个动作，不参与事件分发。 */
(function initBackNav() {
  var exitArmed = false, armTimer = null, lastFire = 0;

  function canFire() {
    var t = Date.now();
    if (t - lastFire < 300) return false;
    lastFire = t;
    return true;
  }

  function reArm() {
    try { history.pushState({ wtGuard: 1 }, ""); } catch (e) {}
  }

  function armExit() {
    exitArmed = true;
    toast("再按一次返回退出应用", "warn", 1500);
    clearTimeout(armTimer);
    armTimer = setTimeout(function () { exitArmed = false; }, 2000);
  }

  /* 内部工具：元素当前是否显形（兼容内联 display 与类名控制） */
  function visible(el) {
    if (!el) return false;
    if (el.style && el.style.display === "none") return false;
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    return !cs || cs.display !== "none";
  }

  /* 关掉最上层：弹窗（.dlg-mask）→ 数据管理全屏页 → 设置全屏页
     注意：后两者不是 .dlg-mask，而是 z-index 800/900 的内联全屏层 */
  function closeTopLayer() {
    var masks = Array.prototype.slice.call(document.querySelectorAll(".dlg-mask.show"));
    if (masks.length) {
      var m = masks[masks.length - 1];
      var btn = m.querySelector('button[id$="-close"], button[id$="-cancel"], .dlg-close, [data-close]');
      if (btn) {
        try { btn.click(); } catch (e) { m.classList.remove("show"); }
      } else {
        m.classList.remove("show");
      }
      return true;
    }
    /* 全屏子页（由上层到下层） */
    var pages = [
      { el: document.getElementById("data-mgr"), btn: document.getElementById("dm-back") },
      { el: document.getElementById("settings-page"), btn: document.getElementById("settings-back") }
    ];
    for (var i = 0; i < pages.length; i++) {
      if (visible(pages[i].el)) {
        if (pages[i].btn) { try { pages[i].btn.click(); } catch (e) {} }
        else { pages[i].el.style.display = "none"; document.body.style.overflow = ""; }
        return true;
      }
    }
    return false;
  }

  function handleBack() {
    try {
      if (typeof HOL_MODE !== "undefined" && HOL_MODE) {
        holToggleMode(false);
        toast("已退出标记模式", "ok", 1200);
        return true;
      }
      if (closeTopLayer()) return true;
      if (window.scrollY > 240) {
        window.scrollTo({ top: 0, behavior: "smooth" });
        return true;
      }
    } catch (e) { Logger.warn("返回键处理异常:", e && e.message); }
    return false;
  }

  function exitApp() {
    var CapApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (CapApp && typeof CapApp.exitApp === "function") {
      try { CapApp.exitApp(); return; } catch (e) {}
    }
    try { history.go(-1); } catch (e) {}
  }

  /* 通路一：popstate（history 哨兵被弹掉时触发） */
  window.addEventListener("popstate", function () {
    if (!canFire()) { reArm(); return; }
    if (handleBack()) { reArm(); return; }
    if (exitArmed) { exitArmed = false; exitApp(); return; }
    reArm();
    armExit();
  });

  /* 通路二：Capacitor 原生 backButton（实测在这台设备上只有它能收到返回）
     两条通路共用 onBack，300ms 去重；原生触发时不动 history，
     所以不需要在这里 reArm。 */
  function onBackNative() {
    if (!canFire()) return;
    if (handleBack()) return;
    if (exitArmed) { exitArmed = false; exitApp(); return; }
    armExit();
  }

  function bindNative() {
    var CapApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (CapApp && typeof CapApp.addListener === "function") {
      try {
        CapApp.addListener("backButton", onBackNative);
        Logger.debug("返回键：backButton 已接管");
        return true;
      } catch (e) { Logger.warn("返回键：backButton 注册失败", e && e.message); }
    }
    return false;
  }

  if (!bindNative()) {
    /* 插件尚未就绪时再试一次（deviceready / capacitor 就绪事件） */
    document.addEventListener("deviceready", bindNative, { once: true });
    document.addEventListener("capacitor:ready", bindNative, { once: true });
  }

  reArm();
  window.__wtHandleBack = handleBack;
  window.__wtBackDiag = function () {   // 诊断：当前哨兵与状态
    return { armed: exitArmed, histLen: history.length, plugins: !!(window.Capacitor && window.Capacitor.Plugins) };
  };
})();

/* ===== v1.1.74：应用内更新 =====
   检查：读 gh-pages 的 version.json（CI 每次构建写一份）
   下载：原生 Updater 插件用 DownloadManager 拉 APK，JS 轮询百分比画进度条，
        下载完成后原生自动拉起系统安装器——全程不跳浏览器、不开外部链接 */
/* v1.1.198：原来只有 github.io 一个源，实测同一份 690B 的 version.json
   本机要 1.49s / 10.0s / 14.1s（三次），而且 fetch 没有超时——
   源慢就一直等，用户看到的是「半天不弹窗」。改成多源竞速 + 单源硬超时：
     · 第 1 源 ghfast.top 代理 raw（实测 0.78–1.00s，且内容新鲜）
     · 第 2 源 github.io 官方（慢但权威，实测 1.5–14s）
     · 第 3 源 jsDelivr（快，但对 @分支 内容有长缓存：v1.1.198 发布后它仍在给 1.1.197，
       所以只当最后兜底，且它说「没新版」时不信——见 checkUpdate 里的新鲜度守卫）
   ghfast 不代理 github.io（实测 403），别把这两个拼在一起。 */
var UPD_META_URL = "https://wake2008dingtalk-sys.github.io/worktime-app/version.json";
var UPD_SOURCES = [
  /* v1.1.376：gh-proxy 镜像最稳（与 APK 下载同一条线路），放最前优先竞速 */
  "https://gh-proxy.com/https://raw.githubusercontent.com/wake2008dingtalk-sys/worktime-app/gh-pages/version.json",
  "https://ghfast.top/https://raw.githubusercontent.com/wake2008dingtalk-sys/worktime-app/gh-pages/version.json",
  UPD_META_URL,
  "https://cdn.jsdelivr.net/gh/wake2008dingtalk-sys/worktime-app@gh-pages/version.json"
];
var UPD_ONE_TIMEOUT_MS = 4500;   /* 单个源最多等多久 */
var UPD_SKIP_KEY = "wt_update_skip";
var updState = {
  latest: null, pollTimer: null, lastSample: null, downloading: false,
  /* v1.1.198：可观测——最后一次检查用了哪个源、多久、什么时候、试了几次 */
  /* v1.1.201：补 retryIdx（失败补查用的是它，不显式声明会一直是 undefined 起点）与 srcLog（每个源的实际耗时/返回版本） */
  checking: false, lastSrc: "", lastMs: 0, lastAt: 0, tries: 0, fails: 0, lastErr: "",
  retryIdx: 0, srcLog: [],
  /* v1.1.356：后台自动更新状态——autoDone 防同一版本重复下载；autoPollTimer 后台轮询句柄 */
  /* v1.1.363：paused 标记「已暂停」，供「继续更新」按钮判断 */
  autoDone: false, autoPollTimer: null, paused: false
};
/* v1.1.201：把每个源的「耗时 + 它自己说最新是哪个版本」记下来 */
function updLogSrc(url, ms, ver) {
  try {
    updState.srcLog.push({
      src: String(url).replace(/^https?:\/\//, "").split("/")[0],
      ms: ms, ver: ver
    });
    if (updState.srcLog.length > 6) updState.srcLog.shift();
  } catch (e) {}
}

function verNum(v) {
  return String(v || "0").split(".").map(function (x) { return parseInt(x, 10) || 0; });
}
function verCmp(a, b) {
  var A = verNum(a), B = verNum(b);
  for (var i = 0; i < Math.max(A.length, B.length); i++) {
    var x = A[i] || 0, y = B[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}
/* 直接走原生桥：优先插件代理，其次 Capacitor.nativePromise */
function updCall(method, data) {
  var C = window.Capacitor;
  var P = updPlugin();
  try {
    if (P && typeof P[method] === "function") return Promise.resolve(P[method](data || {}));
  } catch (e) {}
  if (C && typeof C.nativePromise === "function") return C.nativePromise("Updater", method, data || {});
  return Promise.reject(new Error("no native bridge"));
}
function updDiag() {
  var C = window.Capacitor;
  var keys = (C && C.Plugins) ? Object.keys(C.Plugins).join(",") : "无";
  return "bridge=" + (C ? "有" : "无") +
         " nativePromise=" + (C && typeof C.nativePromise === "function") +
         " registerPlugin=" + (C && typeof C.registerPlugin === "function") +
         " plugins=[" + keys + "]";
}
function updPlugin() {
  /* Capacitor 的自定义原生插件必须在 JS 侧建代理，
     否则 Capacitor.Plugins.Updater 是 undefined，就会误走"交给浏览器"的兜底。
     这里懒注册一次并缓存。 */
  var C = window.Capacitor;
  if (!C) return null;
  try {
    if (C.Plugins && C.Plugins.Updater) return C.Plugins.Updater;
    if (typeof C.registerPlugin === "function") {
      var proxy = C.registerPlugin("Updater");
      C.Plugins = C.Plugins || {};
      C.Plugins.Updater = proxy;
      return proxy;
    }
  } catch (e) { Logger.warn("Updater 注册失败:", e && e.message); }
  return null;
}
/* v1.1.356：给系统通知栏发一条更新相关通知（走原生 Updater.notify） */
function updNotify(title, body) {
  return updCall("notify", { title: title, body: body || "" }).catch(function (e) {
    Logger.warn("更新通知失败:", e && e.message);
  });
}
/* v1.1.363：下载进度通知 —— 通知栏进度条（原生 Updater.notifyProgress） */
function updNotifyProgress(title, body, progress, max) {
  return updCall("notifyProgress", { title: title, body: body || "", progress: progress || 0, max: max || 100 }).catch(function (e) {
    Logger.warn("进度通知失败:", e && e.message);
  });
}
/* v1.1.363：取消下载 —— 中断并保留已下载部分，供「继续」断点续传 */
function updCancelDownload() {
  return updCall("cancel", {}).catch(function (e) {
    Logger.warn("取消下载失败:", e && e.message);
  });
}
/* v1.1.363：暂停后台下载（保留进度） */
function updPauseDownload() {
  if (!updState.downloading) return;
  updState.paused = true;
  updState.downloading = false;
  updCancelDownload();
  setUpdHint("下载已暂停 · 点击「继续更新」续传");
}
/* v1.1.363：继续下载（断点续传）——复用 autoStartUpdate，其内部同时接弹窗 + 通知栏进度 */
function updResumeDownload() {
  if (updState.downloading || updState.autoDone) return;
  updState.paused = false;
  autoStartUpdate(updState.latest, true);
}
/* v1.1.356：后台自动更新 —— 自动检查发现新版后直接开下，不弹窗；
   下载完原生会自动拉起安装器，全程只靠通知告知用户。手动检查不走这里。 */
function autoStartUpdate(meta, resume) {
  if (updState.downloading || updState.autoDone) return;
  if (!meta || !meta.apk) return;
  try { if (window.wtFlushBeforeUpdate) window.wtFlushBeforeUpdate(); } catch (e) {}
  updState.downloading = true;
  updState.startedAt = Date.now();
  updState.triedMirror = false;
  updState.triedDirect = false;
  var urlList = [];
  if (meta.apkMirror) urlList.push(meta.apkMirror);
  if (meta.apk) { if (urlList.indexOf(meta.apk) < 0) urlList.push(meta.apk); }
  /* v1.1.374：resume=true 续传（保留已下部分），否则新下载（原生会先删旧 APK） */
  updCall("downloadAndInstall", { url: meta.apkMirror || meta.apk, urls: urlList, sha256: meta.sha256 || "", resume: !!resume })
    .then(function () {
      /* v1.1.365：开始下载立即发一条进度通知（带版本号），后续每轮覆盖同一条（固定 ID） */
      updNotifyProgress("正在下载 WorkTime v" + meta.versionName, "0% · 正在连接…", 0, 100);
      pollUpdateProgress();
      pollAutoUpdateProgress();
    })
    .catch(function (e) {
      updState.downloading = false;
      Logger.warn("后台自动更新启动失败:", e && e.message);
    });
}
/* 后台下载的进度轮询：每轮更新通知栏进度条 + 设置页进度；结束/失败/取消分别处理 */
function pollAutoUpdateProgress() {
  clearInterval(updState.autoPollTimer);
  updState.autoPollTimer = setInterval(function () {
    updCall("progress").then(function (p) {
      if (!p) return;
      var st = p.status;
      if (st === "done" || st === "ready") {
        clearInterval(updState.autoPollTimer);
        updState.downloading = false;
        updState.paused = false;
        updState.autoDone = true;
        updCall("cancelNotification", {}).catch(function () {});
        updNotify("WorkTime 新版本已就绪", "v" + ((updState.latest && updState.latest.versionName) || "") + " 已下载完成，正在打开安装器");
        renderUpdateProgress(100, 100);
        return;
      }
      if (st === "cancelled") {
        /* v1.1.363：已暂停 —— 保留已下载部分，进度通知改成「已暂停」 */
        clearInterval(updState.autoPollTimer);
        updState.downloading = false;
        var d2 = p.downloaded || 0, t2 = p.total || 0;
        var pct2 = t2 > 0 ? Math.round(d2 * 100 / t2) : 0;
        updNotifyProgress("WorkTime 更新已暂停", "已下载 " + pct2 + "% · 点「继续更新」续传", pct2, 100);
        renderUpdateProgress(d2, t2);
        return;
      }
      if (st === "need_permission") {
        clearInterval(updState.autoPollTimer);
        updState.downloading = false;
        updCall("cancelNotification", {}).catch(function () {});
        updNotify("WorkTime 更新需要授权", "已下载完成，请在设置里允许「安装未知应用」后重试");
        return;
      }
      if (st === "hash_failed" || st === "failed" || st === "install_failed") {
        clearInterval(updState.autoPollTimer);
        updState.downloading = false;
        updState.paused = false;
        updCall("cancelNotification", {}).catch(function () {});
        updNotify("WorkTime 更新失败", (p.error || "网络或文件校验失败") + "，稍后会自动重试");
        return;
      }
      /* 下载中：更新通知栏进度条 + 设置页进度 */
      if (st === "running") {
        var total = p.total || 0, dl = p.downloaded || 0;
        var pct = total > 0 ? Math.round(dl * 100 / total) : 0;
        var dlMb = (dl / 1048576).toFixed(1);
        var body = total > 0
          ? pct + "% · " + dlMb + " / " + (total / 1048576).toFixed(1) + " MB"
          : "已接收 " + dlMb + " MB";
        updNotifyProgress("正在下载 WorkTime 更新", body, pct, 100);
        renderUpdateProgress(dl, total);
      }
    }).catch(function () {});
  }, 500);
}
/* v1.1.363：设置页「检查更新」进度显示 + 暂停/继续按钮状态 */
function renderUpdateProgress(dl, total) {
  var row = document.getElementById("upd-settings-row");
  var bar = document.getElementById("upd-settings-bar");
  var txt = document.getElementById("upd-settings-pct");
  var pause = document.getElementById("btn-upd-pause");
  var resume = document.getElementById("btn-upd-resume");
  var pct = total > 0 ? Math.round(dl * 100 / total) : 0;
  if (row) row.style.display = "flex";
  if (bar) bar.style.width = Math.min(100, pct) + "%";
  if (txt) {
    txt.textContent = total > 0
      ? pct + "% · " + (dl / 1048576).toFixed(1) + " / " + (total / 1048576).toFixed(1) + " MB"
      : "已接收 " + (dl / 1048576).toFixed(1) + " MB";
  }
  if (pause && resume) {
    if (updState.downloading) { pause.style.display = ""; resume.style.display = "none"; }
    else if (updState.paused) { pause.style.display = "none"; resume.style.display = ""; }
    else { pause.style.display = "none"; resume.style.display = "none"; }
  }
}
function setUpdHint(txt) {
  var el = document.getElementById("update-hint");
  if (el) el.textContent = txt;
}
function showUpdateDialog(meta) {
  updState.latest = meta;
  var v = document.getElementById("upd-ver");
  var n = document.getElementById("upd-note");
  var pg = document.getElementById("upd-progress");
  var now = document.getElementById("upd-now");
  if (v) v.textContent = "v" + (meta.versionName || "");
  if (n) {
    var from = "当前 v" + APP_VERSION + " → 最新 v" + (meta.versionName || "");
    n.textContent = from + "\n" + (meta.notes || "包含若干修复与优化。");
    n.style.whiteSpace = "pre-line";
  }
  if (pg) pg.style.display = "none";
  if (now) now.disabled = false;
  var box = document.getElementById("dlg-update");
  if (box) box.classList.add("show");
}
/* v1.1.198：单源取一次，硬超时。返回 {meta, ms, src}；超时/非 200/meta 不合法都抛错。 */
function updFetchOne(url, ms) {
  return new Promise(function (resolve, reject) {
    var done = false, ctl = null, t0 = Date.now();
    try { if (typeof AbortController === "function") ctl = new AbortController(); } catch (e) {}
    var timer = setTimeout(function () {
      if (done) return; done = true;
      try { if (ctl) ctl.abort(); } catch (e) {}
      reject(new Error("超时 " + ms + "ms"));
    }, ms);
    var sep = url.indexOf("?") >= 0 ? "&" : "?";
    fetch(url + sep + "t=" + Date.now(), {
      cache: "no-store",
      signal: ctl ? ctl.signal : undefined
    })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) {
        if (done) return; done = true; clearTimeout(timer);
        if (!j || !j.versionName) { reject(new Error("meta 不合法")); return; }
        /* v1.1.201：新鲜度必须在「胜出之前」校验，不能等定案之后再翻盘。
           1.198/1.199 把守卫写在 checkUpdate 的 .then 里，那时竞速已经 settle、
           另外两个源的结果已被丢弃 —— 只要 jsDelivr 抢到第一位又给了旧版本，
           这一轮就整体作废，只能等 15 秒 / 2 分钟 / 10 分钟的补查。
           现在每个源自己先过审：jsDelivr 说「没有新版」一律按它失败处理，让另外两个源继续跑。 */
        if (url.indexOf("jsdelivr.net") >= 0 && verCmp(j.versionName, APP_VERSION) <= 0) {
          reject(new Error("jsDelivr 缓存过期（返回 v" + j.versionName + "），该源结果作废"));
          return;
        }
        updLogSrc(url, Date.now() - t0, j.versionName);
        resolve({ meta: j, ms: Date.now() - t0, src: url });
      })
      .catch(function (e) {
        if (done) return; done = true; clearTimeout(timer);
        reject(new Error((e && e.message) || "网络错误"));
      });
  });
}
/* 多源竞速：第一个成功的赢，其余结果丢弃；全失败才 reject（附每个源的错误，便于取证） */
function updFetchMeta(ms) {
  return new Promise(function (resolve, reject) {
    var left = UPD_SOURCES.length, settled = false, errs = [];
    UPD_SOURCES.forEach(function (u) {
      updFetchOne(u, ms).then(function (r) {
        if (settled) return; settled = true;
        updState.lastSrc = r.src;
        updState.lastMs = r.ms;
        resolve(r.meta);
      }).catch(function (e) {
        errs.push(u.replace(/^https?:\/\//, "").split("/")[0] + "：" + ((e && e.message) || "失败"));
        left--;
        if (!left && !settled) { settled = true; reject(new Error(errs.join("；"))); }
      });
    });
  });
}
/* v1.1.260：iOS 端分支 —— App Store 规则不允许应用内自更新二进制，
   更新交给 App Store；后台保活文案也按平台区分，避免照搬安卓说法。 */
function wtIsIOS() {
  try { return !!(window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform() === "ios"); }
  catch (e) { _silent("ios.detect", e); return false; }
}
function checkUpdate(manual, quick) {
  if (wtIsIOS()) {
    if (manual) setUpdHint("iOS 版随 App Store 更新，无需在应用内检查");
    return;
  }
  if (updState.checking) {
    if (manual) setUpdHint("正在检查，请稍候…");
    return;
  }
  if (manual) setUpdHint("检查中…（" + UPD_SOURCES.length + " 个源竞速）");
  updState.checking = true;
  updState.tries++;
  updState.srcLog = [];
  /* 自动检查给 4.5s、前台恢复/重试用 3s：宁可这一轮放弃，也不让用户干等 */
  var ms = quick ? 3000 : UPD_ONE_TIMEOUT_MS;
  var t0 = Date.now();
  updFetchMeta(ms)
    .then(function (meta) {
      updState.lastAt = Date.now();
      /* v1.1.201：这一轮成功了就把补查计数归零。
         原来 retryIdx 只加不减，三次补查用完以后（哪怕中间早已联网成功过一次）
         再遇到失败就永远不再补查，只能等下一次冷启动——「今天的更新提示再也不来」正是这个。 */
      updState.retryIdx = 0;
      var newer = verCmp(meta.versionName, APP_VERSION) > 0;
      /* v1.1.198 新鲜度守卫：jsDelivr 对 @分支 有长缓存——v1.1.198 发出后它仍在返回 1.1.197。
         它说「没新版」不能信（否则用户永远是「已是最新」），当失败处理交给下一轮/官方源。 */
      if (!newer && updState.lastSrc.indexOf("jsdelivr.net") >= 0) {
        throw new Error("jsDelivr 缓存可能过期（返回 v" + meta.versionName + "），已忽略，稍后用官方源复核");
      }
      updState.latest = meta;
      setUpdHint("最新 v" + meta.versionName);
      if (newer) {
        var skip = "";
        try { skip = localStorage.getItem(UPD_SKIP_KEY) || ""; } catch (e) {}
        /* 顺手在设置页留个提示，用户点过「稍后」也不会忘了有新版 */
        var hint = document.getElementById("update-hint");
        if (hint) { hint.textContent = "有新版本 v" + meta.versionName; hint.style.color = "var(--warn)"; }
        if (!manual && skip === meta.versionName) return;
        if (manual) {
          /* 手动「检查更新」：弹窗看详情，由用户点「立即更新/稍后」 */
          showUpdateDialog(meta);
        } else {
          /* v1.1.365：自动检查 → 直接后台下载；进度/结果统一走固定 ID 的进度通知，不另发「发现新版」避免通知堆积 */
          autoStartUpdate(meta);
        }
      } else if (manual) {
        setUpdHint("已是最新 v" + APP_VERSION + " · " + new Date().toTimeString().slice(0, 5));
        var h2 = document.getElementById("update-hint");
        if (h2) { h2.textContent = "当前 v" + APP_VERSION; h2.style.color = "var(--faint)"; }
        toast("已是最新版本 v" + APP_VERSION, "ok");
      }
    })
    .catch(function (e) {
      updState.fails++;
      updState.lastErr = (e && e.message) || "检查失败";
      updState.lastAt = Date.now();
      if (manual) {
        toast("检查失败：" + updState.lastErr, "warn", 6000);
        setUpdHint("检查失败 · 当前 v" + APP_VERSION);
        setTimeout(function () { setUpdHint("当前 v" + APP_VERSION); }, 4000);
      } else {
        setUpdHint("当前 v" + APP_VERSION);
        /* v1.1.198：自动检查失败不再干等 6 小时——15 秒、2 分钟、10 分钟各补一次 */
        scheduleUpdRetry();
      }
    })
    .then(function () {
      updState.checking = false;
      updState.lastTotalMs = Date.now() - t0;
    });
}
/* 失败后的补查：最多三次，随后交回 6 小时周期（网络恢复那条路也会触发） */
function scheduleUpdRetry() {
  var plan = [15000, 120000, 600000];
  var i = updState.retryIdx || 0;
  if (i >= plan.length) return;
  updState.retryIdx = i + 1;
  clearTimeout(updState.retryTimer);
  updState.retryTimer = setTimeout(function () {
    try { checkUpdate(false, true); } catch (e) {}
  }, plan[i]);
}
/* v1.1.198：观测出口——「弹窗怎么还不来」时先看这里 */
window.__wtUpd = function () {
  return {
    current: APP_VERSION,
    latest: updState.latest && updState.latest.versionName,
    src: updState.lastSrc,
    ms: updState.lastMs,
    totalMs: updState.lastTotalMs,
    lastAt: updState.lastAt ? new Date(updState.lastAt).toTimeString().slice(0, 8) : "从未",
    tries: updState.tries,
    fails: updState.fails,
    checking: updState.checking,
    lastErr: updState.lastErr,
    retryIdx: updState.retryIdx,
    /* v1.1.201：本轮每个源各自用了多久、说最新是哪个版本（被作废的源不会出现在这里） */
    bySource: updState.srcLog.slice(),
    sources: UPD_SOURCES.map(function (u) { return u.replace(/^https?:\/\//, "").split("/")[0]; })
  };
};
function pollUpdateProgress() {
  clearInterval(updState.pollTimer);
  updState.pollTimer = setInterval(function () {
    updCall("progress").then(function (p) {
      var bar = document.getElementById("upd-bar");
      var pct = document.getElementById("upd-pct");
      if (!bar || !pct) return;
      /* v1.1.367：弹窗内暂停/继续按钮状态 */
      var pr = document.getElementById("upd-pause-resume");
      var pauseBtn = document.getElementById("upd-pause-btn");
      var resumeBtn = document.getElementById("upd-resume-btn");
      if (pr) pr.style.display = "flex";
      if (pauseBtn) pauseBtn.style.display = updState.downloading ? "" : "none";
      if (resumeBtn) resumeBtn.style.display = updState.paused ? "" : "none";
      if (p && p.status === "cancelled") {
        clearInterval(updState.pollTimer);
        updState.downloading = false;
        updState.paused = true;
        if (pct) pct.textContent = "已暂停 · 点「继续」断点续传";
        if (pauseBtn) pauseBtn.style.display = "none";
        if (resumeBtn) resumeBtn.style.display = "";
        return;
      }
      if (p && p.status === "running" && p.total > 0 && p.downloaded >= p.total) {
        var bv = document.getElementById("upd-bar");
        var pv = document.getElementById("upd-pct");
        if (bv) bv.style.width = "99%";
        if (pv) pv.textContent = "正在校验文件…（" + (p.downloaded / 1048576).toFixed(1) +
          " / " + (p.total / 1048576).toFixed(1) + " MB）";
      } else if (p && p.status === "running" && p.downloaded === 0) {
        var pw = document.getElementById("upd-pct");
        var wait = Math.round((Date.now() - (updState.startedAt || Date.now())) / 1000);
        if (pw) pw.textContent = "正在连接服务器…（" + wait + " 秒）";
      } else if (p && p.status === "running" && p.total <= 0 && p.downloaded > 0) {
        var b1 = document.getElementById("upd-bar");
        var p1 = document.getElementById("upd-pct");
        if (p1) p1.textContent = "已接收 " + (p.downloaded / 1048576).toFixed(1) + " MB（服务器未给总大小）";
        if (b1) b1.style.width = "60%";
      } else if (p && p.total > 0) {
        var v = Math.min(100, Math.round(p.downloaded * 100 / p.total));
        bar.style.width = v + "%";
        var doneMb = (p.downloaded / 1048576).toFixed(1);
        var totalMb = (p.total / 1048576).toFixed(1);
        /* 速度与剩余时间：用两次采样差算，避免依赖原生字段 */
        var now = Date.now();
        var extra = "";
        if (updState.lastSample && now > updState.lastSample.t) {
          var db = p.downloaded - updState.lastSample.b;
          var dt = (now - updState.lastSample.t) / 1000;
          if (db >= 0 && dt > 0.3) {
            var sp = db / dt / 1048576;
            extra = " · " + sp.toFixed(1) + " MB/s";
            if (sp > 0.05 && p.total > p.downloaded) {
              var left = Math.ceil((p.total - p.downloaded) / (db / dt));
              extra += " · 剩 " + (left >= 60 ? Math.ceil(left / 60) + " 分" : left + " 秒");
            }
          }
        }
        updState.lastSample = { t: now, b: p.downloaded };
        var elapsed = Math.round((Date.now() - (updState.startedAt || Date.now())) / 1000);
        pct.textContent = "正在下载 " + v + "%（" + doneMb + " / " + totalMb + " MB）" + extra +
          " · 已用 " + elapsed + " 秒" + (updState.line ? " · " + updState.line : "");
      }
      /* 完整性校验：服务器给了总大小时，字节数必须对得上，否则按失败处理 */
      if (p && (p.status === "done" || p.status === "ready") &&
          p.total > 0 && p.downloaded > 0 && p.downloaded < p.total - 1024) {
        var pb = document.getElementById("upd-pct");
        if (pb) pb.textContent = "下载不完整（" + (p.downloaded / 1048576).toFixed(1) + " / " +
          (p.total / 1048576).toFixed(1) + " MB），请重试";
        updState.downloading = false;
        var rb = document.getElementById("upd-now");
        if (rb) { rb.disabled = false; rb.textContent = "重试"; }
        clearInterval(updState.pollTimer);
        return;
      }
      if (p && (p.status === "done" || p.status === "ready")) {
        bar.style.width = "100%";
        pct.textContent = "下载完成，正在打开安装器…";
        clearInterval(updState.pollTimer);
        updState.downloading = false;
        updState.autoDone = true;
        var prDone = document.getElementById("upd-pause-resume");
        if (prDone) prDone.style.display = "none";
        /* v1.1.356：下载完成也发一条系统通知，双保险（用户可能已切走） */
        updNotify("WorkTime 新版本已就绪", "v" + ((updState.latest && updState.latest.versionName) || "") + " 已下载完成，正在打开安装器");
        try {
          var secs = Math.max(1, Math.round((Date.now() - (updState.startedAt || Date.now())) / 1000));
          var mbs = (p.total > 0 ? (p.total / 1048576 / secs) : 0).toFixed(2);
          toast("下载完成 · 用时 " + secs + " 秒" + (mbs > 0 ? " · 均速 " + mbs + " MB/s" : "") +
                " · 校验通过", "ok", 2500);
        } catch (e) {}
        /* 立刻收起，避免挡住安装界面（原生同时已在拉起安装器） */
        var box = document.getElementById("dlg-update");
        if (box) box.classList.remove("show");
      } else if (p && p.status === "need_permission") {
        clearInterval(updState.pollTimer);
        updState.downloading = false;
        var pp = document.getElementById("upd-pct");
        if (pp) pp.textContent = "已下载完成，但系统还不允许安装：\n请在接下来的设置页里打开「允许安装未知应用」，然后回来点「重试安装」";
        var pn = document.getElementById("upd-now");
        if (pn) { pn.disabled = false; pn.textContent = "重试安装"; }
      } else if (p && p.status === "hash_failed") {
        clearInterval(updState.pollTimer);
        updState.downloading = false;
        var ph = document.getElementById("upd-pct");
        if (ph) ph.textContent = "文件校验失败：" + (p.error || "sha256 不匹配") + "\n多半是镜像返回了不完整内容，点「重试」会换线路重下";
        var nh = document.getElementById("upd-now");
        if (nh) { nh.disabled = false; nh.textContent = "重试"; }
      } else if (p && p.status === "install_failed") {
        clearInterval(updState.pollTimer);
        updState.downloading = false;
        var pe = document.getElementById("upd-pct");
        if (pe) pe.textContent = "文件已下载，但安装器启动失败：" + (p.error || "未知原因") +
          "\n（可在文件管理器打开 Android/data/com.worktime.tracker/files/WorkTime-update.apk 手动安装）";
        var ne = document.getElementById("upd-now");
        if (ne) { ne.disabled = false; ne.textContent = "重试安装"; }
      } else if (p && p.status === "failed") {
        /* 自动换一条线路重试一次（镜像 ⇄ 官方） */
        var alt = null;
        if (!updState.triedDirect && updState.latest && updState.latest.apk) {
          alt = updState.latest.apk; updState.triedDirect = true;
        } else if (!updState.triedMirror && updState.latest && updState.latest.apkMirror) {
          alt = updState.latest.apkMirror; updState.triedMirror = true;
        }
        if (alt) {
          updState.line = (alt === (updState.latest && updState.latest.apkMirror)) ? "镜像" : "官方";
          pct.textContent = "线路不通，已切换到" + updState.line + "线路重试…";
          clearInterval(updState.pollTimer);
          updCall("downloadAndInstall", { url: alt, resume: true }).then(function () {
            pollUpdateProgress();
          }).catch(function () {});
          return;
        }
        pct.textContent = "下载失败（网络中断或存储不足），可点下方按钮重试";
        clearInterval(updState.pollTimer);
        updState.downloading = false;
        var nb = document.getElementById("upd-now");
        if (nb) { nb.disabled = false; nb.textContent = "重试"; }
      }
    }).catch(function () {});
  }, 300);
}
/* v1.1.269：安装更新前先把原生 SQLite 里可能只在原生侧的当天记录合并回 DB 并落盘，
   避免更新重启窗口把当天签到记录端掉。 */
window.wtFlushBeforeUpdate = function() {
  try {
    if (getNativePlugin() && getNativePlugin().sqliteLoad && typeof loadFromSQLite === "function") {
      return loadFromSQLite().then(function() {
        try { saveDB(); } catch (e) { _silent("upd.flush", e); }
      }).catch(function() {});
    }
  } catch (e) {}
  return Promise.resolve();
};
(function bindUpdateUI() {
  var now = document.getElementById("upd-now");
  if (now) now.addEventListener("click", function () {
    var meta = updState.latest;
    if (!meta || !meta.apk) { toast("缺少下载地址", "warn"); return; }
    if (updState.downloading) { toast("正在下载中，请稍候", "warn", 1200); return; }
    if (updState.autoDone) {
      /* v1.1.356：后台已下载完成，直接拉起安装器，不再重复下载 */
      try { if (window.wtFlushBeforeUpdate) window.wtFlushBeforeUpdate(); } catch (e) {}
      updCall("install").then(function () { toast("已重新拉起安装器", "ok"); })
        .catch(function (e) { toast("安装失败：" + ((e && e.message) || e), "bad"); });
      return;
    }
    if (now.textContent === "重试安装") {
      try { if (window.wtFlushBeforeUpdate) window.wtFlushBeforeUpdate(); } catch (e) {}
      updCall("install").then(function () { toast("已重新拉起安装器", "ok"); })
        .catch(function (e) { toast("安装失败：" + ((e && e.message) || e), "bad"); });
      return;
    }
    /* 若系统未授权"安装未知应用"，先跳设置页，避免下完装不上 */
    var checkThenStart = function () {
      updCall("canInstall").then(function (r) {
        if (r && r.allowed === false) {
          document.getElementById("upd-progress").style.display = "block";
          var p0 = document.getElementById("upd-pct");
          if (p0) p0.textContent = "系统未允许本应用安装软件，正在打开设置页…\n请打开「允许安装未知应用」后返回，再点一次「立即更新」";
          updCall("openInstallSettings").catch(function () {});
          now.disabled = false;
          now.textContent = "立即更新";
          return;
        }
        doStart();
      }).catch(function () { doStart(); });
    };

    now.disabled = true;
    now.textContent = "下载中…";
    var doStart = function () {
    /* v1.1.269：开始下载前先刷新一次原生记录，更新安装前 DB 已包含当天全部记录 */
    try { if (window.wtFlushBeforeUpdate) window.wtFlushBeforeUpdate(); } catch (e) {}
    updState.downloading = true;
    updState.startedAt = Date.now();
    updState.triedMirror = false;
    updState.triedDirect = false;
    var bar0 = document.getElementById("upd-bar");
    if (bar0) bar0.style.width = "0%";
    document.getElementById("upd-progress").style.display = "block";
    document.getElementById("upd-pct").textContent = "正在启动下载…";
    var firstUrl = meta.apkMirror || meta.apk;
    var urlList = [];
    if (meta.apkMirror) urlList.push(meta.apkMirror);
    if (meta.apk) { if (urlList.indexOf(meta.apk) < 0) urlList.push(meta.apk); }
    updState.line = meta.apkMirror ? "镜像·6线×32块" : "官方·6线×32块";
    updState.triedMirror = !!meta.apkMirror;
    updCall("downloadAndInstall", { url: firstUrl, urls: urlList, sha256: meta.sha256 || "" }).then(function () {
      /* 立即采样一次，避免前 300ms 只显示"正在启动下载…" */
      updCall("progress").then(function (p0) {
        if (p0 && p0.total > 0) {
          var v0 = Math.min(100, Math.round(p0.downloaded * 100 / p0.total));
          var b0 = document.getElementById("upd-bar");
          var t0 = document.getElementById("upd-pct");
          if (b0) b0.style.width = v0 + "%";
          if (t0) t0.textContent = "正在下载 " + v0 + "%（" + (p0.downloaded / 1048576).toFixed(1) +
            " / " + (p0.total / 1048576).toFixed(1) + " MB）";
        }
      }).catch(function () {});
      pollUpdateProgress();
    }).catch(function (e) {
      updState.downloading = false;
      now.disabled = false;
      var pct3 = document.getElementById("upd-pct");
      if (pct3) pct3.textContent = "无法启动应用内下载：" + ((e && e.message) || e) + "\n" + updDiag();
      toast("下载启动失败", "bad");
    });
    };
    checkThenStart();
  });
  var later = document.getElementById("upd-later");
  if (later) later.addEventListener("click", function () {
    var box = document.getElementById("dlg-update");
    if (box) box.classList.remove("show");
    if (updState.latest) { try { localStorage.setItem(UPD_SKIP_KEY, updState.latest.versionName); } catch (e) { _silent("upd.skip", e); } }
  });
  var chk = document.getElementById("btn-check-update");
  if (chk) chk.addEventListener("click", function () { checkUpdate(true); });
  /* v1.1.363：设置页「暂停 / 继续」下载按钮 */
  var pauseBtn = document.getElementById("btn-upd-pause");
  if (pauseBtn) pauseBtn.addEventListener("click", function () { updPauseDownload(); });
  var resumeBtn = document.getElementById("btn-upd-resume");
  if (resumeBtn) resumeBtn.addEventListener("click", function () { updResumeDownload(); });
  /* v1.1.367：更新弹窗内「暂停 / 继续」按钮 */
  var dlgPauseBtn = document.getElementById("upd-pause-btn");
  if (dlgPauseBtn) dlgPauseBtn.addEventListener("click", function () { updPauseDownload(); });
  var dlgResumeBtn = document.getElementById("upd-resume-btn");
  if (dlgResumeBtn) dlgResumeBtn.addEventListener("click", function () { updResumeDownload(); });

  setUpdHint("当前 v" + APP_VERSION);
  /* v1.1.198：4s → 900ms。首屏渲染完就查；多源竞速下 1–2 秒就出结果。
     原来固定等 4 秒、再叠上慢源 10 秒以上，用户感觉「更新提示根本不来」。 */
  setTimeout(function () { checkUpdate(false); }, 900);
  setInterval(function () { checkUpdate(false); }, 6 * 3600 * 1000);
  /* v1.1.198：从后台切回前台补一次（距上次超过 90 秒才查，避免来回切屏狂打请求） */
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return;
    if (Date.now() - (updState.lastAt || 0) < 90000) return;
    try { checkUpdate(false, true); } catch (e) {}
  });
})();

/* ===== v1.1.95：主动探测联网状态 =====
   不能依赖 navigator.onLine 与 online/offline 事件——国产 WebView 常常两个都不触发，
   于是"断网/恢复"什么提示都没有。改成自己定时探测：
     · 在线时每 10 秒探一次，离线时每 3 秒探一次
     · 两个探测点：百度图标（任意公网可达性）+ version.json（GitHub Pages）
     · 状态一旦翻转就提示，并触发同步 / 重查更新 */
(function initNetWatch() {
  var online = true;          // 初始乐观，首次探测会纠正
  var probed = false;
  var timer = null;

  function probeOnce(url, timeoutMs) {
    var t = new Promise(function (res) { setTimeout(function () { res(false); }, timeoutMs); });
    var f = fetch(url, { cache: "no-store", mode: "no-cors" })
      .then(function () { return true; })
      .catch(function () { return false; });
    return Promise.race([f, t]);
  }

  function probe() {
    return probeOnce("https://www.baidu.com/favicon.ico?" + Date.now(), 2500)
      .then(function (ok) {
        if (ok) return true;
        return probeOnce(UPD_META_URL + "?ping=" + Date.now(), 2500);
      });
  }

  function apply(nowOnline, silent) {
    if (probed && nowOnline === online) return;
    var wasProbed = probed;
    probed = true;
    online = nowOnline;
    schedule();
    if (!wasProbed || silent) return;             // 首次探测不提示，避免启动即弹
    if (nowOnline) {
      toast("网络已恢复，正在同步…", "ok", 2000);
      try {
        if (window.CloudSync && typeof window.CloudSync.syncFromCloud === "function") {
          window.CloudSync.syncFromCloud().catch(function () {});
        }
      } catch (e) {}
      setTimeout(function () { try { checkUpdate(false); } catch (e) {} }, 800);
    } else {
      toast("网络已断开，数据先存在本地", "warn", 2000);
    }
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      probe().then(function (ok) { apply(ok, false); });
    }, online ? 10000 : 3000);
  }

  /* 事件只作为加速信号，不作为唯一依据 */
  window.addEventListener("online", function () { probe().then(function (ok) { apply(ok, false); }); });
  window.addEventListener("offline", function () { apply(false, false); });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) probe().then(function (ok) { apply(ok, true); });
  });

  /* 启动时先探一次（2.5 秒内出结果），期间不打扰用户 */
  probe().then(function (ok) { apply(ok, true); });

  window.__wtNet = {
    isOnline: function () { return online; },
    probe: probe,
    forceCheck: function () { return probe().then(function (ok) { apply(ok, false); return ok; }); }
  };
})();

/* clock */
setInterval(() => {
  const d = new Date();
  $("#clock").textContent = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}, 1000);

