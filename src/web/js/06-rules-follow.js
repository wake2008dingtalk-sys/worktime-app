/* ===== v1.1.273：当日跟随设置变动 =====
   复选框「当日跟随设置变动」(DB.followTodayOnChange，默认开)：
   仅当今日仍处于工作状态（今天的最后一条有效记录是上班 in、尚未签退）时，保存/修改默认设置
   （每日上班/下班/午休/时薪/计费模式）会把今日班次定成新的默认值：
     写入 dayConfigMap[今天] = {…, followToday:true}（盖过今天的周几规则/单独班次），
     今日工时/收入/目标/原生同步/签退快照全部立刻按新值算。
   未签到、已签退、休息日等非工作状态不改今天；签退后该配置保留为今天定稿；
   明天及以后仍按各自的默认与周期班次。 */
function isTodayWorking(db) {
  try {
    db = db || DB;
    const dk = dateKey(new Date());
    const recs = (db.records || []).filter(function (r) {
      return r && !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk;
    }).sort(function (a, b) { return a.time - b.time; });
    return recs.length > 0 && recs[recs.length - 1].type === "in";
  } catch (e) { return false; }
}
function _defaultsConfigOf(db) {
  db = db || DB;
  var b = parseInt(db.dailyBreakMinutes);
  return {
    start: db.dailyStartTime || "09:00",
    end: db.dailyEndTime || null,
    breakMin: Math.max(0, isNaN(b) ? 30 : b),
    rate: db.payRate || 0,
    mode: db.billMode || "shift",
    off: false,
    hours: (parseFloat(db.dailyHours) || 8)
  };
}
/* patch 传了就只覆盖这次真正动到的字段，其余字段保留「今天当前生效口径」（周期班次或已有跟随覆盖）。
   v1.1.335：2026-12-30 现场 —— 周三周期班次 07:00–19:00，只因今天改过时薪/午休，就被旧的
   「整包默认值」跟随覆盖冲成默认班次（07:00–21:00 / 目标 13h30m），19:00 离岗还被判早班。
   不传 patch（勾选框开启时调用）保持原口径：整包落当前默认设置。 */
function _followTodayApplyDefaults(patch) {
  try {
    if (!DB || DB.followTodayOnChange === false) return false;
    if (!isTodayWorking(DB)) return false;
    var today = dateKey(new Date());
    if (!DB.dayConfigMap || typeof DB.dayConfigMap !== "object") DB.dayConfigMap = {};
    var dft = _defaultsConfigOf(DB);
    var cfg;
    if (!patch || typeof patch !== "object") {
      cfg = { start: dft.start, end: dft.end, breakMin: dft.breakMin, rate: dft.rate, mode: dft.mode, off: false, hours: dft.hours };
    } else {
      var base = dayConfigOf(today) || dft;
      var has = function (k) { return Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined; };
      var bBreak = (base.breakMin != null) ? Math.max(0, parseInt(base.breakMin) || 0) : dft.breakMin;
      cfg = {
        start: has("dailyStartTime") ? (parseHM(patch.dailyStartTime) != null ? patch.dailyStartTime : base.start) : ((base.start != null && base.start !== "") ? base.start : dft.start),
        end: has("dailyEndTime") ? (parseHM(patch.dailyEndTime) != null ? patch.dailyEndTime : null) : ((base.end != null && base.end !== "") ? base.end : null),
        breakMin: has("dailyBreakMinutes") ? Math.max(0, parseInt(patch.dailyBreakMinutes) || 0) : bBreak,
        rate: has("payRate") ? patch.payRate : (base.rate != null ? base.rate : dft.rate),
        mode: has("billMode") ? (patch.billMode === "actual" ? "actual" : "shift") : (base.mode || dft.mode),
        off: false,
        hours: (parseFloat(DB.dailyHours) || 8)
      };
    }
    DB.dayConfigMap[today] = {
      start: cfg.start, end: cfg.end, breakMin: cfg.breakMin, rate: cfg.rate,
      mode: cfg.mode, off: false, hours: cfg.hours,
      followToday: true, updatedAt: Date.now()
    };
    /* v1.1.348：今日跟随不能只写 dayConfigMap —— 今天已有记录的 cfg 快照也要同步成新值。
       现场（2026-12-31）：上班后把下班 21:00 改成 22:00，设置页「每班工时」已是 14.5，
       但记录仍 21:00 / 13.5h / ¥283.50 / 状态「正常」：rIn.cfg 还是签到时的 21:00 快照，
       21:00 离开围栏原生 auto_early 签回的 out 被判 earlyOut = out.time < 快照.endMs → 21:00 < 21:00 不成立
       → 不显示「早班」、工时按整班旧值算。同步快照后：早班判定用 22:00 → 21:00 < 22:00 → 早班，
       工时按 上班→整点 扣午休，目标 14.5h。签退后 isTodayWorking 为假不会走到这里（今天定稿不动）。 */
    try {
      if (!Array.isArray(DB.records)) DB.records = [];
      var snapFollow = recordCfgSnapshot(today);
      DB.records.forEach(function (r) {
        if (!r || r.deleted) return;
        if ((r.dateKey || dateKey(new Date(r.time))) !== today) return;
        r.cfg = { start: snapFollow.start, end: snapFollow.end, breakMin: snapFollow.breakMin, rate: snapFollow.rate, mode: snapFollow.mode, off: snapFollow.off, hours: snapFollow.hours };
        r.updatedAt = Date.now();
      });
    } catch (eSC) { if (typeof _silent === "function") _silent("followToday.syncRecCfg", eSC); }
    return true;
  } catch (e) { if (typeof _silent === "function") _silent("followToday.apply", e); return false; }
}
/* 保存按钮的提示文案：已同步哪些周几规则 / 哪些规则另有设置 / 今天是否仍被单独班次挡住 / 今日已跟随 */
function wtDefaultSavedText(base) {
  var txt = base || "已保存";
  var info = (typeof window !== "undefined" && window.__wtDefaultChangeInfo) || {};
  if (info.todayFollow) txt += "；今日已跟随新设置（" + info.todayFollow + "）";
  if (info.synced && info.synced.length) txt += "；已同步周期班次：" + info.synced.join("、");
  if (info.kept && info.kept.length) txt += "；周期班次另有设置未改：" + info.kept.join("；");
  if (info.dayCfgOnly) txt += "；注意：今天单独设过班次（" + info.todayStuck + "），默认值从明天起生效";
  else if (info.todayStuck) txt += "；注意：今天仍按周期班次（" + info.todayStuck + "）计算，要改请点「按周几设置」";
  return txt;
}
function changeDefaults(patch) {
  freezeHistory(); // 此时 patch 尚未应用，固化的是旧值
  const oldVals = {
    start: DB.dailyStartTime,
    end: DB.dailyEndTime,
    breakMin: (isNaN(parseInt(DB.dailyBreakMinutes)) ? 30 : parseInt(DB.dailyBreakMinutes))
  };
  Object.assign(DB, patch || {});
  const syncInfo = _syncWeekdayRulesWithDefaults(patch || {}, oldVals);
  /* v1.1.273：当日处于工作状态且勾选「当日跟随设置变动」→ 今日班次立刻改用新默认值
     v1.1.335：只跟随这次改动的字段（改时薪不再把今天的周期班次冲成默认班次） */
  const followed = _followTodayApplyDefaults(patch || {});
  if (followed) { try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (eCR) {} }   /* v1.1.348：今天记录快照已改，触发上传 */
  if (!saveDB()) return false;
  syncNativeSettings();
  renderAll();
  /* v1.1.21：今天如果被"按天设置/班次编辑"单独覆盖过，默认值是盖不动今天的。
     不提示的话，用户会觉得"设置保存了但计算没变"。v1.1.271：改为把提示放进
     __wtDefaultChangeInfo，由保存按钮的 toast 统一展示（不再被外层 toast 立刻覆盖）。 */
  let todayStuck = "", dayCfgOnly = false, todayFollow = "";
  try {
    const dk = dateKey(new Date());
    if (followed) {
      const effF = dayConfigOf(dk);
      const tF = cfgTimesFor(dk, effF);
      todayFollow = tF.startStr + "–" + tF.endStr;
    }
    const eff = dayConfigOf(dk);
    const diff = !!(patch && (
      (patch.dailyStartTime != null && eff.start !== patch.dailyStartTime) ||
      (patch.dailyEndTime != null && eff.end !== patch.dailyEndTime) ||
      (patch.dailyBreakMinutes != null && (parseInt(eff.breakMin) || 0) !== (parseInt(patch.dailyBreakMinutes) || 0))));
    if (diff) {
      const t2 = cfgTimesFor(dk, eff);
      todayStuck = t2.startStr + "–" + t2.endStr;
      const mapCfg = DB.dayConfigMap && DB.dayConfigMap[dk];
      dayCfgOnly = !!(mapCfg && mapCfg.userEdited);
    }
  } catch (e) {}
  window.__wtDefaultChangeInfo = { synced: syncInfo.synced, kept: syncInfo.kept, todayStuck: todayStuck, dayCfgOnly: dayCfgOnly, todayFollow: todayFollow };
  return true;
}
/* v1.1.335：周期班次保存后让「今天」也立即按新规则走。
   现场（2026-12-30）：周三周期班次 07:00–19:00，但今天被「当日跟随设置变动」留下的
   dayConfigMap[今天].followToday（默认班次 07:00–21:00 / 13h30m）挡住，19:00 离岗又被原生
   按 21:00 判成早退 → 记录显示「早班 19:00 · 11.6h · ¥243.66 · 完成 86%」，周期班次像没生效。
   规则：保存周期班次时 ——
     ① 今天若被「单独班次 / 补录 / 修正打卡时刻」显式改过（userEdited 或 src）→ 今天不动并说明；
     ② 否则清掉今天的跟随覆盖（followToday），今天按新规则重算，并把今天记录的配置快照同步成新规则
        （今天已签退也同步：用户刚刚亲手改了「今天周几几点上下班」这条规则）；
     ③ 历史日不动（changeWeekdayRules 已先 freezeHistory 按旧规则锁定）。 */
function wtRuleApplyToToday() {
  var info = { applied: false, blocked: false, startStr: "", endStr: "", records: 0, clearedOverride: false, rest: false };
  try {
    var today = dateKey(new Date());
    if (!DB.dayConfigMap || typeof DB.dayConfigMap !== "object") DB.dayConfigMap = {};
    var cur = DB.dayConfigMap[today];
    if (cur && (cur.userEdited || cur.src)) {
      info.blocked = true;
      var tc = cfgTimesFor(today, cur);
      info.startStr = tc.startStr; info.endStr = tc.endStr;
      return info;
    }
    if (cur) { info.clearedOverride = true; delete DB.dayConfigMap[today]; }
    var c = _liveConfigFor(DB, today);
    var t = cfgTimesFor(today, c);
    info.startStr = t.startStr; info.endStr = t.endStr;
    info.rest = !!c.off;
    info.applied = true;
    if (c.off) return info;
    var snap = recordCfgSnapshot(today);
    (DB.records || []).forEach(function (r) {
      if (!r || r.deleted) return;
      if ((r.dateKey || dateKey(new Date(r.time))) !== today) return;
      r.cfg = { start: snap.start, end: snap.end, breakMin: snap.breakMin, rate: snap.rate, mode: snap.mode, off: snap.off, hours: snap.hours };
      r.updatedAt = Date.now();
      info.records++;
    });
  } catch (e) { if (typeof _silent === "function") _silent("weekday.applyToday", e); }
  return info;
}
// 周几规则保存入口
function changeWeekdayRules(rules) {
  freezeHistory();
  DB.weekdayRules = rules || {};
  var todayInfo = wtRuleApplyToToday();   /* v1.1.335：今天一起生效（被单独班次挡住的除外） */
  if (!saveDB()) return false;
  window.__wtRuleSaveInfo = todayInfo;
  if (todayInfo.records) { try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (e) {} }
  syncNativeSettings();
  renderAll();
  return true;
}
function getTodayWorkTimes() {
  const todayKey = dateKey(new Date());
  const cfg = dayConfigOf(todayKey);
  const t = cfgTimesFor(todayKey, cfg);
  return {
    startMs: t.startMs, endMs: t.endMs, startStr: t.startStr, endStr: t.endStr,
    hours: (t.endMs - t.startMs) / 3600000, cfg: cfg
  };
}
let _notifySeq = 3000; // T7.11#4：通知 ID 自增，避免同秒通知互相覆盖
function notify(title, body) {
  // 优先使用 Capacitor 本地通知（在原生 APK 中弹出系统通知栏，类似微信通知）
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) {
    try {
      window.Capacitor.Plugins.LocalNotifications.schedule({
        notifications: [{
          title: title,
          body: body,
          id: (_notifySeq = (_notifySeq % 2147483000) + 1),
          schedule: { at: new Date(Date.now() + 300) },
          smallIcon: "ic_launcher",
          largeIcon: "ic_launcher",
          iconColor: "#00E5FF"
        }]
      });
      return;
    } catch (e) { Logger.error("LocalNotification schedule error:", e); }
  }
  // 回退到浏览器 Web Notification（PWA / 浏览器环境）
  if (!("Notification" in window)) return;
  if (Notification.permission === "granted") {
    try { new Notification(title, { body, icon: "", badge: "" }); } catch (e) {}
  } else if (Notification.permission !== "denied") {
    Notification.requestPermission().then(p => {
      if (p === "granted") { try { new Notification(title, { body, icon: "", badge: "" }); } catch (e) {} }
    });
  }
}
function computePay(minutes, rate) {
  return Math.round((minutes / 60) * (rate || 0) * 100) / 100;
}
function fmtMoney(v) {
  return "¥" + Number(v || 0).toFixed(2);
}
// v107修复：全局 HTML 转义（含引号，防止云端/用户数据注入属性上下文造成 XSS）
function escapeHtml(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g,
      "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
// v107修复：refreshAfterEdit 引用的长时长格式化（此前全文无定义，编辑/删除班次即 ReferenceError）
function fmtDurLong(min) {
  min = Math.max(0, Math.round(min));
  if (min < 60) return min + "分钟";
  const h = Math.floor(min / 60), m = min % 60;
  return m ? h + "小时" + m + "分钟" : h + "小时";
}
// v3：按日期取账面配置（历史日优先 dayConfigMap 快照，今天/未来走实时配置）
function getWorkTimesForDate(dayKey) {
  const cfg = dayConfigOf(dayKey);
  const t = cfgTimesFor(dayKey, cfg);
  return {
    startMs: t.startMs, endMs: t.endMs, hours: (t.endMs - t.startMs) / 3600000,
    startStr: t.startStr, endStr: t.endStr, cfg: cfg
  };
}
// v107修复：存量记录迁移——补 id / dateKey / updatedAt（旧记录缺 dateKey 曾导致删除与云同步合并键永不命中）
function migrateRecords(recs) {
  if (!Array.isArray(recs)) return false;
  let changed = false;
  recs.forEach(function(r) {
    if (!r || typeof r.time !== "number") return;
    if (!r.id) { r.id = "r" + r.time.toString(36) + Math.random().toString(36).slice(2, 5); changed = true; }
    if (!r.dateKey) { r.dateKey = dateKey(new Date(r.time)); changed = true; }
    if (!r.updatedAt) { r.updatedAt = r.time; changed = true; }
  });
  return changed;
}
// v107修复：统一的数据默认值填充（此前 4 处复制粘贴且兜底城市互相矛盾：seedData 苏州 / loadDB 北京）
/* v1.1.272：升级一次性对齐 —— 旧版（≤1.1.270）改「每日下班时间」时不会同步周期班次，
   导致本机出现「默认 23:00、周几规则仍 21:00」→ 每日工时卡 13.5h。
   条件收得很紧：所有启用的周几规则班次时间完全一致（=旧默认副本）且与当前默认不同，
   才按当前默认对齐；特意按天设过不同时间的规则不动。 */
function _weekdayRules271On(d) {
  try {
    if (!d) return 0;
    var wr = d.weekdayRules || {};
    var keys = Object.keys(wr).filter(function (k) {
      var r = wr[k]; return r && !r.off && r.start && r.end;
    });
    if (!keys.length) return 0;
    var first = wr[keys[0]];
    var same = keys.every(function (k) {
      var r = wr[k];
      return r.start === first.start && r.end === first.end &&
        ((parseInt(r.breakMin) || 0) === (parseInt(first.breakMin) || 0));
    });
    var defStart = d.dailyStartTime || "09:00";
    var defEnd = d.dailyEndTime || null;
    var defBreak = isNaN(parseInt(d.dailyBreakMinutes)) ? 30 : parseInt(d.dailyBreakMinutes);
    var differs = (first.start !== defStart) || ((first.end || null) !== (defEnd || null)) ||
      ((parseInt(first.breakMin) || 0) !== defBreak);
    if (!same || !differs) return 0;
    keys.forEach(function (k) {
      wr[k].start = defStart;
      if (defEnd) wr[k].end = defEnd;
      wr[k].breakMin = defBreak;
    });
    return keys.length;
  } catch (e) { if (typeof _silent === "function") _silent("weekdaySync271", e); return 0; }
}
/* 启动后（首读闸门放行）调用：若内存里刚迁移过，落盘并同步原生/云端 */
function wtMigrateWeekdayRules271() {
  try {
    if (!DB || !DB._wtMigrated271) return 0;
    delete DB._wtMigrated271;
    DB._weekdayRuleSync271 = 1;
    if (typeof saveDB === "function") saveDB();
    if (typeof renderAll === "function") renderAll();
    if (typeof syncNativeSettings === "function") syncNativeSettings();
    return 1;
  } catch (e) { if (typeof _silent === "function") _silent("weekdaySync271.boot", e); return 0; }
}
/* v1.1.278：原生围栏抖动会写出多组 in/out（含 0 分钟自动早班对）。
   一次性清理：含 auto_early 的脏日只保留「最早一条上班 in」与「最晚一条有效下班 out」
   （优先非 auto_early 的 out，保住用户后来的手动签退），其余软删除。 */
function cleanupAutoEarlyJunk(d) {
  if (!d || !Array.isArray(d.records)) return 0;
  var byDay = {};
  d.records.forEach(function (r) {
    if (!r || r.deleted) return;
    var dk = r.dateKey || dateKey(new Date(r.time));
    (byDay[dk] = byDay[dk] || []).push(r);
  });
  var now = Date.now(), changed = 0;
  Object.keys(byDay).forEach(function (dk) {
    var recs = byDay[dk].slice().sort(function (a, b) { return a.time - b.time; });
    var ins = recs.filter(function (r) { return r.type === "in"; });
    var outs = recs.filter(function (r) { return r.type === "out"; });
    if (ins.length <= 1 && outs.length <= 1) return;
    var hasAutoEarly = outs.some(function (r) { return r.source === "auto_early"; });
    if (!hasAutoEarly) return;
    var keepIn = ins[0] || null;
    var validOuts = keepIn ? outs.filter(function (r) { return r.time > keepIn.time; }) : outs;
    if (!validOuts.length) validOuts = outs;
    var nonEarly = validOuts.filter(function (r) { return r.source !== "auto_early"; });
    var pool = nonEarly.length ? nonEarly : validOuts;
    var keepOut = pool[pool.length - 1] || null;
    recs.forEach(function (r) {
      if (r === keepIn || r === keepOut) return;
      r.deleted = true; r.updatedAt = now; changed++;
    });
  });
  return changed;
}
/* v1.1.279：一次性修正 12-22 / 12-23 两条事故记录（仅本机这两日，跑一次即打标记）：
   ① 12-23：午休离开被误判 auto_early 记到 12:00 → 实际 19:00 下班，把唯一那条早退 out 改回 19:00、
      来源改 auto_native（不再标早班），按 07:00–19:00 班次口径恢复 11h30m / 100%。
   ② 12-22：只有上班卡没有下班卡（旧版原生没补写）→ 补一条 21:00 下班记录（沿用当时 07:00–21:00 快照），
      「昨日未签退」提示随之消失。 */
function repairRecords2312V279() {
  if (!DB || DB._repair2312V279) return 0;
  DB._repair2312V279 = 1;
  var now = Date.now(), changed = 0;
  var recs23 = (DB.records || []).filter(function (r) {
    return r && !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === "2026-12-23";
  });
  var ins23 = recs23.filter(function (r) { return r.type === "in"; });
  var outs23 = recs23.filter(function (r) { return r.type === "out"; });
  if (ins23.length === 1 && outs23.length === 1 && outs23[0].source === "auto_early") {
    var o = outs23[0];
    var od = new Date(o.time);
    if (od.getFullYear() === 2026 && od.getMonth() === 11 && od.getDate() === 23 && od.getHours() === 12) {
      o.time = new Date(2026, 11, 23, 19, 0, 0).getTime();
      o.source = "auto_native";
      o.updatedAt = now;
      o.repairedBy = "v1.1.279";
      changed++;
    }
  }
  var recs22 = (DB.records || []).filter(function (r) {
    return r && !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === "2026-12-22";
  });
  var ins22 = recs22.filter(function (r) { return r.type === "in"; }).sort(function (a, b) { return a.time - b.time; });
  var outs22 = recs22.filter(function (r) { return r.type === "out"; });
  if (ins22.length >= 1 && outs22.length === 0) {
    var inR = ins22[ins22.length - 1];
    DB.records.push({
      id: "repair_20261222_out",
      type: "out",
      time: new Date(2026, 11, 22, 21, 0, 0).getTime(),
      dateKey: "2026-12-22",
      lat: inR.lat != null ? inR.lat : null,
      lng: inR.lng != null ? inR.lng : null,
      acc: inR.acc != null ? inR.acc : null,
      dist: inR.dist != null ? inR.dist : null,
      fenceRadius: inR.fenceRadius != null ? inR.fenceRadius : (DB.fenceRadius || 100),
      cfg: inR.cfg || (typeof recordCfgSnapshot === "function" ? recordCfgSnapshot("2026-12-22") : null),
      source: "auto_native",
      updatedAt: now,
      repairedBy: "v1.1.279"
    });
    changed++;
  }
  return changed;
}
function normalizeDB(d) {
  if (!d || typeof d !== "object") d = {};
  if (!Array.isArray(d.records)) d.records = [];
  migrateRecords(d.records);
  if (d.dailyHours === undefined) d.dailyHours = 8;
  if (d.dailyHoursMap === undefined) d.dailyHoursMap = {};
  if (d.dailyStartTime === undefined) d.dailyStartTime = "09:00";
  if (d.dailyStartTimeMap === undefined) d.dailyStartTimeMap = {};
  if (d.dailyEndTime === undefined) d.dailyEndTime = "18:00";
  if (d.dailyEndTimeMap === undefined) d.dailyEndTimeMap = {};
  if (d.dailyBreakMinutes === undefined) d.dailyBreakMinutes = 30;
  if (d.dailyBreakMap === undefined) d.dailyBreakMap = {};
  if (d.autoCheckIn === undefined) d.autoCheckIn = true;
  if (d.autoLeaveMiss === undefined) d.autoLeaveMiss = true;   /* v1.1.265：未到岗自动按休假显示（默认开） */
  if (d.followTodayOnChange === undefined) d.followTodayOnChange = true;   /* v1.1.273：当日跟随设置变动（默认开，仅今日工作中生效） */
  if (d.fenceRadius === undefined) d.fenceRadius = 200;
  if (d.powerMode === undefined) d.powerMode = "standard";
  if (d.pollInterval === undefined) d.pollInterval = 30;
  if (d.payRate === undefined) d.payRate = 25;
  if (d.vpnKeepAlive === undefined) d.vpnKeepAlive = "manual"; // T6.3：VPN 保活默认关闭，用户设置里可改回自动
  // v3 账面配置层默认值（旧数据自动升级）
  if (!d.dayConfigMap || typeof d.dayConfigMap !== "object") d.dayConfigMap = {};
  if (!d.weekdayRules || typeof d.weekdayRules !== "object") d.weekdayRules = {};
  if (d.billMode === undefined) d.billMode = "shift";
  if (d.fence && !d.workPlace) { d.workPlace = { lat: d.fence.lat, lng:
      d.fence.lng }; delete d.fence; delete d.strict; }
  if (!d.workPlace) d.workPlace = { lat: 31.2988, lng: 120.5853, name: "苏州市" };
  if (d.workPlace && !d.workPlace.name) d.workPlace.name = "苏州市";
  // v3：升级时给"有记录的历史日"固化账面快照（不改写任何记录）
  migrateToV3(d);
  /* v1.1.14：给没有配置快照的旧记录补一份，从此设置改动不再倒改历史。
     必须在 migrateToV3 之后——那时历史日快照已就绪，补出来的值才是当时口径。 */
  backfillRecordCfg(d);
  /* v1.1.272：放在历史快照固化之后，避免把过去日期的快照改成新默认时间 */
  if (typeof d._weekdayRuleSync271 === "undefined") {
    d._weekdayRuleSync271 = 1;
    try { if (_weekdayRules271On(d) > 0) d._wtMigrated271 = true; } catch (e) {}
  }
  /* v1.1.278：一次性清理重复早班记录（脏日多组 in/out → 一条最早 in + 一条最晚 out） */
  if (!d._autoEarlyJunk278) {
    d._autoEarlyJunk278 = 1;
    try { if (cleanupAutoEarlyJunk(d) > 0) d._autoEarlyJunkDirty = true; } catch (e) { if (typeof _silent === "function") _silent("earlyJunk.norm", e); }
  }
  return d;
}
// v107修复：有效记录视图（过滤软删除墓碑）
function activeRecords() {
  return (DB.records || []).filter(function(r) { return !r.deleted; });
}
function dayStartTs(d) {
  const dt = new Date(d);
  dt.setHours(0, 0, 0, 0);
  return dt.getTime();
}
function dayEndTs(d) {
  return dayStartTs(d) + 86400000;
}
function getDailyTargetMinutes(db, dayKey) {
  // v3：目标工时 = 账面班次时长 − 午休（与 computeShifts 封顶同源，进度可到 100%）；休息日为 0
  const cfg = (db && db === DB) ? dayConfigOf(dayKey) : _liveConfigFor(db || DB, dayKey);
  if (cfg.off) return 0;
  const t = cfgTimesFor(dayKey, cfg);
  return Math.max(0, Math.round(t.setMin - Math.max(0, parseInt(cfg.breakMin) || 0)));
}
function computeShifts(records, dayStart, dayEnd, breakMinutes, cfgOverride) {
  const dayKey = dateKey(new Date(dayStart + 86400000 / 2));
  const cfg = cfgOverride || dayConfigOf(dayKey);
  const t = cfgTimesFor(dayKey, cfg);
  const setStartMs = t.startMs, setEndMs = t.endMs, setMin = t.setMin;
  const breakMin = (breakMinutes !== undefined && breakMinutes !== null)
    ? Math.max(0, parseInt(breakMinutes) || 0) : Math.max(0, parseInt(cfg.breakMin) || 0);
  const targetMin = Math.max(0, Math.round(setMin - breakMin));
  // T5.3：休息日默认按"实际在场"计（跳过未配对补全），工时=实际在场−午休
  const effMode = cfg.off ? "actual" : cfg.mode;
  const nowMs = Date.now();   // v1.1.21：提前定义，ctxFor 判"是否已过下班"要用

  /* v1.1.14：按记录自带的配置快照解析该班次的口径。
     v1.1.21：拆成「实时口径」和「快照口径」两支，由 ctxFor 决定用哪支。 */
  function liveCtx(snap) {
    return { t: t, brk: breakMin, mode: effMode,
             rate: (cfg.rate != null ? cfg.rate : (DB.payRate || 0)),
             off: !!cfg.off, snap: snap || null, live: true };
  }
  function snapCtx(snap) {
    const tt = cfgTimesFor(dayKey, snap);
    return {
      t: tt,
      brk: Math.max(0, parseInt(snap.breakMin) || 0),
      mode: snap.off ? "actual" : (snap.mode || "shift"),
      rate: (snap.rate != null ? snap.rate : (DB.payRate || 0)),
      off: !!snap.off,
      snap: snap,
      live: false
    };
  }
  function ctxOf(rec) {
    const snap = (rec && rec.cfg && typeof rec.cfg === "object") ? rec.cfg : null;
    return snap ? snapCtx(snap) : liveCtx(null);
  }
  /* v1.1.21：进行中的班次跟随最新设置。
     需求原话：「当日的午休时间及数据只要已经完成了的，不能再跟着设置改」——
     反过来，**还没完成**的班次就应该跟着设置走，否则改完设置看不到任何变化。
     判定"完成"的两个条件（满足任一即锁定快照）：
       ① 已经签退（有配对的下班记录）
       ② 没签退但已经过了这班的下班时间（视为正常出勤但忘记打卡）
     只有"没签退且还没到下班时间"的班次，才用当天实时设置重算。 */
  function ctxFor(rIn, hasOut) {
    const snapK = ctxOf(rIn);
    if (hasOut) return snapK;
    if (nowMs >= snapK.t.endMs) return snapK;
    return liveCtx(snapK.snap);
  }
  // v107修复：过滤软删除记录；下班记录按序消费，避免多个上班配对同一个下班（双计工时）
  // v111fix10：下班记录窗口扩至次日6小时——跨午夜班次的下班打卡落在次日
  const inRs = records.filter(r => !r.deleted && r.time >= dayStart && r.time < dayEnd && r.type === "in").sort((a,
      b) => a.time - b.time);
  /* v1.1.22：跨夜下班窗口 6h → 8h。
     22:00–06:00 这种夜班，下班打卡正好落在次日 06:00，落在旧窗口边界外 1 毫秒，
     结果配不上对、只剩"已出勤 90 分钟"。放宽到 8 小时即可覆盖 22:00–08:00 的班次；
     不会重复配对——次日的上班记录一定晚于这个下班时刻，会被 out.time <= in.time 跳过。 */
  const outRs = records.filter(r => !r.deleted && r.time >= dayStart && r.time < dayEnd + 8 * 3600000 && r.type === "out").sort((a,
      b) => a.time - b.time);
  const shifts = [];
  const kByIn = new Map();   // v1.1.21：记录每条班次实际采用的口径，供封顶与 ctx 汇总
  let outIdx = 0;
  inRs.forEach(rIn => {
    while (outIdx < outRs.length && outRs[outIdx].time <= rIn.time) outIdx++;
    const out = outRs[outIdx];
    if (out) {
      outIdx++; // 消费该下班记录：同一天第二个上班不会再配到它
      const k = ctxFor(rIn, true);     // 已签退 → 用记录自带的快照
      kByIn.set(rIn.time, k);
      const rawMin = Math.max(0, (out.time - rIn.time) / 60000);
      /* v1.1.268：早退自动签退——原生服务在未到下班时离开工作区，把下班时刻按整点落库并打
         source=auto_early。这类的工时按「实际上班 → 该整点」自动计算（同 actual 口径），
         不再按整班全额；账面班次/目标工时保持原样（只加早班标签）。
         v1.1.335：按早班规则，整点签退时刻「已到 / 已过账面下班时刻」的不算早退 ——
         例如周期班次 07:00–19:00，19:00 整点离开围栏属于正常下班：按正常签退口径结算
         （按班次→整班时长；按实际→实际时长），不再贴「早班」标签、不再按 06:53→19:00 多算。
         以前只看 source：错配置下 19:00 被打成早班，11h36m / ¥243.66 都对不上规则。 */
      const earlyMark = out.source === "auto_early" || out.earlyOut === true;
      const earlyOut = earlyMark && out.time < k.t.endMs;
      // shift=方案A（按设置班次，早到/晚退不增减）；actual=按实际时长（加班如实体现）
      const minutes = (k.mode === "actual" || earlyOut)
        ? Math.max(0, rawMin - k.brk)
        : Math.max(0, k.t.setMin - k.brk);
      shifts.push({ in: rIn.time, out: out.time, minutes, rawMinutes: rawMin, breakMinutes: k.brk,
          distIn: rIn.dist || null, distOut: out.dist || null,
          rate: k.rate, mode: k.mode, off: k.off,
          earlyOut: earlyOut,
          startStr: k.t.startStr, endStr: k.t.endStr, setStartMs: k.t.startMs, setEndMs: k.t.endMs });
    }
  });
  // 未配对的上班记录：shift 模式用设置下班时间补全；actual 模式算到 min(现在, 设置下班)
  const pairedIn = new Set(shifts.map(s => s.in));
  inRs.forEach(rIn => {
    if (!pairedIn.has(rIn.time)) {
      /* v1.1.13：未签退的班次不再一刀切按整班计。
         原实现 shift 模式直接给「班次时长 − 午休」，于是上午刚签到、
         还没到下班时间就已经拿到 11h30m 满额工时，看起来就是"工时算多了"。
         现在：还没到下班时间 → 只计「从上班到此刻」；已过下班时间 →
         才按整班结算（视为正常出勤但忘记签退）。 */
      const k = ctxFor(rIn, false);                // 未签退：未到下班 → 跟实时设置；已过下班 → 锁定快照
      kByIn.set(rIn.time, k);
      const nowCap = Math.min(nowMs, dayEnd);
      const softEnd = Math.min(k.t.endMs, dayEnd, Math.max(nowCap, rIn.time));
      let minutes, rawMin;
      /* 起算点取「班次开始」与「实际签到」的较晚者：
         迟到的人不能从班次开始时刻起算，否则未签退期间每小时都在虚增工时。 */
      const calcStart = Math.min(Math.max(k.t.startMs, rIn.time), softEnd);
      rawMin = Math.max(0, (softEnd - calcStart) / 60000);
      const stillOpen = nowCap < k.t.endMs;        // 还没到下班时间
      if (k.mode === "actual") {
        minutes = Math.max(0, (softEnd - rIn.time) / 60000 - k.brk);
      } else {
        minutes = stillOpen
          ? Math.max(0, rawMin - k.brk)            // 未到下班：按已出勤计
          : Math.max(0, k.t.setMin - k.brk);       // 已过下班：按整班计
      }
      shifts.push({ in: rIn.time, out: stillOpen ? null : softEnd, minutes,
          rawMinutes: rawMin, breakMinutes: k.brk, earlyOut: false,
          distIn: rIn.dist || null, distOut: null, open: stillOpen,
          rate: k.rate, mode: k.mode, off: k.off,
          startStr: k.t.startStr, endStr: k.t.endStr, setStartMs: k.t.startMs, setEndMs: k.t.endMs });
    }
  });
  const sorted = shifts.sort((a, b) => a.in - b.in);
  /* v1.1.16：封顶额度与封顶口径也必须取「记录快照」。
     原实现这里用实时的 effMode / targetMin，于是 v1.1.14 只稳住了"单班时长"，
     一旦改设置（每日工时、上下班时间、计薪方式），已完成的当天记录仍会被
     重新封顶：07:00-19:00 记满 690 分钟，把班次改成 09:00-18:00 后变成 510 分钟。
     现在按当天每条上班记录自带快照里的班次目标取最大值作为封顶额度，
     口径也按第一条上班记录的快照，改设置不再影响已产生的记录。
     仍保留"防翻倍"语义：多条重复打卡不会各自顶格相加。 */
  /* v1.1.17：把「当天账本口径」一并挂到返回值上（sorted.ctx）。
     之前只修了计算（capMode/capTarget 已取快照），但展示与导出仍在读实时
     cfg.breakMin / cfg.off / cfg.mode / targetMin —— 于是改设置里的午休时长，
     概览的「午休扣除 X」、统计表的「午休 Xmin」、CSV 的午休列、目标工时与
     完成度照样跟着变，看起来就是"午休还在倒改历史"。
     现在统一由 computeShifts 汇总出一份 ctx（有记录 → 来自记录快照；
     无记录 → 回落实时配置），所有展示/导出口径都读它，与工时、金额同源。 */
  let ctx;
  if (inRs.length) {
    // v1.1.21：用每条班次「实际采用」的口径（进行中的已切到实时），不再重新读快照
    const ks = sorted.map(s => kByIn.get(s.in)).filter(Boolean);
    let maxTarget = 0, maxBreak = 0;
    ks.forEach(k => {
      maxTarget = Math.max(maxTarget, Math.max(0, Math.round(k.t.setMin - k.brk)));
      maxBreak = Math.max(maxBreak, k.brk);
    });
    const k0 = ks[0] || liveCtx(null);
    ctx = {
      breakMin: k0.brk, breakMax: maxBreak,
      off: !!k0.off, mode: k0.mode, rate: k0.rate,
      targetMin: maxTarget,
      startStr: k0.t.startStr, endStr: k0.t.endStr,
      snap: k0.snap, source: k0.live ? "live" : "record"
    };
  } else {
    ctx = {
      breakMin: breakMin, breakMax: breakMin,
      off: !!cfg.off, mode: effMode,
      rate: (cfg.rate != null ? cfg.rate : (DB.payRate || 0)),
      targetMin: targetMin,
      startStr: t.startStr, endStr: t.endStr,
      snap: null, source: "live"
    };
  }
  let remaining = ctx.mode === "actual" ? 24 * 60 : ctx.targetMin;
  sorted.forEach(s => {
    s.minutes = Math.min(s.minutes, Math.max(0, remaining));
    remaining -= s.minutes;
  });
  sorted.ctx = ctx;
  return sorted;
}
/* v1.1.17：取「某天的账本口径」。展示层统一走这里，
   避免各处自己再读实时 cfg 而漏掉快照。 */
function dayCtxOf(records, dayStart, dayEnd) {
  const sh = computeShifts(records, dayStart, dayEnd);
  return sh.ctx || { breakMin: 0, breakMax: 0, off: false, mode: "shift",
                     rate: 0, targetMin: 0, source: "live" };
}
function getDailyBreakMinutes(db, dayKey) {
  const cfg = (db && db === DB) ? dayConfigOf(dayKey) : _liveConfigFor(db || DB, dayKey);
  return Math.max(0, parseInt(cfg.breakMin) || 0);
}
function dayMinutes(records, dayStart, dayEnd) {
  const dayKey = dateKey(new Date(dayStart + 86400000 / 2));
  const breakMin = getDailyBreakMinutes(DB, dayKey);
  return computeShifts(records, dayStart, dayEnd, breakMin).reduce((s, x) => s + x.minutes, 0);
}
function isOnDuty(records) {
  // v107修复：判断在岗状态时忽略软删除记录
  const rs = records.filter(r => !r.deleted).sort((a, b) => b.time - a.time);
  return rs.length > 0 && rs[0].type === "in";
}
function seedData() {
  return {
    records: [],
    workPlace: { lat: 31.2988, lng: 120.5853, name: "苏州市" },
    payRate: 25,
    dailyHours: 8,
    dailyHoursMap: {},
    vpnKeepAlive: "manual",   // T6.3：VPN 保活默认关闭（设置页可改回自动）
    dailyStartTime: "09:00",
    dailyStartTimeMap: {},
    dailyEndTime: "18:00",
    dailyEndTimeMap: {},
    dailyBreakMinutes: 30,
    dailyBreakMap: {},
    autoCheckIn: true,
    autoLeaveMiss: true,      // v1.1.265：下班仍无打卡且未进过围栏 → 派生显示休假（不写假期数组）
    followTodayOnChange: true, // v1.1.273：当日跟随设置变动（仅今日处于工作状态时生效）
    powerMode: "standard",   // "standard" | "low"
    pollInterval: 30,          // 轮询间隔（秒）
    // v3 账面配置层
    dayConfigMap: {},          // 历史日快照/按日显式覆盖
    weekdayRules: {},          // 按周几的周期班次规则（0=周日…6=周六）
    billMode: "shift",         // 计费模式：shift=按班次（默认） / actual=按实际时长
  };
}


