/* ===================== v1.1.285 管理员授权锁（仅 Android APK） =====================
   规则：Android 端启动最前面过闸；无有效授权时只显示全屏锁，不执行后续初始化
   （不读数据/不启定位/不启原生服务/不排通知/不同步云）。
   授权流程：申请授权码 → 云函数 adminAuth 生成 6 位一次性码发到管理员个人邮箱（5 分钟有效）
   → 管理员把码给使用者 → 本机输入核对 → 云函数把该设备写入管理员授权设备白名单
   → 返回设备令牌；之后启动本地校验令牌即放行，并后台用 check 复核（被撤销则回到锁）。
   安全边界：邮箱、SMTP 授权码、验证码哈希只在云函数/云端；APK 内没有任何绕过开关。 */
var WT_ADMIN_LIC_KEY = "wt_admin_license";
var WT_ADMIN_DEV_KEY = "device_id";
var WT_ADMIN_FN = "adminAuth";
var WT_ADMIN_CLOUD_ENV = "cloudbase-d6gju7uved0ea9d0a";
var _wtAdminCb = null;
var _wtAdminCbReady = null;
var _wtAdminLockUi = null;
function wtAdminGetPlatform() {
  try {
    var C = window.Capacitor;
    if (!C || typeof C.getPlatform !== "function") return "web";
    return String(C.getPlatform() || "web");
  } catch (e) { return "web"; }
}
function wtAdminIsAndroidApp() {
  return wtAdminGetPlatform() === "android";
}
function wtAdminLicenseValid(lic, deviceId) {
  return !!(lic && typeof lic === "object" && lic.token && String(lic.token).length >= 16 &&
    lic.deviceId && deviceId && String(lic.deviceId) === String(deviceId));
}
/* 纯决策：android 且无有效本机授权 → lock；其余 allow。
   v1.1.340：解冻即恢复——冻结时保留本机令牌，只落冻结标记（第 4 参 frozen=true），闸门照样拦下并显示冻结锁屏，
   同时开「解冻恢复看守」；管理员解冻后凭原令牌自动恢复使用权，无需重新申请授权码。 */
function wtAdminGateDecide(platform, license, deviceId, frozen) {
  if (platform !== "android") return "allow";
  if (!wtAdminLicenseValid(license, deviceId)) return "lock";
  if (frozen === true) return "lock";
  return "allow";
}
function wtAdminGetDeviceId() {
  try {
    var id = localStorage.getItem(WT_ADMIN_DEV_KEY);
    if (!id || !/^[A-Za-z0-9_-]{8,80}$/.test(id)) {
      id = "apk_" + Date.now() + "_" + Math.random().toString(36).slice(2, 11);
      try { localStorage.setItem(WT_ADMIN_DEV_KEY, id); } catch (e) { _silent("adminLock.devId", e); }
    }
    return id;
  } catch (e) {
    return "apk_" + Date.now() + "_fallback";
  }
}
function wtAdminReadLicense() {
  try {
    var raw = localStorage.getItem(WT_ADMIN_LIC_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) { return null; }
}
function wtAdminStoreLicense(lic) {
  try { localStorage.setItem(WT_ADMIN_LIC_KEY, JSON.stringify(lic)); } catch (e) { _silent("adminLock.store", e); }
  try { if (typeof DB !== "undefined" && DB) { try { saveDB(); } catch (e2) { _silent("adminLock.storeSave", e2); } } } catch (e3) { _silent("adminLock.storeOuter", e3); }
}
function wtAdminWipeLicense() {
  try { localStorage.removeItem(WT_ADMIN_LIC_KEY); } catch (e) { _silent("adminLock.wipe", e); }
}
/* v1.1.340：冻结标记（可逆暂停）。被冻结不删 wt_admin_license，只落标记；
   解冻后凭原令牌自动恢复；只有收回 / 令牌失效 / 过期 / 主动退出登录才清令牌。 */
function wtAdminFrozenFlag() {
  try { return localStorage.getItem("wt_admin_frozen_note") === "1"; } catch (e) { return false; }
}
function wtAdminSetFrozenFlag(on) {
  try {
    if (on) localStorage.setItem("wt_admin_frozen_note", "1");
    else localStorage.removeItem("wt_admin_frozen_note");
  } catch (e) { _silent("adminLock.frozenFlag", e); }
}
/* ===== v1.1.336：普通用户区「退出登录」（仅 Android 已授权设备可见） =====
   用户要求「APK 用户区也要能够退出登录」：超管区有「退出超级管理员」回授权锁屏，普通用户区此前没有出口。
   口径：
     ① 只清本机授权令牌（wt_admin_license）+ 超管会话，然后重载 → 回到「管理员授权锁」屏；
     ② 不删本地打卡记录/设置（数据仍在，重新授权后照旧可见）；
     ③ 不删云端数据、不动管理员白名单（那是管理员在超管页「收回/清空」的事）；
     ④ 重新进入 = 再次走「申请授权码」或锁屏的「以超级管理员身份登录」。 */
function wtUserLogoutSync() {
  try {
    var row = document.getElementById("wt-user-logout-row");
    if (!row) return;
    var android = (typeof wtAdminIsAndroidApp === "function" && wtAdminIsAndroidApp());
    var lic = null;
    try { lic = (typeof wtAdminReadLicense === "function") ? wtAdminReadLicense() : null; } catch (e0) { lic = null; }
    var on = !!(android && lic && lic.token);
    row.style.display = on ? "" : "none";
    var hint = document.getElementById("wt-user-login-hint");
    if (hint) hint.textContent = "本机已授权 · 退出后需重新授权";
  } catch (e) { if (typeof _silent === "function") _silent("userLogout.sync", e); }
}
function wtUserLogoutNow() {
  try { if (typeof wtSuperSessionClear === "function") wtSuperSessionClear(); } catch (e) { _silent("userLogout.superSession", e); }
  try { if (typeof wtAdminWipeLicense === "function") wtAdminWipeLicense(); } catch (e1) { _silent("userLogout.wipe", e1); }
  try { toast("已退出登录，正在返回授权锁屏…", "ok", 1500); } catch (e2) {}
  setTimeout(function () { try { location.reload(); } catch (e3) {} }, 700);
}
var _wtAdminDevInfo = null;
var _wtAdminDevInfoPromise = null;
var _wtAdminClientIp = "";
var _wtAdminClientIpAt = 0;
function wtAdminCachedDevInfo() {
  try {
    var raw = localStorage.getItem("wt_admin_dev_info_v1");
    if (!raw) return null;
    var j = JSON.parse(raw);
    if (j && typeof j.name === "string" && j.name.trim()) return { name: j.name.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 48), model: String(j.model || "") };
  } catch (e) {}
  return null;
}
function wtAdminEnsureDeviceInfo() {
  if (_wtAdminDevInfo) return Promise.resolve(_wtAdminDevInfo);
  if (_wtAdminDevInfoPromise) return _wtAdminDevInfoPromise;
  _wtAdminDevInfo = wtAdminCachedDevInfo();
  try {
    var P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WorkTimePlugin;
    if (P && typeof P.getDeviceInfo === "function") {
      _wtAdminDevInfoPromise = Promise.resolve(P.getDeviceInfo()).then(function (info) {
        if (info && info.name) {
          _wtAdminDevInfo = { name: String(info.name).replace(/[\u0000-\u001f]/g, "").trim().slice(0, 48), model: String(info.model || ""), brand: String(info.brand || "") };
          try { localStorage.setItem("wt_admin_dev_info_v1", JSON.stringify(_wtAdminDevInfo)); } catch (e) { _silent("adminLock.devInfo", e); }
        }
        return _wtAdminDevInfo;
      }).catch(function () { return _wtAdminDevInfo; });
      return _wtAdminDevInfoPromise;
    }
  } catch (e) {}
  return Promise.resolve(_wtAdminDevInfo);
}
function wtAdminFetchClientIp() {
  if (_wtAdminClientIp) return Promise.resolve(_wtAdminClientIp);
  if (_wtAdminClientIpAt && Date.now() - _wtAdminClientIpAt < 10 * 60 * 1000) return Promise.resolve("");
  _wtAdminClientIpAt = Date.now();
  try {
    if (typeof fetch !== "function") return Promise.resolve("");
    var ctl = (typeof AbortController === "function") ? new AbortController() : null;
    var tm = ctl ? setTimeout(function () { try { ctl.abort(); } catch (e) {} }, 1500) : null;
    return fetch("https://api.ipify.org?format=json", ctl ? { signal: ctl.signal } : {}).then(function (r) { return r.json(); }).then(function (j) {
      if (tm) clearTimeout(tm);
      if (j && typeof j.ip === "string" && /^[0-9a-fA-F:.]+$/.test(j.ip.trim())) _wtAdminClientIp = j.ip.trim();
      return _wtAdminClientIp;
    }).catch(function () { if (tm) clearTimeout(tm); return ""; });
  } catch (e) { return Promise.resolve(""); }
}
var _wtAdminRegionHint = "";
var _wtAdminRegionAt = 0;
var _wtAdminRegionDiag = "";
function wtAdminCachedRegion() {
  try {
    var raw = localStorage.getItem("wt_admin_region_v1");
    if (!raw) return "";
    var j = JSON.parse(raw);
    if (j && typeof j.region === "string" && j.region.trim() && Number(j.at || 0) && Date.now() - Number(j.at) < 3600000) {
      _wtAdminRegionHint = wtT2S(j.region.trim().slice(0, 48));   /* v1.1.343：旧缓存里的繁体地名也转简 */
      _wtAdminRegionAt = Number(j.at);
      _wtAdminRegionDiag = "cache";
      return _wtAdminRegionHint;
    }
  } catch (e) {}
  return "";
}
/* v1.1.304：原生逆地理失败（如 Baidu SDK 报 NETWORK_ERROR）时的 HTTPS 兜底——不依赖百度 SDK、不要 key。
   依次试 BigDataCloud（免 key，localityLanguage=zh）→ OSM Nominatim；都拿不到才返回 ""。pos 为 WGS84。 */
function wtAdminWebReverseRegion(pos) {
  function clean(x) { return String(x == null ? "" : x).trim(); }
  function join3(a, b, c) {
    var parts = [];
    [a, b, c].forEach(function (x) { x = clean(x); if (x && parts.indexOf(x) < 0) parts.push(x); });
    return parts.join(" · ").slice(0, 48);
  }
  function getJson(url, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var tm = setTimeout(function () { if (!done) { done = true; resolve(null); } }, ms);
      try {
        fetch(url, { method: "GET", cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
          if (!done) { done = true; clearTimeout(tm); resolve(j); }
        }).catch(function () { if (!done) { done = true; clearTimeout(tm); resolve(null); } });
      } catch (e) { if (!done) { done = true; clearTimeout(tm); resolve(null); } }
    });
  }
  function done(diag, region) {
    _wtAdminRegionDiag = (_wtAdminRegionDiag ? _wtAdminRegionDiag + "_" : "") + diag;
    region = wtT2S(region);   /* v1.1.343：备用网页结果同样繁转简 */
    if (region) {
      _wtAdminRegionHint = region; _wtAdminRegionAt = Date.now();
      try { localStorage.setItem("wt_admin_region_v1", JSON.stringify({ region: region, at: _wtAdminRegionAt })); } catch (e) { _silent("adminLock.region", e); }
    }
    return region || "";
  }
  var lat = pos.lat, lng = pos.lng;
  return getJson("https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=" + lat + "&longitude=" + lng + "&localityLanguage=zh", 4500).then(function (j) {
    if (j) {
      var r = join3(j.principalSubdivision, j.city || j.locality, j.city && j.locality && j.city !== j.locality ? j.locality : "");
      if (r) return done("web_ok:bdc", r);
    }
    return getJson("https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=12&accept-language=zh-CN&lat=" + lat + "&lon=" + lng, 5000).then(function (j2) {
      var a = j2 && j2.address;
      if (a) {
        var r2 = join3(a.state || a.province, a.city || a.town || a.county, a.city ? (a.county || a.district || a.suburb || "") : "");
        if (r2) return done("web_ok:osm", r2);
      }
      return done("web_fail", "");
    });
  });
}
function wtAdminReverseRegion(pos) {
  try {
    var P = wtBaiduMap();
    if (!P || typeof P.reverseGeocode !== "function") { _wtAdminRegionDiag = (_wtBaiduMapErr || "no_method"); return wtAdminWebReverseRegion(pos); }
    var bd = wgs84ToBd09(pos.lat, pos.lng);
    var nativeTry = new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; _wtAdminRegionDiag = "rev_timeout"; resolve(""); } }, 3200);
      Promise.resolve().then(function () { return P.reverseGeocode({ lat: bd.lat, lng: bd.lng }); }).then(function (r) {
        if (done) return;
        done = true; clearTimeout(t);
        if (!r || r.ok === false) { _wtAdminRegionDiag = "rev_fail:" + String((r && r.error) || "null").replace(/[^A-Za-z0-9_]/g, "").slice(0, 20); resolve(""); return; }
        var parts = [];
        [r.province, r.city, r.district].forEach(function (x) {
          x = String(x || "").trim();
          if (x && parts.indexOf(x) < 0) parts.push(x);
        });
        var region = wtT2S(parts.join(" · ").slice(0, 48));   /* v1.1.343：繁转简 */
        if (region) {
          _wtAdminRegionDiag = "rev_ok";
          _wtAdminRegionHint = region; _wtAdminRegionAt = Date.now();
          try { localStorage.setItem("wt_admin_region_v1", JSON.stringify({ region: region, at: _wtAdminRegionAt })); } catch (e) { _silent("adminLock.region", e); }
          resolve(region); return;
        }
        _wtAdminRegionDiag = "rev_empty";
        resolve("");
      }).catch(function () { if (!done) { done = true; clearTimeout(t); _wtAdminRegionDiag = "rev_reject"; resolve(""); } });
    });
    /* 原生拿不到（失败 / 空 / 超时）→ HTTPS 兜底；原生成功直接用 */
    return nativeTry.then(function (r) { return r ? r : wtAdminWebReverseRegion(pos); });
  } catch (e) { _wtAdminRegionDiag = "rev_throw"; return wtAdminWebReverseRegion(pos); }
}
function wtAdminResolveRegionHint() {
  if (_wtAdminRegionHint && Date.now() - _wtAdminRegionAt < 3600000) { _wtAdminRegionDiag = "cache"; return Promise.resolve(_wtAdminRegionHint); }
  var cached = wtAdminCachedRegion();
  if (cached) return Promise.resolve(cached);
  try {
    /* v1.1.304：不再因「没有原生插件」提前返回——继续走定位，逆地理在 wtAdminReverseRegion 内走 HTTPS 兜底 */
    return new Promise(function (resolve) {
      var done = false, timer = null;
      function finish(pos) {
        if (done) return; done = true;
        if (timer) clearTimeout(timer);
        if (!pos) { _wtAdminRegionDiag = _wtAdminRegionDiag || "geo_none"; resolve(""); return; }
        wtAdminReverseRegion(pos).then(resolve);
      }
      try {
        if (typeof lastPos !== "undefined" && lastPos && isFinite(lastPos.lat) && isFinite(lastPos.lng) && lastPosAt && Date.now() - lastPosAt < 3600000) {
          _wtAdminRegionDiag = "geo_lastpos";
          finish({ lat: lastPos.lat, lng: lastPos.lng }); return;
        }
      } catch (e) {}
      timer = setTimeout(function () { _wtAdminRegionDiag = _wtAdminRegionDiag || "geo_timeout"; finish(null); }, 2200);
      try {
        if (!navigator.geolocation) { _wtAdminRegionDiag = "geo_unsupported"; finish(null); return; }
        navigator.geolocation.getCurrentPosition(function (p) {
          _wtAdminRegionDiag = "geo_ok";
          finish({ lat: p.coords.latitude, lng: p.coords.longitude });
        }, function (err) { _wtAdminRegionDiag = "geo_err:" + (err && err.code != null ? err.code : "?"); finish(null); }, { enableHighAccuracy: false, timeout: 1800, maximumAge: 600000 });
      } catch (e) { _wtAdminRegionDiag = "geo_throw"; finish(null); }
    });
  } catch (e) { _wtAdminRegionDiag = "geo_outer"; return Promise.resolve(""); }
}
function wtAdminLoadDeviceMeta() {
  return Promise.all([wtAdminEnsureDeviceInfo(), wtAdminFetchClientIp(), wtAdminResolveRegionHint()]).then(function (arr) {
    return { deviceName: wtAdminDeviceLabel(), clientIp: arr[1] || "", regionHint: arr[2] || "", regionDiag: _wtAdminRegionDiag || "", appVersion: (typeof APP_VERSION === "string" ? APP_VERSION : "") };
  });
}
function wtAdminDeviceLabel() {
  try {
    var di = _wtAdminDevInfo || wtAdminCachedDevInfo();
    if (di && di.name) return String(di.name).slice(0, 48);
    var ua = String((navigator && navigator.userAgent) || "");
    var m = /Android\s+[^;)]*;\s*([^;)]+)/.exec(ua);
    var model = m ? m[1].trim().replace(/\s*Build\/.*$/i, "") : "";
    if (/^wv$/i.test(model)) model = "";
    return ("Android" + (model ? " · " + model : "")).slice(0, 48);
  } catch (e) { return "Android"; }
}
try { wtAdminEnsureDeviceInfo(); } catch (e) {}
function wtAdminCloudCall(action, payload) {
  return new Promise(function (resolve, reject) {
    try {
      var cb = window.cloudbase;
      if (!cb) { reject(new Error("cloudbase SDK 未加载")); return; }
      if (!_wtAdminCb) {
        _wtAdminCb = cb.init({ env: WT_ADMIN_CLOUD_ENV });
        var auth = _wtAdminCb.auth({ persistence: "local" });
        _wtAdminCbReady = Promise.resolve(auth.signInAnonymously()).catch(function (e) {
          _wtAdminCb = null; _wtAdminCbReady = null; throw e;
        });
      }
      _wtAdminCbReady.then(function () {
        return _wtAdminCb.callFunction({ name: WT_ADMIN_FN, data: Object.assign({ action: action }, payload || {}) });
      }).then(function (res) {
        resolve(res && res.result !== undefined ? res.result : res);
      }).catch(reject);
    } catch (e) { reject(e); }
  });
}
function wtAdminErrText(e) {
  var m = (e && (e.message || e.errMsg || e.code)) || e || "未知错误";
  m = String(m);
  if (/network|Network|timeout|Timeout|Failed to fetch|ERR_/i.test(m)) return "网络连接失败，请检查网络后重试";
  return m;
}
function wtAdminCss() {
  /* v1.1.344：授权锁屏改版为方案 E「午夜霓虹」——网格底纹 + 青/紫霓虹、角标卡片、青色主按钮、洋红次级；
     冻结态整体转橙金。保留全部原有 id 与功能逻辑（wtAdminShowLock / toggleSuperBox 不变）。 */
  return "" +
    "#wt-admin-lock{position:fixed;inset:0;z-index:20050;display:flex;align-items:center;justify-content:center;padding:22px;color:#dff6ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;" +
      "background-color:#05070e;" +
      "background-image:radial-gradient(120% 55% at 50% 0%,rgba(0,200,255,.18),transparent 62%),radial-gradient(100% 46% at 50% 100%,rgba(255,43,214,.13),transparent 66%),linear-gradient(rgba(0,229,255,.055) 1px,transparent 1px),linear-gradient(90deg,rgba(0,229,255,.055) 1px,transparent 1px);" +
      "background-size:auto,auto,26px 26px,26px 26px;}" +
    "#wt-admin-lock .wt-al-card{position:relative;width:100%;max-width:380px;box-sizing:border-box;padding:20px 18px 15px;border-radius:18px;" +
      "background:rgba(5,9,18,.92);border:1px solid rgba(0,229,255,.34);box-shadow:0 0 34px rgba(0,220,255,.16),inset 0 0 26px rgba(0,200,255,.05);}" +
    "#wt-admin-lock .wt-al-card::before,#wt-admin-lock .wt-al-card::after{content:'';position:absolute;width:16px;height:16px;border:2px solid #00e5ff;pointer-events:none;}" +
    "#wt-admin-lock .wt-al-card::before{top:-1px;left:-1px;border-right:0;border-bottom:0;}" +
    "#wt-admin-lock .wt-al-card::after{bottom:-1px;right:-1px;border-left:0;border-top:0;}" +
    "#wt-admin-lock .wt-al-top{display:flex;align-items:center;gap:11px;padding-bottom:12px;margin-bottom:14px;border-bottom:1px solid rgba(0,229,255,.16);}" +
    "#wt-admin-lock .wt-al-badge{flex:0 0 auto;width:42px;height:42px;border-radius:11px;border:1px solid rgba(0,229,255,.6);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:16px;letter-spacing:1px;color:#7fe9ff;background:linear-gradient(145deg,#0b3550,#061622);box-shadow:0 0 16px rgba(0,229,255,.45);}" +
    "#wt-admin-lock .wt-al-brand b{display:block;font-size:14.5px;font-weight:800;letter-spacing:2.2px;color:#eafdff;}" +
    "#wt-admin-lock .wt-al-brand small{display:block;font-size:9.5px;letter-spacing:1.4px;color:#5fd4e8;margin-top:3px;}" +
    "#wt-admin-lock .wt-al-pill{margin-left:auto;font-size:10px;letter-spacing:1px;padding:4px 8px;border-radius:4px;border:1px solid rgba(0,229,255,.45);color:#7fe9ff;background:rgba(0,229,255,.08);white-space:nowrap;}" +
    "#wt-admin-lock h2{margin:0 0 7px;font-size:20px;font-weight:800;letter-spacing:1px;color:#f1fdff;text-shadow:0 0 18px rgba(0,220,255,.35);}" +
    "#wt-admin-lock .wt-al-desc{margin:0 0 12px;font-size:12.3px;line-height:1.7;color:#8fb3c4;}" +
    "#wt-admin-lock .wt-al-status{margin:0 0 13px;min-height:36px;font-size:11.8px;line-height:1.55;color:#8fd8e8;text-align:left;background:rgba(0,229,255,.055);border-left:3px solid #00b8d4;border-radius:0 8px 8px 0;padding:8px 11px;word-break:break-word;}" +
    "#wt-admin-lock .wt-al-status.ok{color:#7dffc4;border-left-color:#00e676;background:rgba(0,230,118,.07);}" +
    "#wt-admin-lock .wt-al-status.err{color:#ff9bb5;border-left-color:#ff2b77;background:rgba(255,43,119,.08);}" +
    "#wt-admin-lock .wt-al-status.info{color:#7fe9ff;}" +
    "#wt-admin-lock .wt-al-lab{display:block;margin:0 0 6px;font-size:10.5px;letter-spacing:1.4px;color:#5f9cb0;}" +
    "#wt-admin-lock input{width:100%;box-sizing:border-box;height:50px;border-radius:10px;border:1px solid rgba(0,229,255,.4);background:#040810;color:#e9fdff;font-size:24px;font-weight:800;letter-spacing:10px;text-align:center;outline:none;box-shadow:inset 0 0 18px rgba(0,200,255,.1);}" +
    "#wt-admin-lock input::placeholder{font-size:12px;font-weight:500;letter-spacing:1px;color:#456b7c;}" +
    "#wt-admin-lock input:focus{border-color:#00e5ff;box-shadow:0 0 0 3px rgba(0,229,255,.16),inset 0 0 18px rgba(0,200,255,.14);}" +
    "#wt-admin-lock .wt-al-mail{font-size:10.5px;color:#517d90;margin:8px 2px 13px;min-height:15px;}" +
    "#wt-admin-lock .wt-al-actions{display:flex;flex-direction:column;gap:9px;}" +
    "#wt-admin-lock .wt-al-btn{width:100%;height:46px;border-radius:10px;border:0;font-size:14.5px;font-weight:800;letter-spacing:1px;cursor:pointer;}" +
    "#wt-admin-lock .wt-al-btn:disabled{opacity:.5;}" +
    "#wt-admin-lock .wt-al-btn.primary{color:#02141b;background:linear-gradient(90deg,#00d9ff,#2bffe0);box-shadow:0 0 26px rgba(0,229,255,.4);}" +
    "#wt-admin-lock .wt-al-btn.ghost{color:#ff9be8;background:rgba(255,43,214,.07);border:1px solid rgba(255,43,214,.55);}" +
    "#wt-admin-lock .wt-al-links{display:flex;justify-content:center;margin-top:12px;}" +
    "#wt-admin-lock #wt-al-stoggle{width:auto;background:none;border:0;color:#6fd7ee;font-size:12px;padding:4px 2px;cursor:pointer;}" +
    "#wt-admin-lock #wt-al-swx{width:100%;height:44px;padding:0;font-size:13px;font-weight:800;color:#fff;border:1px solid rgba(120,255,190,.5);border-radius:10px;background:linear-gradient(135deg,#22c55e,#07c160);cursor:pointer;box-shadow:0 8px 20px rgba(7,193,96,.28);}" +
    "#wt-admin-lock #wt-al-swx:disabled{opacity:.55;}" +
    "#wt-admin-lock .wt-al-foot{display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding-top:10px;border-top:1px solid rgba(0,229,255,.12);font-size:10px;letter-spacing:.8px;color:#456b7c;}" +
    "#wt-admin-lock .wt-al-exit{background:none;border:0;color:#79a9bc;font-size:11px;letter-spacing:.5px;padding:4px 2px;cursor:pointer;}" +
    "#wt-admin-lock .wt-al-back{background:none;border:0;color:#6fd7ee;font-size:12px;padding:2px 0;margin:0 0 10px;cursor:pointer;display:inline-block;}" +
    "#wt-admin-lock .wt-al-shead{display:flex;align-items:center;gap:9px;margin-bottom:12px;}" +
    "#wt-admin-lock .wt-al-sic{flex:0 0 auto;width:34px;height:34px;border-radius:9px;border:1px solid rgba(255,200,70,.6);background:rgba(255,176,32,.12);display:flex;align-items:center;justify-content:center;font-size:15px;font-style:normal;color:#ffd166;box-shadow:0 0 14px rgba(255,176,32,.25);}" +
    "#wt-admin-lock .wt-al-shead b{display:block;font-size:15px;letter-spacing:.8px;color:#f1fdff;}" +
    "#wt-admin-lock .wt-al-shead small{display:block;margin-top:2px;font-size:10px;letter-spacing:.4px;color:#5f9cb0;}" +
    "#wt-admin-lock #wt-al-superbox input{font-size:13px;letter-spacing:0;text-align:left;padding:0 12px;height:43px;margin-bottom:9px;font-weight:500;border-radius:9px;}" +
    "#wt-admin-lock #wt-al-superbox input::placeholder{letter-spacing:0;font-weight:400;color:#456b7c;}" +
    "#wt-admin-lock .wt-al-row{display:flex;gap:8px;margin-bottom:10px;}" +
    "#wt-admin-lock .wt-al-row #wt-al-scode{flex:1;margin-bottom:0;letter-spacing:5px;text-align:center;font-weight:700;}" +
    "#wt-admin-lock #wt-al-sreq{flex:0 0 104px;width:104px;height:43px;padding:0;font-size:12px;letter-spacing:.3px;border-radius:9px;color:#ff9be8;background:rgba(255,43,214,.08);border:1px solid rgba(255,43,214,.5);}" +
    "#wt-admin-lock #wt-al-sok{width:100%;height:45px;border-radius:10px;font-size:14px;letter-spacing:1.2px;}" +
    "#wt-admin-lock #wt-al-sor{display:flex;align-items:center;gap:9px;margin:12px 0 10px;color:#517d90;font-size:10.5px;letter-spacing:1px;}" +
    "#wt-admin-lock #wt-al-sor i{flex:1;height:1px;background:rgba(0,229,255,.15);}" +
    "#wt-admin-lock #wt-al-smsg,#wt-admin-lock #wt-al-swxmsg{min-height:16px;margin:7px 0 0;padding:0;background:none;border-left:0;border-radius:0;font-size:11px;line-height:1.5;text-align:center;color:#7fb3c4;}" +
    "#wt-admin-lock #wt-al-smsg.ok,#wt-admin-lock #wt-al-swxmsg.ok{color:#7dffc4;}" +
    "#wt-admin-lock #wt-al-smsg.err,#wt-admin-lock #wt-al-swxmsg.err{color:#ff9bb5;}" +
    "#wt-admin-lock.wt-al-frozen .wt-al-pill{border-color:rgba(255,176,32,.65);color:#ffc65c;background:rgba(255,176,32,.1);}" +
    "#wt-admin-lock.wt-al-frozen h2{text-shadow:0 0 18px rgba(255,150,50,.3);}" +
    "#wt-admin-lock.wt-al-frozen .wt-al-status.err{color:#ffcc6a;border-left-color:#ff9f1c;background:rgba(255,159,28,.08);}" +
    "#wt-admin-lock.wt-al-frozen .wt-al-btn.primary{color:#1b0d02;background:linear-gradient(90deg,#ffb347,#ff8a3d);box-shadow:0 0 26px rgba(255,150,50,.35);}";
}
function wtAdminRemoveLock() {
  try {
    if (_wtAdminLockUi && _wtAdminLockUi.timer) { clearInterval(_wtAdminLockUi.timer); _wtAdminLockUi.timer = null; }
  } catch (e) {}
  try { var el = document.getElementById("wt-admin-lock"); if (el && el.parentNode) el.parentNode.removeChild(el); } catch (e) {}
  _wtAdminLockUi = null;
}
/* v1.1.315：超级管理员会话持久化。原先只存 sessionStorage——Android 把 App 退到后台后，系统回收进程/重建 WebView，
   sessionStorage 清空 → 超管身份丢失（「超级管理员」显示未开启、设备管理页又要重新验证），开发者以为「登录退了」。
   现在同时落 localStorage（同一个键同一个 JSON），重开应用仍认；30 分钟有效期仍由 expiresAt 严格判定，过期即清。
   注意：授权锁屏的本机授权（wt_admin_license）本来就在 localStorage，不受影响。 */
var WT_SUPER_SESSION_KEY = "wt_super_session";
function wtSuperSessionSet(s) {
  try {
    var raw = JSON.stringify(s);
    try { sessionStorage.setItem(WT_SUPER_SESSION_KEY, raw); } catch (e) { _silent("adminLock.superSession", e); }
    try { localStorage.setItem(WT_SUPER_SESSION_KEY, raw); } catch (e2) { _silent("adminLock.superSession", e2); }
    return true;
  } catch (e3) { _silent("adminLock.superSession", e3); return false; }
}
function wtSuperSessionClear() {
  try { sessionStorage.removeItem(WT_SUPER_SESSION_KEY); } catch (e) { _silent("adminLock.superSession", e); }
  try { localStorage.removeItem(WT_SUPER_SESSION_KEY); } catch (e2) { _silent("adminLock.superSession", e2); }
}
function wtSuperSessionGet() {
  var raw = null;
  try { raw = sessionStorage.getItem(WT_SUPER_SESSION_KEY); } catch (e) { raw = null; }
  if (!raw) { try { raw = localStorage.getItem(WT_SUPER_SESSION_KEY); } catch (e2) { raw = null; } }
  return raw || null;
}
/* v1.1.314：授权锁屏「以超级管理员身份登录」入口防试错。
   连续输错 6 次（邮箱/混合密码不对、验证码不对等——服务端明确判错）→ 本机自动隐藏该入口 24 小时；
   网络不通、429 频率限制不算；成功登录（或成功拿到验证码）清零；计数与隐藏截止时间落 localStorage，重开应用仍生效。 */
var WT_SUPER_MAX_FAILS = 6;
var WT_SUPER_HIDE_MS = 24 * 3600 * 1000;
var WT_SUPER_GUARD_KEY = "wt_super_guard_v1";
function wtSuperGuardRead() {
  try {
    var o = JSON.parse(localStorage.getItem(WT_SUPER_GUARD_KEY) || "null");
    if (!o || typeof o !== "object") return { fails: 0, hideUntil: 0 };
    var f = Math.max(0, Math.floor(Number(o.fails) || 0)), h = Math.max(0, Number(o.hideUntil) || 0);
    if (h && h <= Date.now()) { h = 0; f = 0; }
    return { fails: f, hideUntil: h };
  } catch (e) { return { fails: 0, hideUntil: 0 }; }
}
function wtSuperGuardWrite(g) {
  try { localStorage.setItem(WT_SUPER_GUARD_KEY, JSON.stringify({ fails: Number(g && g.fails) || 0, hideUntil: Number(g && g.hideUntil) || 0 })); } catch (e) { _silent("adminLock.superGuard", e); }
}
function wtSuperGuardHidden() { return wtSuperGuardRead().hideUntil > Date.now(); }
function wtSuperGuardFail() {
  var g = wtSuperGuardRead();
  g.fails = (Number(g.fails) || 0) + 1;
  if (g.fails >= WT_SUPER_MAX_FAILS) { g.fails = 0; g.hideUntil = Date.now() + WT_SUPER_HIDE_MS; }
  wtSuperGuardWrite(g);
  return g.hideUntil > Date.now();
}
function wtSuperGuardReset() {
  try { localStorage.removeItem(WT_SUPER_GUARD_KEY); } catch (e) { _silent("adminLock.superGuard", e); }
}
function wtAdminShowLock(onUnlocked) {
  if (document.getElementById("wt-admin-lock")) return;
  /* v1.1.311：被开发者冻结的设备，锁屏按钮显示「申请解冻」（不再是「申请授权码」），说明文案同步改成解冻口径 */
  var _frozenNote = "";
  try { _frozenNote = localStorage.getItem("wt_admin_frozen_note") || ""; } catch (e) {}
  /* v1.1.340：持有原令牌的冻结设备（新口径）解冻即自动恢复，锁屏只是等待页；旧版被清掉令牌的仍走手动申请解冻 */
  var _frozenAuto = false;
  try { _frozenAuto = !!(_frozenNote && localStorage.getItem(WT_ADMIN_LIC_KEY)); } catch (e) {}
  var _reqLabel = _frozenNote ? "申请解冻" : "申请授权码";
  var _descHtml = _frozenNote
    ? (_frozenAuto
      ? '你的权限已被开发者冻结。管理员解冻后会自动恢复使用（无需重新授权），本页正在等待；也可点击「申请解冻」手动解锁。'
      : '你的权限已被开发者冻结。点击「申请解冻」，6 位验证码会发到管理员邮箱；请联系管理员解冻并索取验证码后填入下方。')
    : '这是个人应用，需管理员授权后才能使用。<br>点击「申请授权码」，6 位验证码会发到管理员邮箱；请向管理员索取后填入下方。';
  var st = document.createElement("style");
  st.id = "wt-admin-lock-css";
  st.textContent = wtAdminCss();
  (document.head || document.documentElement).appendChild(st);
  var mask = document.createElement("div");
  mask.id = "wt-admin-lock";
  if (_frozenNote) mask.className = "wt-al-frozen";
  mask.setAttribute("role", "dialog");
  mask.setAttribute("aria-modal", "true");
  mask.innerHTML =
    '<div class="wt-al-card">' +
      '<div class="wt-al-top">' +
        '<div class="wt-al-badge">WT</div>' +
        '<div class="wt-al-brand"><b>WORKTIME</b><small>安全接入 · 管理员校验</small></div>' +
        '<span class="wt-al-pill" id="wt-al-pill">' + (_frozenNote ? '已冻结' : '未授权') + '</span>' +
      '</div>' +
      /* v1.1.344：普通授权码区（#wt-al-mainact 作为整块容器，toggleSuperBox 隐藏它即隐藏整个普通区） */
      '<div id="wt-al-mainact">' +
        '<h2 id="wt-al-h1">' + (_frozenNote ? '权限已冻结' : '管理员授权锁') + '</h2>' +
        '<div class="wt-al-desc">' + _descHtml + '</div>' +
        '<div class="wt-al-status" id="wt-al-status">请先点击「申请授权码」，验证码会发到管理员邮箱</div>' +
        '<label class="wt-al-lab" for="wt-al-code">6 位数字授权码</label>' +
        '<input id="wt-al-code" type="tel" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="请输入 6 位数字">' +
        '<div class="wt-al-mail" id="wt-al-mail">管理员邮箱：发送后显示</div>' +
        '<div class="wt-al-actions">' +
          '<button type="button" class="wt-al-btn primary" id="wt-al-ok">解锁并进入</button>' +
          '<button type="button" class="wt-al-btn ghost" id="wt-al-req">' + _reqLabel + '</button>' +
        '</div>' +
        '<div class="wt-al-links"><button type="button" id="wt-al-stoggle">以超级管理员身份登录 ›</button></div>' +
      '</div>' +
      /* v1.1.313：两种进入方式——普通用户走授权码；开发者可直接用超级管理员身份登录（邮箱+混合密码+验证码）进入并打开设备管理 */
      '<div id="wt-al-superbox" style="display:none">' +
        '<button type="button" class="wt-al-back" id="wt-al-sback">‹ 返回授权码解锁</button>' +
        '<div class="wt-al-shead"><i class="wt-al-sic">★</i><div><b>超级管理员登录</b><small>开发者邮箱 + 混合密码 + 邮箱验证码</small></div></div>' +
        '<input id="wt-al-semail" type="email" inputmode="email" autocomplete="off" placeholder="开发者邮箱">' +
        '<input id="wt-al-spass" type="password" autocomplete="off" placeholder="专用混合密码">' +
        '<div class="wt-al-row">' +
          '<input id="wt-al-scode" type="tel" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="6 位验证码">' +
          '<button type="button" class="wt-al-btn ghost" id="wt-al-sreq">获取验证码</button>' +
        '</div>' +
        '<button type="button" class="wt-al-btn primary" id="wt-al-sok">管理员登录</button>' +
        '<div class="wt-al-status" id="wt-al-smsg"></div>' +
        '<div id="wt-al-sor"><i></i>或<i></i></div>' +
        '<button type="button" class="wt-al-btn ghost" id="wt-al-swx">微信授权登录（在小程序中确认）</button>' +
        '<div class="wt-al-status" id="wt-al-swxmsg"></div>' +
      '</div>' +
      '<div class="wt-al-foot"><span>未授权设备无法进入应用</span><button type="button" class="wt-al-exit" id="wt-al-exit">退出应用</button></div>' +
    '</div>';
  (document.body || document.documentElement).appendChild(mask);
  var ui = _wtAdminLockUi = {
    mask: mask, timer: null, busy: false, cooldown: 0,
    statusEl: mask.querySelector("#wt-al-status"),
    mailEl: mask.querySelector("#wt-al-mail"),
    inputEl: mask.querySelector("#wt-al-code"),
    reqBtn: mask.querySelector("#wt-al-req"),
    okBtn: mask.querySelector("#wt-al-ok")
  };
  function setStatus(msg, cls) {
    try { ui.statusEl.textContent = msg || ""; ui.statusEl.className = "wt-al-status" + (cls ? " " + cls : ""); } catch (e) {}
  }
  function setBusy(b) {
    ui.busy = !!b;
    try { ui.okBtn.disabled = ui.busy; } catch (e) {}
    try { ui.reqBtn.disabled = ui.busy || ui.cooldown > 0; } catch (e) {}
  }
  function startCooldown(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    if (ui.timer) { clearInterval(ui.timer); ui.timer = null; }
    ui.cooldown = sec;
    var tick = function () {
      if (!ui.reqBtn) return;
      if (ui.cooldown > 0) {
        ui.reqBtn.textContent = "重新发送 (" + ui.cooldown + "s)";
        ui.reqBtn.disabled = true;
        ui.cooldown--;
      } else {
        ui.reqBtn.textContent = _reqLabel;
        ui.reqBtn.disabled = !!ui.busy;
        if (ui.timer) { clearInterval(ui.timer); ui.timer = null; }
      }
    };
    tick();
    if (sec > 0) ui.timer = setInterval(tick, 1000);
  }
  function doRequest() {
    if (ui.busy || ui.cooldown > 0) return;
    var deviceId = wtAdminGetDeviceId();
    setBusy(true);
    setStatus("正在向管理员邮箱发送验证码…", "info");
    wtAdminLoadDeviceMeta().then(function (meta) {
      return wtAdminCloudCall("request", { deviceId: deviceId, deviceName: meta.deviceName, clientIp: meta.clientIp, regionHint: meta.regionHint || "", regionDiag: meta.regionDiag || "", appVersion: meta.appVersion || "" });
    }).then(function (res) {
      setBusy(false);
      if (res && res.code === 0 && res.data) {
        var masked = res.data.maskedEmail || "管理员邮箱";
        try { ui.mailEl.textContent = "验证码将发送到：" + masked; } catch (e) {}
        startCooldown(res.data.cooldown || 60);
        setStatus("验证码已发送到 " + masked + "（5 分钟内有效）。请向管理员索取邮件里的 6 位数字。", "ok");
        try { ui.inputEl.focus(); } catch (e) {}
      } else {
        setStatus((res && res.message) || "验证码发送失败，请稍后重试", "err");
        if (res && res.code === 429 && res.data && res.data.retryAfter) startCooldown(res.data.retryAfter);
      }
    }).catch(function (e) {
      setBusy(false);
      setStatus("无法连接授权服务：" + wtAdminErrText(e), "err");
    });
  }
  function doVerify() {
    if (ui.busy) return;
    var code = String((ui.inputEl && ui.inputEl.value) || "").replace(/\D/g, "");
    if (!/^\d{6}$/.test(code)) { setStatus("请输入 6 位数字授权码", "err"); return; }
    var deviceId = wtAdminGetDeviceId();
    setBusy(true);
    setStatus("正在核对授权码…", "info");
    wtAdminLoadDeviceMeta().then(function (meta) {
      return wtAdminCloudCall("verify", { deviceId: deviceId, code: code, deviceName: meta.deviceName, clientIp: meta.clientIp, regionHint: meta.regionHint || "", regionDiag: meta.regionDiag || "", appVersion: meta.appVersion || "" });
    }).then(function (res) {
      if (res && res.code === 0 && res.data && res.data.token) {
        var lic = { deviceId: deviceId, token: res.data.token, authorizedAt: res.data.authorizedAt || Date.now(), lastCheckAt: Date.now() };
        wtAdminStoreLicense(lic);
        try { localStorage.removeItem("wt_admin_frozen_note"); } catch (e0) {}   // v1.1.310：重新授权成功，清掉「被冻结」提示
        try { wtSuperSessionClear(); if (typeof window.__wtSuperModeSync === "function") window.__wtSuperModeSync(); } catch (e0b) { _silent("adminLock.superMode", e0b); }   // v1.1.317：授权码验证进入 = 普通形态（清掉旧超管会话，回落普通形态）
        _wtAdminLockUi = null;
        wtAdminRemoveLock();
        try { if (typeof toast === "function") toast("管理员授权成功", "ok", 2000); } catch (e) {}
        try { onUnlocked && onUnlocked(); } catch (e) { Logger.error("admin unlock:", e); }
        setTimeout(function () { try { if (typeof wtAdminVerifyCached === "function") wtAdminVerifyCached(deviceId); } catch (e1) {} }, 2600);   // v1.1.313：解锁后补注册运行期看守
      } else {
        setBusy(false);
        setStatus((res && res.message) || "授权码验证失败", "err");
      }
    }).catch(function (e) {
      setBusy(false);
      setStatus("无法连接授权服务：" + wtAdminErrText(e), "err");
    });
  }
  ui.reqBtn.addEventListener("click", doRequest);
  ui.okBtn.addEventListener("click", doVerify);
  ui.inputEl.addEventListener("keydown", function (ev) { if (ev && ev.key === "Enter") { ev.preventDefault(); doVerify(); } });
  var ex = mask.querySelector("#wt-al-exit");
  if (ex) ex.addEventListener("click", function () {
    try {
      if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App && window.Capacitor.Plugins.App.exitApp) {
        window.Capacitor.Plugins.App.exitApp(); return;
      }
    } catch (e) {}
    try { if (navigator.app && navigator.app.exitApp) { navigator.app.exitApp(); return; } } catch (e) {}
  });
  /* ===== v1.1.313：超级管理员登录（第二种进入方式） ===== */
  var sbox = mask.querySelector("#wt-al-superbox"), stoggle = mask.querySelector("#wt-al-stoggle");
  var sEmail = mask.querySelector("#wt-al-semail"), sPass = mask.querySelector("#wt-al-spass"), sCode = mask.querySelector("#wt-al-scode");
  var sReq = mask.querySelector("#wt-al-sreq"), sOk = mask.querySelector("#wt-al-sok"), sBack = mask.querySelector("#wt-al-sback"), sMsg = mask.querySelector("#wt-al-smsg");
  var mainAct = mask.querySelector("#wt-al-mainact");
  var sBusy = false, sCd = 0, sCdTimer = null;
  function setSMsg(t, cls) { try { sMsg.textContent = t || ""; sMsg.className = "wt-al-status" + (cls ? " " + cls : ""); } catch (e) {} }
  function setSBusy(b) { sBusy = !!b; try { sOk.disabled = sBusy; } catch (e) {} try { sReq.disabled = sBusy || sCd > 0; } catch (e) {} }
  function sCooldown(sec) {
    sCd = Math.max(0, Math.round(Number(sec) || 0));
    if (sCdTimer) { clearInterval(sCdTimer); sCdTimer = null; }
    var tick = function () {
      if (sCd > 0) { sReq.textContent = "重发 (" + sCd + "s)"; sReq.disabled = true; sCd--; }
      else { sReq.textContent = "获取验证码"; sReq.disabled = sBusy; if (sCdTimer) { clearInterval(sCdTimer); sCdTimer = null; } }
    };
    tick();
    if (sCd > 0) sCdTimer = setInterval(tick, 1000);
  }
  function toggleSuperBox(on) {
    var show = on === undefined ? (sbox.style.display === "none") : !!on;
    sbox.style.display = show ? "" : "none";
    try { ui.inputEl.style.display = show ? "none" : ""; } catch (e) {}
    try { mainAct.style.display = show ? "none" : ""; } catch (e) {}
    try { ui.mailEl.style.display = show ? "none" : ""; } catch (e) {}
    stoggle.textContent = show ? "‹ 返回普通用户授权" : "以超级管理员身份登录 ›";
    if (!show) { try { stopSWx(); setSWxMsg(""); } catch (e) {} }   // v1.1.318：收起超管表单时停掉微信授权轮询
    if (show) setStatus("正在以超级管理员身份登录", "info");
    else if (_frozenNote) setStatus(_frozenAuto ? "已冻结，等待管理员解冻（解冻后自动恢复）" : "已冻结，点击『申请解冻』", "err");
    else setStatus("请先点击「申请授权码」，验证码会发到管理员邮箱", "info");
  }
  stoggle.addEventListener("click", function () { toggleSuperBox(); });
  sBack.addEventListener("click", function () { toggleSuperBox(false); });
  /* v1.1.314：入口被隐藏（连续输错 6 次）→ 收起超管表单、清空输入、隐藏入口按钮，只留普通授权码流程 */
  function hideSuperEntry() {
    try { stopSWx(); } catch (e) {}
    try { if (sbox.style.display !== "none") toggleSuperBox(false); } catch (e) {}
    try { stoggle.style.display = "none"; } catch (e) {}
    try { sEmail.value = ""; sPass.value = ""; sCode.value = ""; } catch (e) {}
  }
  function noteSuperFail() {
    var hidden = false;
    try { hidden = wtSuperGuardFail(); } catch (e) { _silent("adminLock.superGuard", e); }
    if (hidden) {
      hideSuperEntry();
      setStatus("连续输错 " + WT_SUPER_MAX_FAILS + " 次，开发者登录入口已隐藏", "err");
      return true;
    }
    return false;
  }
  try { if (wtSuperGuardHidden()) hideSuperEntry(); } catch (e) { _silent("adminLock.superGuard", e); }
  sReq.addEventListener("click", function () {
    if (sBusy || sCd > 0) return;
    var email = String(sEmail.value || "").trim(), pass = String(sPass.value || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setSMsg("请输入完整的开发者邮箱地址", "err"); return; }
    if (pass.length < 8) { setSMsg("请输入专用混合密码（至少 8 位）", "err"); return; }
    setSBusy(true); setSMsg("正在发送验证码…", "info");
    wtAdminCloudCall("superRequest", { email: email, password: pass, deviceId: wtAdminGetDeviceId() }).then(function (res) {
      setSBusy(false);
      if (res && res.code === 0) { try { wtSuperGuardReset(); } catch (e0) { _silent("adminLock.superGuard", e0); } setSMsg("验证码已发送到管理员邮箱（5 分钟内有效）", "ok"); sCooldown((res.data && res.data.cooldown) || 60); }
      else if (res && res.code === 429) { setSMsg(res.message || "申请太频繁", "err"); if (res.data && res.data.retryAfter) sCooldown(res.data.retryAfter); }
      else { setSMsg((res && res.message) || "验证码发送失败", "err"); noteSuperFail(); }   // v1.1.314：服务端判错 → 记一次，满 6 次隐藏入口
    }).catch(function (e) { setSBusy(false); setSMsg("无法连接授权服务：" + wtAdminErrText(e), "err"); });
  });
  sOk.addEventListener("click", function () {
    if (sBusy) return;
    var email = String(sEmail.value || "").trim(), pass = String(sPass.value || "");
    var code = String(sCode.value || "").replace(/\D/g, "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setSMsg("请输入完整的开发者邮箱地址", "err"); return; }
    if (pass.length < 8) { setSMsg("请输入专用混合密码（至少 8 位）", "err"); return; }
    if (!/^\d{6}$/.test(code)) { setSMsg("请输入 6 位数字验证码", "err"); return; }
    setSBusy(true); setSMsg("正在以超级管理员身份登录…", "info");
    var did = wtAdminGetDeviceId();
    wtAdminCloudCall("superVerify", { email: email, password: pass, code: code, deviceId: did, deviceName: (typeof wtAdminDeviceLabel === "function" ? wtAdminDeviceLabel() : ""), needLicense: true }).then(function (res) {   // 锁屏超管登录 = 第二种进入方式：明确要求换发本机授权令牌
      if (res && res.code === 0 && res.data && res.data.superToken) {
        var d = res.data;
        try { wtSuperGuardReset(); } catch (e0b) { _silent("adminLock.superGuard", e0b); }   // v1.1.314：登录成功清零试错计数
        /* 云端同时签发本机授权令牌（licenseToken）：管理版以外无关，任何用超管身份登录的这台设备都直接变成已授权（isDev） */
        if (!d.licenseToken) { setSBusy(false); setSMsg("云端尚未更新（缺少本机授权令牌），请稍后再试", "err"); return; }
        try { wtAdminStoreLicense({ deviceId: did, token: d.licenseToken, authorizedAt: d.authorizedAt || Date.now(), lastCheckAt: Date.now() }); } catch (e0) { _silent("adminLock.superLogin", e0); }
        try { localStorage.removeItem("wt_admin_frozen_note"); } catch (e1) { _silent("adminLock.frozenNote", e1); }
        try { wtSuperSessionSet({ deviceId: did, token: d.superToken, expiresAt: Number(d.expiresAt) || (Date.now() + 15552000000) }); } catch (e2) { _silent("adminLock.superSession", e2); }   // v1.1.315：sessionStorage + localStorage 双写，退后台被回收也不丢开发者身份
        try { if (typeof window.__wtSuperModeSync === "function") window.__wtSuperModeSync(); } catch (e2c) { _silent("adminLock.superMode", e2c); }   // v1.1.317：以超管身份进入 → 立即切入超管形态（整站超管皮肤 + 管理入口），不等 900ms 的 openPage
        setSBusy(false);
        try { toast("已以超级管理员身份进入", "ok", 2000); } catch (e3) {}
        _wtAdminLockUi = null;
        wtAdminRemoveLock();
        try { onUnlocked && onUnlocked(); } catch (e4) { Logger.error("admin unlock:", e4); }
        /* 启动闸门在看守定时器只在「本机已授权」分支注册；这里刚写入授权，补注册并打开超管页 */
        setTimeout(function () { try { if (typeof wtAdminVerifyCached === "function") wtAdminVerifyCached(did); } catch (e5) {} }, 2600);
        setTimeout(function () { try { if (typeof window.__wtSuperOpen === "function") window.__wtSuperOpen(); } catch (e6) {} }, 900);
      } else { setSBusy(false); setSMsg((res && res.message) || "超级管理员登录失败", "err"); if (!(res && res.code === 429)) noteSuperFail(); }   // v1.1.314：邮箱/密码/验证码错或超次 → 记一次（429 频率限制不算）
    }).catch(function (e) { setSBusy(false); setSMsg("无法连接授权服务：" + wtAdminErrText(e), "err"); });
  });
  /* ===== v1.1.318：锁屏微信授权登录（超级管理员） =====
     上一版锁屏超管登录只有「邮箱+混合密码+验证码」；原来超管页登录界面里的「微信授权登录」在双形态后
     进不去了（超管页只在超管形态存在）。这里把它补回锁屏：点按钮 → 云端 superWechatStart(needLicense)
     → 管理员微信在已绑定的小程序「超级管理员授权」页点同意 → 轮询拿到 superToken + 本机授权令牌
     → 写授权/会话 → 切入超管形态 → 打开超管页。设备此时还没解锁也没有授权令牌，所以 needLicense 由云端放行发起。 */
  var sWx = mask.querySelector("#wt-al-swx"), sWxMsg = mask.querySelector("#wt-al-swxmsg");
  var sWxTimer = null, sWxBusy = false, sWxSeq = 0;
  function setSWxMsg(t, cls) { try { sWxMsg.textContent = t || ""; sWxMsg.className = "wt-al-status" + (cls ? " " + cls : ""); } catch (e) {} }
  function stopSWx() {
    sWxSeq++;
    sWxBusy = false;
    if (sWxTimer) { clearTimeout(sWxTimer); sWxTimer = null; }
    try { if (sWx) sWx.disabled = false; } catch (e) {}
  }
  function finishSuperWechatLogin(d) {
    var did = wtAdminGetDeviceId();
    if (!d || !d.superToken) { stopSWx(); setSWxMsg("微信授权返回异常，请重试", "err"); return; }
    if (!d.licenseToken) { stopSWx(); setSWxMsg("云端尚未更新（缺少本机授权令牌），请稍后再试", "err"); return; }
    stopSWx();
    try { wtSuperGuardReset(); } catch (e0) { _silent("adminLock.superGuard", e0); }
    try { wtAdminStoreLicense({ deviceId: did, token: d.licenseToken, authorizedAt: d.authorizedAt || Date.now(), lastCheckAt: Date.now() }); } catch (e1) { _silent("adminLock.superLogin", e1); }
    try { localStorage.removeItem("wt_admin_frozen_note"); } catch (e2) { _silent("adminLock.frozenNote", e2); }
    try { wtSuperSessionSet({ deviceId: did, token: d.superToken, expiresAt: Number(d.expiresAt) || (Date.now() + 15552000000) }); } catch (e3) { _silent("adminLock.superSession", e3); }
    try { if (typeof window.__wtSuperModeSync === "function") window.__wtSuperModeSync(); } catch (e4) { _silent("adminLock.superMode", e4); }
    setSWxMsg("");
    try { toast("已以超级管理员身份进入", "ok", 2000); } catch (e5) {}
    _wtAdminLockUi = null;
    wtAdminRemoveLock();
    try { onUnlocked && onUnlocked(); } catch (e6) { Logger.error("admin unlock:", e6); }
    setTimeout(function () { try { if (typeof wtAdminVerifyCached === "function") wtAdminVerifyCached(did); } catch (e7) {} }, 2600);
    setTimeout(function () { try { if (typeof window.__wtSuperOpen === "function") window.__wtSuperOpen(); } catch (e8) {} }, 900);
  }
  function pollSuperWechat(did, requestId, pollKey, startedAt, seq) {
    if (seq !== sWxSeq) return;
    if (Date.now() - startedAt > 65000) { stopSWx(); setSWxMsg("授权指令已过期（60 秒），请重新点击微信授权", "err"); return; }
    wtAdminCloudCall("superWechatPoll", { deviceId: did, requestId: requestId, pollKey: pollKey }).then(function (res) {
      if (seq !== sWxSeq) return;
      if (res && res.code === 0 && res.data && res.data.superToken) { finishSuperWechatLogin(res.data); return; }
      if (res && res.code === 1) { sWxTimer = setTimeout(function () { pollSuperWechat(did, requestId, pollKey, startedAt, seq); }, 2000); return; }
      stopSWx();
      setSWxMsg((res && res.message) || "微信授权失败", "err");
    }).catch(function () {
      if (seq !== sWxSeq) return;
      sWxTimer = setTimeout(function () { pollSuperWechat(did, requestId, pollKey, startedAt, seq); }, 3000);
    });
  }
  if (sWx) sWx.addEventListener("click", function () {
    if (sWxBusy) return;
    if (sWxTimer) { clearTimeout(sWxTimer); sWxTimer = null; }
    var mySeq = ++sWxSeq;
    sWxBusy = true; try { sWx.disabled = true; } catch (e) {}
    setSWxMsg("正在请求微信授权…", "info");
    var did = wtAdminGetDeviceId();
    var lic = null; try { lic = wtAdminReadLicense(); } catch (e) {}
    wtAdminCloudCall("superWechatStart", { deviceId: did, needLicense: true, licenseToken: (lic && lic.token) ? String(lic.token) : "", deviceName: (typeof wtAdminDeviceLabel === "function" ? wtAdminDeviceLabel() : "Android") }).then(function (res) {
      if (mySeq !== sWxSeq) return;
      if (res && res.code === 0 && res.data && res.data.requestId) {
        var d = res.data, seq = ++sWxSeq;
        sWxBusy = false; try { sWx.disabled = false; } catch (e0) {}
        setSWxMsg("授权指令已发送，请在 60 秒内到微信小程序「超级管理员授权」页点「同意授权」（同意后自动返回）", "ok");
        pollSuperWechat(did, d.requestId, d.pollKey, Date.now(), seq);
        if (d.launchScheme) {
          try { window.location.href = "intent:#Intent;action=android.intent.action.VIEW;data=" + encodeURIComponent(d.launchScheme) + ";end"; } catch (e1) {}
        }
      } else {
        stopSWx();
        setSWxMsg((res && res.message) || "发起微信授权失败", "err");
      }
    }).catch(function (e) { if (mySeq !== sWxSeq) return; stopSWx(); setSWxMsg("无法连接授权服务：" + wtAdminErrText(e), "err"); });
  });
  /* v1.1.310：被开发者冻结踢回来的设备，锁屏常驻提示「你的权限已被开发者冻结，请重新获取验证」（重新授权成功才清除） */
  if (_frozenNote) setStatus(_frozenAuto ? "已冻结，等待管理员解冻（解冻后自动恢复）" : "已冻结，点击『申请解冻』", "err");   // v1.1.340：有原令牌→等待自动恢复；旧版已清令牌→仍引导手动申请解冻
  else setStatus("请先点击「申请授权码」，验证码会发到管理员邮箱", "info");
}
var _wtAdminMetaSync = null;
function wtAdminPushDeviceMeta(deviceIdArg) {
  try {
    if (_wtAdminMetaSync) return _wtAdminMetaSync;
    var deviceId = String(deviceIdArg || wtAdminGetDeviceId());
    var lic = wtAdminReadLicense();
    if (!wtAdminLicenseValid(lic, deviceId)) return Promise.resolve(false);
    if (!window.CloudSync || typeof window.CloudSync.cloudCall !== "function") return Promise.resolve(false);
    _wtAdminMetaSync = wtAdminLoadDeviceMeta().then(function (meta) {
      return window.CloudSync.cloudCall(WT_ADMIN_FN, { action: "check", deviceId: deviceId, token: lic.token, deviceName: meta.deviceName, clientIp: meta.clientIp, regionHint: meta.regionHint || "", regionDiag: meta.regionDiag || "", appVersion: meta.appVersion || "" });
    }).then(function (res) {
      _wtAdminMetaSync = null;
      var d = (res && res.code === 0) ? res.data : null;
      if (!d || d.authorized !== true) return false;
      lic.lastCheckAt = Date.now();
      try { localStorage.setItem(WT_ADMIN_LIC_KEY, JSON.stringify(lic)); } catch (e) { _silent("adminLock.checkStamp", e); }
      return d.regionSource === "device";
    }).catch(function () { _wtAdminMetaSync = null; return false; });
    return _wtAdminMetaSync;
  } catch (e) { return Promise.resolve(false); }
}
function wtAdminScheduleRegionFix(deviceId, attempt) {
  if (attempt > 4) return;
  var delays = [3000, 6000, 12000, 20000];
  setTimeout(function () {
    wtAdminPushDeviceMeta(deviceId).then(function (isDevice) {
      if (!isDevice) wtAdminScheduleRegionFix(deviceId, attempt + 1);
    });
  }, delays[attempt - 1] || 5000);
}
/* v1.1.343：地区名繁转简。设备逆地理（百度 / 备用网页）在部分机型返回繁体地名（如「江蘇省·南通市·通州區」），
   云端历史记录里也已存了繁体。这里内置常用繁→简单字对照表（3336 字，来自 zhconv 的 zh2Hans 字表），
   wtT2S() 纯函数：源头（原生/网页逆地理结果、缓存读取）与显示（超管设备卡「地区」行）各转一次。 */
var WT_T2S_TRAD = "丟丣並乗乹乾亁亂亙亝亞亱亷亾佇佈佔併來侖侶侷俁係俔俠俥俬俻倀倆倈倉個倐們倖倣倫倸偉側偵偽傑傖傘備傚傢傭傯傳傴債傷傾僂僅僉僊働僑僕僞僥僨僱價儀儁儂億儈儉儌儎儐儔儕儘償優儲儷儺儻儼兇兌兎兒兗兠內兩冄冊冐冑冪冺凈凍凜凢凱凴別刦刧刪刼剄則剉剋剎剏剗剙剛剝剮剳剴創剷剹劃劄劇劉劊劌劍劑劒効勁勅勌動務勛勝勞勢勦勩勱勳勵勸勻匟匭匯匱匲匳區協卹卻卽厀厙厠厤厭厰厲厴參叄叢吒吚吳吶呂呌呪咊咼員哶唄唕唘唚唸啎問啑啓啗啞啟啢啣喚喪喫喬單喲嗁嗆嗇嗊嗎嗚嗩嗶嘆嘍嘑嘓嘔嘖嘗嘜嘠嘩嘮嘯嘰嘵嘷嘸嘽噁噉噓噝噠噥噦噯噲噴噸噹嚀嚇嚌嚐嚕嚙嚥嚦嚨嚮嚲嚳嚴嚶囀囁囂囅囈囉囌囑囓囙囪圅圇國圍園圓圖團坿垜垻埡埰執堅堊堖堝堯報場塊塋塏塒塗塚塟塢塤塲塵塹墊墖墜墮墰墳墶墻墾壇壋壎壓壘壙壚壜壞壟壠壢壩壪壯壺壻壼壽夘夠夢夥夾奐奧奩奪奬奮奼妝妬妳妷姉姍姙姦姪姸娛婁婣婦婬婭媍媧媯媼媽媿嫋嫗嫰嫵嫺嫻嫿嬀嬃嬈嬋嬌嬙嬝嬡嬤嬪嬭嬰嬸嬾孃孌孫學孼孿宂宮寀寃寑寢實寧審寫寬寳寵寶尅將專尋對導尒尙尟尠尷屆屍屓屛屜屢層屨屬屭岅岡峝峯峴島峽崍崑崗崙崢崬嵐嵗嶁嶃嶄嶇嶔嶗嶠嶢嶧嶨嶮嶸嶺嶼嶽巋巒巔巖巰巵巹帀帋帥師帬帳帶幀幃幇幑幗幘幙幚幟幣幫幬幹幾庫庻庽廁廂廄廈廎廐廕廚廝廟廠廡廢廣廩廬廳廵廹廻弒弔弳張強彆彈彌彎彔彙彞彠彥彫彲彿徃後徑從徠徧復徵徹怱怳恆恠恡恥悅悞悤悵悶悽惏惡惥惱惲惷惻愛愜愨愴愷愽愾慄態慍慘慙慚慟慣慤慪慫慮慳慴慶慼慽慾憂憇憊憐憑憒憖憚憤憫憮憲憶懇應懌懍懞懟懣懨懲懶懷懸懺懼懾戀戇戔戞戧戩戰戱戲戶戹扞抝拋拚挩挱挵挾捄捨捫捱捲掃掄掗掙掛採掽揀揑揚換揫揮揯揷揹搆搇搉損搖搗搤搥搨搯搵搶搾摃摑摜摟摯摳摶摺摻撈撏撐撓撟撡撣撥撦撫撲撳撻撾撿擁擄擇擊擋擔擕據擠擣擧擬擯擰擱擲擴擷擺擻擼擾攄攆攏攔攖攙攛攜攝攢攣攤攩攪攬攷敂敍敎敓敗敘敵數敺斂斃斆斕斬斷於旂旣旤旹旾昇昬時晉晝暈暉暘暢暫暱曄曆曇曉曏曖曠曡曨曬書會朞朢朧朮朶東杴枱枴柵柺査栁栞栢栰桒桮桺桿梔梘條梟梲棄棊棖棗棟棧棲棶椏椗椶椷椾楊楓楥楨業極榘榦榪榮榲榿構槍槓槕槤槧槨槮槳槶槼樁樂樅樑樓標樞樣樧樳樸樹樺樿橈橋橜機橢橫檁檉檔檜檟檢檣檮檯檳檸檻櫃櫈櫓櫚櫛櫝櫞櫟櫥櫧櫨櫪櫫櫬櫱櫳櫸櫻欄欅權欏欒欖欝欞欵欽歎歐歛歟歡歲歴歷歸歿殀殘殞殤殫殭殮殯殲殺殻殼毀毆毧毬毿氂氈氊氌氣氫氬氳氷氾汎汙汚決沒沖況泝洩洶浹涇涖涗涼淒淚淛淥淨淩淪淵淶淺渖渙減渢渦測渾湊湞湧湯湼溈準溝溫溮溳溼滄滅滌滎滙滛滬滯滲滷滸滻滾滿漁漊漚漢漣漬漲漵漸漿潁潄潑潔潙潛潤潯潰潷潿澀澁澆澇澐澗澠澤澦澩澮澱濁濃濇濕濘濚濛濜濟濤濫濰濱濶濺濼濾瀂瀅瀆瀉瀋瀏瀕瀘瀝瀟瀠瀦瀧瀨瀰瀲瀾灃灄灋灑灕灘灝灠灣灤灧灩災為烏烖烴無煉煑煒煗煙煢煥煩煬熅熈熒熗熱熲熾燁燄燈燉燒燙燜營燦燬燭燴燻燼燾爍爐爗爛爭爲爺爾牀牆牋牎牐牓牕牘牠牴牽犖犛犢犧狀狥狹狽猂猙猨猶猻獁獃獄獅獎獘獧獨獪獫獮獰獲獵獷獸獺獻獼玀玅現琖琱琺琿瑇瑋瑒瑣瑤瑩瑪瑯瑲璉璡璢璣璦璫環璵璸璽璿瓊瓏瓔瓚甌甎甕甖甞產産甦甯畂畆畝畢畧畫畮異畱畵當疇疊疎疘疿痐痙痠痲痺痾瘂瘉瘋瘍瘓瘖瘞瘡瘧瘮瘲瘺瘻療癄癅癆癇癈癉癒癘癟癡癢癤癥癧癩癬癭癮癰癱癲發皁皐皚皜皰皷皸皺盃盇盌盜盞盡監盤盧盪眎眞眡眥眾睏睜睞睠睪瞇瞖瞘瞞瞭瞶瞼矁矇矓矙矚矯砲硃硜硤硨硯碕碩碪碭碸確碼磑磚磟磠磣磧磯磽礄礆礎礙礦礪礫礬礱祕祘祿禍禎禕禡禦禪禮禰禱禿秈秊秌秖稅稈稉稜稟稬稭種稱稾穀穌積穎穠穡穢穤穨穩穫穭穽窓窩窪窮窯窰窵窶窺窻竄竅竇竈竊竝竢竪競筆筍筞筧筩筯箇箋箏箒箠節範築篋篔篛篠篤篩篳簀簍簑簒簞簡簣簫簮簷簹簽簾籃籌籐籙籛籜籟籠籤籩籪籬籮籲粃粧粵糉糝糞糧糰糲糴糶糹糾紀紂約紅紆紇紈紉紋納紐紓純紕紖紗紘紙級紛紜紝紡紥紮細紱紲紳紵紹紺紼紿絀終絃組絆絎絏結絕絛絝絞絡絢給絨絰統絲絳絶絹綁綃綆綈綉綌綏綑經綜綞綠綢綣綫綬維綯綰綱網綳綴綵綸綹綺綻綽綾綿緄緇緊緋緐緑緒緓緔緗緘緙線緜緝緞締緡緣緥緦編緩緬緯緱緲練緶緹緻緼縈縉縊縋縐縑縕縗縛縝縞縟縣縧縫縭縮縱縲縴縵縶縷縹總績繃繅繆繒織繕繖繙繚繞繡繢繦繩繪繫繭繮繯繰繳繹繼繽繾纇纈纊續纍纏纓纔纖纘纜缐缽罇罈罋罌罎罰罵罷罸羅羆羈羋羗羢羣羥羨義羶翄習翫翬翶翹翽耡耬耮聖聞聯聰聲聳聵聶職聹聽聾肅肎肐肧胷脃脅脇脈脗脛脣脩脫脹腁腎腖腡腦腫腳腸膃膓膕膚膠膩膽膾膿臈臉臋臍臏臕臘臙臚臝臟臠臢臥臨臯臺與興舉舊舖舘舩艙艢艤艦艪艫艱艷芲芻茘茲荊荳莊莖莢莧華菴菸萇萊萬萲萴萵葉葒葠葤葦葯葷蒐蒓蒔蒕蒞蒼蓀蓆蓋蓡蓮蓯蓴蓽蔔蔕蔘蔞蔣蔥蔦蔭蕁蕆蕎蕒蕓蕕蕘蕚蕢蕩蕪蕭蕷蕿薀薈薊薌薑薔薘薟薦薩薴薹薺藍藎藝藥藪藴藶藹藺藼蘀蘄蘆蘇蘊蘋蘐蘓蘚蘞蘢蘤蘭蘺蘿虆處虛虜號虧虯蚘蛕蛺蛻蜆蜋蜖蜨蝕蝟蝦蝨蝯蝱蝸螄螎螞螡螢螻螿蟁蟄蟇蟈蟎蟣蟬蟯蟲蟶蟻蠁蠅蠆蠍蠏蠐蠑蠒蠔蠟蠣蠨蠭蠱蠶蠻衂衆衇衊術衕衚衛衝衞衺袞袟袵裊裌裏補裝裠裡製複褌褘褭褲褳褸褻襃襇襉襍襏襖襝襠襤襪襬襯襲襴覇覈覊見覎規覓覔視覘覡覥覦覩親覬覯覲覷覺覽覿觀觝觴觶觸訁訂訃計訊訌討訐訒訓訕訖託記訛訝訟訣訥訩訪設許訴訶診註証詁詆詎詐詒詔評詖詗詘詛詞詠詡詢詣試詩詫詬詭詮詰話該詳詵詶詼詿誄誅誆誇誌認誑誒誕誖誘誚語誠誡誣誤誥誦誨說説誰課誶誹誼誾調諂諄談諉請諍諏諑諒論諗諛諜諝諞諡諢諤諦諧諫諭諮諱諳諶諷諸諺諼諾謀謁謂謄謅謊謌謎謐謔謖謗謙謚講謝謠謡謨謫謬謭謳謹謾譁證譌譎譏譔譖識譙譚譜譟譫譭譯議譴護譸譽譾讀讁讅變讋讎讐讒讓讕讖讚讜讞讬谘豈豎豐豓豔豬豶貍貓貛貝貞貟負財貢貧貨販貪貫責貯貰貲貳貴貶買貸貺費貼貽貿賀賁賂賃賄賅資賈賉賊賑賒賓賕賙賚賛賜賞賠賡賢賣賤賦賧質賫賬賭賴賵賷賺賻購賽賾贄贅贇贈贊贋贍贏贐贓贔贖贗贛贜赬趂趕趙趨趲跡跥踁踐踫踰踴蹌蹏蹕蹟蹠蹣蹤蹧蹵蹺躂躉躊躋躍躑躒躓躕躚躡躥躦躪躭躳躶軀車軋軌軍軑軒軔軛軟軤軫軲軸軹軺軻軼軾較輅輇輈載輊輒輓輔輕輙輛輜輝輞輟輥輦輩輪輬輭輯輳輸輻輼輾輿轀轂轄轅轆轉轍轎轔轟轡轢轤辠辢辤辦辭辮辯農辳迴迻逈逕這連逥逩逬週進遉遊運過達違遙遜遞遠遡適遯遲遶遷選遺遼邁還邇邊邏邐郟郵鄆鄉鄒鄔鄖鄧鄭鄰鄲鄴鄶鄺酇酈酖酧醃醆醕醖醜醞醟醣醫醬醯醱醻醼釀釁釃釅釋釐釒釓釔釕釗釘釙針釣釤釦釧釩釬釵釷釹釺鈀鈁鈃鈄鈅鈈鈉鈍鈎鈐鈑鈒鈔鈕鈞鈡鈣鈥鈦鈧鈮鈰鈳鈴鈷鈸鈹鈺鈽鈾鈿鉀鉄鉅鉆鉈鉉鉋鉍鉑鉕鉗鉚鉛鉞鉢鉤鉦鉨鉬鉭鉳鉶鉸鉺鉻鉿銀銃銅銍銑銓銖銘銚銛銜銠銣銥銦銨銩銪銫銬銱銲銳銷銹銻銼鋁鋃鋅鋇鋌鋏鋒鋙鋝鋟鋣鋤鋥鋦鋨鋩鋪鋭鋮鋯鋰鋱鋶鋸鋼錁錄錆錇錈錏錐錒錕錘錙錚錛錟錠錡錢錦錨錩錫錮錯録錳錶錸錼鍀鍁鍃鍅鍆鍇鍈鍊鍋鍍鍔鍘鍚鍛鍠鍤鍥鍩鍫鍬鍰鍳鍵鍶鍺鍼鍾鎂鎄鎇鎊鎌鎔鎖鎗鎘鎚鎛鎡鎢鎣鎦鎧鎩鎪鎬鎭鎮鎰鎲鎳鎵鎶鎸鎻鎿鏃鏇鏈鏌鏍鏐鏑鏗鏘鏜鏝鏞鏟鏡鏢鏤鏨鏰鏵鏷鏹鏽鐃鐋鐐鐒鐓鐔鐘鐙鐝鐠鐦鐧鐨鐫鐮鐲鐳鐵鐶鐸鐺鐿鑄鑈鑊鑌鑑鑒鑔鑕鑚鑛鑞鑠鑣鑤鑥鑭鑰鑱鑲鑵鑷鑹鑼鑽鑾鑿钁钂钜锺镟長門閂閃閆閈閉開閌閎閏閑閒間閔閘閙閡閣閤閥閧閨閩閫閬閭閱閲閶閹閻閼閽閾閿闃闆闇闈闊闋闌闍闐闒闓闔闕闖闚關闞闠闡闢闤闥阨阬陗陘陜陝陞陣陰陳陸陻陽陿隂隄隉隊階隕隖際隣隨險隯隱隴隷隸隻雋雖雙雛雜雞離難雲電霑霢霧霽靂靄靆靈靉靚靜靝靦靨靭靱鞀鞏鞝鞦鞵鞽韁韃韆韈韉韋韌韍韓韙韜韝韞韤韮韻響頁頂頃項順頇須頊頌頎頏預頑頒頓頗領頜頟頡頤頦頭頮頰頲頴頷頸頹頻頼頽顆顇顋題額顎顏顒顓顔願顙顛類顢顥顦顧顫顬顯顰顱顳顴風颭颮颯颱颳颶颸颺颻颼飀飃飄飆飈飛飜飠飢飣飤飥飩飪飫飭飯飱飲飴飼飽飾飿餁餃餄餅餈餉養餌餎餏餑餒餓餕餖餘餚餛餜餞餡館餬餱餳餵餶餷餹餺餻餼餽餾餿饁饃饅饈饉饊饋饌饍饑饒饗饜饝饞饢馀馬馭馮馱馳馴馹駁駈駐駑駒駔駕駘駙駛駝駟駡駢駭駰駱駸駿騁騂騅騌騍騎騏騐騖騙騣騤騫騭騮騰騶騷騸騾驀驁驂驃驄驅驊驌驍驏驕驗驘驚驛驟驢驤驥驦驪驫骯骽骾髈髏髒體髕髖髥髮鬀鬆鬉鬍鬚鬢鬥鬦鬧鬨鬩鬪鬮鬰鬱鬹魎魘魚魛魢魨魯魴魷魺鮁鮃鮊鮋鮍鮎鮐鮑鮒鮓鮚鮜鮝鮞鮦鮪鮫鮭鮮鮳鮶鮺鯀鯁鯇鯉鯊鯒鯔鯕鯖鯗鯛鯝鯡鯢鯤鯧鯨鯪鯫鯰鯴鯷鯽鯿鰁鰂鰃鰈鰉鰍鰏鰐鰒鰓鰛鰜鰟鰠鰣鰥鰨鰩鰭鰮鰱鰲鰳鰵鰷鰹鰺鰻鰼鰾鱂鱅鱈鱉鱒鱔鱖鱗鱘鱝鱟鱠鱣鱤鱧鱨鱭鱯鱷鱸鱺鳥鳧鳩鳬鳲鳳鳴鳶鴆鴇鴈鴉鴒鴕鴛鴝鴞鴟鴣鴦鴨鴯鴰鴴鴻鴿鵂鵃鵐鵑鵒鵓鵜鵝鵞鵠鵡鵪鵬鵮鵯鵰鵲鵶鵷鵾鶇鶉鶊鶓鶖鶘鶚鶡鶥鶩鶬鶯鶲鶴鶹鶺鶻鶼鶿鷀鷁鷂鷄鷊鷓鷖鷗鷙鷚鷥鷦鷫鷯鷰鷲鷳鷴鷸鷹鷺鷽鸇鸌鸎鸏鸕鸘鸚鸛鸝鸞鹵鹹鹺鹻鹼鹽麗麥麩麪麫麯麴麵麹麺麼麽黃黌點黨黲黴黶黷黽黿鼂鼃鼇鼈鼉鼕鼴齊齋齎齏齒齔齕齗齙齜齟齠齡齣齦齧齪齬齲齶齷龍龎龐龔龕龜鿓";
var WT_T2S_SIMP = "丢卯并乘干干干乱亘斋亚夜廉亡伫布占并来仑侣局俣系伣侠伡私备伥俩俫仓个倏们幸仿伦睬伟侧侦伪杰伧伞备效家佣偬传伛债伤倾偻仅佥仙动侨仆伪侥偾雇价仪俊侬亿侩俭侥傤傧俦侪尽偿优储俪傩傥俨凶兑兔儿兖兜内两冉册冒胄幂泯净冻凛凡凯凭别劫劫删劫刭则锉克刹创刬创刚剥剐札剀创铲戮划札剧刘刽刿剑剂剑效劲敕倦动务勋胜劳势剿勚劢勋励劝匀炕匦汇匮奁奁区协恤却即膝厍厕历厌厂厉厣参叁丛咤咿吴呐吕叫咒和呙员咩呗唣启吣念忤问喋启啖哑启唡衔唤丧吃乔单哟啼呛啬唝吗呜唢哔叹喽呼啯呕啧尝唛嘎哗唠啸叽哓嗥呒啴恶啖嘘咝哒哝哕嗳哙喷吨当咛吓哜尝噜啮咽呖咙向亸喾严嘤啭嗫嚣冁呓啰苏嘱啮因囱函囵国围园圆图团附垛坝垭采执坚垩垴埚尧报场块茔垲埘涂冢葬坞埙场尘堑垫塔坠堕坛坟垯墙垦坛垱埙压垒圹垆坛坏垄垅坜坝塆壮壶婿壸寿卯够梦伙夹奂奥奁夺奖奋姹妆妒你侄姊姗妊奸侄妍娱娄姻妇淫娅妇娲妫媪妈愧袅妪嫩妩娴娴婳妫媭娆婵娇嫱袅嫒嬷嫔奶婴婶懒娘娈孙学孽孪冗宫采冤寝寝实宁审写宽宝宠宝克将专寻对导尔尚鲜鲜尴届尸屃屏屉屡层屦属屃坂冈峒峰岘岛峡崃昆岗仑峥岽岚岁嵝崭崭岖嵚崂峤峣峄峃崄嵘岭屿岳岿峦巅岩巯卮卺匝纸帅师裙帐带帧帏帮徽帼帻幕帮帜币帮帱干几库庶寓厕厢厩厦庼厩荫厨厮庙厂庑废广廪庐厅巡迫回弑吊弪张强别弹弥弯录汇彝彟彦雕彨佛往后径从徕遍复征彻匆恍恒怪吝耻悦悮匆怅闷凄婪恶恿恼恽蠢恻爱惬悫怆恺博忾栗态愠惨惭惭恸惯悫怄怂虑悭慑庆戚戚欲忧憩惫怜凭愦慭惮愤悯怃宪忆恳应怿懔蒙怼懑恹惩懒怀悬忏惧慑恋戆戋戛戗戬战戯戏户厄捍拗抛拼捝挲弄挟救舍扪挨卷扫抡挜挣挂采碰拣捏扬换揪挥搄插背构揿榷损摇捣扼捶拓掏揾抢榨扛掴掼搂挚抠抟折掺捞挦撑挠挢操掸拨扯抚扑揿挞挝捡拥掳择击挡担携据挤捣举拟摈拧搁掷扩撷摆擞撸扰摅撵拢拦撄搀撺携摄攒挛摊挡搅揽考叩叙教敚败叙敌数驱敛毙敩斓斩断于旗既祸时春升昏时晋昼晕晖旸畅暂昵晔历昙晓向暧旷叠昽晒书会期望胧术朵东锨台拐栅拐查柳刊柏筏桑杯柳杆栀枧条枭棁弃棋枨枣栋栈栖梾桠碇棕缄笺杨枫楦桢业极矩干杩荣榅桤构枪杠桌梿椠椁椮桨椢椝桩乐枞梁楼标枢样榝桪朴树桦椫桡桥橛机椭横檩柽档桧槚检樯梼台槟柠槛柜凳橹榈栉椟橼栎橱槠栌枥橥榇蘖栊榉樱栏榉权椤栾榄郁棂款钦叹欧敛欤欢岁历历归殁夭残殒殇殚僵殓殡歼杀壳壳毁殴绒球毵牦毡毡氇气氢氩氲冰泛泛污污决没冲况溯泄汹浃泾莅涚凉凄泪浙渌净凌沦渊涞浅沈涣减沨涡测浑凑浈涌汤涅沩准沟温浉涢湿沧灭涤荥汇淫沪滞渗卤浒浐滚满渔溇沤汉涟渍涨溆渐浆颍漱泼洁沩潜润浔溃滗涠涩涩浇涝沄涧渑泽滪泶浍淀浊浓涩湿泞溁蒙浕济涛滥潍滨阔溅泺滤澛滢渎泻沈浏濒泸沥潇潆潴泷濑弥潋澜沣滠法洒漓滩灏漤湾滦滟滟灾为乌灾烃无炼煮炜暖烟茕焕烦炀煴熙荧炝热颎炽烨焰灯炖烧烫焖营灿毁烛烩熏烬焘烁炉烨烂争为爷尔床墙笺窗闸榜窗牍它抵牵荦牦犊牺状徇狭狈悍狰猿犹狲犸呆狱狮奖毙狷独狯猃狝狞获猎犷兽獭献猕猡妙现盏雕珐珲玳玮玚琐瑶莹玛琅玱琏琎瑠玑瑷珰环玙瑸玺璇琼珑璎瓒瓯砖瓮罂尝产产苏宁亩亩亩毕略画亩异留画当畴叠疏肛痱蛔痉酸痳痹疴痖愈疯疡痪喑瘗疮疟瘆疭瘘瘘疗憔瘤痨痫废瘅愈疠瘪痴痒疖症疬癞癣瘿瘾痈瘫癫发皂皋皑皓疱鼓皲皱杯盍碗盗盏尽监盘卢荡视真视眦众困睁睐眷睾眯翳眍瞒了瞆睑瞅蒙眬瞰瞩矫炮朱硁硖砗砚埼硕砧砀砜确码硙砖碌硵碜碛矶硗硚硷础碍矿砺砾矾砻秘算禄祸祯祎祃御禅礼祢祷秃籼年秋只税秆粳棱禀糯秸种称稿谷稣积颖秾穑秽糯颓稳获穞阱窗窝洼穷窑窑窎窭窥窗窜窍窦灶窃并俟竖竞笔笋策笕筒箸个笺筝帚棰节范筑箧筼箬筿笃筛筚箦篓蓑篡箪简篑箫簪檐筜签帘篮筹藤箓篯箨籁笼签笾簖篱箩吁秕妆粤粽糁粪粮团粝籴粜纟纠纪纣约红纡纥纨纫纹纳纽纾纯纰纼纱纮纸级纷纭纴纺扎扎细绂绁绅纻绍绀绋绐绌终弦组绊绗绁结绝绦绔绞络绚给绒绖统丝绛绝绢绑绡绠绨绣绤绥捆经综缍绿绸绻线绶维绹绾纲网绷缀彩纶绺绮绽绰绫绵绲缁紧绯繁绿绪绬绱缃缄缂线绵缉缎缔缗缘褓缌编缓缅纬缑缈练缏缇致缊萦缙缢缒绉缣缊缞缚缜缟缛县绦缝缡缩纵缧纤缦絷缕缥总绩绷缫缪缯织缮伞翻缭绕绣缋襁绳绘系茧缰缳缲缴绎继缤缱颣缬纩续累缠缨才纤缵缆线钵樽坛瓮罂坛罚骂罢罚罗罴羁芈羌绒群羟羡义膻翅习玩翚翱翘翙锄耧耢圣闻联聪声耸聩聂职聍听聋肃肯胳胚胸脆胁胁脉吻胫唇修脱胀胼肾胨脶脑肿脚肠腽肠腘肤胶腻胆脍脓腊脸臀脐膑膘腊胭胪裸脏脔臜卧临皋台与兴举旧铺馆船舱樯舣舰橹舻艰艳花刍荔兹荆豆庄茎荚苋华庵烟苌莱万萱荝莴叶荭参荮苇药荤搜莼莳蒀莅苍荪席盖参莲苁莼荜卜蒂参蒌蒋葱茑荫荨蒇荞荬芸莸荛萼蒉荡芜萧蓣萱蕰荟蓟芗姜蔷荙莶荐萨苧苔荠蓝荩艺药薮蕴苈蔼蔺萱萚蕲芦苏蕴苹萱苏藓蔹茏花兰蓠萝蔂处虚虏号亏虬蛔蛔蛱蜕蚬螂蛔蝶蚀猬虾虱猿虻蜗蛳融蚂蚊萤蝼螀蚊蛰蟆蝈螨虮蝉蛲虫蛏蚁蚃蝇虿蝎蟹蛴蝾茧蚝蜡蛎蟏蜂蛊蚕蛮衄众脉蔑术同胡卫冲卫邪衮帙衽袅袷里补装裙里制复裈袆袅裤裢褛亵褒裥裥杂袯袄裣裆褴袜摆衬袭襕霸核羁见觃规觅觅视觇觋觍觎睹亲觊觏觐觑觉览觌观抵觞觯触讠订讣计讯讧讨讦讱训讪讫托记讹讶讼诀讷讻访设许诉诃诊注证诂诋讵诈诒诏评诐诇诎诅词咏诩询诣试诗诧诟诡诠诘话该详诜酬诙诖诔诛诓夸志认诳诶诞悖诱诮语诚诫诬误诰诵诲说说谁课谇诽谊訚调谄谆谈诿请诤诹诼谅论谂谀谍谞谝谥诨谔谛谐谏谕咨讳谙谌讽诸谚谖诺谋谒谓誊诌谎歌谜谧谑谡谤谦谥讲谢谣谣谟谪谬谫讴谨谩哗证讹谲讥撰谮识谯谭谱噪谵毁译议谴护诪誉谫读谪谉变詟雠雠谗让谰谶赞谠谳托咨岂竖丰艳艳猪豮狸猫獾贝贞贠负财贡贫货贩贪贯责贮贳赀贰贵贬买贷贶费贴贻贸贺贲赂赁贿赅资贾恤贼赈赊宾赇赒赉赞赐赏赔赓贤卖贱赋赕质赍账赌赖赗赍赚赙购赛赜贽赘赟赠赞赝赡赢赆赃赑赎赝赣赃赪趁赶赵趋趱迹跺胫践碰逾踊跄蹄跸迹跖蹒踪糟蹴跷跶趸踌跻跃踯跞踬蹰跹蹑蹿躜躏耽躬裸躯车轧轨军轪轩轫轭软轷轸轱轴轵轺轲轶轼较辂辁辀载轾辄挽辅轻辄辆辎辉辋辍辊辇辈轮辌软辑辏输辐辒辗舆辒毂辖辕辘转辙轿辚轰辔轹轳罪辣辞办辞辫辩农农回移迥迳这连回奔迸周进侦游运过达违遥逊递远溯适遁迟绕迁选遗辽迈还迩边逻逦郏邮郓乡邹邬郧邓郑邻郸邺郐邝酂郦鸩酬腌盏醇酝丑酝蒏糖医酱酰酦酬宴酿衅酾酽释厘钅钆钇钌钊钉钋针钓钐扣钏钒焊钗钍钕钎钯钫钘钭钥钚钠钝钩钤钣钑钞钮钧钟钙钬钛钪铌铈钶铃钴钹铍钰钸铀钿钾铁巨钻铊铉铇铋铂钷钳铆铅钺钵钩钲鿭钼钽锫铏铰铒铬铪银铳铜铚铣铨铢铭铫铦衔铑铷铱铟铵铥铕铯铐铞焊锐销锈锑锉铝锒锌钡铤铗锋铻锊锓铘锄锃锔锇铓铺锐铖锆锂铽锍锯钢锞录锖锫锩铔锥锕锟锤锱铮锛锬锭锜钱锦锚锠锡锢错录锰表铼镎锝锨锪钫钔锴锳炼锅镀锷铡钖锻锽锸锲锘锹锹锾鉴键锶锗针钟镁锿镅镑镰镕锁枪镉锤镈镃钨蓥镏铠铩锼镐镇镇镒镋镍镓鿔镌锁镎镞旋链镆镙镠镝铿锵镗镘镛铲镜镖镂錾镚铧镤镪锈铙铴镣铹镦镡钟镫镢镨锎锏镄镌镰镯镭铁镮铎铛镱铸鿭镬镔鉴鉴镲锧钻矿镴铄镳刨镥镧钥镵镶罐镊镩锣钻銮凿镢镋巨钟旋长门闩闪闫闬闭开闶闳闰闲闲间闵闸闹阂阁合阀哄闺闽阃阆闾阅阅阊阉阎阏阍阈阌阒板暗闱阔阕阑阇阗阘闿阖阙闯窥关阚阓阐辟阛闼厄坑峭陉陕陕升阵阴陈陆堙阳狭阴堤陧队阶陨坞际邻随险陦隐陇隶隶只隽虽双雏杂鸡离难云电沾霡雾霁雳霭叇灵叆靓静靔腼靥韧韧鼗巩绱秋鞋鞒缰鞑千袜鞯韦韧韨韩韪韬鞲韫袜韭韵响页顶顷项顺顸须顼颂颀颃预顽颁顿颇领颌额颉颐颏头颒颊颋颕颔颈颓频赖颓颗悴腮题额颚颜颙颛颜愿颡颠类颟颢憔顾颤颥显颦颅颞颧风飐飑飒台刮飓飔飏飖飕飗飘飘飙飚飞翻饣饥饤饲饦饨饪饫饬饭飧饮饴饲饱饰饳饪饺饸饼糍饷养饵饹饻饽馁饿馂饾余肴馄馃饯馅馆糊糇饧喂馉馇糖馎糕饩馈馏馊馌馍馒馐馑馓馈馔膳饥饶飨餍馍馋馕余马驭冯驮驰驯驲驳驱驻驽驹驵驾骀驸驶驼驷骂骈骇骃骆骎骏骋骍骓骔骒骑骐验骛骗鬃骙骞骘骝腾驺骚骟骡蓦骜骖骠骢驱骅骕骁骣骄验骡惊驿骤驴骧骥骦骊骉肮腿鲠膀髅脏体髌髋髯发剃松鬃胡须鬓斗斗闹哄阋斗阄郁郁鬶魉魇鱼鱽鱾鲀鲁鲂鱿鲄鲅鲆鲌鲉鲏鲇鲐鲍鲋鲊鲒鲘鲞鲕鲖鲔鲛鲑鲜鲓鲪鲝鲧鲠鲩鲤鲨鲬鲻鲯鲭鲞鲷鲴鲱鲵鲲鲳鲸鲮鲰鲶鲺鳀鲫鳊鳈鲗鳂鲽鳇鳅鲾鳄鳆鳃鳁鳒鳑鳋鲥鳏鳎鳐鳍鳁鲢鳌鳓鳘鲦鲣鲹鳗鳛鳔鳉鳙鳕鳖鳟鳝鳜鳞鲟鲼鲎鲙鳣鳡鳢鲿鲚鳠鳄鲈鲡鸟凫鸠凫鸤凤鸣鸢鸩鸨雁鸦鸰鸵鸳鸲鸮鸱鸪鸯鸭鸸鸹鸻鸿鸽鸺鸼鹀鹃鹆鹁鹈鹅鹅鹄鹉鹌鹏鹐鹎雕鹊鸦鹓鹍鸫鹑鹒鹋鹙鹕鹗鹖鹛鹜鸧莺鹟鹤鹠鹡鹘鹣鹚鹚鹢鹞鸡鹝鹧鹥鸥鸷鹨鸶鹪鹔鹩燕鹫鹇鹇鹬鹰鹭鸴鹯鹱莺鹲鸬鹴鹦鹳鹂鸾卤咸鹾碱碱盐丽麦麸面面曲曲面曲面么么黄黉点党黪霉黡黩黾鼋鼌蛙鳌鳖鼍冬鼹齐斋赍齑齿龀龁龂龅龇龃龆龄出龈啮龊龉龋腭龌龙厐庞龚龛龟鿒";
var _wtT2SMap = null;
function wtT2S(s) {
  s = String(s == null ? "" : s);
  if (!s) return "";
  if (!_wtT2SMap) {
    _wtT2SMap = {};
    for (var i = 0; i < WT_T2S_TRAD.length; i++) _wtT2SMap[WT_T2S_TRAD.charAt(i)] = WT_T2S_SIMP.charAt(i);
  }
  var out = "";
  for (var j = 0; j < s.length; j++) {
    var ch = s.charAt(j);
    out += (_wtT2SMap[ch] || ch);
  }
  return out;
}
/* v1.1.342：设备地区诊断中文化。内部诊断码（cache / rev_ok / geo_err:N / web_ok:bdc …）继续原样上报入库用于排查，
   设备卡「地区诊断」一律翻译成简体中文显示（来源 + 步骤说明 + 版本），界面上不再出现英文码与「v1.1.x」裸版本号。 */
function wtRegionDiagZh(raw) {
  var s = String(raw == null ? "" : raw);
  if (!s) return "";
  var map = [
    ["rev_fail:PERMISSION_UNFINISHED", "定位解析未完成权限"],
    ["rev_fail:PERMISSION_DENIED", "定位解析权限被拒"],
    ["rev_fail:NETWORK_ERROR", "定位解析网络异常"],
    ["rev_fail:LOCATION_FAILED", "定位解析失败"],
    ["rev_fail:LOCATION_UNFINISH", "定位解析未完成"],
    ["web_ok:bdc", "备用解析成功（一）"],
    ["web_ok:osm", "备用解析成功（二）"],
    ["geo_err:1", "定位权限被拒"],
    ["geo_err:2", "定位暂不可用"],
    ["geo_err:3", "定位超时"],
    ["geo_lastpos", "沿用最近定位"],
    ["geo_unsupported", "设备不支持定位"],
    ["geo_timeout", "定位超时"],
    ["rev_timeout", "定位解析超时"],
    ["no_method", "缺少定位组件"],
    ["geo_outer", "定位异常"],
    ["geo_throw", "定位异常"],
    ["geo_none", "未取得定位"],
    ["geo_ok", "定位成功"],
    ["rev_empty", "定位解析为空"],
    ["rev_reject", "定位解析被拒绝"],
    ["rev_throw", "定位解析异常"],
    ["rev_ok", "定位解析成功"],
    ["web_fail", "备用解析失败"],
    ["cache", "沿用缓存"]
  ];
  var out = [], rest = s;
  while (rest) {
    if (rest.charAt(0) === "_") { rest = rest.slice(1); continue; }
    var hit = false;
    for (var i = 0; i < map.length; i++) {
      if (rest.indexOf(map[i][0]) === 0) { out.push(map[i][1]); rest = rest.slice(map[i][0].length); hit = true; break; }
    }
    if (hit) continue;
    var m = /^rev_fail:[A-Za-z0-9_]+/.exec(rest);
    if (m) { out.push("定位解析失败"); rest = rest.slice(m[0].length); continue; }
    m = /^geo_err:[0-9]+/.exec(rest);
    if (m) { out.push("定位失败"); rest = rest.slice(m[0].length); continue; }
    m = /^web_ok:[A-Za-z0-9]+/.exec(rest);
    if (m) { out.push("备用解析成功"); rest = rest.slice(m[0].length); continue; }
    m = /^[A-Za-z0-9_:.\-]+/.exec(rest);
    if (m) { out.push("其它情况"); rest = rest.slice(m[0].length); continue; }
    m = /^[^A-Za-z0-9_:.\-]+/.exec(rest);
    out.push(m[0]); rest = rest.slice(m[0].length);
  }
  return out.join("，");
}
/* v1.1.309：运行期间持续校验授权。原先只在启动 2.5s 查一次 check，被冻结/收回后要等下次启动才回锁屏。
   现在启动校验通过后每 30 秒（仅前台）再轻量查一次，回到前台 / 网络恢复时立刻补查；
   一旦 authorized=false（冻结 frozen / 收回 not_found·token_mismatch / 过期 expired）当场清本机授权 → 提示 → 重载回授权锁屏。
   v1.1.338：用户反馈「管理员冻结后目标用户要过一会儿才生效」——前台巡检 30s → 5s；
   并加「一有操作就补查」（touchstart / pointerdown，3 秒节流），目标用户点一下屏幕就即时生效。
   v1.1.339：用户明确「要能一瞬间实现」——前台可见时巡检 5s → 1s（后台仍不查；回前台/联网/一操作
   仍立刻补查）；最坏 1 秒内生效，配合操作即刻补查基本体感为「秒生效」。云函数 handleCheck 已在
   v1.1.338 做 15 秒写库节流，1 秒巡检不增加写库量。 */
var WT_ADMIN_WATCH_MS = 1000;
var _wtAdminWatchTimer = null;
var _wtAdminKicking = false;
var _wtAdminCheckBusy = false;
var _wtAdminActAt = 0;
function wtAdminKickOut(reason) {
  if (_wtAdminKicking) return;
  _wtAdminKicking = true;
  try { if (_wtAdminWatchTimer) { clearInterval(_wtAdminWatchTimer); _wtAdminWatchTimer = null; } } catch (e) {}
  var _rz = String(reason || "");
  /* v1.1.340：冻结是「暂停」不是「吊销」——保留 wt_admin_license 原令牌，只落冻结标记；
     解冻后 check 立即返回 authorized=true 自动恢复。收回 / 令牌失效 / 过期才清令牌。
     v1.1.310 的冻结标记继续保留：重载后的授权锁屏据此显示冻结锁屏与「申请解冻」入口。 */
  if (_rz === "frozen") {
    try { localStorage.setItem("wt_admin_frozen_note", "1"); } catch (e) { _silent("adminLock.frozenNote", e); }
  } else {
    wtAdminWipeLicense();
    try { localStorage.removeItem("wt_admin_frozen_note"); } catch (e2) { _silent("adminLock.frozenNote", e2); }
  }
  try {
    if (typeof toast === "function") toast(_rz === "frozen" ? "你的权限已被开发者冻结，管理员解冻后自动恢复"
      : (_rz === "expired" ? "设备授权已过期，请联系管理员续期" : "管理员已取消这台设备的授权，请重新申请授权码"), "warn", 5000);
  } catch (e) {}
  setTimeout(function () { try { location.reload(); } catch (e) {} }, 600);
}
/* v1.1.345：设备运行状态 rt（超管「实时监测」用）——随 1 秒轻量 check 一起上报，云端变化才写库。
   rt = { fg:1 前台 / 0 已退后台, att:今日考勤, loc:定位状态, bat:电量 0-100 或 null, chg:0|1 充电中, net:网络 } */
var _wtAdminRtPower = { bat: null, chg: 0, net: "", at: 0 };
var _wtAdminGeoState = "";
try {
  if (navigator.permissions && typeof navigator.permissions.query === "function") {
    navigator.permissions.query({ name: "geolocation" }).then(function (p) {
      _wtAdminGeoState = p.state;
      try { p.onchange = function () { _wtAdminGeoState = p.state; }; } catch (eG) {}
    }).catch(function () {});
  }
} catch (e) {}
function wtAdminRefreshPower(force) {
  try {
    var now = Date.now();
    if (!force && now - _wtAdminRtPower.at < 60000) return;
    _wtAdminRtPower.at = now;
    var WP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WorkTimePlugin;
    if (WP && typeof WP.getPowerInfo === "function") {
      WP.getPowerInfo().then(function (r) {
        if (!r) return;
        var b = Number(r.bat);
        _wtAdminRtPower.bat = (r.bat != null && isFinite(b) && b >= 0 && b <= 100) ? Math.round(b) : null;
        _wtAdminRtPower.chg = (r.chg === true || r.chg === 1 || r.chg === "1") ? 1 : 0;
        if (r.net) _wtAdminRtPower.net = String(r.net);
      }).catch(function () {});
    } else if (navigator.getBattery) {
      navigator.getBattery().then(function (b) {
        _wtAdminRtPower.bat = Math.round(Number(b.level) * 100);
        _wtAdminRtPower.chg = b.charging ? 1 : 0;
      }).catch(function () {});
    }
    if (!_wtAdminRtPower.net && navigator.connection && navigator.connection.type) {
      var ct = String(navigator.connection.type);
      _wtAdminRtPower.net = ct === "wifi" ? "Wi-Fi" : (ct === "cellular" ? "移动网络" : (ct === "ethernet" ? "有线网络" : (ct === "none" ? "无网络" : "")));
    }
  } catch (e) {}
}
function wtAdminTodayAtt() {
  try {
    var dk = dateKey(new Date());
    try { if (typeof effectiveHolSet === "function" && effectiveHolSet().has(dk)) return "休假"; } catch (eH) {}
    var rs = (DB.records || []).filter(function (r) {
      return r && !r.deleted && ((r.dateKey || dateKey(new Date(r.time))) === dk);
    }).sort(function (a, b) { return a.time - b.time; });
    var inR = null, outR = null;
    for (var i = 0; i < rs.length; i++) { if (rs[i].type === "in") inR = rs[i]; else if (rs[i].type === "out") outR = rs[i]; }
    if (outR) return "已签退 · " + fmtTime(outR.time);
    if (inR) return "在岗中 · " + fmtTime(inR.time) + " 签到";
    return "未签到";
  } catch (e) { return ""; }
}
function wtAdminLocText() {
  try {
    if (_wtAdminGeoState === "denied") return "权限被拒";
    if (typeof _wtLocActive !== "undefined" && _wtLocActive) return "正常（融合定位）";
    if (typeof lastPos !== "undefined" && lastPos && typeof lastPosAt === "number" && lastPosAt && (Date.now() - lastPosAt) < 120000) return "正常（GPS）";
    if (_wtAdminGeoState === "granted") return "等待定位";
    return "";
  } catch (e) { return ""; }
}
function wtAdminRtBuild(fg) {
  try {
    wtAdminRefreshPower(false);
    var p = _wtAdminRtPower;
    return { fg: (fg === 0) ? 0 : 1, att: wtAdminTodayAtt(), loc: wtAdminLocText(), bat: p.bat, chg: p.chg, net: p.net || "" };
  } catch (e) { return { fg: (fg === 0) ? 0 : 1, att: "", loc: "", bat: null, chg: 0, net: "" }; }
}
/* 轻量校验：只带 deviceId/token/设备名/版本号/运行状态 rt，不拉 IP、不唤醒定位（地区相关只由启动那次全量校验负责）。fg=0 表示「已退到后台」那一次上报 */
function wtAdminCheckLight(deviceId, fg) {
  if (_wtAdminKicking) return;
  if (_wtAdminCheckBusy && fg !== 0) return;
  try {
    if (!window.CloudSync || typeof window.CloudSync.cloudCall !== "function") return;
    var lic = wtAdminReadLicense();
    if (!wtAdminLicenseValid(lic, deviceId)) return;
    _wtAdminCheckBusy = true;
    window.CloudSync.cloudCall(WT_ADMIN_FN, { action: "check", deviceId: deviceId, token: lic.token, deviceName: wtAdminDeviceLabel(), appVersion: (typeof APP_VERSION === "string" ? APP_VERSION : ""), rt: wtAdminRtBuild(fg) }).then(function (res) {
      _wtAdminCheckBusy = false;
      if (!res || res.code !== 0 || !res.data) return;
      if (res.data.authorized === true) {
        lic.lastCheckAt = Date.now();
        try { localStorage.setItem(WT_ADMIN_LIC_KEY, JSON.stringify(lic)); } catch (e) { _silent("adminLock.checkStamp", e); }
      } else {
        wtAdminKickOut(res.data.reason);
      }
    }).catch(function () { _wtAdminCheckBusy = false; /* 离线或云服务不可达：沿用本机授权，下个周期再查 */ });
  } catch (e) { _wtAdminCheckBusy = false; }
}
function wtAdminWatchStart(deviceId) {
  if (_wtAdminWatchTimer) return;
  wtAdminRefreshPower(true);   // v1.1.345：进前台先取一次电量/网络（原生 getPowerInfo）
  _wtAdminWatchTimer = setInterval(function () {
    try {
      if (document.hidden) return;   // 后台不查，回前台立刻补查
      var lic = wtAdminReadLicense();
      if (!wtAdminLicenseValid(lic, deviceId)) { clearInterval(_wtAdminWatchTimer); _wtAdminWatchTimer = null; return; }
      wtAdminCheckLight(deviceId);
    } catch (e) {}
  }, WT_ADMIN_WATCH_MS);
  try {
    /* v1.1.345：退到后台时补报一次 fg=0（超管端据此显示「后台」而不是干等 30 秒超时） */
    document.addEventListener("visibilitychange", function () { wtAdminCheckLight(deviceId, document.hidden ? 0 : 1); });
    window.addEventListener("online", function () { wtAdminCheckLight(deviceId); });
    /* v1.1.338：前台一有操作就补查（3 秒节流）——管理员刚冻结，用户点一下屏幕就回到授权锁屏 */
    var onAct = function () {
      try {
        if (document.hidden) return;
        var t = Date.now();
        if (t - _wtAdminActAt < 3000) return;
        _wtAdminActAt = t;
        wtAdminCheckLight(deviceId);
      } catch (eA) {}
    };
    document.addEventListener("touchstart", onAct, { passive: true });
    document.addEventListener("pointerdown", onAct, { passive: true });
  } catch (e) {}
}
/* v1.1.340：解冻恢复看守。被冻结设备保留原令牌并停在冻结锁屏；每 WT_ADMIN_WATCH_MS（1 秒，仅前台）
   轻量 check 一次：管理员一解冻（云端 frozen=false）→ authorized=true → 清冻结标记并重载直接进应用，
   不再需要重新申请授权码；冻结期间若被收回 / 过期 / 令牌失效 → 清令牌与标记，回到普通授权锁屏。
   回前台 / 恢复联网也立即补查。 */
var _wtAdminFrozenTimer = null;
var _wtAdminFrozenBusy = false;
function wtAdminFrozenWatchStart(deviceId) {
  if (_wtAdminFrozenTimer) return;
  var did = String(deviceId || "");
  var probe = function () {
    try {
      if (_wtAdminFrozenBusy || document.hidden) return;
      /* v1.1.341：锁屏阶段 __wtAdminInitBody 未执行，window.CloudSync 尚未挂载（只在 initAIChat 里赋值），
         原来判 window.CloudSync.cloudCall 直接 return → 看守永远发不出 check（1.340 现场：解冻无反应）。
         改走授权锁同一通道 wtAdminCloudCall（直接用 head 加载的 cloudbase SDK，锁屏的申请/解锁本就走它）。 */
      if (typeof wtAdminCloudCall !== "function") return;
      var lic = wtAdminReadLicense();
      if (!wtAdminLicenseValid(lic, did)) return;
      _wtAdminFrozenBusy = true;
      wtAdminCloudCall("check", { deviceId: did, token: lic.token, deviceName: (typeof wtAdminDeviceLabel === "function" ? wtAdminDeviceLabel() : ""), appVersion: (typeof APP_VERSION === "string" ? APP_VERSION : "") }).then(function (res) {
        _wtAdminFrozenBusy = false;
        if (!res || res.code !== 0 || !res.data) return;
        if (res.data.authorized === true) {
          wtAdminSetFrozenFlag(false);
          try { location.reload(); } catch (e1) {}
        } else if (res.data.reason && res.data.reason !== "frozen") {
          wtAdminWipeLicense();
          wtAdminSetFrozenFlag(false);
          try { location.reload(); } catch (e2) {}
        }
      }).catch(function () { _wtAdminFrozenBusy = false; });
    } catch (e) { _wtAdminFrozenBusy = false; }
  };
  _wtAdminFrozenTimer = setInterval(function () {
    try { if (document.hidden) return; } catch (e) {}
    probe();
  }, WT_ADMIN_WATCH_MS);
  try {
    document.addEventListener("visibilitychange", function () { if (!document.hidden) probe(); });
    window.addEventListener("online", probe);
  } catch (e) {}
  setTimeout(probe, 600);
}
function wtAdminVerifyCached(deviceId) {
  var tries = 0;
  var run = function () {
    tries++;
    try {
      if (!window.CloudSync || typeof window.CloudSync.cloudCall !== "function") {
        if (tries <= 20) setTimeout(run, 2000);
        return;
      }
      var lic = wtAdminReadLicense();
      if (!wtAdminLicenseValid(lic, deviceId)) return;
      wtAdminLoadDeviceMeta().then(function (meta) {
        return window.CloudSync.cloudCall(WT_ADMIN_FN, { action: "check", deviceId: deviceId, token: lic.token, deviceName: meta.deviceName, clientIp: meta.clientIp, regionHint: meta.regionHint || "", regionDiag: meta.regionDiag || "", appVersion: meta.appVersion || "" });
      }).then(function (res) {
        if (res && res.code === 0 && res.data) {
          if (res.data.authorized === true) {
            lic.lastCheckAt = Date.now();
            try { localStorage.setItem(WT_ADMIN_LIC_KEY, JSON.stringify(lic)); } catch (e) { _silent("adminLock.checkStamp", e); }
            /* v1.1.298：启动 2.5s 时可能 GPS 尚未出点导致地区回退 IP；未拿到 device 地区则稍后自动重试（最多 4 次） */
            if (res.data.regionSource !== "device") wtAdminScheduleRegionFix(deviceId, 1);
            wtAdminWatchStart(deviceId);   // v1.1.309：启动校验通过 → 开始持续看守
          } else {
            wtAdminKickOut(res.data.reason);
          }
        }
      }).catch(function () { /* 离线或云服务不可达：沿用本机已授权状态 */ });
    } catch (e) {}
  };
  wtAdminWatchStart(deviceId);   // 启动那次即使离线没查成，看守也要在（回前台/联网会补查）
  setTimeout(run, 2500);
}
/* 启动闸门：返回 true 表示已拦截（调用方必须立即 return，不执行后续初始化）；
   返回 false 表示放行（非 Android、或本机已有有效授权）。 */
function wtAdminLockGate(proceed) {
  try {
    var platform = wtAdminGetPlatform();
    var deviceId = wtAdminGetDeviceId();
    var lic = wtAdminReadLicense();
    var frozen = wtAdminFrozenFlag();
    var decision = wtAdminGateDecide(platform, lic, deviceId, frozen);
    window.__wtAdminLock = {
      platform: platform, decision: decision, deviceTail: String(deviceId).slice(-6),
      locked: decision === "lock", frozen: decision === "lock" && frozen === true,
      lastCheckAt: lic && lic.lastCheckAt ? lic.lastCheckAt : 0
    };
    if (decision === "allow") {
      if (platform === "android") wtAdminVerifyCached(deviceId);
      return false;
    }
    /* v1.1.340：被冻结且本机仍持有原令牌 → 锁屏同时开启「解冻恢复看守」：管理员一解冻自动重载进应用 */
    if (platform === "android" && frozen === true && wtAdminLicenseValid(lic, deviceId)) wtAdminFrozenWatchStart(deviceId);
    wtAdminShowLock(function () {
      try { window.__wtAdminLock.locked = false; window.__wtAdminLock.decision = "unlocked"; } catch (e) {}
      try { if (typeof toast === "function") toast("欢迎使用 WorkTime", "ok", 1500); } catch (e) {}
      proceed();
    });
    return true;
  } catch (e) {
    try { Logger.error("wtAdminLockGate:", e); } catch (_e) {}
    /* 闸门自身异常时按锁定处理，另走最小兜底提示，不放行 */
    try {
      if (wtAdminIsAndroidApp()) {
        var el = document.createElement("div");
        el.id = "wt-admin-lock";
        el.textContent = "管理员授权校验失败，请重启应用重试";
        (document.body || document.documentElement).appendChild(el);
        return true;
      }
    } catch (_e2) {}
    return false;
  }
}
/* init */
(function init() {
  /* v1.1.285：Android 管理员授权锁——未授权在这里就 return：不恢复数据、不启定位/通知/原生服务/云同步 */
  if (typeof wtAdminLockGate === "function" && wtAdminLockGate(function () { __wtAdminInitBody(); })) return;
  __wtAdminInitBody();
  function __wtAdminInitBody() {
  /* v1.1.290：入场动画只在设备首次进入主页时完整播放一次（4.0s）；
     之后启动直接进入主页（不播快版、后台返回也不重播）；首帧由 <head> 脚本按同一标记加 wt-splash-skip 直接隐藏。 */
  window.__splashHtml = "";
  function wtSplashShouldPlay(doneFlag, legacyFlag) {
    return !(doneFlag === "1" || !!legacyFlag);
  }
  window.__playSplash = function () {
    try {
      var src = window.__splashHtml;
      if (!src) return;
      var old = document.getElementById("app-splash");
      if (old) old.remove();
      var box = document.createElement("div");
      box.innerHTML = src;
      var el = box.firstElementChild;
      if (!el) return;
      document.body.appendChild(el);
      var done = function () {
        el.classList.add("done");
        setTimeout(function () { try { el.remove(); } catch (e) {} }, 320);
      };
      clearTimeout(window.__splashTimer);
      window.__splashTimer = setTimeout(done, 4000);
    } catch (e) {}
  };
  (function () {
    try {
      var sp = document.getElementById("app-splash");
      if (!sp) return;
      var doneFlag = "", legacyFlag = "";
      try {
        doneFlag = localStorage.getItem("splash_once_done") || "";
        legacyFlag = localStorage.getItem("splash_full_at") || "";
      } catch (e) {}
      if (!wtSplashShouldPlay(doneFlag, legacyFlag)) {
        try { localStorage.setItem("splash_once_done", "1"); } catch (e) { _silent("splash", e); }
        sp.remove();
        try { document.documentElement.classList.add("wt-splash-skip"); } catch (e4) {}
        window.__splashFirstDone = true;
        return;
      }
      try {
        localStorage.setItem("splash_once_done", "1");
        localStorage.setItem("splash_full_at", new Date().toISOString().slice(0, 10));
      } catch (e) { _silent("splash", e); }
      window.__splashHtml = sp.outerHTML;
      window.__splashFirstDone = false;
      window.__playSplash();
    } catch (e) {}
  })();


      // Cordova 设备就绪检测：APK环境下等待deviceready事件
      if (window.cordova) {
        document.addEventListener("deviceready", function() {
          Logger.debug("Cordova ready");
          // 设备就绪后再启动定位
          if (navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(function(pos) {
              Logger.debug("Initial position:", pos.coords.latitude, pos.coords.longitude);
            });
          }
        }, false);
      }

    // 核心初始化（加保护，单步失败不阻塞后续）
  try { storageAvailable = checkStorage(); } catch (e) { Logger.error("checkStorage:", e); }
  // 初始化主题（在数据恢复之前，避免视觉闪烁）
  try { initTheme(); } catch (e) { Logger.error("initTheme:", e); }
  // v105: 优先从原生 SQLite 恢复数据（WebView 存储被清时仍可用）
  try {
    if (getNativePlugin() && getNativePlugin().sqliteLoad) {
      loadFromSQLite().then(function(ok) {
        wtBootDataFinish();   /* v1.1.269：先放行落盘，再做提示 */
        if (ok) {
          Logger.debug("SQLite restore OK, records:", (DB.records || []).length);
          toast("数据已从原生数据库恢复", "ok");
        }
      }).catch(function(e) { wtBootDataFinish(); Logger.error("SQLite init:", e); });
    } else {
      wtBootDataFinish();
    }
  } catch (e) { wtBootDataFinish(); Logger.error("SQLite init:", e); }
  /* v1.1.272：首读闸门放行后，把启动时对齐过的周期班次落盘（并触发原生/云同步） */
  try {
    wtWaitBootData().then(function () {
      try {
        if (wtMigrateWeekdayRules271() > 0) {
          toast("周期班次已同步为当前默认上下班时间", "ok", 4000);
        }
      } catch (e) { _silent("weekdaySync271.boot2", e); }
      /* v1.1.279：一次性修正 12-22（补 21:00 下班）与 12-23（12:00 误判早退 → 19:00 正常下班） */
      try {
        if (repairRecords2312V279() > 0) {
          try { saveDB(); } catch (e) { _silent("repair2312.save", e); }
          try { renderAll(); } catch (e) {}
          try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (e) {}
          toast("已修正 12-22 / 12-23 的异常打卡记录", "ok", 4000);
        }
      } catch (e) { _silent("repair2312.boot", e); }
      /* v1.1.278：清理旧的重复早班记录并落盘（墓碑随云同步传播） */
      try {
        if (DB._autoEarlyJunkDirty) {
          delete DB._autoEarlyJunkDirty;
          try { saveDB(); } catch (e) { _silent("earlyJunk.save", e); }
          try { renderAll(); } catch (e) {}
          try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (e) {}
          toast("已自动清理重复的早班打卡记录", "ok", 4000);
        }
      } catch (e) { _silent("earlyJunk.boot", e); }
    });
  } catch (e) {}
  // IndexedDB 数据恢复（保留作为额外备份层）
  function tryRestoreIDB() {
    const keys = ["worktime_backup"];
    const today = new Date();
    for (let i = 0; i <= 6; i++) {
      const d = new Date(today); d.setDate(d.getDate() - i);
      keys.push("worktime_backup_" + d.toISOString().slice(0,10).replace(/-/g, ''));
    }
    function applyData(d) {
      // v107修复：统一走 normalizeDB（迁移存量记录 + 统一默认值，兜底城市统一苏州）
      DB = normalizeDB(d);
      _lastSettingsFp = settingsFingerprint(); _settingsDirty = false;
      saveDB();
      renderAll();
      anchorWorkLayer({ pan: false });   /* v1.1.170：恢复后按备份里的工作地址重新锁 */
      toast("已从本地数据库恢复历史记录", "ok");
    }
    function tryKey(idx) {
      if (idx >= keys.length) {
        Logger.debug("IDB: no valid backup in last 7 days");
        setTimeout(function() {
          try {
            // v107修复：改用全局 CloudSync 接口——此前直接引用 initAIChat 闭包内的
            // cloudSyncState/syncFromCloud，恒抛 ReferenceError 且被空 catch 吞掉，
            // 导致"本地无备份从云端恢复"分支永不执行
            if (window.CloudSync && window.CloudSync.state.isLoggedIn) {
              toast("本地无备份，正从云端恢复记录…", "ok");
              window.CloudSync.syncFromCloud().then(function() {
                if (DB.records && DB.records.filter(r => !r.deleted).length > 0) {
                  toast("云端记录已恢复", "ok");
                } else {
                  toast("云端暂无记录，开始使用后将自动同步", "ok");
                }
              }).catch(function(e) {
                Logger.error("auto syncFromCloud:", e);
                toast("云端恢复失败，请检查网络", "bad");
              });
            }
          } catch(e) { Logger.error("cloud restore fallback:", e); }
        }, 1500);
        return;
      }
      idbGet(keys[idx]).then(function(raw) {
        if (!raw) { tryKey(idx + 1); return; }
        try {
          const d = JSON.parse(raw);
          if (d && Array.isArray(d.records) && d.records.length > 0) {
            if (!DB || !Array.isArray(DB.records) || DB.records.length === 0) {
              applyData(d);
              Logger.debug("IDB restore OK from", keys[idx], "records:", d.records.length);
              return;
            }
          }
        } catch (e) { Logger.error("IDB recover:", e); }
        tryKey(idx + 1);
      }).catch(function(e) { Logger.error("IDB get:", keys[idx], e); tryKey(idx + 1); });
    }
    tryKey(0);
  }
  /* v1.1.269：IDB 兜底恢复必须排在 SQLite 首读之后——否则旧 IndexedDB 快照可能先落盘，
     把 SQLite 里只剩原生的当天记录覆盖掉。 */
  try {
    wtWaitBootData().then(function() {
      try { tryRestoreIDB(); } catch (e) { Logger.error("tryRestoreIDB:", e); }
    });
  } catch (e) { Logger.error("tryRestoreIDB:", e); }

  // 延迟初始化地图，确保 Capacitor bridge 已注入（APK 环境下）
  setTimeout(() => {
    try { initMap(); } catch (e) { Logger.error("initMap:", e); toast("地图初始化失败，已回退", "warn"); }
  }, 500);
  // 自动启动定位：延迟 1 秒确保 Capacitor bridge 已注入
  setTimeout(() => {
    try {
      initBgGeo();  // 先注册插件
      startGPS();   // 再启动定位
    } catch (e) { 
      Logger.error("auto startGPS:", e); 
      // 如果 Capacitor 插件启动失败，降级到浏览器 GPS
      try { startBrowserGPS(); } catch (e2) { Logger.error("fallback browser GPS:", e2); }
    }
  }, 1000);
  // 3秒后如果定位仍未启动，再次尝试
  setTimeout(() => {
    if (!locMode && navigator.geolocation) {
      Logger.debug("GPS retry after 3s");
      try { startBrowserGPS(); } catch (e) { Logger.error("retry GPS:", e); }
    }
  }, 3000);
  // v1.1.277：每 30 秒顺手和原生 SQLite 对一次账（仅前台）——兜底广播丢失/回前台事件不派发
  try {
    if (!window._wtDutyTimer && getNativePlugin() && getNativePlugin().sqliteLoad) {
      window._wtDutyTimer = setInterval(function () {
        if (!document.hidden) reconcileNativeRecords("poll");
      }, 30000);
    }
  } catch (e) { _silent("duty.pollTimer", e); }
  // 后台定时轮询：每 30 秒主动获取位置并强制检测围栏（首次立即执行，不留空窗）
  try {
    if (pollTimer === null) {
      const pollMs = (DB.pollInterval || 30) * 1000;
      pollTimer = setInterval(pollCheckIn, pollMs);
      setTimeout(pollCheckIn, Math.min(pollMs, 5000));
    }
  } catch (e) { Logger.error("start pollCheckIn:", e); }
  try { pruneOldMonthShiftOverrides(); } catch (e) { Logger.error("pruneOldMonth:", e); }
  try { renderAll(); } catch (e) { Logger.error("renderAll:", e); }
  // v3：启动定时提醒（上班前15分钟 / 到点未签退）与版本检查
  try { scheduleTimeReminders(); } catch (e) { Logger.error("scheduleTimeReminders:", e); }
  try { checkAppVersion(); } catch (e) { Logger.error("checkAppVersion:", e); }
  try { updateStorageWarning(); } catch (e) {}
  try {
    if (!bmap) { drawMap(); }
  } catch (e) { Logger.error("drawMap initial:", e); }

  // Service Worker 注册（仅浏览器环境；Capacitor WebView 内注册会导致发版后前端卡在旧缓存）
  if (!window.Capacitor && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  // v1.1.329：AI 助手浮层已移除；initAIChat 仍要执行——它同时初始化云同步并挂 window.CloudSync
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function() { initAIChat(); });
  } else {
    try { initAIChat(); } catch (e) { Logger.error("initAIChat:", e); }
  }
  // 请求本地通知权限（Capacitor），延迟 2.5 秒确保 bridge 就绪
  setTimeout(() => {
    try {
      if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) {
        window.Capacitor.Plugins.LocalNotifications.requestPermissions().then(r => {
          Logger.debug("LocalNotifications permission:", r);
        });
      }
    } catch (e) { Logger.error("request notification permission:", e); }
  }, 2500);
  // 悬浮窗控制

  // 启动原生 Android 后台服务（划掉 App 后仍能自动签到签退）
  try {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WorkTimePlugin) {
      // 首次启动时检查并引导设置电池优化和自启动
      const hasPrompted = localStorage.getItem("battery_opt_prompted");
      if (!hasPrompted && !wtIsIOS()) {
        setTimeout(() => {
          toast("首次使用建议：点击设置→允许后台运行和自启动，确保划掉APP后仍能自动打卡", "warn", 8000);
          localStorage.setItem("battery_opt_prompted", "1");
        }, 3000);
      }
      // v1.1.277：签退广播监听 + 回前台对账先绑上，不依赖 syncNativeSettings/startService 是否成功
      try { bindNativeSignListener(); } catch (e) { Logger.error("signEvent listener:", e); }
      try { bindNativeResumeReconcile(); } catch (e) { _silent("duty.resumeBind", e); }
      try { document.addEventListener("deviceready", function () { bindNativeResumeReconcile(); }); } catch (e) {}
      // v108: 同步设置到原生层（已抽为 syncNativeSettings()，设置变更时也会自动重同步；
      // 上下班时间改传当日分钟数，解决跨天窗口过期与 startMs=0 恒真误签）
      syncNativeSettings().then(() => {
        return window.Capacitor.Plugins.WorkTimePlugin.startService();
      }).then(() => {
        Logger.debug("Native WorkTimeService started");
        toast(wtIsIOS()
          ? "iOS 版已开启位置后台：进入工作地围栏或位置显著变化时自动补签（受系统调度限制）"
          : "已启动后台保活服务，划掉 App 也能自动打卡", "ok");
        // v1.1.277：signEvent 监听已在上面提前注册（bindNativeSignListener），这里不再重复注册
        // v108→v1.1.277：原生后台签到/签退事件到达即对账 SQLite 并刷新 UI

        // v111fix7：早退检测与确认流程
        // 签退时间早于设置下班时间（留 10 分钟宽限）→ 通知询问用户是否早退
        // 用户确认早退 → 将当天下班时间改为实际离开时间（工时按新时间计算）；保持设置则不改动
        window.maybePromptEarlyLeave = function(outTs) {
          try {
            const dk = dateKey(new Date(outTs));
            const { endMs } = getWorkTimesForDate(dk);
            if (outTs >= endMs - 10 * 60000) return; // 未早于设置下班，不打扰
            localStorage.setItem("pending_early_leave", JSON.stringify({ dk: dk, outTs: outTs, setEnd: endMs }));
            if (document.hidden) {
              // App 在后台：发本地通知，用户点开 App 后弹确认
              try {
                window.Capacitor.Plugins.LocalNotifications.schedule({
                  notifications: [{
                    id: 2001,
                    title: "检测到可能早退",
                    body: "您 " + fmtTime(outTs) + " 离开工地，早于设置下班时间 " + fmtTime(endMs) + "，点开应用确认是否早退。",
                    schedule: { at: new Date(Date.now() + 2000) }
                  }]
                });
              } catch (ne) { Logger.error("earlyLeave notify:", ne); }
            } else {
              window.showEarlyLeaveDialog();
            }
          } catch (e) { Logger.error("maybePromptEarlyLeave:", e); }
        };
        window.showEarlyLeaveDialog = async function() {
          try {
            const raw = localStorage.getItem("pending_early_leave");
            if (!raw) return;
            const info = JSON.parse(raw);
            localStorage.removeItem("pending_early_leave");
            const outStr = fmtTime(info.outTs), setStr = fmtTime(info.setEnd);
            // T7.11#11：自绘弹层替代系统 confirm/prompt
            const isEarly = await customConfirm("检测到早退",
              "今天 " + outStr + " 离开工地，早于设置下班时间 " + setStr + "。是否按早退处理（修改当天账面下班时间）？",
              "是，改下班时间");
            if (!isEarly) { toast("保持设置下班时间 " + setStr, "ok", 4000); return; }
            const newEnd = await customPrompt("修改当天账面下班时间", "请输入 HH:mm（默认 " + outStr + "）", outStr);
            if (newEnd === null) { toast("未修改，仍按设置时间 " + setStr + " 记录", "warn", 4000); return; }
            const v = String(newEnd).trim();
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) { toast("时间格式不对（应为 HH:mm），未修改", "warn", 5000); return; }
            DB.dayConfigMap = DB.dayConfigMap || {};
            const baseCfg = dayConfigOf(info.dk);
            DB.dayConfigMap[info.dk] = Object.assign({}, baseCfg, {
              end: v,
              frozen: info.dk < dateKey(new Date()),
              userEdited: true,   /* v1.1.62：早退修正是用户确认过的按日修改，必须参与优先级 */
              editedAt: Date.now()
            });
            /* v1.1.349：改了当天账面下班（dayConfigMap）还要同步当天记录的 cfg 快照 —— 否则 computeShifts
               仍按签退那一刻的旧快照（end=设置下班）算，工时/早班判定都不变，toast「工时已重算」是假的。 */
            try {
              var snapEF = recordCfgSnapshot(info.dk);
              (DB.records || []).forEach(function (r) {
                if (!r || r.deleted) return;
                if ((r.dateKey || dateKey(new Date(r.time))) !== info.dk) return;
                r.cfg = { start: snapEF.start, end: snapEF.end, breakMin: snapEF.breakMin, rate: snapEF.rate, mode: snapEF.mode, off: snapEF.off, hours: snapEF.hours };
                r.updatedAt = Date.now();
              });
            } catch (eEF) { if (typeof _silent === "function") _silent("earlyLeave.syncCfg", eEF); }
            if (!saveDB()) { toast("保存失败", "bad"); return; }
            try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (eEF2) {}
            syncNativeSettings();
            renderAll();
            toast("已把 " + info.dk + " 的账面下班改为 " + v + "，工时已重算", "ok", 6000);
            try {
              if (window.CloudSync && window.CloudSync.markSettingsDirty) {
                window.CloudSync.markSettingsDirty();
                window.CloudSync.syncSettingsToCloud();
              }
            } catch (se) { Logger.error("earlyLeave sync:", se); }
          } catch (e) { Logger.error("showEarlyLeaveDialog:", e); }
        };
        // App 从后台回到前台：有待确认的早退提示则弹出
        document.addEventListener("visibilitychange", function() {
          if (!document.hidden && localStorage.getItem("pending_early_leave")) {
            setTimeout(function() { window.showEarlyLeaveDialog(); }, 800);
          }
        });

        // v108: 后台定位权限引导（Android 10+ 需在系统设置手动开「始终允许」，否则后台拿不到定位）
        try {
          const bgPrompted = localStorage.getItem("bg_loc_prompted");
          if (!bgPrompted && window.Capacitor.Plugins.WorkTimePlugin.isBackgroundLocationGranted) {
            setTimeout(() => {
              window.Capacitor.Plugins.WorkTimePlugin.isBackgroundLocationGranted().then(r => {
                if (!r || !r.granted) {
                  toast("后台自动打卡需要定位「始终允许」权限，即将跳转系统设置", "warn", 8000);
                  localStorage.setItem("bg_loc_prompted", "1");
                  setTimeout(() => {
                    window.Capacitor.Plugins.WorkTimePlugin.openAppSettings().catch(e => Logger.error(e));
                  }, 3000);
                }
              }).catch(e => Logger.error("bg loc check:", e));
            }, 5000);
          }
        } catch (e) { Logger.error("bg loc guide:", e); }
        // v1.1.36：VPN 保活随 UI 一并移除
      }).catch(e => {
        Logger.error("Native service start failed:", e);
      });
    }
  } catch (e) { Logger.error("Native service bridge:", e); }
  }
})();

// 从对象中按路径获取值（支持点和方括号两种分隔）
function getPath(obj, path) {
  if (!path || !obj) return undefined;
  let parts = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  let current = obj;
  for (let i = 0; i < parts.length; i++) {
    if (current == null) return undefined;
    current = current[parts[i]];
  }
  return current;
}

