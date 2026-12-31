/* ===================== 数据层 ===================== */
// v105: 原生 SQLite 持久化（APK 环境）+ WebView 存储作为额外备份
const DB_KEY = "myatt_v2", FALLBACK_KEY = "myatt_v2_fb";
// v107修复：设置指纹与脏标记——仅设置真实变更时才触发云同步、推进 updatedAt（防止双端互相覆盖）
let _lastSettingsFp = null, _settingsDirty = false;
// v107修复：SQLite 原生写入串行队列（此前 fire-and-forget 并发触发，原生层 delete/insert 交错导致记录错乱）
let _sqliteQueue = Promise.resolve();
/* v1.1.269：开机读库闸门——更新/冷启动时，JS 内存 DB 可能还停在旧 localStorage 快照，
   而当天自动签到记录只存在于原生 SQLite。初始 loadFromSQLite 没结束前，任何
   saveDB() 都不许写 SQLite（否则会把 SQLite 里的当天记录整表覆盖掉）。 */
var _wtBootDataDone = false;
var _wtBootDataResolvers = [];
function wtWaitBootData() {
  if (_wtBootDataDone) return Promise.resolve();
  return new Promise(function (resolve) { _wtBootDataResolvers.push(resolve); });
}
function wtBootDataFinish() {
  if (_wtBootDataDone) return;
  _wtBootDataDone = true;
  while (_wtBootDataResolvers.length) {
    try { (_wtBootDataResolvers.shift())(); } catch (e) {}
  }
}
function settingsFingerprint() {
  return JSON.stringify([DB.workPlace, DB.payRate, DB.dailyHours, DB.dailyHoursMap, DB.dailyStartTime,
      DB.dailyStartTimeMap,
    DB.dailyEndTime, DB.dailyEndTimeMap, DB.dailyBreakMinutes, DB.dailyBreakMap, DB.autoCheckIn, DB.autoLeaveMiss, DB.followTodayOnChange, DB.powerMode, DB.pollInterval,
    DB.fenceRadius, DB.vpnKeepAlive,
    // v3：账面配置层参与指纹，保证 dayConfigMap/weekdayRules/billMode 变更会触发云同步与原生重同步
    DB.billMode, DB.weekdayRules, DB.dayConfigMap,
    // v1.1.56：假期标记参与指纹，勾选后会触发一次设置同步
    DB.holidays]);
}
/* v1.1.280：localStorage 被清后从 SQLite 救回绑定信息 → 当前会话立即接回云同步，不必再重启 */
function resumeCloudAfterRestore280() {
  try {
    var cs = window.CloudSync;
    if (!cs || !cs.state || cs.state.isLoggedIn) return false;
    var oid = localStorage.getItem("cloud_openid");
    if (!oid) return false;
    cs.state.openid = oid;
    cs.state.isLoggedIn = true;
    try { if (typeof cs.renderCloudBindStatus === "function") cs.renderCloudBindStatus(); } catch (e) {}
    try {
      setTimeout(function () {
        try { if (typeof cs.bidirectionalSync === "function") cs.bidirectionalSync({ silent: true }); } catch (e) {}
      }, 1500);
    } catch (e) {}
    Logger.info("[v1.1.280] 已从本机备份恢复云绑定并接回同步");
    return true;
  } catch (e) { return false; }
}
/* v1.1.280：设置防回退——
   ① 设置改动先记本地修改时刻与待上传标记（随 DB 持久化），上传成功用云端返回的 updatedAt 校准
      _cloudUpdatedAt，避免「刚改的设置还没传上去，更新重启后被云端旧值盖回默认」；
   ② 外观/壁纸/字体/地图折叠/自动休假起点/围栏证据/绑定信息等 localStorage 偏好随 SQLite settings 备份
      （_uiPrefs），哪怕 WebView 本地存储丢失也能从原生库恢复，不再回到默认值。 */
var WT_UI_PREF_KEYS = [
  "worktime_theme", "worktime_theme_auto", "wt_wallpaper", "wt_font",
  /* v1.1.281：wt_map_collapsed 不进备份——重启一律默认收起，不恢复上次展开态 */
  "wt_auto_leave_since", "wt_fence_seen", "wt_update_skip", "ai_api_key", "ai_custom",
  "device_id", "cloud_openid", "bound_bind_code", "wt_admin_license"
];
function collectUiPrefs() {
  var o = {};
  for (var i = 0; i < WT_UI_PREF_KEYS.length; i++) {
    var k = WT_UI_PREF_KEYS[i];
    try { var v = localStorage.getItem(k); if (v !== null && v !== undefined) o[k] = v; } catch (e) {}
  }
  return o;
}
function applyRestoredUiPrefs() {
  try { if (typeof initTheme === "function") initTheme(); } catch (e) { _silent("uiPrefs.theme", e); }
  try { if (typeof wpLoad === "function") wpLoad(); } catch (e) { _silent("uiPrefs.wp", e); }
  try { if (typeof fontLoadState === "function") fontLoadState(); } catch (e) { _silent("uiPrefs.font", e); }
  try {
    if (typeof document !== "undefined") {
      var wrap = document.querySelector(".map-wrap");
      var c = localStorage.getItem("wt_map_collapsed");
      if (wrap && c !== null) wrap.classList.toggle("collapsed", c === "1");
    }
  } catch (e) {}
}
function restoreUiPrefsFromSQLite(p) {
  if (!p || typeof p !== "object") return 0;
  var n = 0;
  for (var i = 0; i < WT_UI_PREF_KEYS.length; i++) {
    var k = WT_UI_PREF_KEYS[i];
    if (p[k] === null || p[k] === undefined) continue;
    try {
      if (localStorage.getItem(k) === null) { localStorage.setItem(k, String(p[k])); n++; }
    } catch (e) {}
  }
  if (n > 0) { try { applyRestoredUiPrefs(); } catch (e) {} }
  if (n > 0) { try { Logger.info("[v1.1.280] 已从原生库恢复 " + n + " 项本地偏好"); } catch (e) {} }
  return n;
}
let DB = loadDB();
_lastSettingsFp = settingsFingerprint();
/* v1.1.280：上次更新/重启前有无未上传的设置改动——有则开机先推上去，不让云端旧值盖回 */
try { if (DB && DB._settingsPending) _settingsDirty = true; } catch (e) {}
let storageAvailable = false;
function checkStorage() {
  try {
    const testKey = "__storage_test__";
    const testValue = "test";
    localStorage.setItem(testKey, testValue);
    const read = localStorage.getItem(testKey);
    localStorage.removeItem(testKey);
    return read === testValue;
  } catch (e) { return false; }
}
function updateStorageWarning() {
  const el = $("#storage-warn");
  if (!storageAvailable && el) el.classList.remove("hidden");
  else if (el) el.classList.add("hidden");
}

// 获取原生插件
