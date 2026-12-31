/* ===================== 账面配置层 v3（dayConfigMap / 周几规则）===================== */
// 设计依据：记录层只存"真实证据"（time/lat/lng/dist/source），账面时刻一律由配置推导，
// 历史日通过 dayConfigMap 快照冻结（frozen），从此改默认值/调薪不会让历史账目漂移。
function parseHM(s) {
  if (s === null || s === undefined || s === "") return null;
  const m = String(s).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return h * 60 + mi;
}
function _cfgPick(obj, key, def) {
  if (obj && obj[key] !== undefined && obj[key] !== null && obj[key] !== "") return obj[key];
  return def;
}
// 实时解析某天的账面配置（不读写 dayConfigMap，仅按当前设置/周几规则推导）
function _liveConfigFor(db, dk) {
  db = db || DB;
  dk = dk || dateKey(new Date());
  const wd = parseDateKey(dk).getDay(); // 0=周日 … 6=周六
  const rule = (db.weekdayRules && db.weekdayRules[wd]) || null;
  const mapStart = db.dailyStartTimeMap || {};
  const mapEnd = db.dailyEndTimeMap || {};
  const mapBreak = db.dailyBreakMap || {};
  const baseBreak = parseInt(db.dailyBreakMinutes);
  return {
    start: _cfgPick(mapStart, dk, (rule && rule.start != null) ? rule.start : (db.dailyStartTime || "09:00")),
    end:   _cfgPick(mapEnd, dk, (rule && rule.end != null) ? rule.end : (db.dailyEndTime || null)),
    breakMin: Math.max(0, parseInt(_cfgPick(mapBreak, dk,
        (rule && rule.breakMin != null) ? rule.breakMin : (isNaN(baseBreak) ? 30 : baseBreak))) || 0),
    rate: (rule && rule.rate != null) ? rule.rate : (db.payRate || 0),
    mode: (rule && rule.mode) || db.billMode || "shift", // shift=按班次(默认) / actual=按实际时长
    off: !!(rule && rule.off)
  };
}
function liveConfig(dk) { return _liveConfigFor(DB, dk || dateKey(new Date())); }
// 读取链：dayConfigMap 快照/按日覆盖 > 今天与未来实时配置 > 历史兜底实时配置

/* v1.1.39：按天覆盖入口下线，把历史遗留的按天设置并入当天班次（dayConfigMap），
   否则会出现"界面上改不了、但它还在生效"的幽灵配置。只跑一次。 */
function migrateDailyMapsToDayConfig() {
  if (DB._dailyMerged) return;
  const keys = ["dailyHoursMap", "dailyStartTimeMap", "dailyEndTimeMap", "dailyBreakMap"];
  const days = {};
  keys.forEach(function (k) { Object.keys(DB[k] || {}).forEach(function (d) { days[d] = 1; }); });
  let n = 0;
  Object.keys(days).forEach(function (dk) {
    if (DB.dayConfigMap && DB.dayConfigMap[dk]) return;
    const live = liveConfig(dk);
    const st = (DB.dailyStartTimeMap && DB.dailyStartTimeMap[dk] !== undefined) ? DB.dailyStartTimeMap[dk] : live.start;
    const en = (DB.dailyEndTimeMap && DB.dailyEndTimeMap[dk] !== undefined) ? DB.dailyEndTimeMap[dk] : live.end;
    const br = (DB.dailyBreakMap && DB.dailyBreakMap[dk] !== undefined) ? DB.dailyBreakMap[dk] : live.breakMin;
    const hr = (DB.dailyHoursMap && DB.dailyHoursMap[dk] !== undefined) ? DB.dailyHoursMap[dk] : DB.dailyHours;
    DB.dayConfigMap[dk] = {
      start: st, end: en, breakMin: Math.max(0, parseInt(br, 10) || 0),
      rate: live.rate, mode: live.mode, off: !!live.off, hours: hr
    };
    n++;
  });
  keys.forEach(function (k) { DB[k] = {}; });
  DB._dailyMerged = true;
  if (saveDB() && n) toast("已把 " + n + " 天的按天设置并入当天班次", "ok", 4000);
  return n;
}

function dayConfigOf(dk) {
  dk = dk || dateKey(new Date());
  const today = dateKey(new Date());
  const mapCfg = DB.dayConfigMap && DB.dayConfigMap[dk];
  if (mapCfg) {
    /* v1.1.273：当日跟随设置变动留下的今日覆盖（仅该日期、签退后仍保留为定稿） */
    if (mapCfg.followToday) return mapCfg;
    /* v1.1.62 修复：今天与未来的「系统自动冻结」条目不再压制实时配置。
       此前 migrateToV3/freezeHistory 给历史日固化的快照会顺带落到今天，
       于是在设置里改「每日上下班时间」对今天毫无效果，界面也无任何提示。
       用户主动改过的（userEdited）仍然优先——那是有意的按日覆盖。 */
    if (dk >= today && !mapCfg.userEdited) return liveConfig(dk);
    return mapCfg;
  }
  return liveConfig(dk);
}
// 由配置 + 日期推导绝对毫秒（含跨夜班处理）；end 缺失时回退 dailyHours
function cfgTimesFor(dk, cfg) {
  cfg = cfg || liveConfig(dk);
  const base = parseDateKey(dk).getTime();
  const startMin = parseHM(cfg.start);
  const startMs = base + (startMin == null ? 540 : startMin) * 60000;
  let endMs, setMin, endStr;
  const endMin = parseHM(cfg.end);
  if (endMin != null) {
    endMs = base + endMin * 60000;
    if (endMs < startMs) endMs += 86400000; // 跨夜班
    setMin = (endMs - startMs) / 60000;
    endStr = cfg.end;
  } else {
    /* v1.1.16：下班时间为空时，班次时长原本直接取实时的 DB.dailyHours，
       于是"改每日工时"仍会倒改已完成的记录（8h→4h 就把 450 分钟削成 210）。
       快照里带上 hours 后，优先用记录自己的那份。 */
    const hSrc = (cfg && cfg.hours != null) ? cfg.hours : DB.dailyHours;
    setMin = (parseFloat(hSrc) || 8) * 60;
    endMs = startMs + setMin * 60000;
    endStr = fmtTime(endMs);
  }
  return { startMs, endMs, setMin, startStr: cfg.start || fmtTime(startMs), endStr };
}

