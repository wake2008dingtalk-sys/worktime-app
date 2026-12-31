/* ===================== 事件绑定 ===================== */
$("#btn-gps").addEventListener("click", () => {
  // T7.1：GPS 按钮只做「启动/停止真实定位」；模拟定位入口已移到设置页「演示模式」
  if (locMode === "gps") { stopLoc(); toast("已停止 GPS", "ok"); }
  else { startGPS(); }
});
$("#btn-check").addEventListener("click", doCheck);

/* v1.1.36：VPN 保活按钮已移除 */
$("#btn-bmap").addEventListener("click", () => {
  if (!lastPos) { toast("请先获取定位", "warn"); return; }
  openBMap(lastPos.lat, lastPos.lng, "我的实时位置", fmtClock(Date.now()) + " · 精度 " + Math.round(lastPos.acc || 0) + "m");
});
$("#save-pay").addEventListener("click", () => {
  const r = parseFloat($("#set-pay").value);
  if (isNaN(r) || r < 0 || r > 9999) { toast("请输入有效时薪", "warn"); return; }
  // T4.2：时薪变更先冻结历史，历史日收入按快照 rate 锁定，今天起按新值
  if (!changeDefaults({ payRate: Math.round(r * 100) / 100 })) {
    toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad"); return;
  }
  toast("时薪已更新（历史记录已锁定）", "ok");
});
$("#save-break").addEventListener("click", () => {
  const v = parseInt($("#set-break").value, 10);
  if (isNaN(v) || v < 0 || v > 300) { toast("午休时长请输入 0–300 分钟之间的数字", "warn"); return; }
  if (!changeDefaults({ dailyBreakMinutes: v })) {
    toast("保存失败：浏览器限制了本地存储", "bad"); return;
  }
  { const _di = window.__wtDefaultChangeInfo || {}; const _warn = !!(_di.todayStuck || (_di.kept && _di.kept.length));
    toast(wtDefaultSavedText("默认每日午休已更新（历史已锁定）"), _warn ? "warn" : "ok", _warn ? 6000 : 3000); }
});
$("#save-fence").addEventListener("click", () => {
  const v = parseInt($("#set-fence").value, 10);
  if (isNaN(v) || v < 50 || v > 2000) { toast("围栏半径请输入 50-2000 米", "warn"); return; }
  DB.fenceRadius = v;
  if (!saveDB()) { toast("保存失败：浏览器限制了本地存储", "bad"); return; }
  if (bmap) anchorWorkLayer({ pan: false });  /* v1.1.170：半径变了，三者按新半径重绑到当前地址 */
  renderAll();
  toast("围栏半径已保存为 " + v + " 米", "ok");
});
$("#save-start").addEventListener("click", () => {
  const v = $("#set-start").value;
  if (parseHM(v) == null) { toast("请输入有效的上班时间（HH:MM）", "warn"); return; }
  // T3.2：默认值变更走 changeDefaults（先冻结历史再应用新值）
  if (!changeDefaults({ dailyStartTime: v })) {
    toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad"); return;
  }
  { const _di = window.__wtDefaultChangeInfo || {}; const _warn = !!(_di.todayStuck || (_di.kept && _di.kept.length));
    toast(wtDefaultSavedText("默认上班时间已更新（历史记录已锁定）"), _warn ? "warn" : "ok", _warn ? 6000 : 3000); }
});
$("#save-end").addEventListener("click", () => {
  const v = $("#set-end").value;
  if (parseHM(v) == null) { toast("请输入有效的下班时间（HH:MM）", "warn"); return; }
  if (!changeDefaults({ dailyEndTime: v })) {
    toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad"); return;
  }
  { const _di = window.__wtDefaultChangeInfo || {}; const _warn = !!(_di.todayStuck || (_di.kept && _di.kept.length));
    toast(wtDefaultSavedText("默认下班时间已更新（历史记录已锁定）"), _warn ? "warn" : "ok", _warn ? 6000 : 3000); }
});
$("#save-place").addEventListener("click", () => {
  const lat = parseFloat($("#set-lat").value), lng = parseFloat($("#set-lng").value);
  if (isNaN(lat) || isNaN(lng)) { toast("请输入有效经纬度", "warn"); return; }
  DB.workPlace = { lat, lng, name: DB.workPlace.name || "工作地点" };
  if (!saveDB()) { toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad"); return; }
  updateMapWorkPlace(lat, lng);
  renderAll();
  toast("工作地点已更新", "ok");
});

/* 输入框联动地图：经纬度变化时自动更新标记位置 */
/* v1.1.9 D3：APK 端地图是原生百度地图 SDK（原生 BaiduMap 插件），浏览器 JS API 的 bmap 恒为 null。
   原实现只走 bmap 分支 → APK 端改完工作地后红标/围栏停在旧位置，必须杀进程重启才刷新，
   用户会误以为"没保存成功"。现在优先走原生插件：addWorkMarker / drawFence 内部会先移除旧覆盖物，可重复调用。
   注意坐标系：DB.workPlace / lastPos 存的都是 WGS84，而百度原生 SDK 的 LatLng 用的是 BD09，
   必须先转换再传，否则红标与围栏会整体偏移约 1 公里。 */
function wgs84ToBd09Obj(lat, lng) {
  const bd = wgs84ToBd09(lat, lng);
  return { lat: bd.lat, lng: bd.lng };
}
/* v1.1.170：唯一入口——圈 / 扇面 / 工作点永远跟着 DB.workPlace 走。
   任何改了工作地址的地方（设置页保存、搜索结果采纳、设为当前位置、微调、云端同步、导入恢复）
   都只调这一个函数，地址一换三者立刻重绑到新地址，不会再出现「地址换了、圈还在老地方」。 */
var workAnchorPending = false;
function anchorWorkLayer(opt) {
  try {
    opt = opt || {};
    const wp = DB.workPlace;
    if (!wp || typeof wp.lat !== "number" || typeof wp.lng !== "number") return false;
    if (!bmap) { workAnchorPending = true; return false; }   /* 地图还没建好，等 initBMapNow 再绑 */
    const bd = wgs84ToBd09Point(wp.lat, wp.lng);
    if (opt.pan !== false) { try { bmap.panTo(bd); } catch (e0) {} }
    startFenceRadar(bd);        /* 内部 layoutWorkLayer()：三者一起按新地址重建 */
    /* v1.1.181：整圈拟合——装不下就降缩放、装得下就摆到卡片光学中心。
       pan 后等 360ms（panTo 动画约 300ms），不 pan 时 220ms 足够 */
    scheduleFitFenceCard(opt.pan !== false ? 360 : 220);
    updateWorkLabel();
    workAnchorPending = false;
    return true;
  } catch (e) {
    Logger.warn("anchorWorkLayer:", e && e.message);
    return false;
  }
}

function updateMapWorkPlace(lat, lng) {
  const NP = wtNativeMapOn() ? wtBaiduMap() : null;
  if (NP) {
    try {
      const wpTitle = (DB.workPlace && DB.workPlace.name) || "工作地点";
      const bd = wgs84ToBd09Obj(lat, lng);
      if (NP.setCenter) { try { var _sc = NP.setCenter({ lat: bd.lat, lng: bd.lng }); if (_sc && typeof _sc.catch === "function") _sc.catch(function () {}); } catch (e0) { Logger.warn("setCenter:", e0); } }
      NP.addWorkMarker({ lat: bd.lat, lng: bd.lng, title: wpTitle }).catch(function (e1) { Logger.warn("addWorkMarker:", e1); });
      NP.drawFence({ lat: bd.lat, lng: bd.lng, radius: DB.fenceRadius || 200 }).catch(function (e2) { Logger.warn("drawFence:", e2); });
    } catch (e) { Logger.error("native updateMapWorkPlace error:", e); }
    return;
  }
  /* v1.1.170：不再自己算坐标——统一走 anchorWorkLayer，读 DB.workPlace 这个唯一来源 */
  if (!anchorWorkLayer({ pan: true })) {
    Logger.warn("地图未初始化，已登记待绑定（initBMapNow 时自动锁上）");
  }
}
function onLatLngInput() {
  const lat = parseFloat($("#set-lat").value);
  const lng = parseFloat($("#set-lng").value);
  if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
    updateMapWorkPlace(lat, lng);
  }
}
$("#set-lat").addEventListener("input", onLatLngInput);
$("#set-lng").addEventListener("input", onLatLngInput);
$("#set-lat").addEventListener("blur", onLatLngInput);
$("#set-lng").addEventListener("blur", onLatLngInput);
$("#mode-standard").addEventListener("click", function() {
  DB.powerMode = "standard"; DB.pollInterval = 30;
  saveDB(); renderSettings();
  toast("已切换标准模式：30秒轮询，灵敏围栏检测", "ok");
});
$("#mode-low").addEventListener("click", function() {
  DB.powerMode = "low"; DB.pollInterval = 60;
  saveDB(); renderSettings();
  toast("已切换低功耗模式：60秒轮询，放宽定位精度", "ok");
});
// VPN 保活模式切换
/* v1.1.36：VPN 模式切换已移除 */
/* v1.1.36：VPN 模式切换已移除 */
$("#auto-check-in").addEventListener("change", function() {
  DB.autoCheckIn = this.checked;
  saveDB();
  toast(this.checked ? "自动签到已开启" : "自动签到已关闭", this.checked ? "ok" : "warn");
});
/* v1.1.265：未到岗自动休假开关（派生显示，不改 DB.holidays） */
$("#auto-leave-miss").addEventListener("change", function() {
  /* v1.1.275：取消「未到岗自动休假」前，先把此刻已判定出的自动休假日固化为正式假期标记，
     取消后这些标记保持原样（不消失、不被改动） */
  if (!this.checked) {
    try { effectiveHolSet(); } catch (e) { _silent("autoLeave.commitBeforeOff", e); }
  }
  DB.autoLeaveMiss = this.checked;
  if (this.checked && typeof autoLeaveSince === "function") {
    /* 重新开启时起点仍是首次启用日；首次启用写当天，保证不倒改历史 */
    try { autoLeaveSince(); } catch (e) {}
  }
  saveDB();
  Toast_autoLeave();
  try { renderAll(); } catch (e) { _silent("autoLeave.render", e); }
});
function Toast_autoLeave() {
  toast(DB.autoLeaveMiss !== false ? "未到岗自动休假已开启（过了下班时间无打卡且没到过围栏 → 按休假显示）"
                                   : "未到岗自动休假已关闭", DB.autoLeaveMiss !== false ? "ok" : "warn");
}
/* v1.1.273：当日跟随设置变动勾选 —— 开启时若今日在工作状态，立刻把当前默认设置应用到今天 */
$("#set-follow-today").addEventListener("change", function() {
  DB.followTodayOnChange = !!this.checked;
  var applied = false;
  if (this.checked) { try { applied = _followTodayApplyDefaults(); } catch (e) { _silent("followToday.chk", e); } }
  if (!saveDB()) { toast("保存失败：浏览器限制了本地存储", "bad"); return; }
  try { renderAll(); } catch (e) { _silent("followToday.render", e); }
  if (!this.checked) {
    toast("当日跟随设置变动已关闭：之后改设置不会改动今天", "warn", 4000);
    return;
  }
  if (applied) {
    try {
      var t = getTodayWorkTimes();
      toast("当日跟随设置变动已开启；今日已按当前设置 " + t.startStr + "–" + t.endStr + " 计算", "ok", 5000);
    } catch (e) { toast("当日跟随设置变动已开启；今日已按当前设置计算", "ok", 4000); }
  } else {
    toast("当日跟随设置变动已开启；今日不在工作状态（未签到或已签退），不改今天", "ok", 5000);
  }
});
$("#save-place-name").addEventListener("click", () => {
  const name = $("#set-place-name").value.trim();
  DB.workPlace.name = name || "工作地点";
  if (!saveDB()) { toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad"); return; }
  updateWorkLabel();
  renderAll();
  toast("地点名称已更新", "ok");
});
