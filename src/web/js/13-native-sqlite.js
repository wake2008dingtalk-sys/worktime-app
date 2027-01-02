/* ===== v1.1.213 主题与标签页 ===== */
function wtThemeApply(t) {
  var dark = (t === 'dark');
  try { applyTheme(dark ? 'dark' : 'light'); saveTheme(dark ? 'dark' : 'light'); } catch (e) {}
  var d = document.getElementById('theme-desc');
  if (d) d.textContent = '当前：' + (dark ? '深色' : '浅色');
}
(function () {
  var t = 'light';
  try { t = getSavedTheme() || 'light'; } catch (e) {}
  wtThemeApply(t);
  var lb = document.getElementById('theme-light'), db = document.getElementById('theme-dark');
  if (lb) lb.onclick = function () { wtThemeApply('light'); };
  if (db) db.onclick = function () { wtThemeApply('dark'); };
})();

var _tabNodes = null;
function wtTabNodes() {
  function q(sel) { return document.querySelector(sel); }
  function card(sel) { var el = q(sel); return el ? el.closest('.card') : null; }
  return {
    home: [q('#wt-greet'), q('#wt-skin-home'), q('.work-addr-bar'), q('.map-wrap'), q('.status-bar'), q('.quick-row'),   // v1.1.320：#wt-greet 普通形态问候条跟随首页显隐；v1.1.321：#wt-skin-home 专属首页整块跟随
           card('#ov-hours'), card('#pg-bar')].filter(Boolean),
    records: [card('#rec-table')].filter(Boolean),
    stats: [card('#stats-container')].filter(Boolean)
  };
}
function wtShowTab(name) {
  if (!_tabNodes) _tabNodes = wtTabNodes();
  ['home', 'records', 'stats'].forEach(function (k) {
    (_tabNodes[k] || []).forEach(function (n) {
      n.classList.toggle('view-hidden', k !== name);
    });
  });
  var sp = document.getElementById('settings-page');
  if (sp) {
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    if (name === 'settings') {
      sp.style.display = 'flex';
      sp.style.background = light ? '#f1f5f9' : 'rgba(7,13,21,.92)';
      sp.style.backdropFilter = 'none';
      sp.style.webkitBackdropFilter = 'none';
    } else {
      sp.style.display = 'none';
    }
  }
  document.querySelectorAll('#tabbar button').forEach(function (b) {
    b.classList.toggle('on', b.getAttribute('data-tab') === name);
  });
  try { window.scrollTo(0, 0); } catch (e) {}
  // 地图容器被隐藏过，回到首页要重算尺寸，否则百度地图留白
  if (name === 'home') {
    setTimeout(function () {
      try { if (window.map && window.map.checkResize) window.map.checkResize(); } catch (e) {}
      try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    }, 60);
  }
}
document.addEventListener('click', function (ev) {
  var b = ev.target.closest('#tabbar button[data-tab]');
  if (!b) return;
  wtShowTab(b.getAttribute('data-tab'));
});
document.addEventListener('click', function (ev) {
  if (ev.target.closest('#settings-back')) setTimeout(function () { wtShowTab('home'); }, 0);
  if (ev.target.closest('#settings-entry')) setTimeout(function () { wtShowTab('settings'); }, 0);
});
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', function () { wtShowTab('home'); });
} else {
  wtShowTab('home');
}

/* v1.1.379：顶栏显示版本号（普通/超管两形态都显示，超管形态由 26-super-mode 移到 SUPER 徽章右侧） */
(function () {
  function ver() {
    var el = document.getElementById("wt-ver");
    if (el && typeof APP_VERSION === "string" && APP_VERSION) el.textContent = "v" + APP_VERSION;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ver);
  else ver();
})();

/* v1.1.217：设置项隐藏「保存」按钮后，改为改动即存（复用原按钮的处理逻辑） */
(function () {
  var pairs = [['set-pay', 'save-pay'], ['set-start', 'save-start'], ['set-end', 'save-end'], ['set-break', 'save-break']];
  function bind() {
    pairs.forEach(function (p) {
      var inp = document.getElementById(p[0]), btn = document.getElementById(p[1]);
      if (!inp || !btn || inp.__autoBound) return;
      inp.__autoBound = true;
      /* v1.1.274：不再补发通用的「已保存」toast —— 它会立刻盖掉保存按钮自己更具体的提示
         （已同步周期班次 / 今日已跟随新设置 / 今天仍按周期班次…），用户只能看到「已保存」。 */
      var fire = function () { try { btn.click(); } catch (e) {} };
      inp.addEventListener('change', fire);
      inp.addEventListener('blur', fire);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();

/* v1.1.225：图层菜单开关，选中任一层后收起 */
document.addEventListener('click', function (ev) {
  var t = ev.target.closest('#btn-layer-toggle');
  var menu = document.getElementById('layer-menu');
  if (t) {
    if (menu) menu.classList.toggle('show');
    return;
  }
  if (menu && menu.classList.contains('show')) {
    if (ev.target.closest('#layer-menu')) {
      setTimeout(function () { menu.classList.remove('show'); }, 150);
    } else {
      menu.classList.remove('show');
    }
  }
});

/* v1.1.245：地图折叠——收起后只留 56px 条，展开时重算围栏与工作点位置
   （百度地图在容器尺寸变化后不会自动重排，必须手动触发一次定位重算） */
(function mapCollapseUI() {
  var wrap = document.querySelector(".map-wrap");
  var btn = document.getElementById("map-collapse");
  if (!wrap || !btn) return;
  var KEY = "wt_map_collapsed";
  function apply(collapsed) {
    wrap.classList.toggle("collapsed", collapsed);
    try { localStorage.setItem(KEY, collapsed ? "1" : "0"); } catch (e) { _silent("map.collapse", e); }
    if (!collapsed) {
      setTimeout(function () {
        try { if (typeof fitFenceCard === "function") fitFenceCard({ noDowngrade: true }); } catch (e) {}
        try { if (typeof positionWorkLayer === "function") positionWorkLayer(); } catch (e) {}
      }, 80);
    }
  }
  btn.addEventListener("click", function () {
    apply(!wrap.classList.contains("collapsed"));
  });
  /* v1.1.281：每次启动/重启都默认收起地图——不再沿用上次展开状态；
     会话内点右上角仍可临时展开，但下次重启重新收起。 */
  apply(true);
})();

function getNativePlugin() {
  try {
    return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WorkTimePlugin;
  } catch (e) { return null; }
}

/* v1.1.375：安全加固观测——防调试检测 + 签名哈希（控制台 __wtSecurity 可查，防二次打包比对用） */
window.__wtSecurity = { debuggable: null, sig: "", checked: false };
(function checkSecurity() {
  const P = getNativePlugin();
  if (!P || typeof P.checkSecurity !== "function") return;
  try {
    P.checkSecurity({}).then(function (r) {
      window.__wtSecurity.debuggable = !!r.debuggable;
      window.__wtSecurity.sig = r.sig || "";
      window.__wtSecurity.checked = true;
      if (window.__wtSecurity.debuggable) {
        Logger.warn("检测到调试版本（debuggable），这不是正式发布包");
      }
    }).catch(function () {});
  } catch (e) {}
})();

// v108: 同步设置到原生后台服务（工作地点/围栏/上下班时间窗/轮询间隔）。
// 上下班时间传「当日零点起分钟数」，服务侧每天自算窗口——App 隔天不打开也不过期。
// 此前只在启动时同步一次，用户改设置后原生层一直用旧值。
function syncNativeSettings() {
  const P = getNativePlugin();
  if (!P) return Promise.resolve();
  const dk = dateKey(new Date());
  const wt = getWorkTimesForDate(dk);
  const base = parseDateKey(dk).getTime();
  const cfg = wt.cfg || liveConfig(dk);
  return P.syncSettings({
    workLat: DB.workPlace.lat,
    workLng: DB.workPlace.lng,
    fenceRadius: DB.fenceRadius || 200,
    startMinOfDay: Math.round((wt.startMs - base) / 60000),
    endMinOfDay: Math.round((wt.endMs - base) / 60000),
    /* v1.1.190：假期当天连原生后台服务也关掉自动签到 —— 否则 App 被划掉时 JS 根本不跑，
       只剩原生 WorkTimeService 在判围栏，它照样会签一条出来。
       注意**不能**用 offDay 表达假期：offDay 的语义是「签到时间门限全天开放」，
       那会让原生更积极地自动签到，正好反了。 */
    autoCheckIn: DB.autoCheckIn !== false && !isHolidayKey(dk),
    offDay: !!cfg.off, // v3：休息日让原生侧把签到时间门限视为全天开放
    pollInterval: Math.max(DB.pollInterval || 30, 60) * 1000
  }).then(function() { Logger.debug("Settings synced to native"); })
    .catch(function(e) { Logger.error("syncNativeSettings:", e); });

  /* v1.1.205：精确闹钟是后台自动签到的命门 —— 未授权时系统会把定时延后到下次亮屏，
     表现就是「7 点没签到，10 点一开 App 立刻补上」。这里主动检查并拉起授权页。 */
  try {
    var _wp = getNativePlugin();
    if (_wp && _wp.ensureExactAlarm) {
      _wp.ensureExactAlarm().then(function (r) {
        if (r && r.granted === false) {
          toast("请允许「闹钟和提醒」，否则后台自动签到会被系统延后");
        }
      }).catch(function () {});
    }
  } catch (e) {}

  /* v1.1.206：电池白名单 + 四要素自检。任一不满足，后台签到都可能被系统掐掉。 */
  try {
    var _wp2 = getNativePlugin();
    if (_wp2 && _wp2.requestBatteryExemption) {
      _wp2.requestBatteryExemption().then(function (r) {
        if (r && r.ignoring === false) {
          toast("建议允许「不受电池限制」，否则息屏后后台签到可能被冻结");
        }
      }).catch(function () {});
    }
    if (_wp2 && _wp2.backgroundDiagnose) {
      _wp2.backgroundDiagnose().then(function (d) {
        DB._bgDiag = d;
        var bad = [];
        if (!d.exactAlarm) bad.push("精确闹钟");
        if (!d.batteryUnrestricted) bad.push("电池白名单");
        if (!d.backgroundLocation) bad.push("后台定位");
        if (!d.serviceRunning) bad.push("前台服务");
        if (bad.length) Logger.warn("后台保活缺项：" + bad.join("、"));
      }).catch(function () {});
    }
  } catch (e) {}
}

// 异步写入原生 SQLite
async function saveToSQLite() {
  const plugin = getNativePlugin();
  if (!plugin || !plugin.sqliteSave) return false;
  try {
    const settings = {};
    /* v1.1.280：外观/壁纸/字体/绑定等本地偏好一并存进 SQLite settings（_uiPrefs） */
    try { if (typeof collectUiPrefs === "function") settings._uiPrefs = collectUiPrefs(); } catch (e) {}
    const fields = ['workPlace','payRate','dailyHours','dailyHoursMap',
      'dailyStartTime','dailyStartTimeMap','dailyEndTime','dailyEndTimeMap',
      'dailyBreakMinutes','dailyBreakMap','autoCheckIn','autoLeaveMiss','followTodayOnChange','_autoLeavePersistMigrated','_autoEarlyJunk278','powerMode',
      'pollInterval','vpnKeepAlive','fenceRadius',
      // v3：账面配置层随设置持久化，云同步/原生往返不丢
      'dayConfigMap','weekdayRules','billMode',
      // v1.1.280：补全设置持久化——假期、同步时间戳/待上传标记、云绑定信息
      'holidays','holidaysUpdatedAt','_cloudUpdatedAt','_localSettingsUpdatedAt','_settingsPending',
      'cloudOpenid','cloudBindCode'];
    fields.forEach(function(f){ if (DB[f] !== undefined) settings[f] = DB[f]; });
    const res = await plugin.sqliteSave({
      settings: JSON.stringify(settings),
      records: JSON.stringify({ records: DB.records })
    });
    return res && res.success;
  } catch (e) {
    Logger.error("SQLite save:", e);
    return false;
  }
}

// 异步从原生 SQLite 读取
async function loadFromSQLite() {
  const plugin = getNativePlugin();
  if (!plugin || !plugin.sqliteLoad) return false;
  try {
    const res = await plugin.sqliteLoad();
    if (!res || !res.success || !res.data) return false;
    const parsed = JSON.parse(res.data);
    const settings = parsed.settings || {};
    const records = Array.isArray(parsed.records) ? parsed.records : [];
    if (records.length === 0 && Object.keys(settings).length === 0) return false;
    /* v1.1.280：先把 SQLite 里备份的本地偏好补回 localStorage（只补缺失项，不覆盖现有） */
    let restoredPrefs280 = 0;
    try { if (typeof restoreUiPrefsFromSQLite === "function") restoredPrefs280 = restoreUiPrefsFromSQLite(settings._uiPrefs); } catch (e) {}
    migrateRecords(records);

    // v107修复：本地已有数据时改为"按记录合并"，防止启动恢复竞态把恢复窗口内的新打卡整体覆盖
    const localHasData = Array.isArray(DB.records) && DB.records.filter(r => !r.deleted).length > 0;
    if (localHasData) {
      const localKeys = new Set(DB.records.map(r => r.id || `${r.dateKey}_${r.type}_${r.time}`));
      let added = 0;
      let cleaned278 = 0;
      records.forEach(r => {
        const key = r.id || `${r.dateKey}_${r.type}_${r.time}`;
        if (r.deleted) {
          /* v1.1.278：原生墓碑（如撤销早班签退）同步到网页层 */
          const hit = DB.records.find(x => x && x.id && x.id === r.id);
          if (hit && !hit.deleted) {
            hit.deleted = true;
            hit.updatedAt = Math.max(hit.updatedAt || 0, r.updatedAt || r.time || Date.now());
            added++;
          }
          return;
        }
        if (!localKeys.has(key)) { DB.records.push(r); localKeys.add(key); added++; }
      });
      try { cleaned278 = cleanupAutoEarlyJunk(DB); if (cleaned278) DB._autoEarlyJunkDirty = true; } catch (e) { _silent("earlyJunk.merge", e); }
      /* v1.1.280：本地 DB 旧结构缺的字段（如假期/设置时间戳）从 SQLite 补；不覆盖已有值 */
      try {
        Object.keys(settings).forEach(function (k) {
          if (k === "_uiPrefs") return;
          if (DB[k] === undefined && settings[k] !== undefined) { DB[k] = settings[k]; added++; }
        });
      } catch (e) {}
      if (added > 0 || cleaned278 > 0 || restoredPrefs280 > 0) {
        DB.records.sort((a, b) => b.time - a.time);
        try { localStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (e) { _silent("db.merge", e); }
        renderAll();
        try { if (typeof syncTimeReminders === "function") syncTimeReminders(); } catch (e) { _silent("reminders.merge", e); }
      }
      if (restoredPrefs280 > 0) { try { if (typeof resumeCloudAfterRestore280 === "function") resumeCloudAfterRestore280(); } catch (e) {} }
      return true;
    }

    const merged = seedData();
    Object.keys(settings).forEach(function(k){ if (k !== "_uiPrefs" && settings[k] !== undefined) merged[k] = settings[k]; });
    merged.records = records;
    normalizeDB(merged);

    DB = merged;
    // 同步回写 WebView 存储作为额外备份
    try { localStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (e) { _silent("db.restore", e); }
    try { sessionStorage.setItem(FALLBACK_KEY, JSON.stringify(DB)); } catch (e) { _silent("db.backup", e); }
    // v107修复：恢复的是本机历史设置，重置指纹避免误判为"用户修改设置"而回传云端
    _lastSettingsFp = settingsFingerprint(); _settingsDirty = false;
    try { if (DB._settingsPending) _settingsDirty = true; } catch (e) {}
    renderAll();
    anchorWorkLayer({ pan: false });   /* v1.1.170：恢复的设置里可能带另一个工作地址 */
    if (restoredPrefs280 > 0) { try { if (typeof resumeCloudAfterRestore280 === "function") resumeCloudAfterRestore280(); } catch (e) {} }
    try { if (typeof syncTimeReminders === "function") syncTimeReminders(); } catch (e) { _silent("reminders.restore", e); }
    return true;
  } catch (e) {
    Logger.error("SQLite load:", e);
    return false;
  }
}


/* v1.1.277：原生 ↔ 网页在岗状态对账。
   现象（截图 2026-12-22 22:17）：后台自动签退后回到 App，首页仍显示「下班签退」按钮
   与「今天已上班签到，但还未签退」。根因：原生自动签退只写原生 SQLite 并广播 signEvent，
   若广播没送到（监听注册挂在 syncNativeSettings→startService 链里，前一步失败就不注册），
   或国产 WebView 回前台不派发 visibilitychange，网页层 DB 停在旧的「只有 in」状态。
   这里统一对账入口：任何回前台/定时/切页都拉一次 SQLite 合并，有新增才保存+重绘。 */
var _wtReconcileStat = { lastAt: 0, lastReason: "", runs: 0, lastAdded: 0 };
function reconcileNativeRecords(reason) {
  try {
    _wtReconcileStat.lastAt = Date.now();
    _wtReconcileStat.lastReason = reason || "";
    _wtReconcileStat.runs++;
    if (typeof getNativePlugin !== "function") return Promise.resolve(false);
    var plugin = getNativePlugin();
    if (!plugin || !plugin.sqliteLoad) return Promise.resolve(false);
    if (typeof loadFromSQLite !== "function") return Promise.resolve(false);
    var sig = function () {
      return (DB.records || []).map(function (r) {
        return (r.deleted ? "D:" : "A:") + (r.id || ((r.dateKey || "") + "_" + r.type + "_" + r.time));
      }).sort().join("|");
    };
    var beforeSig = sig();
    var beforeLen = (DB.records || []).length;
    return Promise.resolve(loadFromSQLite()).then(function (ok) {
      var afterSig = sig();
      var added = Math.max(0, (DB.records || []).length - beforeLen);
      _wtReconcileStat.lastAdded = added;
      if (ok && afterSig !== beforeSig) {
        try { if (typeof saveDB === "function") saveDB(); } catch (e) { _silent("duty.reconcileSave", e); }
        try { renderAll(); } catch (e) { _silent("duty.reconcileRender", e); }
        try { if (typeof syncTimeReminders === "function") syncTimeReminders(); } catch (e) { _silent("reminders.reconcile", e); }
        try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (e) {}
        return true;
      }
      return false;
    }).catch(function (e) { _silent("duty.reconcile", e); return false; });
  } catch (e) { _silent("duty.reconcile", e); return Promise.resolve(false); }
}
function bindNativeResumeReconcile() {
  var bound = !!window._wtResumeBound;
  if (!bound) {
    try {
      var CapApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
      if (CapApp && typeof CapApp.addListener === "function") {
        CapApp.addListener("appStateChange", function (st) {
          if (st && st.isActive) reconcileNativeRecords("appState");
        });
        CapApp.addListener("resume", function () { reconcileNativeRecords("resume"); });
        window._wtResumeBound = true;
        bound = true;
      }
    } catch (e) { _silent("duty.resumeBind", e); }
  }
  if (!window._wtResumeDomBound) {
    window._wtResumeDomBound = true;
    try {
      window.addEventListener("focus", function () {
        if (document.visibilityState !== "hidden") reconcileNativeRecords("focus");
      });
      window.addEventListener("pageshow", function () { reconcileNativeRecords("pageshow"); });
    } catch (e) {}
  }
  return bound;
}
function bindNativeSignListener() {
  if (window._wtSignListenerBound) return true;
  try {
    var WP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WorkTimePlugin;
    if (!WP || typeof WP.addListener !== "function") return false;
    WP.addListener("signEvent", function (ev) {
      Logger.debug("Native sign event:", ev);
      reconcileNativeRecords("signEvent").then(function () {
        var _evType = ev && ev.type;
        toast(_evType === "cancel_early" ? "已回到工作地点，早班自动签退已撤销"
          : (_evType === "out"
            ? (ev.early ? "已自动签退下班（早班，按 " + fmtTime(ev.time || Date.now()) + " 计）" : "已自动签退下班")
            : "已自动签到上班"), "ok");
        // v111fix7：早退检测——签退时间早于设置下班（10分钟宽限）时询问用户
        // v1.1.268：早班自动签退（ev.early）已按整点落库，不再弹「是否早退」二次询问
        if (ev && ev.type === "out" && !ev.early) maybePromptEarlyLeave(Date.now());
      }).catch(function (e) { Logger.error("signEvent reload:", e); });
    });
    window._wtSignListenerBound = true;
    return true;
  } catch (e) { Logger.error("signEvent listener:", e); return false; }
}
window.__wtDuty = function () {
  var dk = dateKey(new Date());
  var recs = (DB.records || []).filter(function (r) {
    return r && !r.deleted && ((r.dateKey || dateKey(new Date(r.time))) === dk);
  });
  return {
    日期: dk,
    今日记录: recs.map(function (r) { return r.type + "@" + fmtTime(r.time) + "(" + (r.source || "auto") + ")"; }),
    在岗: isOnDuty(DB.records),
    异常: detectAnomalies(),
    上次对账: _wtReconcileStat.lastReason + " @ " + (_wtReconcileStat.lastAt ? fmtTime(_wtReconcileStat.lastAt) : "未跑"),
    对账次数: _wtReconcileStat.runs,
    上次新增: _wtReconcileStat.lastAdded,
    签退广播监听: !!window._wtSignListenerBound,
    回前台监听: !!window._wtResumeBound
  };
};

// v107修复：删除重复的 loadDB 定义（原 1199 行版本被 1259 行版本覆盖，属维护陷阱）
function saveDB() {
  /* v1.1.280：先比对设置指纹，把本地修改时刻与待上传标记写进 DB 再序列化（否则字段落在字符串化之后不持久化） */
  var _fpChanged280 = false;
  try {
    var _fpNow280 = settingsFingerprint();
    if (_lastSettingsFp !== null && _fpNow280 !== _lastSettingsFp) {
      _fpChanged280 = true;
      _settingsDirty = true;
      DB._localSettingsUpdatedAt = Date.now();
      DB._settingsPending = 1;
      _lastSettingsFp = _fpNow280;
    }
  } catch (e) { _silent("settings.fp", e); }
  const s = JSON.stringify(DB);
  let ok = false;
  // 1. WebView 存储（额外备份）
  try {
    localStorage.setItem(DB_KEY, s);
    if (localStorage.getItem(DB_KEY) === s) ok = true;
  } catch (e) { Logger.error("localStorage save failed:", e); }
  // v107修复：仅当主存储写入成功后才写回退层——
  // 此前无条件写 sessionStorage，保存失败的记录重启后经 FALLBACK_KEY "复活"
  if (ok) {
    try { sessionStorage.setItem(FALLBACK_KEY, s); } catch (e) { _silent("db.point", e); }
    // v107修复：接入 IndexedDB 备份层（idbSet 此前全文零调用，"五层恢复"第4层名不副实）
    try {
      idbSet(DB_KEY, s).catch(function(e) { Logger.error("IDB save:", e); });
      idbSet("worktime_backup", s).catch(function(e) { Logger.error("IDB save:", e); });
      idbSet("worktime_backup_" + dateKey(new Date()).replace(/-/g, ""),
          s).catch(function(e) { Logger.error("IDB save:", e); });
    } catch (e) { Logger.error("IDB save:", e); }
  }
  // 2. 原生 SQLite（主要持久化，v107修复：串行队列写入，防止并发交错）
  /* v1.1.269：等初始 SQLite 读库 + 合并完成后再落盘；写入用 DB 当前状态（已并回当天记录） */
  _sqliteQueue = _sqliteQueue.then(function() { return wtWaitBootData(); })
    .then(function() { return saveToSQLite(); }).catch(function(e) { Logger.error("SQLite save:", e); });
  // v107修复：设置指纹比对——仅设置真实变更时触发云同步（防双端互相覆盖）
  if (_fpChanged280) {
    if (window.CloudSync && typeof window.CloudSync.onSettingsChange === 'function') window.CloudSync.onSettingsChange();
    // v108: 设置变更实时重同步到原生后台服务（指纹含 workPlace/fenceRadius/上下班时间）
    syncNativeSettings();
  }
  /* v1.1.284：任何一次落盘后重算当天下班提醒（早班/手动签退后撤销 1002，撤销签退后重排；签名去重） */
  try { if (typeof syncTimeReminders === "function") syncTimeReminders(); } catch (e) { _silent("reminders.syncSave", e); }
  return ok;
}
function loadDB() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) return normalizeDB(JSON.parse(raw));
  } catch (e) { Logger.warn("loadDB localStorage:", e); }
  try {
    const raw2 = sessionStorage.getItem(FALLBACK_KEY);
    if (raw2) return normalizeDB(JSON.parse(raw2));
  } catch (e) { Logger.warn("loadDB sessionStorage:", e); }
  // 文件系统恢复（v104：APK环境下读取备份文件；v107修复：恢复前规范化数据）
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WorkTimePlugin) {
    try {
      window.Capacitor.Plugins.WorkTimePlugin.loadDataBackup().then(function(res) {
        if (res && res.success && res.data) {
          try {
            const d = JSON.parse(res.data);
            if (d && Array.isArray(d.records)) {
              DB = normalizeDB(d);
              _lastSettingsFp = settingsFingerprint(); _settingsDirty = false;
              saveDB();
              renderAll();
              toast("已从文件备份恢复数据", "ok");
            }
          } catch (e) { Logger.error("File restore parse:", e); }
        }
      }).catch(function(e) { Logger.error("File restore:", e); });
    } catch (e) { Logger.error("File restore error:", e); }
  }
  const seed = seedData();
  try { localStorage.setItem(DB_KEY, JSON.stringify(seed)); } catch (e) { _silent("db.seed", e); }
  return seed;
}
// v3：type 尊重参数（in/out）；time 写真实触发时刻；新增 dist 距工作点米数
function addRecord(type, pos, source) {
  const now = Date.now();
  const todayKey = dateKey(new Date(now));
  const recType = type === "out" ? "out" : "in";
  /* v1.1.12：写入前必须先过「工作区闸门」。
     自动签到、手动上班签到、手动下班签退三条路径都汇到这里，
     在这一层拦截可以确保任何调用方都不会在围栏外产生记录。 */
  const gate = checkRecordGate(recType === "in" ? "上班签到" : "下班签退");
  if (!gate.ok) {
    Logger.warn("addRecord 被工作区闸门拦截:", gate.msg);
    toast(gate.msg, "warn", 6000);
    return null;
  }
  // 防重复：同一天同类型只记一次（忽略软删除墓碑）
  const already = DB.records.some(r => !r.deleted && r.type === recType &&
      dateKey(new Date(r.time)) === todayKey);
  if (already) {
    toast(recType === "in" ? "今天已经签到过了" : "今天已经签退过了", "warn");
    return null;
  }
  const distVal = isFinite(gate.dist) ? gate.dist
      : ((pos && isFinite(distToWork(pos))) ? Math.round(distToWork(pos)) : null);
  const rec = {
    id: "r" + now.toString(36) + Math.random().toString(36).slice(2, 5),
    type: recType,
    time: now, // T3.3：真实触发时刻（旧记录保持原值，不做改写迁移）
    dateKey: todayKey,
    lat: pos && pos.lat != null ? pos.lat : null,
    lng: pos && pos.lng != null ? pos.lng : null,
    acc: pos && pos.acc != null ? pos.acc : null,
    dist: distVal,
    // v1.1.12：记录判定依据（距工作点米数 / 围栏半径 / 定位新鲜度），便于事后审计
    fenceRadius: gate.radius,
    posAgeMs: lastPosAt ? (now - lastPosAt) : null,
    /* v1.1.14：固化此刻生效的账面配置。之后无论在设置里怎么改时薪/班次/午休/
       计薪方式，这条记录（以及它所属班次）的工时与金额都不再变化。 */
    cfg: recordCfgSnapshot(todayKey),
    source: source || (locMode === "sim" ? "sim" : "auto"),
    updatedAt: now
  };
  /* v1.1.21：签退这一刻定稿。
     进行中的班次是按"实时设置"算的（见 computeShifts 的 ctxFor），
     签退之后就转入锁定，所以把所属上班记录的快照刷新为此刻生效的值——
     否则会跳回签到时的旧值，看起来像"签退后工时又变了"。 */
  if (recType === "out") {
    const openIn = DB.records.filter(r => !r.deleted && r.type === "in" && r.dateKey === todayKey)
      .sort((a, b) => b.time - a.time)[0];
    if (openIn) {
      openIn.cfg = recordCfgSnapshot(todayKey);
      openIn.updatedAt = now;
    }
  }
  DB.records.push(rec);
  if (!saveDB()) {
    // 回滚：移除刚加入的记录
    DB.records.pop();
    toast("保存失败：数据无法写入存储。请尝试以下方法：1)重启APP 2)检查手机存储空间 3)使用导出功能备份", "bad", 5000);
    return null;
  }
  // 触发云同步（v107修复：改用全局 CloudSync 接口）
  if (window.CloudSync && typeof window.CloudSync.onRecordChange === 'function') window.CloudSync.onRecordChange();
  /* v1.1.268：把手动/前台打卡后的在岗状态回写原生服务——原生据此继续做「早退自动签退」，
     也避免原生还以为未签到又补一条。 */
  try {
    /* 老测试夹具只抠出 addRecord，不注入 getNativePlugin/_silent —— 两个都做存在性守卫 */
    const _wp = (typeof getNativePlugin === "function") ? getNativePlugin() : null;
    if (_wp && _wp.syncDutyState) {
      const _act = (DB.records || []).filter(function (r) { return r && !r.deleted; })
        .sort(function (a, b) { return b.time - a.time; });
      const _last = _act[0] || null;
      let _lastIn = null;
      for (let _i = 0; _i < _act.length; _i++) { if (_act[_i].type === "in") { _lastIn = _act[_i]; break; } }
      const _pr = _wp.syncDutyState({
        onDuty: !!(_last && _last.type === "in"),
        lastSign: _last ? _last.type : "",
        lastInMs: _lastIn ? _lastIn.time : 0
      });
      if (_pr && _pr.catch) _pr.catch(function (e) { if (typeof _silent === "function") _silent("dutySync", e); });
    }
  } catch (eDuty) { if (typeof _silent === "function") _silent("dutySync", eDuty); }
  return rec;
}
function resetDB() {
  DB = seedData();
  if (!saveDB()) {
    toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad");
  }
}

