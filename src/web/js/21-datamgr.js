/* ===================== v1.1.15：总数据管理 =====================
   设计要点（与 v1.1.14「设置不倒改历史」严格区分）：
   - 设置页改的是"以后怎么算"，永不回头改已有记录；
   - 这里是"用户显式修正数据"，只改被选中的记录，逐条留痕（updatedAt / source / adminAdd）；
   - 每次批量写操作前把 records 整份快照存到独立 localStorage key（不进 DB，
     避免被云同步带上去，也不污染备份文件），可整体撤销一步。 */
var DM_UNDO_KEY = "myatt_dm_undo_v1";
var DM_LIST_LIMIT = 300;
var dmSel = Object.create(null);              // recordKey -> true
var dmF = { from: "", to: "", type: "all", state: "active" };

function dmKey(r) {
  if (!r) return "";
  if (r.id) return String(r.id);
  return "k_" + (r.dateKey || "") + "_" + r.type + "_" + r.time;
}
function dmFiltered() {
  var from = dmF.from ? new Date(dmF.from + "T00:00:00").getTime() : -Infinity;
  var to = dmF.to ? new Date(dmF.to + "T23:59:59.999").getTime() : Infinity;
  return (DB.records || []).filter(function(r) {
    if (!r) return false;
    if (!(r.time >= from && r.time <= to)) return false;
    if (dmF.type !== "all" && r.type !== dmF.type) return false;
    if (dmF.state === "active" && r.deleted) return false;
    if (dmF.state === "deleted" && !r.deleted) return false;
    return true;
  }).sort(function(a, b) { return b.time - a.time; });
}
function dmSelectedKeys() {
  return Object.keys(dmSel).filter(function(k) { return dmSel[k]; });
}
/* 目标集合：有勾选 → 用勾选的；没勾选 → 用筛选命中的全部 */
function dmTargets() {
  var keys = dmSelectedKeys();
  if (keys.length) {
    var set = Object.create(null);
    keys.forEach(function(k) { set[k] = 1; });
    return (DB.records || []).filter(function(r) { return set[dmKey(r)]; });
  }
  return dmFiltered();
}
function dmTargetLabel(n) {
  return dmSelectedKeys().length ? ("选中的 " + n + " 条") : ("筛选命中的 " + n + " 条");
}

// ---- 撤销快照（只保留最近一次，独立 key，不进 DB 也不进备份）----
function dmSaveUndo(label) {
  try {
    localStorage.setItem(DM_UNDO_KEY, JSON.stringify({
      ts: Date.now(), label: label,
      records: JSON.parse(JSON.stringify(DB.records || []))
    }));
    return true;
  } catch (e) { Logger.warn("dmSaveUndo:", e); return false; }
}
/* 写操作统一入口：先存快照；存不下时明确告警（宁可不静默） */
function dmSnapshot(label) {
  var ok = dmSaveUndo(label);
  if (!ok) toast("提示：本次快照未能保存（数据量较大），这次操作将无法撤销", "warn", 5000);
  return ok;
}
function dmUndoInfo() {
  try {
    var raw = localStorage.getItem(DM_UNDO_KEY);
    if (!raw) return null;
    var s = JSON.parse(raw);
    return (s && Array.isArray(s.records)) ? s : null;
  } catch (e) { return null; }
}
async function dmUndo() {
  var s = dmUndoInfo();
  if (!s) { toast("没有可撤销的操作", "warn"); return; }
  var ok = await customConfirm("撤销上一次数据操作",
      "将把打卡记录整体恢复为「" + s.label + "」执行前的状态（共 " + s.records.length + " 条，"
      + new Date(s.ts).toLocaleString() + "）。当前这次改动会丢失。", "确认撤销");
  if (!ok) return;
  DB.records = s.records;
  try { normalizeDB(DB); } catch (e) { Logger.warn("undo normalize:", e); }
  saveDB();
  renderAll();
  dmRefresh();
  try { localStorage.removeItem(DM_UNDO_KEY); } catch (e) {}
  dmRenderUndoNote();
  toast("已撤销：" + s.label, "ok");
  if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") {
    try { window.CloudSync.onRecordChange(); } catch (e) {}
  }
}

// ---- 渲染 ----
function dmRenderOverview() {
  var el = $("#dm-overview");
  if (!el) return;
  var all = DB.records || [];
  var act = all.filter(function(r) { return !r.deleted; });
  var delN = all.length - act.length;
  var daySet = Object.create(null);
  act.forEach(function(r) { daySet[r.dateKey || dateKey(new Date(r.time))] = 1; });
  var days = Object.keys(daySet).sort();
  var cap = 730, use = days.slice(-cap);
  var totalMin = 0, totalPay = 0;
  use.forEach(function(dk) {
    var st = new Date(dk + "T00:00:00").getTime();
    if (isNaN(st)) return;
    var sh;
    try { sh = computeShifts(DB.records, st, st + 86400000); } catch (e) { return; }
    (sh || []).forEach(function(s) {
      if (s.off) return;
      totalMin += s.minutes;
      totalPay += (s.minutes / 60) * (s.rate != null ? s.rate : (DB.payRate || 0));
    });
  });
  var adminN = act.filter(function(r) { return r.adminAdd; }).length;
  function row(k, v) {
    return '<div style="display:flex;gap:10px"><span style="color:var(--faint);min-width:70px;flex-shrink:0">'
      + k + '</span><span style="color:var(--txt);word-break:break-all">' + v + '</span></div>';
  }
  el.innerHTML =
    row("记录总数", act.length + " 条有效" + (delN ? " · " + delN + " 条已删除" : "")) +
    row("覆盖天数", days.length + " 天" + (days.length ? "（" + days[0] + " ~ " + days[days.length - 1] + "）" : "")) +
    row("累计工时", fmtDurShort(totalMin) + " · 约 " + (totalMin / 60).toFixed(1) + " 小时") +
    row("累计金额", "¥ " + totalPay.toFixed(2) + ' <span style="color:var(--faint);font-size:11px">（按各记录快照时薪累加）</span>') +
    row("管理补录", adminN + " 条" + (adminN ? "（来源 admin，可在此筛出）" : "")) +
    (days.length > cap ? row("统计范围", "仅汇总最近 " + cap + " 天") : "");
}
function dmRenderList() {
  var box = $("#dm-list");
  if (!box) return;
  var list = dmFiltered();
  var note = $("#dm-list-note");
  if (!list.length) {
    box.innerHTML = '<div style="color:var(--faint);padding:14px">没有符合条件的记录</div>';
    if (note) note.textContent = "";
    return;
  }
  if (note) {
    note.textContent = list.length > DM_LIST_LIMIT
      ? ("显示前 " + DM_LIST_LIMIT + " / 共 " + list.length + " 条，请缩小范围")
      : ("共 " + list.length + " 条");
  }
  box.innerHTML = list.slice(0, DM_LIST_LIMIT).map(function(r) {
    var k = dmKey(r);
    var dk = r.dateKey || dateKey(new Date(r.time));
    var src = r.source === "admin" ? "管理补录" : r.source === "manual" ? "补录"
      : r.source === "sim" ? "演示" : r.source === "auto_early" ? "早班" : "自动";
    return '<label style="display:flex;align-items:center;gap:8px;padding:7px 2px;border-bottom:1px solid var(--line);cursor:pointer'
      + (r.deleted ? ";opacity:.45" : "") + '">'
      + '<input type="checkbox" data-dmk="' + escapeHtml(k) + '"'
      + (dmSel[k] ? " checked" : "") + ' style="width:16px;height:16px;flex-shrink:0">'
      + '<span style="font-family:var(--mono);color:' + (r.type === "out" ? "var(--warn)" : "var(--ok)")
      + ';flex-shrink:0">' + (r.type === "out" ? "下班" : "上班") + '</span>'
      + '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--txt)">'
      + escapeHtml(dk) + " " + fmtTime(r.time) + '</span>'
      + '<span style="color:var(--faint);font-size:11px;flex-shrink:0">' + escapeHtml(src) + '</span>'
      + (r.deleted ? '<span style="color:var(--bad);font-size:11px;flex-shrink:0">已删</span>' : '')
      + '</label>';
  }).join("");
}
function dmRenderHit() {
  var hit = $("#dm-hit"), sel = $("#dm-sel-count");
  var n = dmFiltered().length;
  if (hit) hit.textContent = n + " 条";
  if (sel) sel.textContent = "已选 " + dmSelectedKeys().length + " 条";
}
function dmRenderPurgeNote() {
  var n = $("#dm-purge-note");
  if (!n) return;
  var c = (DB.records || []).filter(function(r) { return r.deleted; }).length;
  n.textContent = c ? (c + " 条墓碑可清理") : "无墓碑";
}
function dmRenderUndoNote() {
  var n = $("#dm-undo-note");
  if (!n) return;
  var s = dmUndoInfo();
  if (!s) { n.textContent = "尚未执行过批量操作。"; return; }
  n.innerHTML = '可撤销：<b style="color:var(--acc)">' + escapeHtml(s.label) + '</b> · '
    + new Date(s.ts).toLocaleString() + '（仅保留最近一次）';
}
function dmRefresh() {
  dmRenderOverview();
  dmRenderList();
  dmRenderHit();
  dmRenderPurgeNote();
  dmRenderUndoNote();
}
function dmOpen() {
  var today = dateKey(new Date());
  var m0 = today.slice(0, 7) + "-01";
  if (!$("#dm-from").value) { dmF.from = m0; $("#dm-from").value = m0; }
  if (!$("#dm-to").value) { dmF.to = today; $("#dm-to").value = today; }
  if (!$("#dm-add-from").value) $("#dm-add-from").value = m0;
  if (!$("#dm-add-to").value) $("#dm-add-to").value = today;
  $("#data-mgr").style.display = "flex";
  document.body.style.overflow = "hidden";
  dmRefresh();
}
function dmClose() {
  $("#data-mgr").style.display = "none";
  document.body.style.overflow = "";
}

// ---- 单项改写：时间变了且跨日，必须按新日期重固化配置快照 ----
function dmApplyTime(r, newTs) {
  if (!r || !isFinite(newTs)) return;
  var oldDk = r.dateKey || dateKey(new Date(r.time));
  var newDk = dateKey(new Date(newTs));
  r.time = newTs;
  r.dateKey = newDk;
  if (newDk !== oldDk) {
    /* 原快照属于旧日期的班次口径，继续沿用会按错误班次算工时，
       这里按目标日期重新固化（等价于"这条记录本来就产生在新日期"）。 */
    try { r.cfg = recordCfgSnapshot(newDk); } catch (e) {}
  }
  r.updatedAt = Date.now();
}
function dmAfterWrite(label) {
  var ok = saveDB();
  renderAll();
  dmRefresh();
  if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") {
    try { window.CloudSync.onRecordChange(); } catch (e) {}
  }
  if (!ok) toast("已改动，但写入本地存储失败，请立即导出备份", "bad", 6000);
  return ok;
}

// ---- 删除 / 恢复 ----
async function dmDelete() {
  var t = dmTargets();
  if (!t.length) { toast("没有可删除的记录（请先筛选或勾选）", "warn"); return; }
  var act = t.filter(function(r) { return !r.deleted; });
  if (!act.length) { toast("所选记录都已删除", "warn"); return; }
  var ok = await customConfirm("删除记录",
      "将删除 " + dmTargetLabel(act.length) + "。删除为软删除，可在「已删除」状态下恢复，也可点右上角撤销。",
      "确认删除");
  if (!ok) return;
  dmSnapshot("删除 " + act.length + " 条");
  var now = Date.now();
  act.forEach(function(r) { r.deleted = true; r.updatedAt = now; });
  dmAfterWrite();
  toast("已删除 " + act.length + " 条（可撤销）", "ok");
}
async function dmRestore() {
  var t = dmTargets().filter(function(r) { return r.deleted; });
  if (!t.length) { toast("没有可恢复的记录（请把状态切到「已删除」再选）", "warn"); return; }
  var ok = await customConfirm("恢复记录", "将恢复 " + t.length + " 条已删除记录。", "确认恢复");
  if (!ok) return;
  dmSnapshot("恢复 " + t.length + " 条");
  var now = Date.now();
  t.forEach(function(r) { r.deleted = false; r.updatedAt = now; });
  dmAfterWrite();
  toast("已恢复 " + t.length + " 条（可撤销）", "ok");
}

// ---- 时间平移 / 统一时刻 / 改期 ----
async function dmShiftMinutes() {
  var n = parseInt($("#dm-shift-min").value, 10);
  if (!isFinite(n) || n === 0) { toast("请输入非 0 的分钟数（负数表示提前）", "warn"); return; }
  var t = dmTargets();
  if (!t.length) { toast("没有可修改的记录（请先筛选或勾选）", "warn"); return; }
  var ok = await customConfirm("平移打卡时间",
      "将 " + dmTargetLabel(t.length) + " 的时间" + (n > 0 ? "推迟 " : "提前 ") + Math.abs(n)
      + " 分钟。跨日的记录会按新日期的班次重算工时。", "确认修改");
  if (!ok) return;
  dmSnapshot("时间平移 " + (n > 0 ? "+" : "") + n + " 分钟 × " + t.length + " 条");
  var now = Date.now();
  t.forEach(function(r) { dmApplyTime(r, r.time + n * 60000); r.updatedAt = now; });
  dmAfterWrite();
  toast("已平移 " + t.length + " 条", "ok");
}
async function dmSetTime() {
  var hm = $("#dm-set-time").value;
  var mins = parseHM(hm);
  if (mins == null) { toast("请选择统一时刻", "warn"); return; }
  var t = dmTargets();
  if (!t.length) { toast("没有可修改的记录（请先筛选或勾选）", "warn"); return; }
  var ok = await customConfirm("统一打卡时刻",
      "将 " + dmTargetLabel(t.length) + " 的时刻统一改为 " + hm + "（日期不变）。", "确认修改");
  if (!ok) return;
  dmSnapshot("统一时刻 " + hm + " × " + t.length + " 条");
  var h = Math.floor(mins / 60), m = mins % 60, now = Date.now();
  t.forEach(function(r) {
    var d = new Date(r.time);
    d.setHours(h, m, 0, 0);
    dmApplyTime(r, d.getTime());
    r.updatedAt = now;
  });
  dmAfterWrite();
  toast("已统一为 " + hm, "ok");
}
async function dmMoveDate() {
  var dk = $("#dm-move-date").value;
  if (!dk) { toast("请选择目标日期", "warn"); return; }
  var t = dmTargets();
  if (!t.length) { toast("没有可修改的记录（请先筛选或勾选）", "warn"); return; }
  var ok = await customConfirm("整体改期",
      "将 " + dmTargetLabel(t.length) + " 的日期改为 " + dk + "（保留原时分，按该日班次重算）。"
      + "若多条记录挤到同一天，可能互相配对，请自行核对。", "确认改期");
  if (!ok) return;
  dmSnapshot("改期到 " + dk + " × " + t.length + " 条");
  var p = dk.split("-").map(Number), now = Date.now();
  t.forEach(function(r) {
    var old = new Date(r.time);
    var nd = new Date(p[0], p[1] - 1, p[2], old.getHours(), old.getMinutes(), old.getSeconds(), 0);
    dmApplyTime(r, nd.getTime());
    r.updatedAt = now;
  });
  dmAfterWrite();
  toast("已改期到 " + dk, "ok");
}

// ---- 改类型（补录把上/下班弄反时用）----
async function dmSetType(nt) {
  var t = dmTargets();
  if (!t.length) { toast("没有可修改的记录（请先筛选或勾选）", "warn"); return; }
  var ch = t.filter(function(r) { return r.type !== nt; });
  if (!ch.length) { toast("所选记录已经都是「" + (nt === "in" ? "上班" : "下班") + "」", "warn"); return; }
  var ok = await customConfirm("修改打卡类型",
      "将 " + dmTargetLabel(ch.length) + " 改为「" + (nt === "in" ? "上班" : "下班") + "」。"
      + "同一天可能出现两条同类型记录，工时按时间顺序配对，改完请核对统计。", "确认修改");
  if (!ok) return;
  dmSnapshot("改类型为" + (nt === "in" ? "上班" : "下班") + " " + ch.length + " 条");
  var now = Date.now();
  ch.forEach(function(r) { r.type = nt; r.updatedAt = now; });
  dmAfterWrite();
  toast("已改为" + (nt === "in" ? "上班" : "下班") + " " + ch.length + " 条", "ok");
}

/* v1.1.239：批量补录专用自定义规则（按周几），独立于设置，存本地 */
var BF_CUST_KEY = "wt_bf_custom_rule";
var BF_WD_ORDER = [1, 2, 3, 4, 5, 6, 0];
function bfReadCustomRule() {
  var wd = {};
  BF_WD_ORDER.forEach(function (w, i) {
    var n = i + 1;
    var a = document.getElementById("bf-c" + n + "-in");
    var b = document.getElementById("bf-c" + n + "-out");
    var c = document.getElementById("bf-c" + n + "-off");
    var u = document.getElementById("bf-c" + n + "-use");
    var use = u ? u.checked : false;
    /* v1.1.241：没勾「单独」的周几不返回时间，补录时回退到顶部默认时间 */
    wd[w] = { use: use, in: use && a ? a.value : "", out: use && b ? b.value : "", off: !!(c && c.checked) };
  });
  /* v1.1.240：特殊日期班次——按具体某一天指定时间，优先于周几规则 */
  var special = {};
  document.querySelectorAll("#bf-special-list .bf-sp-row").forEach(function (row) {
    var dk = (row.querySelector(".bf-sp-dk") || {}).value || "";
    var a2 = (row.querySelector(".bf-sp-in") || {}).value || "";
    var b2 = (row.querySelector(".bf-sp-out") || {}).value || "";
    if (dk && a2 && b2) special[dk] = { in: a2, out: b2, touched: row.dataset.touched === "1" };
  });
  return { wd: wd, special: special };
}
/* v1.1.242：未勾「单独」的周几，输入框直接显示顶部默认值（不写死 09:00/18:00），
   顶部改动时同步刷新，避免"看着是 09:00、实际按 07:00 补"的错位。 */
function bfSyncRowDefaults() {
  var tin = document.getElementById("dm-add-in");
  var tout = document.getElementById("dm-add-out");
  if (!tin || !tout) return;
  ["1","2","3","4","5","6","7"].forEach(function (n) {
    var u = document.getElementById("bf-c" + n + "-use");
    if (u && u.checked) return;
    var a = document.getElementById("bf-c" + n + "-in");
    var b = document.getElementById("bf-c" + n + "-out");
    if (a) a.value = tin.value || "09:00";
    if (b) b.value = tout.value || "18:00";
  });
  /* v1.1.243：特殊日期行只要没被手动改过，也跟着顶部默认时间 */
  document.querySelectorAll("#bf-special-list .bf-sp-row").forEach(function (row) {
    if (row.dataset.touched === "1") return;
    var si = row.querySelector(".bf-sp-in");
    var so = row.querySelector(".bf-sp-out");
    if (si) si.value = tin.value || "09:00";
    if (so) so.value = tout.value || "18:00";
  });
}

function bfSaveCustomRule() {
  try { localStorage.setItem(BF_CUST_KEY, JSON.stringify(bfReadCustomRule())); }
  catch (e) { _silent("bf.custom", e); }
}
function bfLoadCustomRule() {
  var raw = null;
  try { raw = localStorage.getItem(BF_CUST_KEY); } catch (e) { return; }
  if (!raw) return;
  var m;
  try { m = JSON.parse(raw); } catch (e) { return; }
  var wdMap = m.wd || m;   /* 兼容旧版直接存周几的状态 */
  BF_WD_ORDER.forEach(function (wd, i) {
    var r = wdMap[wd];
    if (!r) return;
    var n = i + 1;
    var a = document.getElementById("bf-c" + n + "-in");
    var b = document.getElementById("bf-c" + n + "-out");
    var c = document.getElementById("bf-c" + n + "-off");
    var u = document.getElementById("bf-c" + n + "-use");
    if (a && r.in) a.value = r.in;
    if (b && r.out) b.value = r.out;
    if (c) c.checked = !!r.off;
    if (u) u.checked = (r.use === undefined ? !!(r.in || r.out) : !!r.use);
    if (a) a.disabled = !(u && u.checked);
    if (b) b.disabled = !(u && u.checked);
  });
  if (m.special) {
    Object.keys(m.special).forEach(function (dk) {
      bfAddSpecialRow(dk, m.special[dk].in, m.special[dk].out, m.special[dk].touched);
    });
  }
}

/* v1.1.240：特殊日期行 */
function bfAddSpecialRow(dk, inHM, outHM, touched) {
  var list = document.getElementById("bf-special-list");
  if (!list) return;
  var row = document.createElement("div");
  row.className = "bf-sp-row";
  row.innerHTML = '<input type="date" class="bf-sp-dk">' +
    '<input type="time" class="bf-sp-in">' +
    '<input type="time" class="bf-sp-out">' +
    '<button type="button" class="bf-sp-del" title="删除">×</button>';
  if (dk) row.querySelector(".bf-sp-dk").value = dk;
  /* v1.1.243：新增的特殊日期默认取顶部默认时间，不再写死 09:00/18:00 */
  var _tin = document.getElementById("dm-add-in");
  var _tout = document.getElementById("dm-add-out");
  /* v1.1.244：只有「手动改过」的行才保留自己的时间；旧数据没有 touched 标记，
     视为未改过，直接跟随顶部默认时间 */
  var keep = touched === true || touched === "1";
  row.querySelector(".bf-sp-in").value = keep && inHM ? inHM : (_tin ? _tin.value : "09:00");
  row.querySelector(".bf-sp-out").value = keep && outHM ? outHM : (_tout ? _tout.value : "18:00");
  if (keep) row.dataset.touched = "1";
  row.querySelector(".bf-sp-del").addEventListener("click", function () {
    row.remove();
    bfSaveCustomRule();
  });
  ["change"].forEach(function (ev) {
    row.querySelectorAll("input").forEach(function (el) {
      el.addEventListener(ev, function () {
        if (el.classList.contains("bf-sp-in") || el.classList.contains("bf-sp-out")) row.dataset.touched = "1";
        bfSaveCustomRule();
      });
    });
  });
  list.appendChild(row);
}

// ---- 批量补录 ----
function dmDateRange(from, to) {
  var out = [];
  var d = new Date(from + "T00:00:00");
  var end = new Date(to + "T00:00:00").getTime();
  if (isNaN(d.getTime()) || isNaN(end)) return out;
  var guard = 0;
  while (d.getTime() <= end && guard++ < 2000) {
    out.push(dateKey(d));
    d = new Date(d.getTime() + 86400000);
  }
  return out;
}
function dmMakeRec(dk, type, hm, cfgOverride, dayOffset) {
  var p = dk.split("-").map(Number);
  var mins = parseHM(hm);
  if (mins == null) return null;
  /* v1.1.22：跨夜补录（如 22:00–06:00）时，下班记录要落到第二天，
     否则 06:00 < 22:00 会被当成"早于上班"而配不上对，只剩 90 分钟。 */
  var off = dayOffset || 0;
  var ts = new Date(p[0], p[1] - 1, p[2] + off, Math.floor(mins / 60), mins % 60, 0, 0).getTime();
  var recDk = off ? dateKey(new Date(ts)) : dk;
  return {
    id: "r" + ts.toString(36) + Math.random().toString(36).slice(2, 5),
    dateKey: recDk,
    type: type,
    time: ts,
    /* v1.1.12 教训：绝不伪造成工作地坐标。只写当前真实定位，没有就留空。 */
    lat: (lastPos && lastPos.lat != null) ? lastPos.lat : null,
    lng: (lastPos && lastPos.lng != null) ? lastPos.lng : null,
    acc: (lastPos && lastPos.acc != null) ? lastPos.acc : null,
    dist: null,
    fenceRadius: DB.fenceRadius,
    source: "admin",
    adminAdd: true,
    /* v1.1.22：补录允许显式指定班次（批量补录框里的上/下班时间），
       不再一律取当天默认设置——否则填 07:00–19:00 却按 07:00–21:00 算出 13.5h。 */
    cfg: cfgOverride || recordCfgSnapshot(dk),
    updatedAt: Date.now()
  };
}
/* v1.1.22：用「补录框里的上下班时间」拼一份班次快照，
   午休/时薪/计薪方式/是否休息日仍取当天配置。 */
function dmCfgFromTimes(dk, inHM, outHM) {
  var base = recordCfgSnapshot(dk) || {};
  var st = parseHM(inHM), en = parseHM(outHM);
  var setMin = 0;
  if (st != null && en != null) { setMin = en - st; if (setMin < 0) setMin += 1440; }
  return Object.assign({}, base, {
    start: inHM,
    end: outHM,
    hours: Math.round((setMin / 60) * 100) / 100
  });
}
async function dmBatchAdd() {
  var from = $("#dm-add-from").value, to = $("#dm-add-to").value;
  var inHM = $("#dm-add-in").value, outHM = $("#dm-add-out").value;
  if (!from || !to) { toast("请选择补录的日期区间", "warn"); return; }
  if (from > to) { toast("起始日期不能晚于结束日期", "warn"); return; }
  if ((srcMode === "fixed" || srcMode === "custom") && (parseHM(inHM) == null || parseHM(outHM) == null)) {
    toast(srcMode === "custom" ? "请填写默认的上/下班时间（未勾单独的周几会用它）" : "请填写合法的上/下班时间", "warn");
    return;
  }
  var skipOff = $("#dm-add-skipoff").checked;
  var skipHas = $("#dm-add-skiphas").checked;
  var skipHol = $("#dm-add-skiphol") ? $("#dm-add-skiphol").checked : false;
  var skipFuture = $("#dm-add-skipfuture") ? $("#dm-add-skipfuture").checked : false;
  var kind = ($("#dm-add-kind") && $("#dm-add-kind").value) || "both";
  var _srcEl = document.querySelector('input[name="dm-src"]:checked');
  var srcMode = _srcEl ? _srcEl.value : "fixed";
  var customRule = srcMode === "custom" ? bfReadCustomRule() : null;
  var todayK = dateKey(new Date());
  var holNow = (typeof effectiveHolSet === "function") ? effectiveHolSet() : holSet();
  var days = dmDateRange(from, to);
  if (!days.length) { toast("日期区间无效", "warn"); return; }
  if (days.length > 400) { toast("区间过大（" + days.length + " 天），请控制在 400 天以内", "warn"); return; }
  var plan = [], skip = 0, skipOffN = 0, skipHolN = 0, skipFutureN = 0, noRuleN = 0;
  var timeSet = {};
  days.forEach(function(dk) {
    var cfg = dayConfigOf(dk);
    if (skipFuture && dk > todayK) { skip++; skipFutureN++; return; }
    if (skipOff && cfg.off) { skip++; skipOffN++; return; }
    if (skipHol && holNow.has(dk)) { skip++; skipHolN++; return; }
    var has = (DB.records || []).some(function(r) {
      return !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk;
    });
    if (skipHas && has) { skip++; return; }
    /* v1.1.237：按当天班次规则补录——每天用自己那份（周期规则或单独覆盖），
       没有合法上下班时间的日子直接跳过，不猜。 */
    var dayIn = inHM, dayOut = outHM;
    if (srcMode === "custom") {
      /* v1.1.239/240：本次补录专用规则——先看特殊日期，再按周几，与设置无关 */
      var sp = customRule.special && customRule.special[dk];
      var cr = null;
      if (sp) {
        cr = { in: sp.in, out: sp.out, off: false };
      } else {
        var wd = new Date(dk + "T00:00:00").getDay();
        cr = customRule.wd[wd];
      }
      if (cr && cr.off) { skip++; noRuleN++; return; }
      var cIn = (cr && cr.in) ? cr.in : inHM;
      var cOut = (cr && cr.out) ? cr.out : outHM;
      if (parseHM(cIn) == null || parseHM(cOut) == null) { skip++; noRuleN++; return; }
      dayIn = cIn; dayOut = cOut;
      timeSet[dayIn + "–" + dayOut] = (timeSet[dayIn + "–" + dayOut] || 0) + 1;
    } else if (srcMode === "rule") {
      if (!cfg.start || !cfg.end) { skip++; noRuleN++; return; }
      dayIn = cfg.start; dayOut = cfg.end;
      if (parseHM(dayIn) == null || parseHM(dayOut) == null) { skip++; noRuleN++; return; }
      timeSet[dayIn + "–" + dayOut] = (timeSet[dayIn + "–" + dayOut] || 0) + 1;
    }
    plan.push({ dk: dk, inHM: dayIn, outHM: dayOut });
  });
  if (!plan.length) { toast("按当前选项没有需要补录的日期", "warn"); return; }
  var perDay = kind === "both" ? 2 : 1;
  var kindText = kind === "both" ? "一对上/下班" : (kind === "in" ? "只补上班一条" : "只补下班一条");
  var timeText = "上班 " + inHM + " / 下班 " + outHM;
  if (srcMode === "rule" || srcMode === "custom") {
    var pairs = Object.keys(timeSet).sort(function (a, b) { return timeSet[b] - timeSet[a]; });
    var brief = pairs.slice(0, 3).map(function (k) { return k + " × " + timeSet[k] + "天"; }).join("；");
    timeText = "按每天自己的班次" + (pairs.length ? "（" + brief + (pairs.length > 3 ? " 等" : "") + "）" : "");
  }
  var skipBits = [];
  if (skipOffN) skipBits.push("休息日 " + skipOffN);
  if (skipHolN) skipBits.push("假期 " + skipHolN);
  if (skipFutureN) skipBits.push("未来 " + skipFutureN);
  if (noRuleN) skipBits.push("无班次规则 " + noRuleN);
  var ok = await customConfirm("批量补录",
      "将为 " + plan.length + " 天各补" + kindText + "（共 " + (plan.length * perDay) + " 条），"
      + (kind === "out" ? ((srcMode === "rule" || srcMode === "custom") ? "按每天自己的下班时间。" : "下班 " + outHM + "。") : timeText + "。")
      + "跳过 " + skip + " 天" + (skipBits.length ? "（" + skipBits.join("、") + "）" : "") + "。"
      + "补录记录来源标记为 admin，不计入「真实打卡」。", "确认补录");
  if (!ok) return;
  dmSnapshot("批量补录 " + plan.length + " 天");
  var n = 0;
  plan.forEach(function (item) {
    var dk = item.dk, pIn = item.inHM, pOut = item.outHM;
    // v1.1.22：按当天的上/下班时间生成快照；v1.1.237 起时间可来自班次规则
    var dayCfg = dmCfgFromTimes(dk, pIn, pOut);
    var cross = parseHM(pOut) <= parseHM(pIn);
    if (kind === "both" || kind === "in") {
      var a = dmMakeRec(dk, "in", pIn, dayCfg);
      if (a) { DB.records.push(a); n++; }
    }
    if (kind === "both" || kind === "out") {
      var b = dmMakeRec(dk, "out", pOut, dayCfg, cross ? 1 : 0);
      if (b) { DB.records.push(b); n++; }
    }
  });
  dmAfterWrite();
  toast("已补录 " + n + " 条（" + plan.length + " 天）", "ok");
}

/* v1.1.236：高级规则折叠面板——默认收起，标题实时显示已启用规则 */
(function dmAdvUI() {
  var box = document.getElementById("dm-add-adv");
  var btn = document.getElementById("dm-add-adv-toggle");
  var sum = document.getElementById("dm-add-adv-sum");
  if (!box || !btn || !sum) return;
  function refresh() {
    var parts = [];
    if (document.getElementById("dm-add-skipoff").checked) parts.push("跳过休息日");
    if (document.getElementById("dm-add-skiphas").checked) parts.push("跳过已有记录");
    if (document.getElementById("dm-add-skiphol").checked) parts.push("跳过假期");
    if (document.getElementById("dm-add-skipfuture").checked) parts.push("不含未来");
    var sr = document.querySelector('input[name="dm-src"]:checked');
    var mode = sr ? sr.value : "fixed";
    parts.push(mode === "rule" ? "用设置里的规则" : (mode === "custom" ? "自定义规则" : "固定时间"));
    var k = (document.getElementById("dm-add-kind") || {}).value || "both";
    parts.push(k === "both" ? "上下班都补" : (k === "in" ? "只补上班" : "只补下班"));
    sum.textContent = parts.join(" · ");
  }
  btn.addEventListener("click", function () {
    var open = box.style.display === "none";
    box.style.display = open ? "" : "none";
    btn.parentNode.classList.toggle("open", open);
    refresh();
  });
  function currentMode() {
    var sr = document.querySelector('input[name="dm-src"]:checked');
    return sr ? sr.value : "fixed";
  }
  function syncFixedInputs() {
    var mode = currentMode();
    ["dm-add-in", "dm-add-out"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.disabled = mode === "rule"; el.style.opacity = mode === "rule" ? "0.45" : ""; }
    });
    var box2 = document.getElementById("dm-custom");
    if (box2) box2.style.display = mode === "custom" ? "" : "none";
  }
  ["dm-add-skipoff", "dm-add-skiphas", "dm-add-skiphol", "dm-add-skipfuture", "dm-add-kind"].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener("change", refresh);
  });
  document.querySelectorAll('input[name="dm-src"]').forEach(function (el) {
    el.addEventListener("change", function () { syncFixedInputs(); refresh(); });
  });
  ["dm-add-in", "dm-add-out"].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener("change", function () { bfSyncRowDefaults(); });
  });
  var addSp = document.getElementById("bf-special-add");
  if (addSp) addSp.addEventListener("click", function () { bfAddSpecialRow("", "09:00", "18:00"); });
  bfLoadCustomRule();
  bfSyncRowDefaults();
  ["1","2","3","4","5","6","7"].forEach(function (n) {
    ["-in", "-out", "-off"].forEach(function (suf) {
      var el = document.getElementById("bf-c" + n + suf);
      if (el) el.addEventListener("change", function () { bfSaveCustomRule(); });
    });
    var u = document.getElementById("bf-c" + n + "-use");
    if (u) u.addEventListener("change", function () {
      var a = document.getElementById("bf-c" + n + "-in");
      var b = document.getElementById("bf-c" + n + "-out");
      if (a) a.disabled = !u.checked;
      if (b) b.disabled = !u.checked;
      if (!u.checked) bfSyncRowDefaults();
      bfSaveCustomRule();
    });
  });
  syncFixedInputs();
  refresh();
})();

// ---- 清理墓碑 / 清空全部 ----
async function dmPurge() {
  var dead = (DB.records || []).filter(function(r) { return r.deleted; });
  if (!dead.length) { toast("没有已删除的墓碑记录", "ok"); return; }
  var ok = await customConfirm("清理墓碑",
      "将永久删除 " + dead.length + " 条已删除记录，无法逐条恢复（会先存快照，仍可整体撤销一次）。",
      "永久清理");
  if (!ok) return;
  dmSnapshot("清理墓碑 " + dead.length + " 条");
  DB.records = (DB.records || []).filter(function(r) { return !r.deleted; });
  dmAfterWrite();
  toast("已永久清理 " + dead.length + " 条", "ok");
}
async function dmClearAll() {
  var act = (DB.records || []).filter(function(r) { return !r.deleted; });
  if (!act.length) { toast("当前没有有效记录", "warn"); return; }
  var ok = await customConfirm("清空全部打卡记录",
      "将删除全部 " + act.length + " 条有效记录（软删除，可撤销）。"
      + "设置项（时薪/班次/工作地点）不受影响。", "确认清空");
  if (!ok) return;
  dmSnapshot("清空全部 " + act.length + " 条");
  var now = Date.now();
  act.forEach(function(r) { r.deleted = true; r.updatedAt = now; });
  dmAfterWrite();
  toast("已清空 " + act.length + " 条（可撤销）", "bad", 6000);
}

// ---- 事件绑定 ----
document.getElementById("open-data-mgr").addEventListener("click", dmOpen);
$("#dm-back").addEventListener("click", dmClose);
$("#dm-undo").addEventListener("click", dmUndo);

["#dm-from", "#dm-to"].forEach(function(sel) {
  $(sel).addEventListener("change", function() {
    dmF.from = $("#dm-from").value;
    dmF.to = $("#dm-to").value;
    dmRefresh();
  });
});
$("#dm-type").addEventListener("change", function() { dmF.type = this.value; dmRefresh(); });
$("#dm-state").addEventListener("change", function() { dmF.state = this.value; dmRefresh(); });

function dmQuick(days) {
  var today = new Date();
  var to = dateKey(today);
  var from;
  if (days === 0) { from = ""; }
  else if (days === -1) { from = to.slice(0, 7) + "-01"; }
  else { from = dateKey(new Date(today.getTime() - (days - 1) * 86400000)); }
  dmF.from = from; dmF.to = to;
  $("#dm-from").value = from;
  $("#dm-to").value = to;
  dmRefresh();
}
$("#dm-quick-7").addEventListener("click", function() { dmQuick(7); });
$("#dm-quick-30").addEventListener("click", function() { dmQuick(30); });
$("#dm-quick-month").addEventListener("click", function() { dmQuick(-1); });
$("#dm-quick-all").addEventListener("click", function() { dmQuick(0); });

$("#dm-sel-all").addEventListener("click", function() {
  dmFiltered().slice(0, DM_LIST_LIMIT).forEach(function(r) { dmSel[dmKey(r)] = true; });
  dmRenderList(); dmRenderHit();
});
$("#dm-sel-none").addEventListener("click", function() {
  dmSel = Object.create(null);
  dmRenderList(); dmRenderHit();
});
$("#dm-list").addEventListener("change", function(e) {
  var cb = e.target.closest("[data-dmk]");
  if (!cb) return;
  var k = cb.getAttribute("data-dmk");
  if (cb.checked) dmSel[k] = true; else delete dmSel[k];
  dmRenderHit();
});

$("#dm-del").addEventListener("click", dmDelete);
$("#dm-restore").addEventListener("click", dmRestore);
$("#dm-shift-apply").addEventListener("click", dmShiftMinutes);
$("#dm-set-time-apply").addEventListener("click", dmSetTime);
$("#dm-move-apply").addEventListener("click", dmMoveDate);
$("#dm-as-in").addEventListener("click", function() { dmSetType("in"); });
$("#dm-as-out").addEventListener("click", function() { dmSetType("out"); });
$("#dm-add-apply").addEventListener("click", dmBatchAdd);
$("#dm-purge").addEventListener("click", dmPurge);
$("#dm-clear").addEventListener("click", dmClearAll);
$("#dm-export").addEventListener("click", function() { exportJSON(); });
$("#dm-import").addEventListener("click", function() { $("#import-file").click(); });
$("#dm-csv").addEventListener("click", function() {
  if (typeof exportCSV === "function") exportCSV(); else toast("CSV 导出不可用", "warn");
});

// 设置页面打开/关闭
const settingsPage = document.getElementById("settings-page");
document.getElementById("settings-entry").addEventListener("click", () => {
  settingsPage.style.display = "flex";
  document.body.style.overflow = "hidden";
  renderSettings();
});
document.getElementById("settings-back").addEventListener("click", () => {
  settingsPage.style.display = "none";
  document.body.style.overflow = "";
});

// 历史记录编辑事件（统计表格中的"修改"按钮）
$("#stats-body").addEventListener("click", function(e) {
  const btn = e.target.closest("[data-action='edit-shift']");
  if (!btn) return;
  const dk = btn.dataset.dk;
  if (!dk) return;
  openEditShiftByDate(dk);
});

