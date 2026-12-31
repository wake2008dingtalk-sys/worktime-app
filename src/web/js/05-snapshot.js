/* ===================== v1.1.14：记录级配置快照 =====================
   需求：设置里任何一项改动，都绝对不能影响已有记录（含当天已结束的班次）。
   问题：原先 computeShifts 对整天只取一份「当天实时配置」，于是改上下班时间/时薪/
        午休/计薪方式，今天已经签退结束的班次会跟着变 —— 工时和金额被倒改。
   做法：记录产生时把当时的生效配置写进记录的 cfg 字段；
        计算时优先用记录自带的 cfg，只有老记录才回落到当天配置。
        这样「设置只影响之后新产生的记录」，历史与已结束班次永久冻结。 */
function _cfgForRecord(db, dk) {
  db = db || DB;
  if (db && db.dayConfigMap && db.dayConfigMap[dk]) return db.dayConfigMap[dk];
  return _liveConfigFor(db, dk);
}
function recordCfgSnapshot(dk, db) {
  db = db || DB;
  const c = _cfgForRecord(db, dk || dateKey(new Date()));
  return {
    start: c.start != null ? c.start : null,
    end: c.end != null ? c.end : null,
    breakMin: Math.max(0, parseInt(c.breakMin) || 0),
    rate: (c.rate != null ? c.rate : (db.payRate || 0)),
    mode: c.mode || "shift",
    off: !!c.off,
    /* v1.1.16：下班时间为空的日子，班次时长由「每日工时」推导，
       必须一起固化，否则改每日工时仍会倒改这些记录。 */
    hours: (c.hours != null ? parseFloat(c.hours) : parseFloat(db.dailyHours)) || 8
  };
}
// 给缺少 cfg 的旧记录补快照（一次性，只加字段不改任何已存在的值）
function backfillRecordCfg(db) {
  db = db || DB;
  if (!db || !Array.isArray(db.records)) return 0;
  let n = 0;
  db.records.forEach(function(r) {
    if (!r) return;
    if (!r.cfg || typeof r.cfg !== "object") {
      const dk = r.dateKey || dateKey(new Date(r.time));
      r.cfg = recordCfgSnapshot(dk, db);
      n++;
      return;
    }
    /* v1.1.16：v1.1.15 及更早写下的快照没有 hours 字段，
       导致「下班时间为空」的那些日子仍会跟着每日工时变化。
       这里按升级当刻的值补一次，此后就固定了（只补字段，不改已有值）。 */
    if (r.cfg.hours == null) {
      r.cfg.hours = parseFloat(db.dailyHours) || 8;
      n++;
    }
  });
  return n;
}
// 一次性迁移：把"有记录的历史日"固化为快照（只固化旧口径，不改写任何记录）
function migrateToV3(db) {
  db = db || DB;
  if (!db || typeof db !== "object") return db;
  db.dayConfigMap = db.dayConfigMap || {};
  db.weekdayRules = db.weekdayRules || {};
  const today = dateKey(new Date());
  const days = [...new Set((db.records || []).filter(r => !r.deleted && r.dateKey).map(r => r.dateKey))];
  days.forEach(dk => {
    if (db.dayConfigMap[dk] || dk >= today) return; // 今天与未来走实时配置
    const c = _liveConfigFor(db, dk);
    db.dayConfigMap[dk] = {
      start: c.start, end: c.end, breakMin: c.breakMin, rate: c.rate, mode: c.mode,
      off: c.off, hours: parseFloat(db.dailyHours) || 8, frozen: true, _legacy: true
    };
  });
  return db;
}
// 改默认值/调薪/改周几规则前：先把"今天之前的记录日"按当前生效值冻结，再应用新值
function freezeHistory() {
  const today = dateKey(new Date());
  const days = [...new Set((DB.records || []).filter(r => !r.deleted && r.dateKey).map(r => r.dateKey))];
  days.forEach(dk => {
    if (dk >= today || DB.dayConfigMap[dk]) return;
    const c = liveConfig(dk);
    DB.dayConfigMap[dk] = {
      start: c.start, end: c.end, breakMin: c.breakMin, rate: c.rate, mode: c.mode,
      off: c.off, frozen: true
    };
  });
}
// 设置默认值的唯一入口（保存时薪/上下班/午休必须走这里，否则历史账目会漂移）
/* v1.1.271：改每日默认上下班/午休时，把「周期班次」里仍等于旧默认值的字段一起跟到新值。
   否则周几规则会悄悄盖住新默认值：用户把下班 21:00 改成 23:00，今天（周二）规则仍是
   21:00 → 每日工时继续显示 13.5 且自动签退/自动休假仍按 21:00 判（截图 2026-12-22）。
   与旧默认不同的规则（特意设过别的班次）保持不动，并在提示里点名。 */
function _syncWeekdayRulesWithDefaults(patch, oldVals) {
  var synced = [], kept = [];
  try {
    var wr = DB.weekdayRules || {};
    var names = (typeof WEEKDAY_NAMES !== "undefined" && WEEKDAY_NAMES) || ["周日","周一","周二","周三","周四","周五","周六"];
    Object.keys(wr).forEach(function (wd) {
      var r = wr[wd]; if (!r) return;
      var hit = false, stuck = [];
      if (patch.dailyStartTime != null && r.start) {
        if (r.start === oldVals.start) { r.start = patch.dailyStartTime; hit = true; }
        else if (r.start !== patch.dailyStartTime) stuck.push("上班 " + r.start);
      }
      if (patch.dailyEndTime != null && r.end) {
        if (r.end === oldVals.end) { r.end = patch.dailyEndTime; hit = true; }
        else if (r.end !== patch.dailyEndTime) stuck.push("下班 " + r.end);
      }
      if (patch.dailyBreakMinutes != null && r.breakMin != null) {
        var rb = parseInt(r.breakMin) || 0, nb = parseInt(patch.dailyBreakMinutes) || 0;
        if (rb === oldVals.breakMin) { r.breakMin = nb; hit = true; }
        else if (rb !== nb) stuck.push("午休 " + rb + " 分");
      }
      if (hit) synced.push(names[wd] || ("周" + wd));
      if (stuck.length) kept.push((names[wd] || ("周" + wd)) + "（" + stuck.join("、") + "）");
    });
  } catch (e) { if (typeof _silent === "function") _silent("defaults.syncWeekday", e); }
  return { synced: synced, kept: kept };
}
