/* ===================== 定位逻辑 ===================== */
// 注册原生后台定位插件（Capacitor 运行时注入 window.Capacitor；该插件无内置 JS 绑定，需手动注册）
function initBgGeo() {
  try {
    if (window.Capacitor && window.Capacitor.registerPlugin && !window.BackgroundGeolocation) {
      window.BackgroundGeolocation = window.Capacitor.registerPlugin("BackgroundGeolocation");
      Logger.debug("BackgroundGeolocation plugin registered");
      return true;
    }
  } catch (e) { Logger.error("register BackgroundGeolocation failed:", e); }
  return false;
}
/* v1.1.307（方案 B）：百度融合定位（原生 BaiduMap 插件 startLoc / stopLoc / locOnce，坐标系 WGS84，与围栏同口径）。
   前台持续定位走 startLoc（scanSpan 2.5s / 低功耗 5s），每点经 applyPos 进多采样窗口择优；不可用时退回原 WebView 定位。 */
var _wtLocListener = null;
var _wtLocActive = false;
var _wtLocPending = false;
var _wtLocGen = 0;
function stopNativeLoc() {
  if (!_wtLocActive && !_wtLocPending) return;
  _wtLocActive = false;
  _wtLocPending = false;
  _wtLocGen++;
  try { var NP = wtBaiduMap(); if (NP && NP.stopLoc) NP.stopLoc({}); } catch (e) {}
}
function startNativeLoc() {
  try {
    var NP = wtBaiduMap();
    if (!NP || typeof NP.startLoc !== "function") return false;
    if (!_wtLocListener && NP.addListener) {
      _wtLocListener = NP.addListener("location", function (ev) {
        if (!ev || ev.lat == null || ev.lng == null) return;
        var a = Number(ev.acc);
        if (!a || a <= 0) a = 30;
        applyPos({ lat: ev.lat, lng: ev.lng, acc: a }, "gps");
      });
    }
    var low = DB.powerMode === "low";
    var gen = ++_wtLocGen;
    _wtLocPending = true;
    NP.startLoc({ mode: low ? "low" : "high", interval: low ? 5000 : 2500 }).then(function () {
      if (gen !== _wtLocGen) return;  // 启动途中已被 stopNativeLoc：它已补发 stopLoc，这里不许把状态翻回「定位中」
      _wtLocPending = false;
      _wtLocActive = true;
      $("#btn-gps").textContent = "📡 融合定位中";
      Logger.debug("Baidu location started");
    }).catch(function (e) {
      if (gen !== _wtLocGen) return;
      _wtLocPending = false;
      Logger.warn("Baidu location start failed, fallback to WebView: " + e);
      _wtLocActive = false;
      startBrowserGPS();
    });
    return true;
  } catch (e) { Logger.warn("startNativeLoc: " + e); return false; }
}
function startGPS() {
  stopLoc();
  locMode = "gps";
  // 确保插件已注册（首次启动时 Capacitor 可能尚未注入）
  initBgGeo();
  // v1.1.307：APK 优先走原生百度融合定位（WiFi/基站/GPS 融合，室内可用）
  if (startNativeLoc()) return;
  // ===== 原生 App：优先使用后台地理定位插件（能在后台/锁屏持续定位） =====
  if (window.BackgroundGeolocation) {
    try {
      window.BackgroundGeolocation.addWatcher({
        backgroundTitle: "WorkTime",
        backgroundMessage: "后台定位进行中，进入围栏自动打卡",
        requestPermissions: true,
        stale: false,
        distanceFilter: (DB.powerMode === "low" ? 20 : 5)  // 低功耗放宽移动阈值，标准模式灵敏检测
      }, (location, error) => {
        if (error) {
          Logger.error("BgGeo error:", error);
          if (error.code === "NOT_AUTHORIZED") {
            toast("定位权限未开启，即将打开系统设置", "bad");
            window.BackgroundGeolocation.openSettings();
          }
          return;
        }
        if (location && location.latitude !== undefined) {
          applyPos({ lat: location.latitude, lng: location.longitude, acc: location.accuracy || 15 }, "gps");
        }
      }).then(watcherId => {
        bgGeoWatch = watcherId;
        Logger.debug("BgGeo watcher started:", watcherId);
      }).catch(e => {
        Logger.error("BgGeo start failed:", e);
        startBrowserGPS();
      });
      $("#btn-gps").textContent = "📡 后台定位中";
      toast("已启动后台持续定位，锁定屏幕也能自动签到", "ok");
      return;
    } catch (e) {
      Logger.error("BgGeo init failed:", e);
    }
  }
  // ===== 浏览器回退：普通 watchPosition =====
  startBrowserGPS();
}
function startBrowserGPS() {
  if (!navigator.geolocation) { toast("浏览器不支持定位", "bad"); return; }
  watchId = navigator.geolocation.watchPosition(
    pos => { applyPos({ lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy }, "gps"); },
    err => {
      if (err.code === 1) {
        toast("定位权限未开启，请前往系统设置开启", "bad");
        wtConfirmBox("是否前往系统设置开启定位权限？", { title: "定位权限", ok: "去设置" }).then(function (go) {
          if (go) {
            window.location.href = "intent:#Intent;action=android.settings.APPLICATION_DETAILS_SETTINGS;package=com.worktime.tracker;end";
          }
        });
      } else {
        toast("GPS 失败: " + (err.message || err.code), "bad");
      }
      locMode = null;
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 }  // 提高精度：缩短缓存，延长超时
  );
  $("#btn-gps").textContent = "📡 GPS 中";
}
function startSim() {
  stopLoc();
  locMode = "sim";
  const base = {
    lat: DB.workPlace.lat + (Math.random() - 0.5) * 0.008,
    lng: DB.workPlace.lng + (Math.random() - 0.5) * 0.008,
  };
  applyPos(base, "sim");
  simInt = setInterval(() => {
    if (!lastPos) return;
    applyPos({
      lat: lastPos.lat + (Math.random() - 0.5) * 0.001,
      lng: lastPos.lng + (Math.random() - 0.5) * 0.001,
      acc: 8 + Math.round(Math.random() * 20),
    }, "sim");
  }, 5000);
  $("#btn-gps").textContent = "🎮 模拟中";
}
function stopLoc() {
  stopNativeLoc();
  if (bgGeoWatch !== null) {
    try { window.BackgroundGeolocation.removeWatcher({ id: bgGeoWatch }); } catch(e) {}
    bgGeoWatch = null;
  }
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  if (simInt !== null) { clearInterval(simInt); simInt = null; }
  $("#btn-gps").textContent = "📡 真实GPS";
}
/* v1.1.64：定位精度改进——多采样择优
   原实现拿到一个点就直接采信：Android 常在 GPS 未收敛时先给一个网络定位点（accuracy 100-2000m），
   于是「我的位置」会偏出几十上百米，还会误判围栏。
   现在维护最近 15 秒 / 最多 8 个点的窗口，取 accuracy 最小者作为当前定位。 */
var posWindow = [];
var _lastNudgeAt = 0;
/* 精度不满意时，主动再取一个点（4 秒内最多一次），帮助 GPS 快速收敛 */
function nudgeBetterFix() {
  if (Date.now() - _lastNudgeAt < 4000) return;
  _lastNudgeAt = Date.now();
  try {
    navigator.geolocation.getCurrentPosition(
      function (p) { applyPos({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }, "gps"); },
      function () {},
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  } catch (e) {}
}

function applyPos(pos, mode) {
  const now = Date.now();
  const acc = Number(pos.acc) || 0;
  posWindow.push({ lat: pos.lat, lng: pos.lng, acc: acc, at: now });
  posWindow = posWindow.filter(function (p) { return now - p.at <= 15000; }).slice(-8);

  let best = posWindow[0];
  posWindow.forEach(function (p) {
    if (!best.acc) { if (p.acc) best = p; return; }
    if (p.acc && p.acc < best.acc) best = p;
  });

  /* 门限：低于该精度才用于围栏判断与自动签到；显示始终跟随最优点 */
  const maxAcc = DB.powerMode === "low" ? 120 : 60;
  const trusted = !best.acc || best.acc <= maxAcc;

  lastPos = { lat: best.lat, lng: best.lng, acc: best.acc };
  lastPosAt = now;
  try { if (isInsideFence(lastPos)) noteFenceSeen(lastPos); } catch (e) { _silent("fenceSeen.apply", e); }
  if (mode === "gps") $("#btn-gps").textContent = "📡 GPS 中";
  if (bmap) {
    const bd = wgs84ToBd09Point(best.lat, best.lng);
    /* v1.1.164：只有仍在跟随状态才自动居中；v1.1.165 再加时间窗——
       刚碰过地图的 2.5 秒内一律不居中，防止 touchmove 漏判时又被拉回去 */
    if (mapFollowUser && (Date.now() - lastMapTouch) > 2500) bmap.panTo(bd);
    /* v1.1.325：不再画个人位置的精度圈（BMap.Circle）——只留蓝色光点标记；精度数值仍在状态栏显示 */
  }
  updatePosMarker();
  if (best.acc > 30 && posWindow.length < 4) nudgeBetterFix();
  if (trusted) checkFence(lastPos);
  else Logger.warn("定位精度不足（" + Math.round(best.acc) + "m），暂不用于围栏判断");
  try { smartReminder(); } catch(e) { Logger.error("smartReminder:", e); }
  renderAll();
}
// 后台定时轮询：每 30 秒主动获取一次位置并重新检测围栏，
// 确保进入围栏后即使没有 GPS 移动事件也能及时触发自动签到
let pollTimer = null;
function pollCheckIn() {
  // v45: 只检查围栏自动签到，不再签退
  if (!navigator.geolocation) return;
  if (!DB.workPlace || !DB.autoCheckIn) return;
  // v1.1.307：原生百度融合定位在跑时，直接用它的最新点重判围栏，不再额外唤醒 WebView 定位
  if (_wtLocActive) {
    if (lastPos && Date.now() - lastPosAt < 120000) { try { checkFence(lastPos); } catch (e) {} }
    return;
  }
  navigator.geolocation.getCurrentPosition(
    function (pp) {
      const p = { lat: pp.coords.latitude, lng: pp.coords.longitude, acc: pp.coords.accuracy };
      const maxAccPoll = DB.powerMode === "low" ? 250 : 150;
      if (p.acc && p.acc > maxAccPoll) {
        Logger.warn("轮询定位精度不足，跳过围栏检测:", p.acc, "米");
        return;
      }
      checkFence(p);
    },
    function (err) {
      if (err.code === 1) {
        Logger.warn("轮询定位被拒绝:", err.message);
      }
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
  );
}

function doCheck() {
  /* v1.1.12：签到与签退都必须先过「工作区闸门」。
     原实现里签退是"随处可签"（注释 T2.1），与"未到工作区禁止任何签到记录操作"冲突；
     现在统一按围栏判定：不在工作区就一律不产生记录，并明确告知距工作区多远。 */
  const onDuty = isOnDuty(DB.records);
  const action = onDuty ? "下班签退" : "上班签到";
  const gate = checkRecordGate(action);
  if (!gate.ok) {
    toast(gate.msg, "warn", 6000);
    return;
  }
  const pos = lastPos || {};
  if (!onDuty) {
    const rec = addRecord("in", pos, "manual");
    if (rec) {
      fenceState.lastSign = "in";
      /* v1.1.190：假期里手动签到不拦（这是明确的手动动作，可能就是来加班的），但要当场说清
         「这条不计工时」—— 否则签完看到 0h 会以为是 bug。 */
      const holTip = isHolidayKey(dateKey(new Date())) ? "（今天标为假期，本条不计工时）" : "";
      notify("WorkTime", "上班签到成功（" + fmtTime(rec.time) + "）" + holTip);
      toast("签到成功 · " + fmtTime(rec.time) + holTip, holTip ? "warn" : "ok", holTip ? 6000 : 3000);
      renderAll();
    }
    return;
  }
  const rec = addRecord("out", pos, "manual");
  if (rec) {
    fenceState.lastSign = "out";
    const distTxt = (pos && isFinite(distToWork(pos))) ? " · 距工作点 " + Math.round(distToWork(pos)) + "m" : "";
    notify("WorkTime", "下班签退成功（" + fmtTime(rec.time) + "）");
    toast("签退成功 · " + fmtTime(rec.time) + distTxt, "ok");
    renderAll();
  }
}

