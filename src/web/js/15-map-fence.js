/* ===================== 全局状态 ===================== */
let lastPos = null;
let lastPosAt = 0; // v1.1.9：记录最近一次定位时间，用于判断 lastPos 是否已过期（>30 秒需重新取）
let watchId = null, simInt = null, locMode = null, bgGeoWatch = null;
let mapZoom = 18, mapCenter = { lat: DB.workPlace.lat, lng: DB.workPlace.lng };
let isDragging = false, dragStart = null, mapCenterStart = null;
let curPeriod = "month";
let mapCtx = null, mapW = 0, mapH = 0;

/* ===================== 地理围栏状态 ===================== */
let fenceState = { inside: null, count: 0, lastSign: null, dayKey:
    "" };  // inside:null=未知, true=在围栏内, false=外; count=连续确认次数; lastSign=上次打卡类型"in"/"out"
/* v1.1.190：假期当天自动签到被拦下的次数（控制台 __wtHoliday() 可看，用于自证「拦了没有」） */
var holidayAutoSkipCount = 0;

/* ===================== 工具 ===================== */
const $ = s => document.querySelector(s);
function toast(msg, kind, duration) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast show " + (kind || "ok");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.className = "toast", duration || 2600);
}
function openBMap(lat, lng, title, content) {
  if (lat == null || lng == null) { toast("暂无可用的位置坐标", "warn"); return; }
  const t = encodeURIComponent(title || "");
  const c = encodeURIComponent(content || "");
  const loc = Number(lat).toFixed(6) + "," + Number(lng).toFixed(6);
  const appUrl = "baidumap://map/marker?location=" + loc + "&title=" + t + "&content=" + c + "&src=webapp";
  const webUrl = "https://api.map.baidu.com/marker?location=" + loc + "&title=" + t + "&content=" + c + "&output=html&src=webapp";

  let opened = false;
  const onVis = () => { if (document.hidden || document.visibilityState !== "visible") opened = true; };
  document.addEventListener("visibilitychange", onVis);

  // 通过 location.href 唤起 APP（WebView 中最可靠的方式）
  window.location.href = appUrl;

  // 给 APP 足够启动时间（3秒），超时后再检查页面是否仍在
  setTimeout(() => {
    document.removeEventListener("visibilitychange", onVis);
    if (!opened && !document.hidden && document.visibilityState === "visible") {
      window.open(webUrl, "_blank");
    }
  }, 3000);
}

/* ===================== 地理围栏 ===================== */
function distToWork(pos) {
  if (!pos || !DB.workPlace) return Infinity;
  return haversine(pos.lat, pos.lng, DB.workPlace.lat, DB.workPlace.lng);
}
function isInsideFence(pos) {
  return distToWork(pos) <= (DB.fenceRadius || 200);
}

/* v1.1.12：签到记录统一闸门（未在工作区一律禁止产生记录）
   需求来源：真机反馈——距工作点 3088m（围栏 100m）时仍产生了签到记录，
   且「按班次」模式下该记录直接按整班计薪（11h30m / 100%），等于白拿满勤。

   此前只有「上班签到」在 doCheck 里做了围栏校验，以下三条路径完全不校验：
     1) 下班签退（doCheck 里原注释写明"随处可签"）
     2) addRecord 本身不做任何校验（自动签到 / 手动打卡都汇到这里）
     3) 补录弹窗（add-save）直接把 lat/lng 写成工作地坐标、时间默认当前

   本闸门统一拦截，并额外要求定位「新鲜」——否则几小时前在公司的旧坐标
   会一直通过校验，人在家也能签到。 */
const RECORD_POS_MAX_AGE_MS = 60000;   // 定位最长有效期：60 秒

function checkRecordGate(actionLabel) {
  const label = actionLabel || "签到";
  // 1) 工作地必须已设置，否则无法判定"是否在工作区"
  if (!DB.workPlace || !isFinite(DB.workPlace.lat) || !isFinite(DB.workPlace.lng)) {
    return { ok: false, msg: "工作地点未设置，无法判定是否在工作区，已阻止" + label };
  }
  // 2) 必须有有效定位
  if (!lastPos || lastPos.lat == null || lastPos.lng == null ||
      !isFinite(lastPos.lat) || !isFinite(lastPos.lng)) {
    return { ok: false, msg: "尚未取得有效定位，无法确认在工作区，已阻止" + label };
  }
  // 3) 定位必须新鲜（防止用旧坐标蒙过围栏）
  const ageMs = lastPosAt ? (Date.now() - lastPosAt) : Infinity;
  if (!(ageMs <= RECORD_POS_MAX_AGE_MS)) {
    const ageTxt = isFinite(ageMs) ? Math.round(ageMs / 1000) + " 秒前" : "从未更新";
    return { ok: false, msg: "定位已过期（" + ageTxt + "），请点「GPS」重新定位后再" + label };
  }
  // 4) 必须在围栏半径内
  const radius = DB.fenceRadius || 200;
  const d = distToWork(lastPos);
  if (!(d <= radius)) {
    const dTxt = isFinite(d) ? Math.round(d) + " 米" : "未知";
    return {
      ok: false,
      dist: isFinite(d) ? Math.round(d) : null,
      msg: "未在工作区（" + radius + " 米）内，当前距 " + dTxt + "，已阻止" + label
    };
  }
  return { ok: true, dist: Math.round(d), radius: radius };
}
// v45: 强制签退已废除，函数保留为空避免调用处报错
function forceCheckoutIfDue() {
  // 不再执行签退逻辑。签到记录由 addRecord 统一按设置上班时间记录
}

function checkFence(pos) {
  if (!pos) return;
  /* v1.1.12：把本次参与判定的坐标登记为「当前定位」并刷新时间戳。
     轮询定位 pollCheckIn 是直接拿 getCurrentPosition 的结果调用本函数，
     原先不回写 lastPos/lastPosAt，导致 addRecord 的闸门拿到的可能是几分钟前的旧坐标。
     在入口统一回写，保证"判定用的坐标"与"闸门校验的坐标"是同一个且新鲜。 */
  if (pos.lat != null && pos.lng != null && isFinite(pos.lat) && isFinite(pos.lng)) {
    lastPos = { lat: pos.lat, lng: pos.lng, acc: pos.acc };
    lastPosAt = Date.now();
  }
  const nowIn = isInsideFence(pos);
  if (nowIn && typeof noteFenceSeen === "function") noteFenceSeen(pos);   /* v1.1.265：班次窗口内到过围栏的证据，自动休假判定用 */
  const now = new Date();
  const todayKey = dateKey(now);
  const { startMs, startStr, cfg } = getTodayWorkTimes();
  const nowMs = now.getTime();

  // 跨天重置围栏状态
  if (fenceState.dayKey !== todayKey) {
    fenceState = { inside: null, count: 0, lastSign: null, dayKey: todayKey };
  }

  // === 上班自动签到：在围栏内 + 已到上班时间 + 当天未签到 ===
  if (nowIn) {
    fenceState.count = fenceState.inside === true ? fenceState.count + 1 : 1;
    fenceState.inside = true;
    // T7.2：连续 2 次确认在围栏内才触发签到，避免 GPS 漂移误打卡
    if (DB.autoCheckIn && fenceState.count >= 2 && fenceState.lastSign !== "in") {
      // 休息日（off）时间门限视为全天开放；普通日必须已到上班时间
      const timeOk = cfg.off || nowMs >= startMs;
      if (timeOk) {
        /* v1.1.190：假期当天不自动签到（用户 2026-11-29 定「1要」）。
           假期 ≠ 休息日：休息日是「排班为休，人来了照签」，假期是「这天不算工作日」——
           站在工地里也不该凭空多出一条上班记录（那条记录按假期口径也不计工时，纯属噪音）。
           GPS 每 30 秒进一次这里，所以提示只给一次/天，别刷屏。 */
        if (isHolidayKey(todayKey)) {
          if (fenceState.holidaySkipDay !== todayKey) {
            fenceState.holidaySkipDay = todayKey;
            holidayAutoSkipCount++;
            toast("今天是假期，已跳过自动签到（要上工就去统计页取消假期标记）", "warn", 5000);
            try { Logger.info("auto check-in skipped: holiday " + todayKey); } catch (e0) {}
          }
          return;
        }
        const rec = addRecord("in", pos, locMode === "sim" ? "sim" : "auto");
        if (rec) {
          fenceState.lastSign = "in";
          const extra = cfg.off ? "（休息日上班）" : "";
          notify("WorkTime", "已到达工作地点，自动签到上班" + extra + "（" + fmtTime(rec.time) + "）");
          toast("已到达工作地点，自动签到上班" + extra, "ok");
          renderAll();
        } else {
          fenceState.lastSign = "in";
        }
      }
      // else: 提前到围栏但未到上班时间 → 不签到
    }
  } else {
    fenceState.count = fenceState.inside === false ? fenceState.count + 1 : 1;
    fenceState.inside = false;
  }
}

/* ===================== 智能签到提醒 ===================== */
function smartReminder() {
  // v3：休息日不提醒；签退提醒由定时提醒（T7.3）负责
  const now = new Date();
  const nowMs = now.getTime();
  /* v1.1.189：假期同样不提醒 —— 同一条口径（假期不算工作日），这里弹的是
     「快到上班时间了（07:00），检测到您已在工作地点附近」，与 scheduleTimeReminders 属同一类。 */
  if (isHolidayKey(dateKey(now))) return;
  const { startMs, startStr } = getTodayWorkTimes();
  const inFence = lastPos ? isInsideFence(lastPos) : false;
  
  // 提前10分钟提醒签到（快上班了，在围栏附近）
  if (nowMs >= startMs - 10 * 60000 && nowMs < startMs && inFence) {
    if (!fenceState.remindedStart) {
      fenceState.remindedStart = true;
      notify("智能提醒", "快到上班时间了（" + startStr + "），检测到您已在工作地点附近");
      toast("快到上班时间了，记得打卡", "warn");
    }
  }
}

/* ===================== 地图初始化 ===================== */
/* v1.1.9 D4：原生地图事件绑定 —— 红标拖拽结束后把 BD09 坐标换算成 WGS84 写回本地。
   原生 BaiduMap 插件通过 notifyListeners("workMarkerDragEnd", {lat,lng}) 回传（BD09）。 */
/* v1.1.303：APK 的 window.Capacitor 是 Capacitor 原生桥本体（有 nativePromise / addListener，
   没有 Plugins 注册表、也没有 registerPlugin）——所以 window.Capacitor.Plugins.BaiduMap 一直是 undefined，
   全 App 的原生地图分支与逆地理分支从未执行过（v1.1.302 诊断码 no_plugin 实锤）。
   这里用原生桥直接拼一个同名代理并挂到 Capacitor.Plugins.BaiduMap：
     方法 → Capacitor.nativePromise("BaiduMap", 方法名, 参数)；事件 → Capacitor.addListener("BaiduMap", 事件名, 回调)。
   若运行环境确实提供了 registerPlugin（带 @capacitor/core 的 WebView），则优先走官方代理。 */
var _wtBaiduMapErr = "";
function wtBaiduMap() {
  _wtBaiduMapErr = "";
  try {
    var C = window.Capacitor;
    if (!C) { _wtBaiduMapErr = "no_plugin"; return null; }
    if (C.Plugins && C.Plugins.BaiduMap) return C.Plugins.BaiduMap;
    if (typeof C.registerPlugin === "function") {
      var proxy = C.registerPlugin("BaiduMap");
      C.Plugins = C.Plugins || {};
      C.Plugins.BaiduMap = proxy;
      return proxy;
    }
    if (typeof C.nativePromise !== "function") { _wtBaiduMapErr = "no_bridge"; return null; }
    var METHODS = ["initializeMap", "reverseGeocode", "setMapType", "setCenter", "getMapCenter", "addWorkMarker", "updatePosition", "drawFence", "toggleTraffic", "setMapVisibility", "startLoc", "stopLoc", "locOnce", "destroyMap"];
    var api = {};
    METHODS.forEach(function (m) {
      api[m] = function (data) { return C.nativePromise("BaiduMap", m, data || {}); };
    });
    api.addListener = function (eventName, cb) {
      if (typeof C.addListener === "function") return C.addListener("BaiduMap", eventName, cb);
      return { remove: function () {} };
    };
    api.removeAllListeners = function () {};
    C.Plugins = C.Plugins || {};
    C.Plugins.BaiduMap = api;
    return api;
  } catch (e) { _wtBaiduMapErr = "proxy_throw"; return null; }
}
/* v1.1.306：原生地图渲染开关（回退到自绘离线地图）。
   1.1.303 起原生分支首次真正执行，真机实测：initializeMap / addWorkMarker / drawFence 都 resolve，
   但界面上地图区域是一整块空白灰底（TextureMapView 叠在 WebView 下瓦片没露出来），地图不可用。
   这里把「地图渲染」切回 1.1.303 之前一直用的自绘离线地图；wtBaiduMap() 代理保留，仅给逆地理（设备地区）用。
   原生地图可见性修好后把 WT_NATIVE_MAP_ON 改回 true 即可。 */
var WT_NATIVE_MAP_ON = false;
function wtNativeMapOn() { return !!WT_NATIVE_MAP_ON && !!wtBaiduMap(); }
function bindNativeMapEvents() {
  const NP = wtNativeMapOn() ? wtBaiduMap() : null;
  if (!NP || !NP.addListener || window._wpMapEventsBound) return;
  window._wpMapEventsBound = true;
  function applyNativePoint(bdLat, bdLng, tip) {
    const wgs = bd09ToWgs84(bdLat, bdLng);
    DB.workPlace = { lat: wgs.lat, lng: wgs.lng, name: (DB.workPlace && DB.workPlace.name) || "工作地点" };
    if (!saveDB()) { toast("保存失败：本地存储受限，请用导出备份", "bad"); return; }
    const a = $("#set-lat"), b = $("#set-lng");
    if (a) a.value = wgs.lat.toFixed(6);
    if (b) b.value = wgs.lng.toFixed(6);
    updateMapWorkPlace(wgs.lat, wgs.lng);
    renderAll();
    toast(tip, "ok");
  }
  try {
    NP.addListener("workMarkerDragEnd", function (ev) {
      try {
        if (!ev || typeof ev.lat !== "number" || typeof ev.lng !== "number") return;
        applyNativePoint(ev.lat, ev.lng, "工作地点已更新到拖拽后的位置");
      } catch (e) { Logger.error("drag handler:", e); }
    });
    NP.addListener("mapClick", function (ev) {
      try {
        if (!ev || typeof ev.lat !== "number" || typeof ev.lng !== "number") return;
        const wgs = bd09ToWgs84(ev.lat, ev.lng);
        const d = lastPos ? haversine(lastPos.lat, lastPos.lng, wgs.lat, wgs.lng) : -1;
        const ask = "把工作地点设为这个位置吗？"
          + (d >= 0 ? "\n（距您当前定位约 " + (d >= 1000 ? (d / 1000).toFixed(1) + " 公里" : Math.round(d) + " 米") + "）" : "");
        customConfirm("确认工作地点", ask, "设为工作地").then(function (ok) {
          if (ok) applyNativePoint(ev.lat, ev.lng, "工作地点已设为点击的位置");
        });
      } catch (e) { Logger.error("map click handler:", e); }
    });
  } catch (e) { Logger.warn("bindNativeMapEvents failed:", e); }
}
// v65: 百度地图 Android 原生 SDK（APK端）/ JS API（浏览器端）
function initMap() {
  const isNativeApp = wtNativeMapOn();
  if (isNativeApp) {
    // APK 端：调用原生百度地图 SDK，永不阻塞主线程
    // v1.1.9：DB.workPlace 存的是 WGS84，原生百度 SDK 需要 BD09，这里统一转换（否则整体偏移约 1 公里）
    const bdHome = wgs84ToBd09Obj(DB.workPlace.lat, DB.workPlace.lng);
    try {
      wtBaiduMap().initializeMap({
        config: {
          lat: bdHome.lat,
          lng: bdHome.lng,
          zoom: mapZoom
        }
      }).then(() => {
        // 添加工作点标记和围栏
        return wtBaiduMap().addWorkMarker({
          lat: bdHome.lat,
          lng: bdHome.lng,
          title: DB.workPlace.name || "工作地点"
        });
      }).then(() => {
        return wtBaiduMap().drawFence({
          lat: bdHome.lat,
          lng: bdHome.lng,
          radius: DB.fenceRadius || 200
        });
      }).then(() => {
        // 标记原生地图已就绪
        bmapReady = true;
        bindNativeMapEvents();
        toast("百度地图已加载", "ok");
      }).catch(e => {
        Logger.error("Native map init failed:", e);
        initFallbackMap();
        toast("原生地图初始化失败，已回退到离线地图", "warn");
      });
    } catch (e) {
      Logger.error("Native map init error:", e);
      initFallbackMap();
    }
    return;
  }
  // 浏览器/PWA 端：使用 JS API
  if (!BAIDU_MAP_AK || BAIDU_MAP_AK === "YOUR_AK_HERE") {
    initFallbackMap();
    toast("百度地图 AK 未配置，已回退到自绘地图。请前往 https://lbsyun.baidu.com/apiconsole/key 申请 AK", "warn", 6000);
    return;
  }
  loadBaiduMap();
}

function loadBaiduMap(silent) {
  const s = document.createElement("script");
  s.src = "https://api.map.baidu.com/api?v=3.0&ak=" + encodeURIComponent(BAIDU_MAP_AK) + "&callback=onBMapLoaded";
  let loaded = false;
  s.onload = () => { loaded = true; };
  s.onerror = () => {
    if (!loaded && !bmap) { initFallbackMap(); toast("百度地图加载失败，已回退到自绘地图", "warn", 5000); }
  };
  document.head.appendChild(s);
  // 15秒超时兜底
  setTimeout(() => {
    if (!loaded && !bmap) { initFallbackMap(); toast("地图加载超时，已回退到自绘地图", "warn", 5000); }
  }, 15000);
}
/* v1.1.161：启动动画还在播时先不建地图——瓦片解码 + 覆盖物重绘会和 CSS 动画抢主线程，
   表现就是「入场卡」。这里等启动页消失（最多 6 秒）再初始化；地图脚本此刻已下载完，建图很快。 */
function onBMapLoaded() {
  (function waitSplash(tries) {
    const sp = document.getElementById("app-splash");
    if (sp && tries < 50) {
      setTimeout(function () { waitSplash(tries + 1); }, 120);
      return;
    }
    initBMapNow();
  })(0);
}

function initBMapNow() {
  try {
    bmap = new BMap.Map("map");
    const center = wgs84ToBd09Point(DB.workPlace.lat, DB.workPlace.lng);
    bmap.centerAndZoom(center, mapZoom);
    bmap.enableScrollWheelZoom();
    bmap.enableContinuousZoom();
    bmap.enableInertialDragging();
    /* v1.1.185：视角锁定（禁止拖动）放在 anchorWorkLayer 之后再做 ——
       v1.1.187 教训：它曾因为一行 Logger.info 抛错，把下面的围栏绑定整段带走了。
       凡「非核心」的装饰性设置，一律排在核心绑定之后。 */
    hookMapFollow();   /* v1.1.164：拖动就停止自动跟随 */

    // 瓦片加载检测：3秒内未触发 tilesloaded 则提示排查
    let tileCheckTimer = setTimeout(function() {
      toast("地图底图未加载，可能原因：①百度AK配额用完 ②Referer白名单不匹配 ③网络拦截了地图瓦片。请检查 https://lbsyun.baidu.com/apiconsole/key", "warn",
          8000);
    }, 3000);
    bmap.addEventListener("tilesloaded", function() {
      clearTimeout(tileCheckTimer);
    });

    /* v1.1.168：工作点标记与围栏圈都已从 BMap 覆盖物搬到 DOM 锁图层（ensureRadarOverlay），
       三者共用同一个位移原点；v1.1.170 起统一由 anchorWorkLayer 从 DB.workPlace 取地址 */
    anchorWorkLayer({ pan: false });

    /* v1.1.185：默认把视角锁在工作地点上（禁止拖动）。围栏是地面上的圆，
       地图一走它就必须走 —— 不让地图走，才是「定死」唯一可靠的做法。
       v1.1.187：放到围栏绑定之后再上锁，且函数内部全程 try —— 任何一行日志都不许再
       把建图流程带走（上一版就是这里抛错，地图上圈/三角/扇面全没了）。
       v1.1.188：改成全自动 —— 拖动始终开启（手指按下即可拖），「不漂」由「停手 4 秒自动回中」
       保证；这里传 false 就是「不禁用拖动」，按钮外观由 refreshMapLocateBtn 统一。 */
    applyFenceViewLock(FENCE_AUTO_RELOCK ? false : FENCE_VIEW_LOCK);

    // 同步地图状态
    bmap.addEventListener("moveend", function() {
      const c = bmap.getCenter();
      const wgs = bd09ToWgs84(c.lat, c.lng);
      mapCenter = { lat: wgs.lat, lng: wgs.lng };
    });
    bmap.addEventListener("zoomend", function() {
      mapZoom = bmap.getZoom();

    });
    // 图层切换：底图三选一（标准/卫星/混合）+ 交通路况独立叠加开关
    let trafficLayer = null;
    let baseLayers = [
      { id: "btn-layer-normal", type: BMAP_NORMAL_MAP },
      { id: "btn-layer-sat", type: BMAP_SATELLITE_MAP },
      { id: "btn-layer-hybrid", type: BMAP_HYBRID_MAP }
    ];
    function setBaseLayer(clickId) {
      baseLayers.forEach(function(item) {
        let btn = document.getElementById(item.id);
        if (item.id === clickId) {
          bmap.setMapType(item.type);
          btn.classList.add("active");
        } else {
          btn.classList.remove("active");
        }
      });
    }
    baseLayers.forEach(function(item) {
      let btn = document.getElementById(item.id);
      if (btn) {
        btn.addEventListener("click", function() {
          const isNativeApp = wtNativeMapOn();
          if (isNativeApp) {
            wtBaiduMap().setMapType({ type: item.type === BMAP_SATELLITE_MAP ? "satellite" :
                "normal" })
              .then(() => {
                btn.classList.add("active");
                baseLayers.forEach(function(other) {
                  if (other.id !== item.id) document.getElementById(other.id).classList.remove("active");
                });
                toast(item.id === "btn-layer-sat" ? "卫星地图已开启" : "标准地图已开启", "ok");
              })
              .catch(e => { toast("切换地图失败：" + e.message, "warn"); });
            return;
          }
          // JS API fallback
          if (!bmap) {
            loadBaiduMap(true);
            toast("正在加载在线地图...", "ok");
            return;
          }
          setBaseLayer(item.id);
        });
      }
    });
    document.getElementById("btn-layer-traffic").addEventListener("click", function() {
      const isNativeApp = wtNativeMapOn();
      if (isNativeApp) {
        const willEnable = !this.classList.contains("active");
        wtBaiduMap().toggleTraffic({ enabled: willEnable })
          .then(() => {
            this.classList.toggle("active", willEnable);
            toast(willEnable ? "已开启交通路况" : "已关闭交通路况", "ok");
          })
          .catch(e => { toast("交通路况切换失败：" + e.message, "warn"); });
        return;
      }
      // JS API fallback
      if (!bmap) {
        loadBaiduMap(true);
        toast("正在加载在线地图...", "ok");
        return;
      }
      if (trafficLayer) {
        bmap.removeTileLayer(trafficLayer);
        trafficLayer = null;
        this.classList.remove("active");
        toast("已关闭交通路况");
      } else {
        trafficLayer = new BMap.TrafficLayer();
        bmap.addTileLayer(trafficLayer);
        this.classList.add("active");
        toast("已开启交通路况", "ok");
      }
    });


    bmapReady = true;
    if (lastPos) updatePosMarker();
    renderAll();
  } catch (e) {
    initFallbackMap();
    toast("百度地图初始化失败：" + e.message, "bad");
  }
}
/* v1.1.108：地图标签改「紫金发光」样式——去掉白底直角小方框，
   改深紫渐变 + 金色描边 + 外发光 + 金色文字辉光 */
var LUX_LABEL_STYLE = {
  color: "#FFE9A8",
  fontSize: "12px",
  fontFamily: "sans-serif",
  fontWeight: "600",
  letterSpacing: "0.6px",
  padding: "5px 11px",
  borderRadius: "14px",
  border: "1px solid rgba(247,215,116,0.55)",
  /* 极强通透感：填充压到 30% 左右，靠背景模糊透出地图 */
  background: "linear-gradient(135deg, rgba(76,29,149,0.30) 0%, rgba(45,25,80,0.26) 55%, rgba(120,53,15,0.20) 100%)",
  backdropFilter: "blur(10px) saturate(170%)",
  WebkitBackdropFilter: "blur(10px) saturate(170%)",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(247,215,116,0.18), 0 0 12px rgba(168,85,247,0.55), 0 0 22px rgba(247,215,116,0.28)",
  textShadow: "0 0 8px rgba(247,215,116,0.95)",
  WebkitTextFillColor: "#FFE9A8",
  whiteSpace: "nowrap"
};
/* v1.1.113：位置标签专用——高清天蓝玻璃，比紫金更透 */
var SKY_LABEL_STYLE = {
  color: "#EAF9FF",
  fontSize: "12px",
  fontFamily: "sans-serif",
  fontWeight: "600",
  letterSpacing: "0.6px",
  padding: "5px 11px",
  borderRadius: "14px",
  border: "1px solid rgba(125,211,252,0.58)",
  background: "linear-gradient(135deg, rgba(14,165,233,0.26) 0%, rgba(8,47,73,0.18) 60%, rgba(56,189,248,0.22) 100%)",
  backdropFilter: "blur(12px) saturate(180%)",
  WebkitBackdropFilter: "blur(12px) saturate(180%)",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.38), inset 0 -1px 0 rgba(125,211,252,0.22), 0 0 14px rgba(56,189,248,0.55), 0 0 26px rgba(14,165,233,0.30)",
  textShadow: "0 0 8px rgba(125,211,252,0.95)",
  WebkitTextFillColor: "#EAF9FF",
  whiteSpace: "nowrap"
};
/* v1.1.118：工作地址文字——深色小条，白字，不要气泡尾巴 */
var WORK_TEXT_STYLE = {
  color: "#FFFFFF",
  fontSize: "11px",
  fontFamily: "sans-serif",
  fontWeight: "600",
  letterSpacing: "0.3px",
  padding: "4px 9px",
  borderRadius: "9px",
  border: "1px solid rgba(255,255,255,0.22)",
  background: "rgba(15,23,42,0.74)",
  boxShadow: "0 4px 12px rgba(0,0,0,0.38)",
  WebkitTextFillColor: "#FFFFFF",
  whiteSpace: "nowrap"
};

/* v1.1.114：BMap.Label 的 setStyle 在部分版本会被内部样式覆盖，
   这里再直接把 CSS 写进标签容器，双保险 */
function applyLabelStyle(label, style, noTail) {
  try { label.setStyle(style); } catch (e) {}
  try {
    var el = label.dom || (label.getContainer && label.getContainer()) || null;
    if (!el || !el.style) return;
    /* 倒三角尾巴：只加一次，跟随标签容器（noTail 时不加） */
    try {
      if (!noTail && !el.querySelector(".lux-tail")) {
        var tail = document.createElement("i");
        tail.className = "lux-tail";
        el.appendChild(tail);
      }
    } catch (e4) {}

    for (var k in style) {
      try {
        /* 转成 kebab-case 并用 important 写入——百度自带的 .BMapLabel 规则会压住普通 inline style，
           这正是「背景变了、文字仍是深色」的原因 */
        var prop = k.replace(/[A-Z]/g, function (m) { return "-" + m.toLowerCase(); });
        el.style.setProperty(prop, style[k], "important");
      } catch (e2) {
        try { el.style[k] = style[k]; } catch (e3) {}
      }
    }
  } catch (e) {}
}

function skyLabelStyle(extra) {
  var o = {}, k;
  for (k in SKY_LABEL_STYLE) o[k] = SKY_LABEL_STYLE[k];
  if (extra) for (k in extra) o[k] = extra[k];
  return o;
}

function luxLabelStyle(extra) {
  var o = {}, k;
  for (k in LUX_LABEL_STYLE) o[k] = LUX_LABEL_STYLE[k];
  if (extra) for (k in extra) o[k] = extra[k];
  return o;
}

/* 圆 → 折线路径（64 段），避免 Circle 的填充回退问题 */
function circlePath(center, radiusM) {
  const pts = [];
  const mPerLat = 111320;
  const mPerLng = 111320 * Math.cos(center.lat * Math.PI / 180);
  const N = 128;   /* v1.1.150：段数翻倍，圆边更顺 */
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    pts.push(new BMap.Point(
      center.lng + (radiusM * Math.cos(a)) / mPerLng,
      center.lat + (radiusM * Math.sin(a)) / mPerLat
    ));
  }
  return pts;
}

/* v1.1.147：雷达改为"指针束"——8 条从圆心到边缘的 Polyline，透明度递减形成尾迹；
   内两环与十字线用 Circle / Polyline 画。全部是地图最基础图元，渲染稳定。 */

function radarSectorPath(center, radiusM, startDeg, sweepDeg) {
  const pts = [center];
  const lat = center.lat;
  const mPerLat = 111320;
  const mPerLng = 111320 * Math.cos(lat * Math.PI / 180);
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    const a = (startDeg + sweepDeg * (i / steps)) * Math.PI / 180;
    pts.push(new BMap.Point(
      center.lng + (radiusM * Math.cos(a)) / mPerLng,
      center.lat + (radiusM * Math.sin(a)) / mPerLat
    ));
  }
  return pts;
}

function radarEdgePoint(center, radiusM, deg) {
  const a = deg * Math.PI / 180;
  const mPerLat = 111320;
  const mPerLng = 111320 * Math.cos(center.lat * Math.PI / 180);
  return new BMap.Point(
    center.lng + (radiusM * Math.cos(a)) / mPerLng,
    center.lat + (radiusM * Math.sin(a)) / mPerLat
  );
}

/* ===== v1.1.162：整块扇形（canvas 位图 + 单个 Marker 旋转） =====
   为什么不用 Polygon：本机 WebView 里 BMap.Polygon 不渲染（v1.1.154 已验证）。
   为什么不用一堆线：80 条线每帧各 setPath 一次会把主线程压满（v1.1.161 实测拖不动）。
   现在整片扇形只画一次，之后每帧只改一次旋转角，代价可以忽略。 */
var FAN_SWEEP = 64;

/* 当前缩放下围栏半径对应多少像素（用 SDK 自己的投影换算，最准） */
function radarFanPx(center) {
  try {
    if (!bmap || !center || typeof bmap.pointToPixel !== "function") return 90;
    const p0 = bmap.pointToPixel(center);
    const p1 = bmap.pointToPixel(radarEdgePoint(center, radarRadiusM, 0));
    if (!p0 || !p1) return 90;
    const dx = p0.x - p1.x, dy = p0.y - p1.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    /* v1.1.163：原来这里写了 d > 8 才采用——缩小时真实像素半径本来就会小于 8，
       于是永远回落到 90px，扇面看起来「怎么缩都不变小」。现在只排除非数值 */
    return isFinite(d) ? d : 90;
  } catch (e) { return 90; }
}

/* 把 64° 扇形画进 canvas：扫描线（正东那条亮刃）在最前，尾迹拖在它**后面**
   v1.1.171：原来尾迹画在 0°…+64°（顺时针在前方），而旋转也是顺时针，
   于是看起来尾巴跑在扫描线前面。现在尾迹画在 -64°…0°，越靠近 0° 越亮，
   旋转时就变成「刃领着尾巴走」 */
function buildRadarFanIcon(rpx) {
  const S = Math.min(480, Math.round(rpx * 2 + 6));
  const cv = document.createElement("canvas");
  cv.width = S; cv.height = S;
  const g = cv.getContext("2d");
  const c = S / 2, R = S / 2 - 3;
  const PIECES = 48, SW = FAN_SWEEP / PIECES;
  for (let i = 0; i < PIECES; i++) {
    const a0 = (i * SW - FAN_SWEEP) * Math.PI / 180;
    const a1 = ((i + 1) * SW - FAN_SWEEP) * Math.PI / 180;
    const t = (i + 1) / PIECES;                     /* i 最大 = 紧贴前缘 = 最亮 */
    g.beginPath();
    g.moveTo(c, c);
    g.arc(c, c, R, a0, a1);
    g.closePath();
    g.fillStyle = "rgba(79,184,232," + (0.02 + 0.40 * Math.pow(t, 1.7)).toFixed(3) + ")";
    g.fill();
  }
  /* 前缘亮线，让扫描边有「刃」的实感 */
  g.beginPath(); g.moveTo(c, c); g.lineTo(c + R, c);
  g.lineWidth = 1.6; g.strokeStyle = "rgba(205,240,255,0.97)"; g.stroke();
  return { url: cv.toDataURL("image/png"), size: S };
}

/* 工作点标记：沿用 v1.1.118 的「工地指示牌黄」倒三角 + 内嵌「工」字（同一份 SVG，
   只是从 BMap.Icon 换成 DOM 背景图，这样它才能和圈、扇面共用一个位移原点） */
var WORK_PIN_SVG = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0NCIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDQ0IDQwIj4KPGRlZnM+CjxsaW5lYXJHcmFkaWVudCBpZD0iZyIgeDE9IjAiIHkxPSIwIiB4Mj0iMCIgeTI9IjEiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiMxRTVDNzgiLz4KPHN0b3Agb2Zmc2V0PSIwLjUiIHN0b3AtY29sb3I9IiMxODUwNkEiLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMEMzODUwIi8+CjwvbGluZWFyR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iZ2xvdyIgY3g9IjAuNSIgY3k9IjAuNSIgcj0iMC41Ij4KPHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjRkZGRkZGIiBzdG9wLW9wYWNpdHk9IjAuOCIvPgo8c3RvcCBvZmZzZXQ9IjAuNSIgc3RvcC1jb2xvcj0iI0NERUVGQyIgc3RvcC1vcGFjaXR5PSIwLjM1Ii8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0NERUVGQyIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjwvZGVmcz4KPHBhdGggZD0iTTIyIDM4IEwyLjUgNC41IEg0MS41IFoiIGZpbGw9InVybCgjZykiIHN0cm9rZT0iIzVFQUVEOCIgc3Ryb2tlLXdpZHRoPSIyIiBzdHJva2UtbGluZWpvaW49InJvdW5kIi8+CjxwYXRoIGQ9Ik02IDYuNSBMMjAgMzMiIHN0cm9rZT0iI0RDRTRGMCIgc3Ryb2tlLXdpZHRoPSIxLjQiIHN0cm9rZS1vcGFjaXR5PSIwLjYiIGZpbGw9Im5vbmUiLz4KPGVsbGlwc2UgY3g9IjI4IiBjeT0iMjMiIHJ4PSI5IiByeT0iNiIgZmlsbD0idXJsKCNnbG93KSIvPgo8dGV4dCB4PSIyMiIgeT0iMjEuNSIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZm9udC1mYW1pbHk9InNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTUiIGZvbnQtd2VpZ2h0PSI3MDAiIGZpbGw9IiNEQ0U0RUMiPuW3pTwvdGV4dD4KPC9zdmc+";

function radarFanTransform(deg) {
  /* 位图的前缘固定在正东、尾迹画在顺时针侧；CSS 的 rotate 正角也是顺时针，
     所以直接转同一个角度即可，尾迹自然落在后面 */
  return "rotate(" + deg.toFixed(2) + "deg)";
}

/* 建一次图层
   v1.1.168：结构 = #radar-overlay > #radar-pos >（围栏圈 / 扇面 / 工作点）
   三者的坐标原点都落在 #radar-pos 的 (0,0)，也就是工作地点本身
   v1.1.172：圈与扇面再套一层 #fence-scale，手势期间整组按比例缩放，工作点不缩
   v1.1.179：元素不再插进 .map-wrap，而是交给 FenceLayerOverlay —— 由它 append 进 labelPane，
             进百度的位移树。detached 期间要用 querySelector 取子节点（getElementById 找不到） */
function buildFenceOverlayEl() {
  let ov = document.getElementById("radar-overlay") || radarOverlayEl;
  if (!ov || !ov.querySelector("#radar-pos")) {
    ov = document.createElement("div");
    ov.id = "radar-overlay";
    ov.innerHTML = '<div id="radar-pos">' +
                   '<div id="fence-scale"><div id="fence-ring"></div><div id="radar-fan"></div></div>' +
                   '<div id="work-pin"></div></div>';
  }
  radarOverlayEl = ov;
  radarPosEl = ov.querySelector("#radar-pos");
  radarScaleEl = ov.querySelector("#fence-scale");
  radarRingEl = ov.querySelector("#fence-ring");
  radarFanEl = ov.querySelector("#radar-fan");
  radarPinEl = ov.querySelector("#work-pin");
  if (radarPinEl && !radarPinEl.style.backgroundImage) {
    radarPinEl.style.backgroundImage = "url(" + WORK_PIN_SVG + ")";
  }
  return (radarFanEl && radarPosEl && radarRingEl && radarPinEl && radarScaleEl) ? ov : null;
}

/* 确保「元素已建好 + 已作为 Overlay 挂进地图」 */
function ensureRadarOverlay() {
  const ov = buildFenceOverlayEl();
  if (!ov) return false;
  if (!attachFenceOverlay()) return false;
  return true;
}

/* ================= v1.1.179：围栏层交给地图的位移树 =================
   实测（_p2/probe11.html）：一次 300×200 的平移，
     · 挂在 labelPane 里的探针 → 与瓦片**同时**到达 (315,333)，逐像素一致；
     · 放在 .map-wrap 里的探针 → 仍在原地 (15,133)，只能靠 JS 每帧去追。
   这就是「吸附感」的结构性来源：圈不在百度的位移树里，任何帧间隙都是滞后，间隙一大
   （惯性、掉帧）就是「先落后、再吸过去」。1.1.172~178 一直在同一个不可能 100% 跟住的
   架构里优化最后一帧，所以怎么修都还在。
   改法：把 #radar-overlay 交给 BMap.Overlay 托管、append 进 labelPane。位置只在
   「点变了 / 缩放结束 / 手势结束」时写一次 left/top，平移全程由平移根带走，零 JS。
   坐标约定照抄百度自己摆 Label 的做法（_p2/probe14.html 实测）：left/top 是 pane 的
   本地坐标，即 pointToPixel 减去平移根的累计位移 —— 平移三次，Label 的 left/top 恒为
   345,190 不变，屏幕位置却跟着瓦片走，这就是要复制的行为。 */
var radarOverlayObj = null;
var fenceOverlayCtor = null;

/* BMap 是异步加载的，类定义必须惰性创建（照抄旧代码里 typeof BMap === "undefined" 的守卫习惯） */
function getFenceOverlayCtor() {
  if (fenceOverlayCtor) return fenceOverlayCtor;
  if (typeof BMap === "undefined" || !BMap.Overlay) return null;
  function C(point) {
    this._p = point || null;
    this._el = null;
    this._map = null;
    this._mapEl = null;
    this._lx = null;
    this._ly = null;
  }
  C.prototype = new BMap.Overlay();
  C.prototype.initialize = function (map) {
    this._map = map;
    this._mapEl = document.getElementById("map");
    const el = radarOverlayEl || buildFenceOverlayEl();
    if (!el) return null;
    /* 锚盒固定 0×0，位置全由 left/top 决定 */
    el.style.position = "absolute";
    el.style.left = "0px";
    el.style.top = "0px";
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.width = "0px";
    el.style.height = "0px";
    el.style.overflow = "visible";
    const panes = typeof map.getPanes === "function" ? map.getPanes() : null;
    const pane = panes && (panes.labelPane || panes.markerPane);
    if (pane) pane.appendChild(el);          /* ← 关键：进位移树 */
    this._el = el;
    this._lx = null;
    this._ly = null;
    this.draw();
    return el;
  };
  C.prototype.setPoint = function (p) {
    this._p = p || null;
    this.draw();
  };
  /* 位置唯一的判据：元素「当前屏幕位置」与「目标屏幕位置」的差。
     不读地图内部的平移根、也不自算任何补偿量 —— 目标 = 地图容器原点 + pointToPixel，
     当前 = 元素自己的 getBoundingClientRect，两者相减就是要挪多少。
     这样写有三点好处：① 平移根怎么变都不影响（平移根本身就在 rect 里）；
     ② 幂等 —— 已经对了就差 0，什么都不写；③ 任何一次外部扰动都会在下一次 draw 自愈。
     代价是两次 getBoundingClientRect，但 draw 只在「挂载 / 换点 / 缩放重建 / 手势结束」时调，
     不在帧循环里，量级是每次手势几次，不是每帧。 */
  C.prototype.draw = function () {
    try {
      if (!this._el || !this._map || !this._p) return false;
      if (typeof this._map.pointToPixel !== "function") return false;
      if (this._el.style.display === "none") return false;   /* 隐藏时 rect 全 0，算了会飞 */
      const px = this._map.pointToPixel(this._p);
      if (!px || !isFinite(px.x) || !isFinite(px.y)) return false;
      const m = this._mapEl || document.getElementById("map");
      if (!m) return false;
      const curL = parseFloat(this._el.style.left);
      const curT = parseFloat(this._el.style.top);
      const baseL = isFinite(curL) ? curL : 0;
      const baseT = isFinite(curT) ? curT : 0;
      const mr = m.getBoundingClientRect();
      const er = this._el.getBoundingClientRect();
      let x, y, how;
      if (er && isFinite(er.left) && isFinite(er.top)) {
        /* 主路径：目标屏幕位置 − 当前屏幕位置（v1.1.177 定案） */
        x = Math.round(baseL + ((mr.left + px.x) - er.left));
        y = Math.round(baseT + ((mr.top + px.y) - er.top));
        /* v1.1.184：顺手记下「平移根在屏幕上的原点」= rect − left/top。
           rect 一旦取不到（NaN / 元素被临时摘走），就用这个数把位置算出来 —— 第二套算法，
           不需要读布局，也就不存在「读不到布局就彻底失准」。 */
        this._ox = er.left - baseL;
        this._oy = er.top - baseT;
        how = "rect";
      } else if (isFinite(this._ox) && isFinite(this._oy)) {
        x = Math.round((mr.left + px.x) - this._ox);
        y = Math.round((mr.top + px.y) - this._oy);
        how = "origin";
      } else {
        this._noBase = (this._noBase || 0) + 1;
        return false;
      }
      /* v1.1.184⑤：守卫改成跟「元素当前值」比，而不是「上次写过的值」。
         原来是 `x === this._lx` —— 只要算出来的目标跟上次写的一样就跳过。
         可一旦元素被外部推偏（百度重排、父级换位），目标照样等于上次那个数，
         于是它会一直跳过、永远不纠回来。拿 baseL/baseT（此刻的 left/top）比才是对的：
         没偏就是 0 次写入，偏了才写。这条是「巡检通道」能不能成立的前提。 */
      if (x === baseL && y === baseT) { this._hits = (this._hits || 0) + 1; return false; }
      this._lx = x; this._ly = y;
      this._el.style.left = x + "px";
      this._el.style.top = y + "px";
      this._writes = (this._writes || 0) + 1;
      this._lastHow = how;
      /* v1.1.184 自证通道：写完立刻复量一次残差。
         不重试（重试会和百度的重排叠加，越修越偏，1.1.181 已踩过），只留证据。 */
      try {
        const er2 = this._el.getBoundingClientRect();
        const rx = (mr.left + px.x) - er2.left;
        const ry = (mr.top + px.y) - er2.top;
        this._resid = Math.round(Math.hypot(rx, ry) * 10) / 10;
        if (Math.abs(rx) > 2 || Math.abs(ry) > 2) {
          this._reseat = (this._reseat || 0) + 1;
          Logger.warn("fence-seat 残差 " + rx.toFixed(1) + "," + ry.toFixed(1) + "px（" + how + " 路）");
        }
      } catch (e2) {}
      return true;
    } catch (e) { return false; }
  };
  fenceOverlayCtor = C;
  return fenceOverlayCtor;
}

/* 把图层挂进地图（幂等）。返回是否已就位 */
function attachFenceOverlay() {
  if (radarOverlayObj) return true;
  if (!bmap) return false;
  const C = getFenceOverlayCtor();
  if (!C) return false;
  if (!buildFenceOverlayEl()) return false;
  try {
    const obj = new C(radarCenterBd);
    bmap.addOverlay(obj);
    radarOverlayObj = obj;
    return true;
  } catch (e) {
    radarOverlayObj = null;
    Logger.warn("attachFenceOverlay:", e && e.message);
    return false;
  }
}

/* v1.1.177：不再自算世界像素，也不再有「常量校准」。
   实测（_p2/verify.html，z13–z19 逐级 + 三次 panBy 后）pointToPixel 与百度自己 Marker 的
   DOM 位置误差 **全部 0.0px** —— 这就是 SDK 放置覆盖物用的同一份数，本身就是准的。
   之前那套「getCenter + 墨卡托自算 + 常量校准」错在两处：
   ① 那个常量随缩放级别变（BD09 与标准墨卡托的差不是平移，是尺度差），换一级就偏；
   ② 校准只在 moveend 发生，且差 <2px 不认，于是每次松手都能看见它「滑过去」。
   至于「惯性期 pointToPixel 滞后」—— 真正的原因是当时定位被 `if (radarPaused) return`
   挡在门外（v1.1.176 已把定位提到所有跳帧判断之前），不是投影的问题。 */

/* 只挪位置（拖动、惯性滑动、缩放时每帧都会调）：写 translate3d 而不是 left/top——
   left/top 会触发一次布局+重绘（圈和扇面都得重画），translate3d 只在合成器里平移，
   而且**一次写入三者同时到位**，这就是「动态锁」的实现方式 */
/* v1.1.179：位置不再由这里每帧算。
   现在只做一件事：把「工作点的地理坐标」同步给覆盖物，由它按 pane 本地坐标写一次 left/top。
   平移/惯性期间**不需要调用它** —— 图层在位移树里，跟着瓦片一起走。
   只在「点变了、缩放重建完、手势结束」这三种时刻调。 */
function positionWorkLayer() {
  try {
    if (!radarCenterBd) return false;
    if (!radarOverlayObj) { attachFenceOverlay(); return false; }
    radarOverlayObj.setPoint(radarCenterBd);
    return true;
  } catch (e) { return false; }
}

/* ================= v1.1.184 围栏位置「多通道」自校正 =================
   来历：v1.1.183 只在「缩放级别变了」那一帧补一次位置。这条通道是对的，
   但只要它漏一次（级别跳两级、事件没派发、某一帧 rAF 被系统掐掉），
   圈就会一直停在错的地方，直到下一次缩放 —— 单点依赖，不是保险。

   所以这里做成六条互补的通道，任一条活着就不会累积误差：
     ① 即时：缩放级别变化那一帧补（v1.1.183，在 rAF 的 step 里）
     ② 事件：movestart / zoomstart / zoomend / tilesloaded / moveend 各补一次
     ③ 巡检：rAF 里按节流间隔自己核对（活动期 120ms、静止期 600ms），不依赖任何事件
     ④ 退化：rect 读不到（NaN / 元素被临时摘走）时，用缓存的平移根原点算，
        第二套算法不需要读布局
     ⑤ 自证：每次写完立刻复量残差，> 2px 记 warn（只留证据，不重试 —— 重试会和
        百度的重排叠加，1.1.181 已踩过「越修越偏」）
     ⑥ 窗口：resize / orientationchange / 回到前台 各补一次（卡片尺寸变了、
        软键盘弹出、从后台回来，地图都会重排）

   成本控制：巡检是「节流 + 幂等」，残差 < 0.5px 一个字节都不写；
   静止时 600ms 才读一次布局，等于每秒 1.7 次 getBoundingClientRect，
   与 1.1.163 之前「每帧读布局」不是一回事。 */
var FENCE_AUDIT_BUSY_MS = 120;      /* 手势中 / 刚操作过：120ms 一次 */
var FENCE_AUDIT_IDLE_MS = 600;      /* 完全静止：600ms 一次 */
var FENCE_AUDIT_RECENT_MS = 1500;   /* 多久算「刚操作过」 */
var fenceAuditAt = 0;
var fenceAuditTimer = null;
var fenceAuditStat = { ticks: 0, writes: 0, skips: 0, reentry: 0 };

function fenceAuditDue(now) {
  const busy = mapBusy() || (now - lastMapTouch) < FENCE_AUDIT_RECENT_MS;
  const interval = busy ? FENCE_AUDIT_BUSY_MS : FENCE_AUDIT_IDLE_MS;
  return (now - fenceAuditAt) >= interval;
}

/* 核对一次。幂等：已经对了 draw() 直接返回 false，不写样式。
   返回是否真的挪了 —— 用来统计「这条通道有没有在干活」。 */
function fenceAudit(reason) {
  try {
    if (!bmap || !radarCenterBd || !radarOverlayObj) return false;
    if (!radarOverlayEl || radarOverlayEl.style.display === "none") { fenceAuditStat.skips++; return false; }
    if (!(layerRpx > 0)) { fenceAuditStat.skips++; return false; }
    fenceAuditAt = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
    fenceAuditStat.ticks++;
    const moved = radarOverlayObj.draw();
    if (moved) {
      fenceAuditStat.writes++;
      Logger.warn("fence-audit[" + reason + "] 校正 1 次");
    }
    return moved;
  } catch (e) { return false; }
}

/* 去抖版：事件密集触发时只跑最后一次 */
function scheduleFenceAudit(delay, reason) {
  if (fenceAuditTimer) return;
  fenceAuditTimer = setTimeout(function () {
    fenceAuditTimer = null;
    fenceAudit(reason || "sched");
  }, delay || 160);
}

/* 体检/排查用：控制台敲 __wtFenceAudit() 就能看这六条通道各自干了多少活 */
function fenceAuditReport() {
  const o = radarOverlayObj || {};
  return {
    通道: { 即时: "rAF 缩放分支", 事件: "movestart/zoomstart/zoomend/tilesloaded/moveend", 巡检: "120ms/600ms", 退化: "缓存原点", 自证: "写后复量", 窗口: "resize/orientation/visibility" },
    巡检: { 次数: fenceAuditStat.ticks, 校正: fenceAuditStat.writes, 跳过: fenceAuditStat.skips },
    图层: {
      写入: o._writes || 0, 命中: o._hits || 0, 末次残差: o._resid,
      上次走的路: o._lastHow, 超差次数: o._reseat || 0, 无基准: o._noBase || 0
    },
    zoom: (bmap && bmap.getZoom) ? bmap.getZoom() : null,
    layerZoom: layerZoom,
    state: mapState
  };
}
/* 控制台可查：__wtFenceAudit() 看六条通道各自干了多少活、末次残差几 px */
try { if (typeof window !== "undefined") window.__wtFenceAudit = fenceAuditReport; } catch (e) {}

/* ================= v1.1.178（P0）图层体检 =================
   目的：把「跟不跟手」从主观手感变成可比较的数字，避免再靠猜改算法。
   做法：在同一个地理坐标上再放一个 1×1 的 BMap.Marker（锚点 0,0）当「真值锚点」——
        它就是百度自己认为这个点该在屏幕的哪里。每帧比较它与 #radar-pos 的屏幕坐标。
   指标：
     M1 位置偏差  = 两者屏幕坐标的距离（正负分成 dx/dy，能看出往哪边偏）
     M2 尺寸偏差  = 圈的实际像素直径折算回地面米数，与设定半径的百分比差
     M3 漏帧      = 锚点动了、我的位置却没跟上的帧数（判断「速度慢」的直接证据）
     M5 三点同心  = 圈心 / 扇面中心 / 三角尖端 两两最大距离
   出厂关闭；设置页连点版本号 7 次开启。关闭时不建 Marker、不建面板、不占帧时间。 */
var DIAG_DOT = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
var layerDiagOn = false;
var diagAnchor = null, diagAnchorEl = null, diagPanel = null, diagAnchorBd = null;
var diagSamples = [];
var diagLast = null;
var diagUiAt = 0;
var diagStat = { frames: 0, anchorMoves: 0, missed: 0, m1: 0, m1max: 0, m2: 0, m2max: 0, m5: 0, m5max: 0 };

function layerDiagStored() {
  try { return localStorage.getItem("wt_layer_diag") === "1"; } catch (e) { return false; }
}

function setLayerDiag(on) {
  layerDiagOn = !!on;
  try { localStorage.setItem("wt_layer_diag", on ? "1" : "0"); } catch (e) { _silent("layer-diag", e); }
  if (on) {
    ensureDiagPanel();
    ensureDiagAnchor();
    diagStat = { frames: 0, anchorMoves: 0, missed: 0, m1: 0, m1max: 0, m2: 0, m2max: 0, m5: 0, m5max: 0 };
    diagSamples = [];
    diagLast = null;
    if (diagPanel) diagPanel.classList.add("show");
    layoutWorkLayer();
  } else {
    if (diagPanel) diagPanel.classList.remove("show");
    if (diagAnchor && bmap) { try { bmap.removeOverlay(diagAnchor); } catch (e) {} }
    diagAnchor = null; diagAnchorEl = null; diagAnchorBd = null; diagSamples = []; diagLast = null;
  }
  return layerDiagOn;
}

/* 真值锚点：1×1 图标 + 锚点(0,0) → 它 DOM 的左上角就是该地理点的屏幕坐标 */
function ensureDiagAnchor() {
  try {
    if (!layerDiagOn || !bmap || !radarCenterBd) return false;
    if (!diagAnchor) {
      if (typeof BMap === "undefined" || !BMap.Icon) return false;
      const icon = new BMap.Icon(DIAG_DOT, new BMap.Size(1, 1), { anchor: new BMap.Size(0, 0) });
      diagAnchor = new BMap.Marker(radarCenterBd, { icon: icon, enableClicking: false, raiseOnDrag: false });
      bmap.addOverlay(diagAnchor);
      diagAnchorBd = radarCenterBd;
    }
    /* 换地址后锚点要跟着走 */
    if (diagAnchorBd && (diagAnchorBd.lng !== radarCenterBd.lng || diagAnchorBd.lat !== radarCenterBd.lat)) {
      diagAnchor.setPosition(radarCenterBd);
      diagAnchorBd = radarCenterBd;
    }
    if (!diagAnchorEl || !document.body.contains(diagAnchorEl)) {
      diagAnchorEl = null;
      const imgs = document.querySelectorAll("#map img");
      for (let i = 0; i < imgs.length; i++) {
        if (imgs[i].src && imgs[i].src.indexOf("data:image/gif") === 0) { diagAnchorEl = imgs[i]; break; }
      }
    }
    return !!diagAnchorEl;
  } catch (e) { return false; }
}

function diagMid(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r || (!r.width && !r.height)) return null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r };
}

/* 每帧调一次（只在诊断模式）；不做任何会触发重排的写操作，只读几何 */
function layerDiagTick() {
  if (!layerDiagOn) return;
  try {
    if (!ensureDiagAnchor() || !radarPosEl) return;
    const ar = diagAnchorEl.getBoundingClientRect();
    const pr = radarPosEl.getBoundingClientRect();
    const ax = ar.left, ay = ar.top;          /* 锚点 = 真值 */
    const pxp = pr.left, pyp = pr.top;        /* 我的位移层原点 */
    const dx = pxp - ax, dy = pyp - ay;
    const m1 = Math.sqrt(dx * dx + dy * dy);

    /* M3：锚点这帧动了多少 vs 我动了多少 */
    if (diagLast) {
      const amove = Math.abs(ax - diagLast.ax) + Math.abs(ay - diagLast.ay);
      const mmove = Math.abs(pxp - diagLast.px) + Math.abs(pyp - diagLast.py);
      if (amove > 0.6) {
        diagStat.anchorMoves++;
        if (mmove < amove * 0.6) diagStat.missed++;   /* 该动没动 */
      }
    }
    diagLast = { ax: ax, ay: ay, px: pxp, py: pyp };

    /* M2：圈的实际直径折算回米 */
    let m2 = 0, dia = 0;
    const ringR = radarRingEl ? radarRingEl.getBoundingClientRect() : null;
    const rpx = radarFanPx(radarCenterBd);
    if (ringR && ringR.width > 0 && rpx > 0 && radarRadiusM > 0) {
      dia = ringR.width;
      const mpp = radarRadiusM / rpx;                  /* 米/像素，用 SDK 自己的投影量出来 */
      const measured = (dia / 2 - 1) * mpp;            /* 描边中线半径 → 米 */
      m2 = (measured - radarRadiusM) / radarRadiusM * 100;
    }

    /* M5：三点同心 */
    let m5 = 0;
    const rc = diagMid(radarRingEl), fc = diagMid(radarFanEl);
    let tip = null;
    if (radarPinEl) {
      const q = radarPinEl.getBoundingClientRect();
      if (q.width || q.height) tip = { x: q.left + q.width * (22 / 44), y: q.top + q.height * (38 / 40) };
    }
    const pts = [rc, fc, tip].filter(Boolean);
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const d = Math.sqrt(Math.pow(pts[i].x - pts[j].x, 2) + Math.pow(pts[i].y - pts[j].y, 2));
        if (d > m5) m5 = d;
      }
    }

    diagStat.frames++;
    diagStat.m1 = m1; diagStat.m2 = m2; diagStat.m5 = m5;
    if (m1 > diagStat.m1max) diagStat.m1max = m1;
    if (Math.abs(m2) > Math.abs(diagStat.m2max)) diagStat.m2max = m2;
    if (m5 > diagStat.m5max) diagStat.m5max = m5;

    if (diagSamples.length < 900) {
      diagSamples.push([Date.now(), bmap && bmap.getZoom ? bmap.getZoom() : 0,
        Math.round(dx * 10) / 10, Math.round(dy * 10) / 10, Math.round(dia)]);
    }

    /* 面板刷新降到 ~8fps，避免每帧写 DOM */
    const now = Date.now();
    if (now - diagUiAt > 120) { diagUiAt = now; renderDiagPanel(dx, dy, m1, m2, m5, dia); }
  } catch (e) {}
}

function ensureDiagPanel() {
  if (diagPanel) return diagPanel;
  if (!layerDiagOn) return null;
  const wrap = document.querySelector(".map-wrap");
  if (!wrap) return null;
  const d = document.createElement("div");
  d.id = "layer-diag";
  d.innerHTML =
    '<div class="ld-h">图层体检 v' + APP_VERSION + '</div>' +
    '<div class="ld-row"><span class="ld-k">状态</span><span class="ld-v" id="ld-state">—</span></div>' +
    '<div class="ld-row"><span class="ld-k">M1 位置</span><span class="ld-v" id="ld-m1">—</span></div>' +
    '<div class="ld-row"><span class="ld-k">M2 尺寸</span><span class="ld-v" id="ld-m2">—</span></div>' +
    '<div class="ld-row"><span class="ld-k">M3 漏帧</span><span class="ld-v" id="ld-m3">—</span></div>' +
    '<div class="ld-row"><span class="ld-k">M5 同心</span><span class="ld-v" id="ld-m5">—</span></div>' +
    '<div class="ld-row"><span class="ld-k">M6 校正</span><span class="ld-v" id="ld-m6">—</span></div>' +
    '<div class="ld-btns"><button id="ld-copy">导出</button><button id="ld-off">关闭</button></div>';
  wrap.appendChild(d);
  diagPanel = d;
  const off = d.querySelector("#ld-off"), copy = d.querySelector("#ld-copy");
  if (off) off.addEventListener("click", function () { setLayerDiag(false); toast("图层体检已关闭", "ok", 1800); });
  if (copy) copy.addEventListener("click", function () { layerDiagCopy(); });
  return d;
}

function renderDiagPanel(dx, dy, m1, m2, m5, dia) {
  if (!diagPanel) return;
  const set = function (id, txt, bad) {
    const el = diagPanel.querySelector("#" + id);
    if (el) { el.textContent = txt; el.className = "ld-v" + (bad ? " ld-bad" : ""); }
  };
  set("ld-state", mapState + (bmap && bmap.getZoom ? " · z" + bmap.getZoom() : ""));
  set("ld-m1", (m1 < 0.05 ? "0.0" : m1.toFixed(1)) + "px (" + dx.toFixed(0) + "," + dy.toFixed(0) + ")", m1 > 1);
  set("ld-m2", (m2 >= 0 ? "+" : "") + m2.toFixed(2) + "% / " + Math.round(dia) + "px", Math.abs(m2) > 1);
  set("ld-m3", diagStat.missed + " / " + diagStat.anchorMoves, diagStat.missed > 0);
  set("ld-m5", m5.toFixed(1) + "px", m5 > 1);
  /* v1.1.184 M6：六条校正通道的实绩 —— 巡检次数 / 真挪动次数 / 末次残差 / 走了哪条路。
     「巡检」次数在涨而「校正」不涨 = 位置一直是对的（正常）；
     「校正」持续在涨 = 有东西在不停把它推偏（要查）。 */
  const ao = radarOverlayObj || {};
  set("ld-m6", fenceAuditStat.ticks + "巡/" + fenceAuditStat.writes + "校 · " +
    (isFinite(ao._resid) ? ao._resid.toFixed(1) : "—") + "px · " + (ao._lastHow || "—"),
    fenceAuditStat.writes > 3 || (isFinite(ao._resid) && ao._resid > 2));
}

function layerDiagReport() {
  const L = [];
  L.push("WorkTime 图层体检 · v" + APP_VERSION);
  L.push("时间 " + new Date().toLocaleString());
  L.push("屏幕 " + window.innerWidth + "×" + window.innerHeight + " dpr" + (window.devicePixelRatio || 1));
  L.push("缩放 z" + (bmap && bmap.getZoom ? bmap.getZoom() : "?") + " · 半径 " + radarRadiusM + "m · 状态 " + mapState);
  L.push("峰值 M1 " + diagStat.m1max.toFixed(2) + "px / M2 " + diagStat.m2max.toFixed(2) + "% / M5 " + diagStat.m5max.toFixed(2) + "px");
  L.push("漏帧 " + diagStat.missed + " / 锚点位移帧 " + diagStat.anchorMoves + " / 采样 " + diagStat.frames);
  /* v1.1.184：六条校正通道的实绩，一起导出，方便事后判「到底哪条在兜」 */
  {
    const ao = radarOverlayObj || {};
    L.push("校正通道 巡检 " + fenceAuditStat.ticks + " 次 · 真挪 " + fenceAuditStat.writes +
      " 次 · 跳过 " + fenceAuditStat.skips + " 次");
    L.push("图层写入 " + (ao._writes || 0) + " / 命中 " + (ao._hits || 0) +
      " / 末次残差 " + (isFinite(ao._resid) ? ao._resid.toFixed(1) + "px" : "—") +
      " / 上次路径 " + (ao._lastHow || "—") +
      " / 超差 " + (ao._reseat || 0) + " / 无基准 " + (ao._noBase || 0));
  }
  L.push("");
  L.push("t_ms,z,dx,dy,ringPx");
  for (let i = 0; i < diagSamples.length; i++) L.push(diagSamples[i].join(","));
  return L.join("\n");
}

function layerDiagCopy() {
  const txt = layerDiagReport();
  window.__wtLayerDiagText = txt;
  const ok = function () { toast("体检数据已复制（" + diagSamples.length + " 帧）", "ok", 2200); };
  const fail = function () { toast("剪贴板不可用，已写入 __wtLayerDiagText", "warn", 3000); };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(ok).catch(fail);
      return txt;
    }
  } catch (e) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const done = document.execCommand("copy");
    document.body.removeChild(ta);
    if (done) ok(); else fail();
  } catch (e2) { fail(); }
  return txt;
}

/* 设置页连点版本号 7 次开关（5 次是云端诊断，两者不冲突） */
function installLayerDiagEntry() {
  const v = document.getElementById("app-ver-label");
  if (!v || v.__wtLayerDiagHooked) return;
  v.__wtLayerDiagHooked = true;
  let taps = 0, timer = null;
  v.addEventListener("click", function () {
    taps++; clearTimeout(timer);
    timer = setTimeout(function () { taps = 0; }, 1500);
    if (taps >= 7) {
      taps = 0;
      const on = setLayerDiag(!layerDiagOn);
      toast(on ? "图层体检已开启（再次连点 7 次关闭）" : "图层体检已关闭", "ok", 2400);
    }
  });
}

/* 重建三件套的尺寸与位图（缩放结束、改地址、改半径时调） */
/* v1.1.180：围栏圈的两种画法，优先用地图引擎自己的。
   判据是「地图里真的出现了一个近似正圆、尺寸合理的 svg 路径」。
   实测（_vid/probe33.html）：`addOverlay(Circle)` 之后同步、甚至 400ms 后路径数都还是 0，
   要到下一次地图重绘才出图 —— 所以这里必须轮询，不能一次性判。 */
var fencePollTimer = 0;

function fenceCircleLooksRendered() {
  try {
    const ps = document.querySelectorAll("#map svg path");
    for (let i = 0; i < ps.length; i++) {
      const d = ps[i].getAttribute("d") || "";
      if (d.length < 30) continue;
      const r = ps[i].getBoundingClientRect();
      const w = r.width, h = r.height;
      if (w > 20 && h > 20 && Math.abs(w - h) / Math.max(w, h) < 0.3) return true;
    }
  } catch (e) {}
  return false;
}

function giveUpFenceCircle() {
  try { if (fenceCircle) bmap.removeOverlay(fenceCircle); } catch (e) {}
  fenceCircle = null;
  fenceCircleOk = false;
  if (radarRingEl) radarRingEl.style.display = "";
  Logger.warn("fence: 本机不渲染矢量覆盖物，围栏圈继续用 DOM 绘制");
}

function adoptFenceCircle() {
  try {
    if (!FENCE_ENGINE_CIRCLE) return;      /* v1.1.182：默认走 DOM 单树，圈与三角不可能分家 */
    if (!bmap || !radarCenterBd || !radarRadiusM) return;
    if (fenceCircleOk) {
      if (fenceCircle) {
        fenceCircle.setCenter(radarCenterBd);
        fenceCircle.setRadius(radarRadiusM);
      }
      return;
    }
    if (fenceCircleChecked) return;          /* 已经判过且失败过，不再重试 */
    fenceCircleChecked = true;
    fenceCircle = new BMap.Circle(radarCenterBd, radarRadiusM, {
      strokeColor: "#4FB8E8",
      strokeWeight: 2,
      strokeOpacity: 1,
      fillColor: "#4FB8E8",
      fillOpacity: 0
    });
    bmap.addOverlay(fenceCircle);
    let tries = 0;
    const tick = function () {
      fencePollTimer = 0;
      if (!fenceCircle) return;
      if (fenceCircleLooksRendered()) {
        fenceCircleOk = true;
        if (radarRingEl) radarRingEl.style.display = "none";
        Logger.info("fence: 围栏圈改由 BMap.Circle 绘制，半径 " + radarRadiusM + "m");
        return;
      }
      if (++tries >= 20) { giveUpFenceCircle(); return; }
      fencePollTimer = setTimeout(tick, 300);
    };
    fencePollTimer = setTimeout(tick, 300);
  } catch (e) {
    giveUpFenceCircle();
  }
}

/* ===================== v1.1.181：整圈拟合 =====================
   11-29 截图暴露的不是「圈没对准」，而是「圈装不进卡片」：实测圈心与工作点同心
   （dx 0.7px / 尖端 dy -5.2px），可圈顶越过了地图卡片上沿 45°，看起来只剩一条红弧。
   根因是这张卡的**主角有两个**：围栏锚在「工作地点」，而定位回调里的
   `if (mapFollowUser && ...) bmap.panTo(bd)` 会把视角拽到「我的位置」——
   两点一分家，圈就漂到边上去被裁。

   所以这里把「主角」定死：只要是一次明确的「以工作地点为中心」的时刻
   （建图 / 换地址 / 改半径 / 微调坐标 / 导入恢复 / 点📌），就——
   ① 装不下先降缩放级别（像素半径 ∝ 2^zoom 是墨卡托硬性质，可直接算，不用试）；
   ② 装得下就把工作点摆到卡片的**光学中心**：h/2 + 三角高的一半。三角往上长 38px，
      几何居中反而看着偏上，这也是之前圈顶老被上沿吃到的一个叠加原因；
   ③ 摆正之后关掉自动跟随（mapFollowUser=false）——这张卡此刻讲的是工作地点，
      不该被下一次定位回调拽走。用户点 📍 随时可再开跟随。
   用户自己拖动/捏合之后不再触发（尊重手势），只在上述入口重新拟合。 */
var FENCE_PIN_LIFT = 38;        /* = #work-pin 的 top:-38，三角从圆心往上长这么多 */
var FENCE_FIT_MARGIN = 10;      /* 圈外至少留这么多像素，免得贴着边框像被切 */
var FENCE_FIT_MIN_ZOOM = 12;
var FENCE_FIT_MAX_STEP = 6;
var fenceFitToken = 0;
var fenceFitRetry = 0;

function fitFenceCard(reason, opts) {
  try {
    if (!bmap || !radarCenterBd || !radarRadiusM) return false;
    if (typeof bmap.pointToPixel !== "function" || typeof bmap.getZoom !== "function") return false;
    const mapEl = document.getElementById("map");
    if (!mapEl) return false;
    const w = mapEl.clientWidth, h = mapEl.clientHeight;
    if (!(w > 80) || !(h > 80)) {
      /* 卡片还没布局出来（启动动画/首帧）。重试 3 次就放弃，绝不无限循环 */
      if (fenceFitRetry++ < 3) scheduleFitFenceCard(400);
      else { fenceFitRetry = 0; Logger.warn("fence-fit: 卡片尺寸取不到（" + w + "×" + h + "），放弃拟合"); }
      return false;
    }
    fenceFitRetry = 0;

    const L = FENCE_PIN_LIFT, M = FENCE_FIT_MARGIN;
    const r = radarFanPx(radarCenterBd);
    if (!(r > 0) || !isFinite(r)) return false;

    const needV = 2 * r + L + 2 * M;                   /* 竖直：上方要多让出一个三角 */
    const needH = 2 * r + 2 * M;
    /* v1.1.185：opts.noDowngrade —— 锁定视角后的「缩放回中」只摆位置、不许改用户的缩放级别。
       用户主动放大看路网时把级别缩回去，比圈溢出难受得多。 */
    if ((needV > h || needH > w) && !(opts && opts.noDowngrade)) {
      /* ① 降级：找第一个装得下的级别，一次到位（不逐级试，避免连跳好几下） */
      const z0 = bmap.getZoom();
      const zMin = Math.max(FENCE_FIT_MIN_ZOOM, z0 - FENCE_FIT_MAX_STEP);
      for (let z = z0 - 1; z >= zMin; z--) {
        const r2 = r * Math.pow(2, z - z0);
        if (2 * r2 + L + 2 * M <= h && 2 * r2 + 2 * M <= w) {
          Logger.info("fence-fit[" + (reason || "-") + "]: z" + z0 + " 装不下（需 " +
                      Math.round(needV) + "px 高 / " + h + "px），降到 z" + z +
                      "，半径 " + Math.round(r) + "→" + Math.round(r2) + "px");
          bmap.setZoom(z);
          /* 缩放会触发 zoomend→layoutWorkLayer 重建尺寸；再补一次拟合把光学中心也摆正 */
          const t = ++fenceFitToken;
          setTimeout(function () { if (t === fenceFitToken) fitFenceCard("after-zoom"); }, 420);
          return true;
        }
      }
      const rMin = r * Math.pow(2, zMin - z0);
      Logger.warn("fence-fit[" + (reason || "-") + "]: 降到 z" + zMin + " 仍装不下（需 " +
                  Math.round(2 * rMin + L + 2 * M) + "px > " + h + "px），按最大努力摆放");
    }

    /* ② 光学居中。竖直方向的可摆放区间是 [r+L+M, h-r-M]，而 h/2+L/2 必落在这个区间内，
       恰好把「圈 + 三角」这整块视觉重心的中心放在卡片正中 */
    const cx = w / 2;
    const cy = Math.min(Math.max(h / 2 + L / 2, r + L + M), h - r - M);
    const p = bmap.pointToPixel(radarCenterBd);
    const c = bmap.pointToPixel(bmap.getCenter());
    if (!p || !c) return false;
    const dx = p.x - cx, dy = p.y - cy;
    mapFollowUser = false;      /* 无论是否需要挪，都声明「本卡此刻以工作地点为主角」 */
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return true;

    /* 把「地图中心」挪到让工作点正好落在 (cx, cy) 的那一点。
       百度口径：pointToPixel(P) = P 的世界像素 − 中心的世界像素 + 容器中心，
       所以 getCenter() 的像素恒等于容器中心 c；把中心挪到「旧投影下像素为 c+d」的那一点
       （d = 当前点位置 − 目标位置）之后，工作点的新屏幕位置正好是 p − d = 目标位置。
       符号只需检查一次：点偏上（p.y < cy）时 dy<0，中心像素 y 变小 = 中心北移，
       画面内容整体下移 —— 点因此落到 cy。对。 */
    const applied = (function () {
      try {
        if (typeof bmap.pixelToPoint === "function" && typeof BMap !== "undefined" && BMap.Pixel) {
          const ncenter = bmap.pixelToPoint(new BMap.Pixel(c.x + dx, c.y + dy));
          if (ncenter) { bmap.setCenter(ncenter); return "setCenter"; }
        }
      } catch (e1) {}
      try { if (typeof bmap.panBy === "function") { bmap.panBy(-dx, -dy); return "panBy"; } } catch (e2) {}
      return "";
    })();
    if (!applied) { Logger.warn("fence-fit: 没有可用的居中接口（setCenter/panBy 都不可用）"); return false; }
    /* 自证：写完立刻量一遍。setCenter 在百度 JS 里是立即改状态还是带动画，
       不同版本行为不一致 —— 这里不猜，量出来写进日志，体检面板能看到真实残差。
       刻意**不做自动重试**：万一 setCenter 是动画，重试会与动画叠加，越修越偏。 */
    let residual = NaN;
    try {
      const q = bmap.pointToPixel(radarCenterBd);
      if (q) residual = Math.sqrt((q.x - cx) * (q.x - cx) + (q.y - cy) * (q.y - cy));
    } catch (e3) {}
    Logger.info("fence-fit[" + (reason || "-") + "]: 工作点 (" + Math.round(p.x) + "," + Math.round(p.y) +
                ") → (" + Math.round(cx) + "," + Math.round(cy) + ")，半径 " + Math.round(r) +
                "px，卡片 " + w + "×" + h + "，走 " + applied +
                "，残差 " + (isFinite(residual) ? residual.toFixed(1) : "?") + "px");
    if (isFinite(residual) && residual > 2) {
      Logger.warn("fence-fit: 居中后仍有 " + residual.toFixed(1) + "px 偏差（" + applied + " 未立即生效或被边界钳制）");
    }
    return true;
  } catch (e) {
    Logger.warn("fitFenceCard:", e && e.message);
    return false;
  }
}

/* 延迟版：panTo 有约 300ms 动画、moveend 之后还有 200ms settle，
   过早拟合会和动画互相拉扯。用 token 做去抖——连续改坐标输入框也只拟合最后一次。 */
function scheduleFitFenceCard(delay, opts) {
  const t = ++fenceFitToken;
  setTimeout(function () {
    if (t !== fenceFitToken) return;
    if (mapState !== MAP_IDLE) {          /* 还在手势/惯性里，再等一拍 */
      setTimeout(function () { if (t === fenceFitToken) fitFenceCard("deferred", opts); }, 260);
      return;
    }
    fitFenceCard("deferred", opts);
  }, delay == null ? 320 : delay);
}

/* ===== v1.1.188：全自动——手势一发生就放开，停手 4 秒自动回中并钉住 =====
   用户原话：「不能改为全自动吗？根据我的手动滑动等一系列操作的情况下，
   然后自动解除或锁定围栏」。四个口径由用户当场定：
     ① 一碰地图就解锁（不碰地图时 4 秒后自动锁定）
     ② 停手 4 秒自动回锁并回中
     ③ 回中时保持用户当前的缩放级别（不抢缩放）
     ④ 📍 保留，点它＝立刻回中锁定
   与 v1.1.185 的关键差别：**拖动始终开启**，锁定不再是「禁止拖动」。
   为什么改：1.1.185 的做法是 disableDragging()，手指按下那一刻地图是死的 ——
   要么用户先点 📍 再拖（两步），要么在第一下 touchstart 里 enableDragging 再指望
   百度接住这一次手势（大概率拖不动，等于白按一下）。改成「永远可拖 + 停手自动回中」后，
   手指按下就能拖，一次动作到底；「不漂」改由「停了就自己回来」保证，时间上有界。
   1.1.183/184 已把跟随精度做到残差 0.00px，拖/缩期间圈不再落后，所以放开拖动不会回到
   「圈各走各的」那一版。六条校正通道全部保留，回中只摆位置、不动缩放（noDowngrade）。 */
var FENCE_AUTO_RELOCK = true;      /* 总开关：自动钉住（关掉则回到 1.1.185 的手动锁定） */
var FENCE_AUTO_RELOCK_MS = 4000;   /* 停手多久自动回锁（用户口述「四秒」；改这里即可调） */
var fenceAutoHold = false;         /* true = 用户正在看周边，暂停自动回中 */
var fenceAutoTimer = null;
var placeDlgOpen = false;          /* 选点页打开期间不自动回中 */
var fenceAutoRuns = 0;             /* 进入「看周边」的次数（体检用，别静默失灵） */
var fenceAutoRelocks = 0;          /* 自动回中的次数 */

var FENCE_VIEW_LOCK = true;      /* 手动模式的总开关（FENCE_AUTO_RELOCK=false 时才生效） */
var fenceViewLocked = false;     /* 手动模式的实际状态；自动模式下恒为 false（拖动常开） */

/* 📍 按钮：自动模式下它只有一个含义 —— 立刻回中（不等那 4 秒） */
function refreshMapLocateBtn() {
  try {
    const btn = document.getElementById("map-locate");
    if (!btn) return;
    if (FENCE_AUTO_RELOCK) {
      btn.title = fenceAutoHold ? "回到工作地点（停手 4 秒也会自动回来）" : "回到工作地点";
      btn.textContent = "🎯";
    } else {
      btn.title = fenceViewLocked ? "看我的位置（围栏已锁定）" : "回到工作地点并锁定";
      btn.textContent = fenceViewLocked ? "📍" : "🎯";
    }
  } catch (e) {}
}

/* 用户开始操作地图：暂停自动回中，并开始计 4 秒 */
function holdFenceAuto(reason) {
  if (!FENCE_AUTO_RELOCK) return;
  if (placeDlgOpen) return;          /* 选点页里由用户自己决定，不参与计时 */
  if (!bmap) return;
  mapFollowUser = false;             /* 看周边时别再被定位回调拽走 */
  if (!fenceAutoHold) {
    fenceAutoHold = true;
    refreshMapLocateBtn();
    fenceAutoRuns++;
  }
  scheduleAutoRelock();
}

function scheduleAutoRelock() {
  if (fenceAutoTimer) return;
  if (!FENCE_AUTO_RELOCK || !fenceAutoHold) return;
  fenceAutoTimer = setTimeout(autoRelockTick, 400);
}

/* 每 400ms 自查一次：手势/惯性停了、且停手满 4 秒 → 回中并钉住 */
function autoRelockTick() {
  fenceAutoTimer = null;
  if (!FENCE_AUTO_RELOCK || !fenceAutoHold) return;
  if (placeDlgOpen) { scheduleAutoRelock(); return; }
  if (mapState !== MAP_IDLE) { scheduleAutoRelock(); return; }   /* 还在拖/甩/缩放 */
  if (Date.now() - lastMapTouch < FENCE_AUTO_RELOCK_MS) { scheduleAutoRelock(); return; }
  relockFenceAuto("auto-idle");
}

/* 回锁：只摆位置、不动缩放；幂等（本来就在锁定态就什么都不做） */
function relockFenceAuto(reason) {
  if (fenceAutoTimer) { clearTimeout(fenceAutoTimer); fenceAutoTimer = null; }
  if (!fenceAutoHold) return false;
  fenceAutoHold = false;
  mapFollowUser = false;
  fenceAutoRelocks++;
  refreshMapLocateBtn();
  try { Logger.info("auto-relock: " + (reason || "idle")); } catch (e0) {}
  return fitFenceCard(reason || "auto-relock", { noDowngrade: true });
}

/* 体检口径：控制台敲 __wtAutoLock() 看当前状态与计数 */
try { if (typeof window !== "undefined") window.__wtAutoLock = function () {
  return { 开启: FENCE_AUTO_RELOCK, 停手阈值ms: FENCE_AUTO_RELOCK_MS,
           当前在看周边: fenceAutoHold, 选点页: placeDlgOpen,
           解锁次数: fenceAutoRuns, 回中次数: fenceAutoRelocks,
           距上次触摸ms: Date.now() - lastMapTouch, 地图状态: mapState };
}; } catch (e1) {}

/* v1.1.190：假期口径观测 —— 「今天到底算不算假期、自动签到有没有被拦、原生收到什么开关」
   一次性全摊开。用户报「假期还没打卡/假期怎么打了卡」时，敲一下就知道卡在哪一层。 */
try { if (typeof window !== "undefined") window.__wtAutoLeave = function (dk) {
  dk = dk || dateKey(new Date());
  var out = {
    开关: DB.autoLeaveMiss !== false,
    生效起点: autoLeaveSince(),
    回溯地板日: autoLeaveFloor(),
    自动休假仅当月: dateKey(new Date()).slice(0, 7),
    判定日: dk,
    自动休假: isAutoHoliday(dk),
    显式假期: isExplicitHolidayKey(dk),
    有效假期: isHolidayKey(dk),
    到达证据: !!hasFenceSeen(dk),
    当日记录数: (DB.records || []).filter(function (r) { return r && !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk; }).length,
    班次结束: getWorkTimesForDate(dk).endStr,
    已过下班: Date.now() > getWorkTimesForDate(dk).endMs
  };
  console.log(out);
  return out;
};
window.__wtHoliday = function () {
  try {
    const dk = dateKey(new Date());
    const cfg = dayConfigOf(dk);
    return {
      今天: dk, 是否假期: isHolidayKey(dk), 休息日: !!cfg.off,
      自动签到开关: DB.autoCheckIn !== false,
      原生收到的autoCheckIn: DB.autoCheckIn !== false && !isHolidayKey(dk),
      假期拦下自动签到次数: holidayAutoSkipCount,
      假期总数: effectiveHolSet().size,
    自动休假数: Array.from(effectiveHolSet()).filter(function (dk) { return !holSet().has(dk); }).length,
      通知: "1001=上班前15分钟 1002=到点签退（假期两条都不排）"
    };
  } catch (e) { return { 读取出错: String(e) }; }
}; } catch (e2) {}

function applyFenceViewLock(on) {
  if (!bmap) return false;
  const want = on !== false;
  try {
    if (want) {
      if (typeof bmap.disableDragging === "function") bmap.disableDragging();
    } else {
      if (typeof bmap.enableDragging === "function") bmap.enableDragging();
      if (typeof bmap.enableInertialDragging === "function") bmap.enableInertialDragging();
    }
  } catch (e) {
    Logger.warn("fence-lock:", e && e.message);
    return false;
  }
  fenceViewLocked = want;
  /* v1.1.188：按钮外观统一由 refreshMapLocateBtn 决定（自动模式下恒为 🎯＝立刻回中）。
     装饰性更新一律包 try —— 它不该有能力打断「锁定」这个核心动作。 */
  try { refreshMapLocateBtn(); } catch (e2) {}
  /* v1.1.187：日志也包进 try —— 它曾经因为 Logger.info 不存在抛 TypeError，
     把 initBMapNow 的后续步骤（anchorWorkLayer）整段打断。日志永远不许影响主流程。 */
  try { Logger.info("fence-lock: " + (want ? "已锁定视角（禁用拖动，缩放后回中）" : "已解锁（可自由拖动）")); } catch (e3) {}
  return true;
}

/* 缩放结束后回中：只摆位置、不动缩放级别（见 fitFenceCard 的 noDowngrade）。
   v1.1.188：自动模式下「用户正在看周边（fenceAutoHold）」或选点页打开时不回中 ——
   否则刚放大看清楚就被拽回去；这两段时间交给停手 4 秒那条计时。 */
function recenterFenceOnWork(reason) {
  if (FENCE_AUTO_RELOCK) {
    if (fenceAutoHold || placeDlgOpen) return false;
  } else {
    if (!FENCE_VIEW_LOCK || !fenceViewLocked) return false;
  }
  if (!bmap || !radarCenterBd) return false;
  if (mapState !== MAP_IDLE) {
    /* 手势/惯性还没停，等一拍再说（settle 之后还会再叫一次） */
    scheduleFitFenceCard(220, { noDowngrade: true });
    return true;
  }
  return fitFenceCard(reason || "lock-recenter", { noDowngrade: true });
}

function layoutWorkLayer() {
  try {
    if (!bmap || !radarCenterBd || !ensureRadarOverlay()) return;
    if (typeof bmap.pointToPixel !== "function") return;
    const rpx = radarFanPx(radarCenterBd);
    if (!isFinite(rpx) || rpx <= 0) { radarOverlayEl.style.display = "none"; return; }

    /* v1.1.172：围栏圈改用 CSS 边框——直径 = 2×真实半径，**不封顶**，
       任何缩放级别都精确对应设置的米数（此前位图封在 480px，放大到一定程度圈就不再长了，
       看起来就是「围栏不跟地图一起缩放」） */
    /* v1.1.177：边框是 box-sizing:border-box，2px 的描边整个落在盒内，描边**中线**在 d/2-1。
       要让中线的半径精确等于设定半径，盒子直径取 2r+2 —— 之前是 2r，整圈系统性地内缩 1px
       （半径 100px 时偏 1%，半径 30px 时偏 3.3%，小圈尤其明显）。 */
    const d = Math.max(6, Math.round(rpx * 2 + 2));
    radarRingEl.style.width = d + "px";
    radarRingEl.style.height = d + "px";
    radarRingEl.style.left = (-d / 2) + "px";
    radarRingEl.style.top = (-d / 2) + "px";

    /* v1.1.180：尺寸照旧按 DOM 算（作为兜底），同时让地图引擎画一份；
       只要判出引擎那份真的出图了，上面这个 DOM 圈就被隐藏，由 SDK 接管。 */
    adoptFenceCircle();
    if (fenceCircleOk) radarRingEl.style.display = "none";

    /* 扇面：位图仍封顶 480（省内存），但**元素按真实直径**、靠 background-size 拉伸，
       所以放大时扇面也跟着长，不会停在 237px 半径 */
    const fanPx = Math.max(6, Math.round(rpx * 2 + 6));
    const icon = buildRadarFanIcon(rpx);
    const fr = fanPx / 2;
    radarFanSize = fanPx;
    radarFanEl.style.width = fanPx + "px";
    radarFanEl.style.height = fanPx + "px";
    radarFanEl.style.left = (-fr) + "px";
    radarFanEl.style.top = (-fr) + "px";
    radarFanEl.style.backgroundImage = "url(" + icon.url + ")";

    /* 工作点每轮重建都补一次背景——万一某次建层时被跳过，也不会出现「三角不见了」 */
    if (radarPinEl && !radarPinEl.style.backgroundImage) {
      radarPinEl.style.backgroundImage = "url(" + WORK_PIN_SVG + ")";
    }

    /* 记下这一轮是按多大像素半径、在哪个缩放级别建的 */
    layerRpx = rpx;
    lastScaleK = 1;
    layerZoom = (typeof bmap.getZoom === "function") ? bmap.getZoom() : null;
    lastZoomSeen = layerZoom;
    zoomStableFrames = 0;
    if (radarScaleEl) radarScaleEl.style.transform = "";
    /* v1.1.179：尺寸变了，锚点位置不用重算（点没动），但仍让覆盖物自己重画一次，
       顺便把 _lx/_ly 守卫清掉，避免「尺寸变了但位置值相同」被当成没变化 */
    if (radarOverlayObj) { radarOverlayObj._lx = null; radarOverlayObj._ly = null; }

    /* v1.1.179：先显示再定位 —— draw() 在 display:none 时直接返回（隐藏元素的 rect 全 0，算了会飞） */
    radarOverlayEl.style.display = "block";
    radarOverlayEl.style.opacity = "1";
    positionWorkLayer();
  } catch (e) { Logger.warn("layoutWorkLayer:", e && e.message); }
}

/* 兼容旧引用：v1.1.170 起统一由 anchorWorkLayer 取 DB.workPlace，这里只做转发 */
function refreshFenceRadar(lat, lng) {
  return anchorWorkLayer({ pan: false });
}

/* v1.1.164：用户一开始拖动/缩放地图，就停止自动跟随定位，
   否则每次定位回调的 panTo 都会把视角拽回当前位置 */
function hookMapFollow() {
  if (mapFollowHooked) return;
  const el = document.getElementById("map");
  if (!el) return;
  mapFollowHooked = true;
  const inside = function (t) { return !!(el && t && (t === el || el.contains(t))); };
  /* v1.1.165：挂到 document 的**捕获阶段**。百度地图会在自己的 touchstart/touchmove 里
     stopPropagation 阻止页面滚动，导致挂在 #map 上的冒泡监听根本收不到——之前就是这个原因，
     拖动没能关掉跟随，定位回调照样把视角拉回去。捕获阶段先于它执行，拦得住。 */
  document.addEventListener("touchmove", function (e) {
    if (inside(e.target)) { mapFollowUser = false; lastMapTouch = Date.now(); holdFenceAuto("touchmove"); }
  }, { capture: true, passive: true });
  document.addEventListener("touchstart", function (e) {
    if (inside(e.target)) {
      dragStartAt = Date.now(); lastMapTouch = Date.now();
      holdFenceAuto("touchstart");     /* v1.1.188：一碰地图就放开，停手 4 秒再回来 */
    }
  }, { capture: true, passive: true });
  document.addEventListener("touchend", function (e) {
    if (inside(e.target)) { dragStartAt = 0; lastMapTouch = Date.now(); }
  }, { capture: true, passive: true });
  document.addEventListener("wheel", function (e) {
    if (inside(e.target)) { mapFollowUser = false; lastMapTouch = Date.now(); holdFenceAuto("wheel"); }
  }, { capture: true, passive: true });
  let dragging = false;
  document.addEventListener("mousedown", function (e) {
    if (inside(e.target)) { dragging = true; lastMapTouch = Date.now(); holdFenceAuto("mousedown"); }
  }, true);
  document.addEventListener("mouseup", function () { dragging = false; }, true);
  document.addEventListener("mousemove", function (e) {
    if (dragging && inside(e.target)) { mapFollowUser = false; lastMapTouch = Date.now(); }
  }, true);
}

function stopFenceRadar() {
  if (radarTimer) { clearInterval(radarTimer); radarTimer = null; }
  if (radarRebuildTimer) { clearTimeout(radarRebuildTimer); radarRebuildTimer = null; }
  if (radarFanMarker) { try { bmap.removeOverlay(radarFanMarker); } catch (e) {} radarFanMarker = null; }
  /* v1.1.179：覆盖物要从地图上摘掉（Baidu 会把元素从 pane 里移除），但元素本身留着，
     下次 attachFenceOverlay 会把它重新挂回去 —— 里面的圈/扇面/工作点不必重建 */
  if (radarOverlayObj) { try { bmap.removeOverlay(radarOverlayObj); } catch (e) {} radarOverlayObj = null; }
  /* v1.1.180：引擎画的围栏圈也要摘掉；自检结论（这台设备渲不渲染矢量覆盖物）保留，
     不必每次重判 */
  if (fenceCircle) { try { bmap.removeOverlay(fenceCircle); } catch (e) {} fenceCircle = null; }
  if (radarOverlayEl) radarOverlayEl.style.display = "none";
  radarSweep.forEach(function (o) { try { bmap.removeOverlay(o.line); } catch (e) {} });
  radarGuides.forEach(function (o) { try { bmap.removeOverlay(o); } catch (e) {} });
  radarSweep = []; radarGuides = [];
}

function startFenceRadar(center) {
  try {
    stopFenceRadar();
    if (!bmap || !center) return;
    radarCenterBd = center;
    radarRadiusM = DB.fenceRadius || 200;
    const R = radarRadiusM;

    /* v1.1.160：去掉 0.75R 内圈——用户要求只留外圈，内圈会和扫描扇形抢视线 */

    /* v1.1.168：围栏圈 / 扇面 / 工作点 一起建、一起定位 */
    layoutWorkLayer();

    /* v1.1.166：手势期间暂停旋转（省帧）；v1.1.167 拖动时只写 translate3d，纯合成器平移，
       地图和扇面都不重绘。手势一结束再按新中心/缩放重建位图 */
    if (!radarGestureHooked && bmap) {
      radarGestureHooked = true;
      /* v1.1.178（P3）：状态由事件单一驱动，见 setMapState / mapBusy */
      bmap.addEventListener("movestart", function () { setMapState(MAP_PAN); });
      /* 缩放手势没有逐帧事件，尺寸没法跟着变，所以直接淡出，避免看到「圈卡在原地」
         的错位；zoomend 重建完再淡回来（120ms 过渡，肉眼看是收一下又出来） */
      bmap.addEventListener("zoomstart", function () { setMapState(MAP_ZOOM); });
      /* v1.1.179：不再监听 moving 逐帧摆位置 —— 图层已在百度的位移树里，平移期间不需要任何 JS */
      bmap.addEventListener("moveend", function () {
        if (radarRebuildTimer) { clearTimeout(radarRebuildTimer); radarRebuildTimer = null; }
        /* v1.1.171：拖动结束只校一次位置，不再重建位图——
           平移不改尺寸，重建两张 canvas + toDataURL 反而会在每次松手时卡一下 */
        if (radarOverlayEl) radarOverlayEl.style.opacity = "1";
        /* v1.1.179：手势结束再对一次账。正常情况下这一步什么都不改（位置早就对了）；
           它兜的是「平移根在松手时归零」这种情况 —— 本地坐标的基准变了，必须重写一次。 */
        positionWorkLayer();
        setMapState(MAP_SETTLE);
        if (mapSettleTimer) clearTimeout(mapSettleTimer);
        mapSettleTimer = setTimeout(function () {
          mapSettleTimer = null;
          if (mapState === MAP_SETTLE) setMapState(MAP_IDLE);
          /* v1.1.184②：惯性彻底停了再对一次账（惯性期间百度仍在挪瓦片） */
          scheduleFenceAudit(60, "settle");
        }, 200);
      });
      bmap.addEventListener("zoomend", function () {
        if (radarRebuildTimer) clearTimeout(radarRebuildTimer);
        setMapState(MAP_SETTLE);
        radarRebuildTimer = setTimeout(function () {
          radarRebuildTimer = null;
          layoutWorkLayer();
          setMapState(MAP_IDLE);
          /* v1.1.184②：重建之后瓦片可能还没齐，再核一次（tilesloaded 那条也会兜） */
          scheduleFenceAudit(60, "rebuilt");
          /* v1.1.185：锁定视角时，缩放一停就把工作点摆回卡片光学中心。
             缩放锚点可能是双击点/捏合中心，不回中的话圈会离线心、甚至被裁到边上。 */
          recenterFenceOnWork("zoom-rebuilt");
        }, 120);
      });
      /* v1.1.184② 事件通道：除「级别变化那一帧」之外，凡是地图可能重排的时刻都补一次。
         都走 scheduleFenceAudit 去抖，事件密集时只跑最后一次，成本可忽略。 */
      bmap.addEventListener("zoomstart", function () { scheduleFenceAudit(80, "zoomstart"); });
      bmap.addEventListener("movestart", function () { scheduleFenceAudit(80, "movestart"); });
      /* tilesloaded = 瓦片真的落位了，是「地图这一轮重排完成」最强的信号；
         zoomend 后 120ms 才重建，而瓦片可能更晚才齐 —— 这条专门兜「重建时布局还没稳」。 */
      bmap.addEventListener("tilesloaded", function () { scheduleFenceAudit(60, "tilesloaded"); });
    }
    /* v1.1.184⑥ 窗口通道：卡片尺寸变了 / 旋转屏幕 / 软键盘弹出 / 从后台回来，
       地图都会重排，位置基准跟着变。这些事件百度不会通知我们，只能自己接。 */
    if (!radarWindowHooked && typeof window !== "undefined") {
      radarWindowHooked = true;
      try {
        window.addEventListener("resize", function () { scheduleFenceAudit(220, "resize"); });
        window.addEventListener("orientationchange", function () { scheduleFenceAudit(320, "orientation"); });
        document.addEventListener("visibilitychange", function () {
          if (!document.hidden) scheduleFenceAudit(180, "visible");
        });
      } catch (e) {}
    }
    /* v1.1.163：地图滚出视口就停转（用观察者，不读布局） */
    if (!radarViewHooked && typeof window !== "undefined" && window.IntersectionObserver) {
      try {
        const mapEl = document.getElementById("map");
        if (mapEl) {
          radarViewHooked = true;
          new IntersectionObserver(function (es) {
            radarInView = !!(es && es[0] && es[0].isIntersecting);
          }, { threshold: 0 }).observe(mapEl);
        }
      } catch (e) {}
    }

    radarAngleDeg = 0;
    radarFanAngle = 0;
    /* v1.1.178（P3）：改地址/改半径重入时把状态机复位，别让上一次手势的状态残留 */
    if (mapSettleTimer) { clearTimeout(mapSettleTimer); mapSettleTimer = null; }
    setMapState(MAP_IDLE);
    /* v1.1.166：rAF + CSS transform。转的是普通 DOM，走合成器，不碰百度地图；
       帧率跟着屏幕走（60fps 也不额外花钱），比 setInterval 更稳，也省电（不可见时直接 return） */
    if (radarTimer) { clearInterval(radarTimer); radarTimer = null; }
    if (!radarRafId) {
      const step = function () {
        radarRafId = requestAnimationFrame(step);
        /* v1.1.179：这里**不再**每帧写位置。
           围栏层挂在百度的 labelPane 里，平移由位移树带走（probe11 实测：与瓦片逐像素同步）。
           以前每帧摆一次位置，本质是在一个不可能 100% 跟住的架构里补最后一帧 ——
           帧一掉、惯性一来，补不到位就变成「先落后、再吸过去」。
           现在 rAF 只负责两件纯视觉的事：扇面旋转（合成器）与诊断采样。 */
        /* v1.1.178（P0）：诊断模式才采样；关闭时这一行等价于一次布尔判断 */
        if (layerDiagOn) layerDiagTick();
        if (document.hidden || !radarInView || !radarFanEl) return;
        if (radarOverlayEl && radarOverlayEl.style.display === "none") return;
        /* v1.1.184③ 巡检通道：不依赖任何事件，按节流间隔自己核对一次位置。
           排在缩放分支之前是有意的：两条都用「目标 − 当前」的绝对值，谁先谁后结果一样；
           巡检先跑一次，下面缩放分支再调 positionWorkLayer() 时残差已是 0，
           draw() 直接返回、不写样式，不会因为两条通道同时活着而写两遍。
           活动期 120ms 一次、静止期 600ms 一次（见 FENCE_AUDIT_*）。 */
        {
          const nowMs = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
          if (fenceAuditDue(nowMs)) fenceAudit("tick");
        }
        /* v1.1.174：用「地图当前缩放级别」算比例，不再依赖 zoomstart/zoomend 事件。
           像素半径 ∝ 2^zoom，所以 k = 2^(当前级别 − 建模级别) 就是精确的等比系数。
           拖动时 zoom 恒定 → k 恒为 1 → 既不写样式也不会因为浮点噪声抖动；
           缩放时 zoom 一动手就跟着动，不管缩放是捏合、双击还是 +/- 按钮，
           也不管浏览器有没有派发 zoomstart。
           停手（级别连续 12 帧不变）后按新尺寸重建一次位图，把清晰度和 k 归 1 收回来。 */
        if (radarScaleEl && layerRpx > 0 && layerZoom !== null && typeof bmap.getZoom === "function") {
          const z = bmap.getZoom();
          if (isFinite(z) && z !== layerZoom) {
            const k = Math.pow(2, z - layerZoom);
            if (Math.abs(k - lastScaleK) > 0.002) {
              lastScaleK = k;
              radarScaleEl.style.transform = "scale(" + k.toFixed(4) + ")";
              /* v1.1.183（根因）：缩放只补尺寸是不够的 —— 位置也得补。
                 实测（_vid14/probe6.cjs，真地图 + 真 pointToPixel）：
                    z16→17 位置错 (25,−19) = 31.4px
                    z17→18 位置错 (50,−39) = 63.4px
                    z18→19 位置错 (100,−79) = 127.4px
                 误差 = (k−1) × 离缩放锚点的距离，**随缩放级别线性翻倍**。
                 原因：缩放时百度只把瓦片按新级别重摆（256px 一张、换图 + opacity 淡入，
                 全程没有任何 CSS scale，见 probe4/probe5），
                 **labelPane 子元素的 left/top 不会被重算**；我们的圈写一次就不管了，
                 于是中心停在旧 pane 坐标上，直到 zoomend 后 120ms 的 layoutWorkLayer 才被吸回去。
                 看起来就是「圈从工作地址上滑开、松手又跳回来」= 用户说的「在工作地址上面跳」。
                 补法就用 draw() 现成的判据（目标屏幕位置 − 当前屏幕位置），一次写入、幂等；
                 只需要在「级别真的变了」这一帧补，不在帧循环里常驻。 */
              positionWorkLayer();
            }
            if (z === lastZoomSeen) {
              zoomStableFrames++;
              if (zoomStableFrames >= 12 && !radarRebuildTimer) {
                zoomStableFrames = 0;
                layoutWorkLayer();     /* 重建后 layerZoom = z，本分支自然不再成立 */
              }
            } else {
              lastZoomSeen = z;
              zoomStableFrames = 0;
            }
          }
        }
        if (mapBusy()) return;                             /* 手势期间只跟位置与缩放，不转 */
        radarFanAngle = (radarFanAngle + 0.85) % 360;      /* 0.85°/帧 ≈ 51°/秒 */
        radarFanEl.style.transform = radarFanTransform(radarFanAngle);
      };
      radarRafId = requestAnimationFrame(step);
    }
    /* v1.1.178（P0）：上次开着体检就继续开，省得每次重启都要连点 7 次 */
    if (!layerDiagOn && layerDiagStored()) setLayerDiag(true);
  } catch (e) { Logger.warn("radar:", e && e.message); }
}

function updateWorkLabel() {
  /* v1.1.119：地址文字移到地图卡片上方的工作地址条，不再画在地图上 */
  const el = document.getElementById("work-addr-txt");
  const name = (DB.workPlace && DB.workPlace.name) ? DB.workPlace.name : "未设置";
  if (el) el.textContent = "工作地址 · " + name;
  if (workMarker) { try { workMarker.setLabel(null); } catch (e) {} }

}
function updatePosMarker() {
  const isNativeApp = wtNativeMapOn();
  if (isNativeApp) {
    if (!lastPos) return;
    try {
      // v1.1.9：lastPos 是 WGS84，原生 SDK 需要 BD09
      const bd = wgs84ToBd09Obj(lastPos.lat, lastPos.lng);
      var _up = wtBaiduMap().updatePosition({
        lat: bd.lat,
        lng: bd.lng,
        accuracy: lastPos.acc || 0
      });
      if (_up && typeof _up.catch === "function") _up.catch(function () {});
    } catch (e) {
      Logger.error("Native updatePosition error:", e);
    }
    return;
  }
  // JS API fallback
  if (!bmap || !lastPos) return;
  const bd = wgs84ToBd09Point(lastPos.lat, lastPos.lng);
  if (!posMarker) {
    const greenIcon = new BMap.Icon(
      "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0Ij48Y2lyY2xlIGN4PSIxMiIgY3k9IjEyIiByPSIxMSIgZmlsbD0iIzM4QkRGMiIgZmlsbC1vcGFjaXR5PSIwLjI4Ii8+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iNyIgZmlsbD0iIzM4QkRGMiIgZmlsbC1vcGFjaXR5PSIwLjU1Ii8+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iNCIgZmlsbD0iI0VBRjlGRiIgc3Ryb2tlPSIjN0RENUZDIiBzdHJva2Utd2lkdGg9IjEuNSIvPjwvc3ZnPg==",
      new BMap.Size(24, 24),
      { anchor: new BMap.Size(12, 12) }
    );
    posMarker = new BMap.Marker(bd, { icon: greenIcon });
    bmap.addOverlay(posMarker);
    /* v1.1.118：位置标记不再带文字，只保留蓝色光点 */
  } else {
    posMarker.setPosition(bd);
  }
  /* v1.1.325：按用户要求，个人位置只保留蓝色光点标记，不再在它周围画精度圈（浅蓝圆边） */
}

/* ===================== 自绘 Canvas 地图（Fallback）==================== */
function initFallbackMap() {
  // APK 环境下延迟到 DOM 就绪后再初始化 canvas
  if (document.readyState !== "complete" && document.readyState !== "interactive") {
    document.addEventListener("DOMContentLoaded", initFallbackMap);
    return;
  }
  const mapEl = $("#map");
  if (!mapEl) { Logger.error("initFallbackMap: #map not found"); return; }
  mapEl.innerHTML = "";
  const canvas = document.createElement("canvas");
  canvas.id = "fallback-map-canvas";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  mapEl.appendChild(canvas);
  const dpr = window.devicePixelRatio || 1;
  const rect = mapEl.getBoundingClientRect();
  mapW = Math.max(1, Math.floor(rect.width || 300));
  mapH = Math.max(1, Math.floor(rect.height || 200));
  canvas.width = mapW * dpr;
  canvas.height = mapH * dpr;
  mapCtx = canvas.getContext("2d");
  if (!mapCtx) { toast("地图初始化失败：浏览器不支持 Canvas", "bad"); return; }
  mapCenter = { lat: DB.workPlace.lat, lng: DB.workPlace.lng };
  bmapReady = true;
  drawMap();
  /* v1.1.357：地标玻璃高光缓慢流动——rAF 循环按 30fps 节流重绘；
     圆环位置固定（rPx 只由固定 200 米 + 缩放级别决定），不旋转不缩放 */
  if (!window.__wtFallbackRaf) {
    let last = 0;
    const loop = function (ts) {
      window.__wtFallbackRaf = requestAnimationFrame(loop);
      if (document.hidden || !mapCtx) return;
      if (ts - last < 33) return;   // ~30fps，缓慢流动无需满帧
      last = ts;
      try { drawMap(ts / 1000); } catch (e) {}
    };
    window.__wtFallbackRaf = requestAnimationFrame(loop);
  }
  toast("已切换到离线地图", "ok");
}
function drawMap(time) {
  if (time == null) time = Date.now() / 1000;
  const g = mapCtx;
  if (!g || mapW <= 0 || mapH <= 0) return;
  const dpr = window.devicePixelRatio || 1;
  g.save();
  g.scale(dpr, dpr);
  g.clearRect(0, 0, mapW, mapH);

  // 背景（百度地图风格 — 浅灰白底）
  g.fillStyle = "#e5e3df";
  g.fillRect(0, 0, mapW, mapH);

  // 道路网格（百度风格：浅灰小街，蓝灰大路）
  const mPerPx = getMetersPerPixel();
  const gridM = Math.pow(10, Math.floor(Math.log10(mPerPx * 80))) * 10;
  const gridPx = gridM / mPerPx;
  const latPerPx = mPerPx / 111320;
  const lngPerPx = mPerPx / (111320 * Math.cos(mapCenter.lat * Math.PI / 180));
  const topLat = mapCenter.lat + mapH / 2 * latPerPx;
  const leftLng = mapCenter.lng - mapW / 2 * lngPerPx;

  // 小街道（浅灰）
  g.strokeStyle = "rgba(200,198,194,.6)"; g.lineWidth = 1;
  const smallGridM = gridM;
  const startLngSmall = Math.floor(leftLng / (smallGridM / 111320 / Math.cos(mapCenter.lat * Math.PI / 180))) * (smallGridM / 111320 / Math.cos(mapCenter.lat * Math.PI / 180));
  const startLatSmall = Math.floor(topLat / (smallGridM / 111320)) * (smallGridM / 111320);
  for (let x = startLngSmall; x < leftLng +
      mapW * lngPerPx; x += smallGridM / 111320 / Math.cos(mapCenter.lat * Math.PI / 180)) {
    const px = (x - leftLng) / lngPerPx;
    g.beginPath(); g.moveTo(px, 0); g.lineTo(px, mapH); g.stroke();
  }
  for (let y = startLatSmall; y > topLat - mapH * latPerPx; y -= smallGridM / 111320) {
    const py = (topLat - y) / latPerPx;
    g.beginPath(); g.moveTo(0, py); g.lineTo(mapW, py); g.stroke();
  }
  // 主干道（略深的蓝灰）
  const bigGridM = gridM * 5;
  g.strokeStyle = "rgba(160,170,190,.85)"; g.lineWidth = 1.5;
  const startLngBig = Math.floor(leftLng / (bigGridM / 111320 / Math.cos(mapCenter.lat * Math.PI / 180))) * (bigGridM / 111320 / Math.cos(mapCenter.lat * Math.PI / 180));
  const startLatBig = Math.floor(topLat / (bigGridM / 111320)) * (bigGridM / 111320);
  for (let x = startLngBig; x < leftLng +
      mapW * lngPerPx; x += bigGridM / 111320 / Math.cos(mapCenter.lat * Math.PI / 180)) {
    const px = (x - leftLng) / lngPerPx;
    g.beginPath(); g.moveTo(px, 0); g.lineTo(px, mapH); g.stroke();
  }
  for (let y = startLatBig; y > topLat - mapH * latPerPx; y -= bigGridM / 111320) {
    const py = (topLat - y) / latPerPx;
    g.beginPath(); g.moveTo(0, py); g.lineTo(mapW, py); g.stroke();
  }

  // 工作地点（围栏：双层冰蓝色细圆环，固定不旋转不缩放，带白色纺锤形高光斑，v1.1.357 换掉旧虚线单圈）
  const fc = latLngToPx(DB.workPlace.lat, DB.workPlace.lng);
  const rPx = 200 / mPerPx; // 固定显示一个200米范围的圆
  if (rPx > 3) {
    // 外圈：冰蓝细实线 + 淡填充
    g.beginPath(); g.arc(fc.x, fc.y, rPx, 0, Math.PI * 2);
    g.fillStyle = "rgba(79,184,232,.05)"; g.fill();
    g.strokeStyle = "rgba(79,184,232,.95)"; g.lineWidth = 2; g.stroke();
    // 外圈白色纺锤形高光斑（沿弧线短条 + 辉光）
    g.save();
    g.shadowColor = "rgba(255,255,255,.8)"; g.shadowBlur = 6;
    g.strokeStyle = "rgba(255,255,255,.9)"; g.lineWidth = 2; g.lineCap = "round";
    [[0.9, 1.35], [3.4, 3.85], [5.3, 5.75]].forEach(function (ab) {
      g.beginPath(); g.arc(fc.x, fc.y, rPx, ab[0], ab[1]); g.stroke();
    });
    g.restore();
    // 内圈：同心，半径约 60%，冰蓝细实线（略淡）
    g.beginPath(); g.arc(fc.x, fc.y, rPx * 0.60, 0, Math.PI * 2);
    g.strokeStyle = "rgba(126,212,244,.62)"; g.lineWidth = 1.5; g.stroke();
    // 内圈白色纺锤形高光斑
    g.save();
    g.shadowColor = "rgba(255,255,255,.7)"; g.shadowBlur = 5;
    g.strokeStyle = "rgba(255,255,255,.85)"; g.lineWidth = 1.8; g.lineCap = "round";
    [[2.2, 2.6], [4.8, 5.2]].forEach(function (ab) {
      g.beginPath(); g.arc(fc.x, fc.y, rPx * 0.60, ab[0], ab[1]); g.stroke();
    });
    g.restore();
  }
  // 工作点标记：中央冰晶深液态玻璃倒三角 + 灰白「工」字 + 多层高光缓慢流动（v1.1.357 换掉旧红圆点）
  {
    const tipY = fc.y, topY = fc.y - 32, halfW = 20;
    const grad = g.createLinearGradient(fc.x, topY, fc.x, tipY);
    grad.addColorStop(0, "#1E5C78");
    grad.addColorStop(0.5, "#18506A");
    grad.addColorStop(1, "#0C3850");
    g.save();
    g.shadowColor = "rgba(10,15,40,.42)"; g.shadowBlur = 8; g.shadowOffsetY = 2;
    g.beginPath();
    g.moveTo(fc.x, tipY);
    g.lineTo(fc.x - halfW, topY);
    g.lineTo(fc.x + halfW, topY);
    g.closePath();
    g.fillStyle = grad; g.fill();
    g.restore();
    // 底部内发光（玻璃透光感）
    const ig = g.createLinearGradient(fc.x, topY, fc.x, tipY);
    ig.addColorStop(0, "rgba(255,255,255,0)");
    ig.addColorStop(1, "rgba(90,170,215,.42)");
    g.beginPath();
    g.moveTo(fc.x, tipY);
    g.lineTo(fc.x - halfW, topY);
    g.lineTo(fc.x + halfW, topY);
    g.closePath();
    g.fillStyle = ig; g.fill();
    // 反光描边（玻璃边缘）
    g.strokeStyle = "#5EAED8"; g.lineWidth = 1.7; g.lineJoin = "round"; g.stroke();
    // 左侧反光边（沿左斜边的细长浅色条）
    g.save();
    g.beginPath();
    g.moveTo(fc.x - 17, topY + 3);
    g.lineTo(fc.x - 3, tipY - 3);
    g.strokeStyle = "rgba(220,240,255,.6)"; g.lineWidth = 1.4; g.stroke();
    g.restore();
    // 主高光：斜向椭圆，缓慢流动（玻璃折射感）
    const hx = Math.sin(time * 0.5) * 3;
    const hy = Math.cos(time * 0.35) * 2;
    const gx = fc.x + 6 + hx, gy = fc.y - 9 + hy;
    const rgrad = g.createRadialGradient(gx, gy, 0, gx, gy, 12);
    rgrad.addColorStop(0, "rgba(255,255,255,.8)");
    rgrad.addColorStop(0.4, "rgba(205,238,252,.3)");
    rgrad.addColorStop(1, "rgba(205,238,252,0)");
    g.save();
    g.beginPath();
    g.ellipse(gx, gy, 10, 6.5, -0.4, 0, Math.PI * 2);
    g.fillStyle = rgrad; g.fill();
    g.restore();
    // 次高光（右上小光斑，反向流动）
    const gx2 = fc.x + 11 - hx * 0.5, gy2 = fc.y - 19 - hy * 0.5;
    const rg2 = g.createRadialGradient(gx2, gy2, 0, gx2, gy2, 5);
    rg2.addColorStop(0, "rgba(255,255,255,.5)");
    rg2.addColorStop(1, "rgba(255,255,255,0)");
    g.save();
    g.beginPath();
    g.arc(gx2, gy2, 5, 0, Math.PI * 2);
    g.fillStyle = rg2; g.fill();
    g.restore();
    // 顶边细高光线（玻璃顶棱反光）
    g.beginPath();
    g.moveTo(fc.x - 16, topY + 1.5);
    g.lineTo(fc.x + 16, topY + 1.5);
    g.strokeStyle = "rgba(255,255,255,.5)"; g.lineWidth = 1; g.stroke();
    // 灰白「工」字
    g.fillStyle = "#DCE4EC"; g.font = "bold 14px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("工", fc.x, fc.y - 13);
  }
  g.fillStyle = "rgba(60,60,60,.8)"; g.font = "12px sans-serif"; g.textAlign = "center";
  g.fillText(DB.workPlace.name || "工作地点", fc.x, fc.y - 40);

  // 历史轨迹
  const recent = DB.records.slice(-50).filter(r => r.lat != null && r.lng != null);
  if (recent.length > 1) {
    g.strokeStyle = "rgba(66,133,244,.25)"; g.lineWidth = 2;
    g.beginPath();
    recent.forEach((r, i) => {
      const p = latLngToPx(r.lat, r.lng);
      if (i === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y);
    });
    g.stroke();
  }
  recent.forEach(r => {
    const p = latLngToPx(r.lat, r.lng);
    g.beginPath(); g.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
    g.fillStyle = r.type === "in" ? "rgba(52,211,153,.5)" : "rgba(251,191,36,.5)";
    g.fill();
  });

  // 当前位置
  if (lastPos) {
    const p = latLngToPx(lastPos.lat, lastPos.lng);
    const pulseR = 14 + Math.sin(time * 3) * 5;
    g.beginPath(); g.arc(p.x, p.y, pulseR, 0, Math.PI * 2);
    g.fillStyle = "rgba(52,211,153,.12)"; g.fill();
    g.beginPath(); g.arc(p.x, p.y, 8, 0, Math.PI * 2);
    g.fillStyle = "#87CEEB"; g.shadowColor = "#87CEEB"; g.shadowBlur = 12; g.fill(); g.shadowBlur = 0;
    g.fillStyle = "#fff"; g.font = "bold 11px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("我", p.x, p.y);
    g.fillStyle = "rgba(230,238,252,.75)"; g.font = "11px sans-serif"; g.textAlign = "center";
    g.fillText("我的位置", p.x, p.y + 17);
    if (lastPos.acc) {
      const accPx = lastPos.acc / mPerPx;
      g.beginPath(); g.arc(p.x, p.y, Math.max(4, accPx), 0, Math.PI * 2);
      g.strokeStyle = "rgba(52,211,153,.25)"; g.lineWidth = 1; g.stroke();
    }
  }
  g.restore();
}
function getMetersPerPixel() {
  const lat = mapCenter && mapCenter.lat != null ? mapCenter.lat : 30;
  return 40075000 * Math.cos(lat * Math.PI / 180) / Math.pow(2, mapZoom + 8);
}
function latLngToPx(lat, lng) {
  const mPerPx = getMetersPerPixel();
  const latPerPx = mPerPx / 111320;
  const lngPerPx = mPerPx / (111320 * Math.cos(mapCenter.lat * Math.PI / 180));
  const dx = (lng - mapCenter.lng) / lngPerPx;
  const dy = (mapCenter.lat - lat) / latPerPx;
  return { x: mapW / 2 + dx, y: mapH / 2 + dy };
}

