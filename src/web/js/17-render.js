/* ===================== 渲染 ===================== */
function renderAll() {
  renderOverview();
  renderRecords();
  renderStats();
  renderSettings();
  if (!bmap) drawMap();
}
function renderOverview() {
  const today = new Date();
  const start = dayStartTs(today), end = dayEndTs(today);
  const todayKey = dateKey(today);
  const cfg = dayConfigOf(todayKey);
  /* v1.1.17：今天的一切展示都取「当天账本口径」todayShifts.ctx——
     有记录时它来自每条记录固化的快照，改设置不会倒改已完成的数据。 */
  const todayShifts = computeShifts(DB.records, start, end);
  const dctx = todayShifts.ctx;
  const minutes = todayShifts.reduce(function(a, s) { return a + s.minutes; }, 0);
  const rateVal = dctx.rate || 0;
  /* v1.1.14：概览金额同样按每个班次自己的时薪快照累加，
     调薪不会改写今天已结束班次的收入。 */
  const pay = todayShifts.reduce(function(a, s) {
    if (s.off) return a;
    const rt = (s.rate != null ? s.rate : rateVal);
    return a + (s.minutes / 60) * rt;
  }, 0);
  const targetMin = dctx.targetMin;
  const progress = targetMin > 0 ? Math.min(100, Math.round(minutes / targetMin * 100)) : 0;
  const modeLabel = dctx.mode === "actual" ? "按实际" : "按班次";
  const dayOff = !!dctx.off;
  /* v1.1.67：用户标记的假期与班次休息日同等对待——不计目标、不计薪资、进度显示休假 */
  const isHoliday = isHolidayKey(todayKey);
  const dayRest = dayOff || isHoliday;
  const restLabel = isHoliday ? "假期" : "休息日";

  /* v1.1.105：假期日的概览与统计表保持一致——只显示「假期」，不再带工时/午休/迟到 */
  $("#ov-hours").textContent = isHoliday ? "—" : fmtDurShort(minutes);
  let subText = isHoliday ? "假期 · 不记工时"
    : (minutes > 0 ? fmtDur(minutes) : (dayRest ? restLabel : "今日尚未开始"));
  const breakMin = dctx.breakMin;
  if (!isHoliday && breakMin > 0) subText += ` · 午休扣除 ${fmtDurShort(breakMin)}`;
  const firstIn = DB.records.filter(r => !r.deleted && r.time >= start && r.time < end && r.type === "in")
      .sort((a, b) => a.time - b.time)[0];
  if (firstIn && !dayRest) {
    /* v1.1.14：迟到按「该次签到时的班次快照」计算，
       之后改上下班时间不会让今天已结束的班次变成"迟到/不迟到"。 */
    const inCfg = (firstIn.cfg && typeof firstIn.cfg === "object") ? firstIn.cfg : cfg;
    const inStartMs = cfgTimesFor(todayKey, inCfg).startMs;
    const lateMin = Math.round((firstIn.time - inStartMs) / 60000);
    if (lateMin > 1) subText += ` · 迟到 ${fmtDurShort(lateMin)}`;
    else if (lateMin >= -1) subText += ` · 准时上班`;
    if (lateMin > 1 || lateMin < -1) subText += `（实到 ${fmtTime(firstIn.time)}）`;
  }
  $("#ov-hours-sub").textContent = subText;
  // v1.1.13：休息日不产生薪资（原实现会把当天分钟数折算成金额显示出来）
  $("#ov-pay").textContent = isHoliday ? "—" : (dayRest ? "休·不计薪" : fmtMoney(pay));
  $("#ov-pay-sub").textContent = isHoliday ? "假期 · 不计薪"
    : (dayRest ? (restLabel + "不计薪") : ("@ ¥" + rateVal + "/时 · " + modeLabel));
  $("#ov-progress").textContent = isHoliday ? "—"
    : (dayRest ? (minutes > 0 ? "休·出勤" : restLabel) : progress + "%");
  $("#ov-target").textContent = isHoliday ? "假期 · 不计目标"
    : (dayRest ? (restLabel + " · 不计目标") : "目标 " + fmtDurShort(targetMin));

  $("#pg-bar").style.width = (isHoliday ? 0 : (dayRest ? (minutes > 0 ? 100 : 0) : progress)) + "%";
  $("#pg-label-text").textContent = isHoliday ? "假期" : (fmtDurShort(minutes) + " / " + (dayRest ? "休" : fmtDurShort(targetMin)));

  // 考勤异常提醒展示位
  showAnomalyWarnings();

  const btn = $("#btn-check");
  const od = isOnDuty(DB.records);
  btn.textContent = od ? "◼ 下班签退" : "📌 上班签到";
  btn.className = "qbtn " + (od ? "ghost" : "primary");
  btn.disabled = !od && !lastPos && !locMode; // 在岗时即使没有定位也允许签退

  const chip = $("#loc-chip");
  if (lastPos) {
    chip.className = "status-chip on";
    $("#loc-txt").textContent = locMode === "gps" ? "GPS 定位中" : (locMode === "sim" ? "模拟定位中" : "定位中");
    const d = lastPos.lat != null ? Math.round(haversine(lastPos.lat, lastPos.lng, DB.workPlace.lat,
        DB.workPlace.lng)) : null;
    const inPlace = d != null && d <= (DB.fenceRadius || 200);
    // 检测工作点是否仍为默认未设置状态
    const isDefaultPlace = (Math.abs(DB.workPlace.lat - 31.2988) < 0.0001 && Math.abs(DB.workPlace.lng - 120.5853) < 0.0001) ||
                           (Math.abs(DB.workPlace.lat - 39.9088) < 0.0001 && Math.abs(DB.workPlace.lng - 116.3974) < 0.0001);
    const isWorkPlaceUnset = isDefaultPlace && d != null && d > 10000;
    if (isWorkPlaceUnset) {
      $("#loc-detail").textContent = "⚠️ 工作地点未设置，请到「我的设置」→ 点击「设为当前位置」";
    } else if (inPlace) {
      $("#loc-detail").textContent = "✅ 已在围栏内（" + (DB.fenceRadius || 200) + "m）" +
        (lastPos.acc ? " · 精度 ±" + Math.round(lastPos.acc) + "m" : "");
    } else if (d != null) {
      $("#loc-detail").textContent = "距围栏 " + d + "m（" + (DB.fenceRadius || 200) + "m）" +
        (lastPos.acc ? " · 精度 ±" + Math.round(lastPos.acc) + "m" : "");
    } else {
      $("#loc-detail").textContent = "";
    }
  } else {
    chip.className = "status-chip";
    $("#loc-txt").textContent = "定位未启动";
    $("#loc-detail").textContent = "";
  }
}
/* v1.1.196：「今日打卡记录」没有记录时说什么。
   三件事必须一句说清：①今天是什么日子（假期/排休/正常）②为什么没有记录
   ③想补从哪进（按钮就在下面）。以前只有一句「今日暂无打卡记录」，
   假期日还跟着三块「假期·不计工时」的指标，用户不知道这是正常的还是丢了数据。 */
function emptyHintToday(dk, cfg) {
  const c = cfg || (typeof dayConfigOf === "function" ? dayConfigOf(dk) : null);
  const tail = "确有出勤？点下面「＋ 补录一条」补上（会记工时，并取消这天的假期标记）。";
  if (typeof isHolidayKey === "function" && isHolidayKey(dk)) {
    if (typeof isAutoHoliday === "function" && isAutoHoliday(dk)) {
      return "今天未到岗，已自动按休假显示 · 不计工时。确有出勤？点下面「＋ 补录一条」补上，补录或打开定位到过围栏后自动恢复普通日。";
    }
    return "今天休假 · 不计工时。" + tail;
  }
  if (c && c.off) {
    return "今天排休 · 不计工时。确有出勤？点下面「＋ 补录一条」补上。";
  }
  return "今天还没打卡。忘了打？点下面「＋ 补录一条」补上。";
}

function renderRecords() {
  const today = new Date();
  const start = dayStartTs(today), end = dayEndTs(today);
  const dk = dateKey(today);
  const cfg = dayConfigOf(dk);
  const t = cfgTimesFor(dk, cfg);
  /* v1.1.17：记录条目标识的时薪/午休/计薪方式一律取当天账本口径（快照），
     不再读实时配置。 */
  const shifts = computeShifts(DB.records, start, end);
  const dctx = shifts.ctx;
  const rateVal = dctx.rate || 0;
  const tbody = $("#rec-list");
  const emptyEl = $("#rec-empty");
  const tblEl = $("#rec-table");
  const emptyTxt = $("#rec-empty-txt");
  tbody.innerHTML = "";
  /* v1.1.196/1.197：没有记录分两种，别一律当「表格坏了」。
     ① 假期日：这是休假的正常形态 → 按 1.1.107 的格式给一行「停工 / 正处休假状态 / — / — / 休假」，
        表头照常显示（表头本来就该有「日期」一列，1.1.107 后一直在错位）；
     ② 其他日子：没有记录就是没有 → 整张表（含表头）藏起来，只留一句说清「今天什么日子 / 从哪补」
        的空状态。以前这里两种都只写「今日暂无打卡记录」，表头照旧露着，深色卡片里飘一条白底列名。 */
  if (!shifts.length) {
    /* v1.1.197：假期日要按 1.1.106/1.1.107 定的表示格式给一行，而不是一句「暂无记录」。
       来源「停工」、时间合并「正处休假状态」、工时/收入「—」、状态「休假」——
       假期里 checkFence 直接 return，这天通常本来就没有记录，所以「没有记录」在这里
       恰恰是「休假」的正常形态；只写「今日暂无打卡记录」，用户看到的既不是休假、
       也不像有数据，就是他说的「记录状态表示格式」没照做。 */
    if (isHolidayKey(dk)) {
      if (tblEl) tblEl.style.display = "";
      emptyEl.style.display = "none";
      const holRow = document.createElement("tr");
      /* v1.1.256：两行式列表（A 方案）——假期行同样两行 */
      holRow.innerHTML = `
        <td colspan="8" class="rr">
          <div class="rr-top">
            <span class="rr-day">${escapeHtml(dk.slice(5))} <i class="rr-today">今天</i></span>
            <span class="tag off">停工</span>
            <span class="tag warn">休假</span>
          </div>
          <div class="rr-mid">
            <span class="rr-time" style="color:var(--warn)">正处休假状态</span>
            <span class="rr-h">—</span><span class="rr-pay">—</span>
          </div>
          <div class="rr-why">休假日 · 不计工时/收入</div>
        </td>`;
      tbody.appendChild(holRow);
      return;
    }
    if (tblEl) tblEl.style.display = "none";
    if (emptyTxt) emptyTxt.textContent = emptyHintToday(dk, cfg);
    emptyEl.style.display = "block";
    return;
  }
  if (tblEl) tblEl.style.display = "";
  emptyEl.style.display = "none";
  shifts.forEach((s, idx) => {
    const row = document.createElement("tr");
    const realIn = fmtTime(s.in);
    /* v1.1.14：班次时间也用该班次自己的快照，
       否则历史行显示的"班次时间"会跟着设置一起变。 */
    const shStartMs = (s.setStartMs != null ? s.setStartMs : t.startMs);
    const shEndMs = (s.setEndMs != null ? s.setEndMs : t.endMs);
    const legacyIn = Math.abs(s.in - shStartMs) < 60000;
    const billIn = s.startStr || cfg.start || t.startStr;
    const billOut = s.endStr || cfg.end || t.endStr;
    const inCell = legacyIn
      ? escapeHtml(billIn)
      : escapeHtml(billIn) + ' <span style="color:var(--acc);font-size:11px">实 ' + escapeHtml(realIn) + '</span>';
    let outCell = '<span style="color:var(--faint)">—</span>';
    if (s.out) {
      /* v1.1.284：早班（auto_early）主显实际整点签退 21:00，不再把账面 22:00 摆主位 */
      if (s.earlyOut) {
        outCell = '<span style="color:var(--acc);font-weight:600">' + escapeHtml(fmtTime(s.out)) + '</span>';
      } else {
        const legacyOut = Math.abs(s.out - shEndMs) < 60000;
        outCell = legacyOut
          ? escapeHtml(billOut)
          : escapeHtml(billOut) + ' <span style="color:var(--acc);font-size:11px">实 ' + escapeHtml(fmtTime(s.out)) + '</span>';
      }
    }
    const hours = (s.minutes / 60).toFixed(1);
    /* v1.1.14：金额与计薪方式都取该班次自己的快照，
       不再用当天的实时配置——否则改了时薪，历史班次的钱也跟着变。 */
    const rowRate = (s.rate != null ? s.rate : rateVal);
    const isHolDay = isHolidayKey(dk);
    const income = isHolDay ? '<span style="color:var(--faint)">—</span>'
      : (s.off ? "休·不计薪" : fmtMoney((s.minutes / 60) * rowRate));
    const src = s.source || "auto";
    const srcBadge = isHolDay ? '<span class="tag off">停工</span>' : (src === "sim" ? '<span class="tag late">模拟</span>' :
        (src === "manual" ? '<span class="tag in">手动</span>' : (src === "native" ? '<span class="tag in">原生</span>' : '')));
    const effMin = ((s.mode || dctx.mode) === "actual") ? s.rawMinutes : s.minutes; // T7.11#13：状态列与新计费口径对齐
    /* v1.1.284：早班行只用「早班」作状态标记，不再同时挂「正常/异常」造成自相矛盾 */
    const earlyTag = s.earlyOut ? '<span class="tag warn">早班</span>' : '';   /* v1.1.268 */
    const status = s.earlyOut ? '' : (!s.out ? '<span class="tag in">工作中</span>'
        : (effMin - s.breakMinutes > 0 ? '<span class="tag ok">正常</span>' : '<span class="tag warn">异常</span>'));
    /* v1.1.355：补一行「为什么这样算」—— 口径 / 班次 / 午休 / 时薪；早班注明出围栏整点取整 */
    var whyMode = ((s.mode || dctx.mode) === "actual") ? "按实际" : "按班次";
    var whyRange = s.earlyOut
      ? (fmtTime(s.in) + "→" + fmtTime(s.out) + "（早班·出围栏整点取整）")
      : ((s.startStr || billIn) + "–" + (s.endStr || billOut));
    var whyLine = "口径 " + whyMode + " · " + whyRange + " · 扣午休 " + s.breakMinutes + " 分 · 时薪 ¥" + (s.rate != null ? s.rate : rowRate)
      + (s.out ? "" : " · 未签退，工时计至当前")
      + (s.off ? " · 休息日不计薪" : "");
    /* v1.1.256：A 方案——8 列窄表改两行式列表：
       第一行 日期 · 来源 · 状态 · ⋯；第二行 班次 · 工时 · 收入；第三行 为什么这样算；操作收进 ⋯ 展开。 */
    row.innerHTML = `
      <td colspan="8" class="rr">
        <div class="rr-top">
          <span class="rr-day">${escapeHtml(dk.slice(5))}${dk === dateKey(today) ? ' <i class="rr-today">今天</i>' : ""}</span>
          ${srcBadge || '<span class="rr-src">自动</span>'}
          ${isHolDay ? '<span class="tag warn">休假</span>' : status}${isHolDay ? '' : earlyTag}
          <button class="rr-more" data-more="${idx}" aria-label="更多操作">⋯</button>
        </div>
        <div class="rr-mid">
          <span class="rr-time">${isHolDay ? '<span style="color:var(--warn)">正处休假状态</span>' : inCell + ' <em>→</em> ' + outCell}</span>
          <span class="rr-h">${isHolDay ? '—' : hours + 'h'}</span>
          <span class="rr-pay">${isHolDay ? '—' : income}</span>
        </div>
        <div class="rr-why">${escapeHtml(whyLine)}</div>
      </td>`;
    tbody.appendChild(row);
  });
}
/* v1.1.222：自然月取日（1 号到 ref 当天），纯函数便于单测 */
function wtMonthDays(ref) {
  const t = ref || new Date();
  const out = [];
  const first = new Date(t.getFullYear(), t.getMonth(), 1);
  for (let d = new Date(first); d <= t; d.setDate(d.getDate() + 1)) out.push(new Date(d));
  return out;
}

function renderStats() {
  renderTrend();
  if (curPeriod === "all") {
    // T5.5：「全部」改为按月日历网格——休息日/漏卡日可见
    $("#stats-empty").style.display = "none";
    renderCalendar();
    return;
  }
  const today = new Date();
  const isCalMode = (curPeriod === "all");
  const calNav = document.getElementById("cal-nav");
  const holBar = document.getElementById("hol-toolbar");
  try { renderHolList(); } catch (e) {}
  if (calNav) calNav.style.display = isCalMode ? "flex" : "none";
  /* v1.1.226：标假期入口常驻，切到非「全部」区间点它会自动跳回日历 */
  if (holBar) holBar.style.display = "flex";
  let days = [];
  if (curPeriod === "7") {
    for (let i = 6; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); days.push(d); }
  } else if (curPeriod === "month" || curPeriod === "30") {
    /* v1.1.222：「本月」按自然月取日（1 号到今天），不再用"最近 30 天"，
       否则 12 月里会混进 11 月 24–30 的行。旧值 30 兼容老状态。 */
    days = wtMonthDays(today);
  } else if (curPeriod === "60") {
    for (let i = 59; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); days.push(d); }
  } else {
    const dates = [...new Set(DB.records.filter(r => !r.deleted && r.type === "in").map(r => dateKey(new Date(r.time))))].sort();
    days = dates.map(s => parseDateKey(s));
    if (!days.length) days = [today];
  }

  const container = $("#stats-body");
  container.innerHTML = "";
  
  if (!days.length) { $("#stats-empty").style.display = "block"; return; }
  $("#stats-empty").style.display = "none";
  
  // 按月份分组
  const monthGroups = {};
  days.forEach(d => {
    const dk = dateKey(d);
    const month = dk.slice(0, 7);
    if (!monthGroups[month]) monthGroups[month] = [];
    monthGroups[month].push(d);
  });
  
  // 按月倒序排列（最新的月份在前）
  const sortedMonths = Object.keys(monthGroups).sort().reverse();

  /* v1.1.247：A 月份条 —— 只列有记录的月份，默认「全部月份」；
     选中某个月就只渲染那一个月。C 折叠：全部视图下只展开最新一月，其余收起。 */
  const monBar = document.getElementById("mon-bar");
  /* v1.1.247：只在"表格里出现多个月份"时才出月份条（如近60天跨两个月）；
     「全部」走的是日历，另有 ‹ › 月切换，不叠这一层。 */
  const showBar = true;   /* 表格模式下常显：单月时它就是一枚月份指示，跨月时才能切 */
  let statMonth = "all";
  if (monBar) {
    monBar.style.display = showBar ? "flex" : "none";
    if (showBar) {
      let sel = null;
      try { sel = localStorage.getItem("wt_stat_month"); } catch (e) { _silent("stat.month.read", e); }
      if (sel && sel !== "all" && sortedMonths.indexOf(sel) < 0) sel = null;
      statMonth = sel || "all";
      const chips = sortedMonths.length > 1 ? ["all"].concat(sortedMonths) : sortedMonths.slice();
      if (chips.length === 1) statMonth = chips[0];   /* 单月时直接高亮它，不留空选中态 */
      monBar.innerHTML = chips.map(function (m) {
        const label = m === "all" ? "全部月份" : (Number(m.slice(5, 7)) + " 月");
        return '<button class="mon-chip' + (m === statMonth ? " on" : "") + '" data-mon="' + m + '">' + label + '</button>';
      }).join("");
      if (!monBar.dataset.bound) {
        monBar.dataset.bound = "1";
        monBar.addEventListener("click", function (ev) {
          const b = ev.target.closest ? ev.target.closest("[data-mon]") : null;
          if (!b) return;
          try { localStorage.setItem("wt_stat_month", b.getAttribute("data-mon")); } catch (e) { _silent("stat.month", e); }
          renderStats();
        });
      }
    }
  }
  const collapseOthers = showBar && statMonth === "all";
  const viewMonths = (showBar && statMonth !== "all") ? [statMonth] : sortedMonths;

  viewMonths.forEach((month, mi) => {
    const monthDays = monthGroups[month];
    let monthTotalHours = 0, monthTotalIncome = 0, monthWorkDays = 0;
    let monthHolDays = 0, monthEarlyDays = 0;   /* v1.1.381：合计行补记「假期天数 · 早班天数」 */
    let rowsHtml = "";
    
    monthDays.forEach(d => {
      const dk = dateKey(d);
      const dStart = dayStartTs(d);
      const dEnd = dayEndTs(d);
      /* v1.1.17：午休/目标/时薪/是否休息日，全部取「当天账本口径」——
         有记录的一天就锁定在记录产生时的那一刻，改设置不再回写这张表。 */
      const shifts = computeShifts(DB.records, dStart, dEnd);
      const dctx = shifts.ctx;
      const breakMin = dctx.breakMin;
      const targetMin = dctx.targetMin;
      const targetHours = targetMin / 60;
      const rateVal = dctx.rate || 0;
      const dayOff = !!dctx.off;
      /* v1.1.67：假期单列——目标与完成度显示「假」，金额不计，工时仍按实际出勤显示 */
      const isHol = isHolidayKey(dk);
      const dayRest = dayOff || isHol;
      const restTag = isHol ? "假" : "休";
      const dayMinutesTotal = shifts.reduce((s, x) => s + x.minutes, 0);
      const dayHours = dayMinutesTotal / 60;
      /* v1.1.13：休息日不计金额。
         原实现只要当天有打卡就算钱，导致「休」标记的日子照样进月收入，
         用户看到的就是"休息日还有金额记录"。现在休息日一律 0 金额，
         且不计入月度收入合计（工时仍照实显示，便于看当天出勤了多久）。 */
      /* v1.1.14：金额按「每个班次自己的时薪快照」累加，
         这样后来调整时薪不会改写已结束班次的收入。休息日班次一律 0。 */
      const income = shifts.reduce(function(a, s) {
        if (s.off) return a;
        const rt = (s.rate != null ? s.rate : rateVal);
        return a + (s.minutes / 60) * rt;
      }, 0);
      const completion = targetHours > 0 ? Math.round((dayHours / targetHours) * 100) : 0;
      const hasSign = shifts.length > 0;
      const hasEarlyOut = shifts.some(function (x) { return !!x.earlyOut; });   /* v1.1.268 */
      /* v1.1.381：合计行要记「假期天数 · 早班天数」——按天计数（一天多班也只记 1 天），
         假期天 = 该月里带「假」标记的日子（与行内「假」标签同口径 isHol），早班天 = 当天有早班班次。
         这两项与出勤工时/收入各算各的：假期天不计入出勤工时与收入（1.1.104 口径不动）。 */
      if (isHol) monthHolDays++;
      if (hasEarlyOut) monthEarlyDays++;
      const isToday = dk === dateKey(today);
      
      /* v1.1.104：假期日不计入月合计（工时/收入/出勤天数），
         否则「假期」行会悄悄把工时和出勤天数算进去，与"假期就是假期"矛盾 */
      if (hasSign && !isHol) {
        monthTotalHours += dayHours;
        monthTotalIncome += income;   // v1.1.14：休息日班次已在 income 内按 0 处理
        monthWorkDays++;
      }
      
      rowsHtml += `<tr class="m-row" data-dk="${dk}" data-action="edit-shift">
        <td class="date-cell">${dk.slice(5)}${isToday ? ' <span class="m-today">今天</span>' : ""}${dayRest ? ` <span class="m-tag">${restTag}</span>` : ""}${hasEarlyOut ? ' <span class="m-tag">早班</span>' : ""}</td>
        <td class="hours-cell">${hasSign && !isHol ? dayHours.toFixed(1) + 'h' : '<span class="m-dash">—</span>'}</td>
        <td>${isHol ? '<span class="m-dash">—</span>' : breakMin + 'm'}</td>
        <td class="money-cell">${isHol ? '<span class="m-dash">—</span>' : (dayRest ? `<span class="m-dash">${restTag}·不计薪</span>` : (hasSign ? fmtMoney(income) : '<span class="m-dash">—</span>'))}</td>
        <td>${isHol ? '<span class="m-dash">—</span>' : `<span class="tag ${completion >= 100 ? 'ok' : (completion >= 80 ? 'warn' : 'late')}">${completion}%</span>`}</td>
      </tr>`;
    });
    
    // 月份卡片 HTML
    const monthCard = document.createElement("div");
    monthCard.className = "m-card";
    monthCard.innerHTML = `
      <div class="m-head">
        <span class="m-title">${month.replace("-", " 年 ")} 月</span>
        <span class="m-count">${monthDays.length} 天</span>
      </div>
      <div class="m-stats">
        <span>工时 <b>${monthTotalHours.toFixed(1)}h</b></span>
        <span>收入 <b>${fmtMoney(monthTotalIncome)}</b></span>
        <span>出勤 <b>${monthWorkDays} 天</b></span>
      </div>
      <table class="month-table">
        <thead><tr><th>日期</th><th>工时</th><th>午休</th><th>应发</th><th>完成</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="m-sum">
        <div class="m-sum-r">
          <span class="m-sum-k">${month === wtMonthKey(today) ? "本月合计" : "合计"}</span>
          <span class="m-sum-v">${monthTotalHours.toFixed(1)}h · ${fmtMoney(monthTotalIncome)}</span>
        </div>
        <div class="m-sum-chips"><i>出勤 <b>${monthWorkDays} 天</b></i><i>假期 <b>${monthHolDays} 天</b></i><i>早班 <b>${monthEarlyDays} 天</b></i></div>
      </div>`;
    if (collapseOthers && mi > 0) monthCard.classList.add("m-collapsed");
    const mh = monthCard.querySelector(".m-head");
    if (mh && showBar) {
      mh.addEventListener("click", function () { monthCard.classList.toggle("m-collapsed"); });
    }
    container.appendChild(monthCard);
  });
}
function renderSettings() {
  try { renderShiftOverrides(); } catch (e) {}
  try { wtUserLogoutSync(); } catch (e0) { _silent("userLogout.render", e0); }
  const ae = document.activeElement;
  if (ae !== $("#set-pay")) $("#set-pay").value = DB.payRate;
  if (ae !== $("#set-hours-display")) {
    const times = getTodayWorkTimes();
    $("#set-hours-display").textContent = times.hours.toFixed(1);
  }
  if (ae !== $("#set-start")) $("#set-start").value = DB.dailyStartTime || "09:00";
  if (ae !== $("#set-end")) $("#set-end").value = DB.dailyEndTime || "18:00";
  if (ae !== $("#set-break")) $("#set-break").value = DB.dailyBreakMinutes || 30;
    if (ae !== $("#set-fence")) $("#set-fence").value = DB.fenceRadius || 200;
    if (ae !== $("#set-place-name")) $("#set-place-name").value = DB.workPlace.name || "";
    /* v1.1.35：地点收进二级页后，这里回显一行摘要，避免"是否设过"看不出来 */
    (function () {
      const el = document.getElementById("place-summary");
      if (!el) return;
      const wp = DB.workPlace || {};
      const has = wp.lat != null && wp.lng != null;
      el.textContent = (wp.name ? wp.name : "未命名") + (has ? " · 已定位" : " · 未定位");
      el.style.color = has ? "var(--faint)" : "var(--warn)";
    })();
  if (ae !== $("#set-lat")) $("#set-lat").value = DB.workPlace.lat.toFixed(6);
  if (ae !== $("#set-lng")) $("#set-lng").value = DB.workPlace.lng.toFixed(6);
  if (ae !== $("#auto-check-in")) $("#auto-check-in").checked = DB.autoCheckIn !== false;
  if (ae !== $("#auto-leave-miss")) $("#auto-leave-miss").checked = DB.autoLeaveMiss !== false;
  if (ae !== $("#set-follow-today")) $("#set-follow-today").checked = DB.followTodayOnChange !== false;
  const pm = DB.powerMode || "standard";
  $("#mode-standard").classList.toggle("primary", pm === "standard");
  $("#mode-low").classList.toggle("primary", pm === "low");
  $("#mode-desc").textContent = pm === "low" ? "低功耗模式：容忍粗定位，60秒轮询" : "标准模式：灵敏围栏，30秒轮询";
  // VPN 保活模式渲染
  /* v1.1.36：VPN 保活 UI 已移除 */
  $("#dh-default").textContent = DB.dailyHours;
  // v3 设置回显（账面配置/计费模式/周几规则）
  const cfgToday = dayConfigOf(dateKey(new Date()));
  const hoursDisplayEl = document.getElementById("set-hours-display");
  if (hoursDisplayEl && ae !== hoursDisplayEl) hoursDisplayEl.textContent = (getDailyTargetMinutes(DB, dateKey(new Date())) / 60).toFixed(1);
  /* v1.1.271：今天被周期班次/单独班次覆盖时，把「按什么算」写在旁边，避免下班时间 23:00 却显示 13.5 的错觉 */
  try {
    const noteEl = document.getElementById("set-hours-note");
    if (noteEl) {
      const tdk = dateKey(new Date());
      const eff = dayConfigOf(tdk);
      const differs = eff && (
        eff.start !== (DB.dailyStartTime || "09:00") ||
        (eff.end || null) !== (DB.dailyEndTime || null) ||
        (parseInt(eff.breakMin) || 0) !== (parseInt(DB.dailyBreakMinutes) || 0));
      if (differs) {
        const tt = cfgTimesFor(tdk, eff);
        const mapCfg = DB.dayConfigMap && DB.dayConfigMap[tdk];
        const isUserDay = !!(mapCfg && mapCfg.userEdited);
        noteEl.textContent = "小时（自动计算 · 今天按" + (isUserDay ? "单独班次" : "周期班次") + " " + (eff.start || tt.startStr) + "–" + (eff.end || tt.endStr) + " 计）";
      } else {
        noteEl.textContent = "小时（自动计算）";
      }
    }
  } catch (e) {}
  const bill = DB.billMode || "shift";
  const billShiftBtn = document.getElementById("bill-shift"), billActualBtn = document.getElementById("bill-actual");
  if (billShiftBtn && billActualBtn) {
    billShiftBtn.classList.toggle("primary", bill !== "actual");
    billActualBtn.classList.toggle("primary", bill === "actual");
  }
  const billDesc = document.getElementById("bill-desc");
  if (billDesc) billDesc.textContent = bill === "actual" ? "按实际：工时 = 实际在场 − 午休（加班体现）" : "按班次：工时 = 设置班次 − 午休";
  const wdDesc = document.getElementById("weekday-desc");
  if (wdDesc) {
    const n = Object.keys(DB.weekdayRules || {}).length;
    wdDesc.textContent = n ? ("已启用 " + n + " 天周期规则") : "未设置（沿用默认）";
  }
  const modeDesc = document.getElementById("mode-desc");
  if (modeDesc && cfgToday.off) modeDesc.textContent = "今天是休息日（仍可自动签到）";
  if (bmap) updateWorkLabel();
  // 更新云同步绑定状态（v107修复：改用全局 CloudSync——原 typeof 守卫恒为 false，绑定 UI 从不渲染）
  /* v1.1.28：这一句以前是"静默失败"——CloudSync 没挂载或渲染抛错，页面毫无提示。
     现在两种失败都写到下面的诊断行里。 */
  if (window.CloudSync && typeof window.CloudSync.renderCloudBindStatus === 'function') {
    try { window.CloudSync.renderCloudBindStatus(); }
    catch (e) { writeBindDiag("渲染异常: " + ((e && e.message) || e)); }
  } else {
    writeBindDiag("CloudSync 未挂载" + (window._lastJsErr ? " · " + window._lastJsErr : ""));
  }
}

let _editShift = null, _editType = null, _editDateMode = null, _editCreateMode = null;
/* v1.1.194：applyDayShiftEdit 顺手做的事（清假期 / 去重），调用方拼进 toast 用 */
var _lastDayEditDup = 0, _lastDayEditHol = false;

/* v1.1.193：补录留痕。
   1.1.191 那次「点了保存没数据进去」，只能靠录屏抽 40 帧才看出函数在中途 return 了。
   现在每一个出口（成功 / 参数不对 / 已有上班卡 / 造不出记录 / 写库失败 / 抛异常）
   都往 localStorage 记一条，控制台敲 __wtBackfill() 就能看到卡在哪一层、当时填了什么。
   只留最近 5 条，不参与备份与云同步（纯取证用）。 */
var BF_LOG_KEY = "wt_backfill_log";
var bfLast = null;
function bfNote(o) {
  try {
    o.at = Date.now();
    bfLast = o;
    var arr = [];
    try { arr = JSON.parse(localStorage.getItem(BF_LOG_KEY) || "[]") || []; } catch (e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    arr.unshift(o);
    if (arr.length > 5) arr.length = 5;
    localStorage.setItem(BF_LOG_KEY, JSON.stringify(arr));
    try { Logger.info("backfill " + o.code + " " + (o.dk || "") + " " + (o.msg || "")); } catch (e) {}
  } catch (e) {}
  return o;
}
function bfLogRows() {
  try {
    var arr = JSON.parse(localStorage.getItem(BF_LOG_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

/* v1.1.194：把「这天标着假期」这件事收口成**唯一一处**实现。
   1.1.192 只在「补录」那条路清了假期标记，用户点的却是**已经有记录的那一行**，
   走「改账面班次」那条路 —— 保存成功、toast 明说同步 4 条记录，表格里还是「—」。
   同一条口径漏在第二个分支上，所以这次不再各写一遍，两条路都调这一个函数。 */
function clearHolidayMark(dk) {
  /* v1.1.265：只清显式假期（holSet 原始集合）；自动休假日不在 DB.holidays 里，
     补录/改班次产生记录或留下到达证据后，isAutoHoliday 下次判断自然回普通日。
     这里直接用 holSet() 判定，不新增全局依赖（老测试夹具只认识既有函数名）。 */
  try {
    var hs = holSet();
    if (!hs.has(dk)) return false;
    hs.delete(dk);
    holSaveTo(hs);                       // 内含重排通知 + 重同步原生开关（1.1.190）
    if (HOL_PENDING) { try { HOL_PENDING.delete(dk); } catch (e) {} }
    return true;
  } catch (e) { return false; }
}

/* v1.1.194：同一天有多组上下班记录时，只留最早的一组，其余软删除。
   用户反复点「补录」会叠出 2 组 4 条（本次录屏里那句「同步 4 条记录」就是）。
   不去重的话，清掉假期标记后这一天会突然显示 27.0h（13.5×2），比"看不到"更像坏了。
   只在用户主动编辑该日时执行，写前已 dmSnapshot，可整体撤销。 */
function dedupeDayShifts(dk) {
  var recs = (DB.records || []).filter(function (r) {
    return !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk;
  }).sort(function (a, b) { return a.time - b.time; });
  var ins = recs.filter(function (r) { return r.type === "in"; });
  if (ins.length <= 1) return 0;
  var keepIn = ins[0], keepOut = null;
  recs.forEach(function (r) { if (!keepOut && r.type === "out" && r.time > keepIn.time) keepOut = r; });
  var now = Date.now(), drop = [];
  recs.forEach(function (r) {
    if (r === keepIn) return;
    if (keepOut && r === keepOut) return;
    drop.push(r);
  });
  drop.forEach(function (r) { r.deleted = true; r.updatedAt = now; });
  try { Logger.info("dedupe " + dk + ": 保留 " + keepIn.time + " 组，删 " + drop.length + " 条"); } catch (e) {}
  return drop.length;
}

/* v1.1.194：某一天到底怎么了？一次摊开。
   用户报「表格里没有数据」时，敲 __wtDay("2026-11-27") 就能看出是记录没有、
   还是被假期/休息日口径遮住了。 */
window.__wtDay = function (dk) {
  dk = dk || dateKey(new Date());
  var d = parseDateKey(dk);
  var recs = (DB.records || []).filter(function (r) {
    return !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk;
  });
  var i = 0, o = 0;
  recs.forEach(function (r) { if (r.type === "in") i++; else if (r.type === "out") o++; });
  var sh = computeShifts(DB.records, dayStartTs(d), dayEndTs(d));
  var cfg = dayConfigOf(dk);
  var hol = isHolidayKey(dk);
  var mins = 0;
  sh.forEach(function (x) { mins += x.minutes; });
  var out = {
    日期: dk,
    记录: recs.length + " 条（上班 " + i + " / 下班 " + o + "）",
    班次组数: sh.length,
    算出工时: (mins / 60).toFixed(2) + "h",
    是否假期: isHolidayKey(dk),
    是否自动休假: (typeof isAutoHoliday === "function") ? isAutoHoliday(dk) : false,
    是否休息日: !!cfg.off,
    当日跟随设置: DB.followTodayOnChange !== false,
    今日工作状态: (typeof isTodayWorking === "function") ? isTodayWorking(DB) : false,
    今日跟随覆盖: !!(DB.dayConfigMap && DB.dayConfigMap[dk] && DB.dayConfigMap[dk].followToday),
    早班记录: recs.filter(function (r) { return r.type === "out" && r.source === "auto_early"; }).length,
    账面班次: (cfg.start || "-") + "–" + (cfg.end || "-") + " · 午休 " + cfg.breakMin + "min",
    表格为何这样显示: hol ? "假期口径：整行显示「—」、不计合计（点「修改」保存会顺手取消假期标记）"
      : (cfg.off ? "休息日：工时照显，但金额显示「休·不计薪」"
        : (recs.length ? "正常口径" : "这天没有记录，所以是「—」"))
  };
  console.log(out);
  return out;
};
window.__wtBackfill = function () {
  var rows = bfLogRows();
  var out = {
    最近记录条数: rows.length,
    当前记录总数: (DB.records || []).filter(function (r) { return !r.deleted; }).length,
    假期天数: holSet().size
  };
  console.log("== 补录留痕（最近 " + rows.length + " 次，新→旧）==");
  rows.forEach(function (r, i) {
    var t = new Date(r.at);
    console.log("#" + (i + 1) + " " + t.toLocaleString() + " · " + r.code + (r.ok ? " ✓" : " ✗")
      + (r.dk ? " · " + r.dk : "") + (r.inHM ? " " + r.inHM + "–" + r.outHM : "")
      + (r.dayCount != null ? " · 该日 " + r.dayCount + " 条" : "")
      + (r.holCleared ? " · 已清假期" : "") + (r.offDay ? " · 休息日" : "")
      + (r.msg ? " · " + r.msg : ""));
  });
  console.log(out);
  return { summary: out, rows: rows, last: bfLast };
};

/* v1.1.191：datetime-local 只认「本地时间字符串」，不能用 toISOString 截前 16 位
   （那是 UTC 时刻，东八区会差 8 小时）。 */
function localInputVal(dk, hm) {
  const p = String(hm || "00:00").split(":").map(Number);
  const d = parseDateKey(dk);
  d.setHours(p[0] || 0, p[1] || 0, 0, 0);
  const z = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate()) +
    "T" + z(d.getHours()) + ":" + z(d.getMinutes());
}
function openEditShift(idx, type) {
  const today = new Date();
  const start = dayStartTs(today), end = dayEndTs(today);
  const shifts = computeShifts(DB.records, start, end);
  const s = shifts[idx];
  if (!s) return;
  _editShift = s; _editType = type;
  _editDateMode = null;
  const dk = dateKey(new Date(s.in));
  let timeStr;
  if (type === "out") {
    timeStr = (DB.dailyEndTimeMap && DB.dailyEndTimeMap[dk] !== undefined)
      ? DB.dailyEndTimeMap[dk] : (DB.dailyEndTime || "18:00");
  } else {
    timeStr = (DB.dailyStartTimeMap && DB.dailyStartTimeMap[dk] !== undefined)
      ? DB.dailyStartTimeMap[dk] : (DB.dailyStartTime || "09:00");
  }
  const [h, m] = timeStr.split(":").map(Number);
  const baseDate = new Date(s.in);
  baseDate.setHours(h, m, 0, 0);
  baseDate.setMinutes(baseDate.getMinutes() - baseDate.getTimezoneOffset());
  $("#edit-time").value = baseDate.toISOString().slice(0, 16);
  $("#edit-label").textContent = type === "out" ? "修正下班时间" : "修正上班时间";
  $("#edit-hint").textContent =
    type === "out" ? "调整该班次的下班打卡时间，系统将自动重新计算当日工时与收入。"
                 : "调整该班次的上班打卡时间，系统将自动重新计算当日工时与收入。";
  $("#edit-time-label").textContent = type === "out" ? "下班时间" : "上班时间";
  $("#dlg-edit").classList.add("show");
}
/* v1.1.192：datetime-local 的值是 "YYYY-MM-DDTHH:mm"，只取时分，**不交给 new Date 解析**。
   1.1.191 用的是 new Date(inV)——部分国产 WebView 对不带秒/不带 Z 的这种串解析不稳，
   一旦 NaN 就只剩一句 "时间格式不对" 然后就没了，用户看到的就是 "点了没反应"。 */
function hmFromInput(v) {
  const m = String(v == null ? "" : v).match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
  if (!(h >= 0 && h <= 23 && mi >= 0 && mi <= 59)) return null;
  return (h < 10 ? "0" : "") + h + ":" + (mi < 10 ? "0" : "") + mi;
}
/* v1.1.191：给「没有打卡记录的那一天」补一组记录。
   复用数据管理里的同一组工具（dmCfgFromTimes / dmMakeRec / dmSnapshot），不另造一套：
   来源标 admin、不伪造成工作地坐标、跨夜（下班早于上班）自动落到次日。
   这是明确的数据修正动作，所以**不过围栏闸门**——人不在工作区也应该能改历史账。

   v1.1.192 修「点保存没数据进去」（用户 2026-11-29 录屏实证），两个原因叠在一起：
   ① **假期口径把整行遮住**：记录其实写进去了，但统计表对假期行一律输出「—」、
     还不计入月合计（1.1.104 定的），于是补了等于没补。按用户要求：
     假期日补录时**顺手取消这天的假期标记**，让这一行立刻按正常出勤显示。
   ② **中途那道 customConfirm**：编辑框还开着的时候又叠一层确认框，一旦没弹到 /
     被挡住 / 被当成取消，函数直接 return，可编辑框已经被关掉了——没数据、也没提示。
     现在不再二次确认（写前有 dmSnapshot 可整体撤销），点保存就写；
     写没写进去、这一天现有几条、假期有没有被清掉，全部由 toast 说清楚（P07 不许静默）。 */
async function saveBackfillDay(dk) {
  const log = { ok: false, code: "?", dk: dk, inHM: null, outHM: null, dayCount: null, holCleared: false, offDay: false, msg: "" };
  try {
    const inHM = hmFromInput($("#edit-start-time").value);
    const outHM = hmFromInput($("#edit-time").value);
    log.inHM = inHM; log.outHM = outHM;
    if (!inHM || !outHM) { log.code = "NO_TIME"; log.msg = "时间框为空或格式不对"; bfNote(log); toast("请填写上班与下班时间（HH:mm）", "warn", 5000); return; }
    if (inHM === outHM) { log.code = "SAME_TIME"; log.msg = "上下班同一时刻"; bfNote(log); toast("上班与下班时间不能相同", "warn", 4000); return; }
    const cross = parseHM(outHM) <= parseHM(inHM);

    /* 防呆一：这一天已经有上班卡，就别再补第二组（一天两班 = 工时翻倍）。
       让用户去记录里改那一条的时刻，而不是在这里再造一份。 */
    const exist = (DB.records || []).filter(function (r) {
      return !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk;
    });
    if (exist.some(function (r) { return r.type === "in"; })) {
      log.code = "HAS_IN"; log.msg = "这天已有上班卡"; bfNote(log);
      toast(dk + " 已有上班卡，请到打卡记录里改那一条的时刻（这里只补完全空白的一天）", "warn", 6000);
      return;
    }
    /* 防呆二：只剩一张孤儿下班卡时先回收它——孤儿卡配不上对，留着会把新的上班卡
       配到旧的时刻上去。快照在动手之前拍，撤销才能连孤儿卡一起还原。 */
    dmSnapshot("补录 " + dk);
    let orphan = 0;
    if (exist.length) {
      const now0 = Date.now();
      exist.forEach(function (r) { r.deleted = true; r.updatedAt = now0; orphan++; });
    }

    const dayCfg = dmCfgFromTimes(dk, inHM, outHM);
    const a = dmMakeRec(dk, "in", inHM, dayCfg);
    const b = dmMakeRec(dk, "out", outHM, dayCfg, cross ? 1 : 0);
    if (!a || !b) { log.code = "BAD_REC"; log.msg = "时间造不出记录"; bfNote(log); toast("补录失败：时间解析不出记录", "bad", 6000); return; }
    DB.records.push(a); DB.records.push(b);
    /* 账面班次一起写，保证「目标工时」与刚补的记录是同一套口径。
       v1.1.195：带 src:"stats"——补录是「补一条打卡记录」，不是「改班次规则」，
       不能出现在设置页「已修改的日期」里（和统计表「修改」同一条口径）。 */
    DB.dayConfigMap = DB.dayConfigMap || {};
    DB.dayConfigMap[dk] = Object.assign({}, dayConfigOf(dk), {
      start: inHM, end: outHM, userEdited: true, src: "stats", editedAt: Date.now()
    });

    /* v1.1.192：假期日补录 → 顺手取消这天的假期标记（用户点名要的）。
       不清的话这一行永远是「—」：工时/金额/目标/完成度全被假期口径遮住，
       补了等于没补；清掉之后立刻按正常出勤进合计。
       v1.1.194：实现收口到 clearHolidayMark()，与「改账面班次」那条路共用。 */
    if (clearHolidayMark(dk)) log.holCleared = true;

    const saved = saveDB();
    refreshAfterEdit();
    try { holRenderBar(); } catch (e) {}
    try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (e) {}

    /* 写后自证：真的能在 DB.records 里摸到这 2 条，才敢说「已补录」 */
    const inDb = (DB.records || []).indexOf(a) >= 0 && (DB.records || []).indexOf(b) >= 0;
    const dayCount = (DB.records || []).filter(function (r) {
      return !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk;
    }).length;
    log.dayCount = dayCount;

    if (!saved || !inDb) {
      log.code = "SAVE_FAIL"; log.msg = "saveDB=" + saved + " inDb=" + inDb;
      bfNote(log);
      try { Logger.error("backfill failed: dk=" + dk + " saved=" + saved + " inDb=" + inDb); } catch (e0) {}
      toast("补录没写进去（" + dk + " 现有 " + dayCount + " 条）——请到「数据管理」看本地存储是否已满", "bad", 8000);
      return;                            // 弹窗不关，让用户能重试
    }

    /* v1.1.193：休息日（班次勾了「休」）补录，工时记了但**不计薪**（1.1.13 定的口径）。
       这与假期是同一个「补了看着像没补」的变体，所以必须当场说明，不能让人再猜一次。 */
    log.offDay = !!dayConfigOf(dk).off;

    $("#dlg-edit").classList.remove("show");
    _editShift = null; _editType = null; _editDateMode = null; _editCreateMode = null;
    log.ok = true; log.code = "OK";
    bfNote(log);
    toast("已补录 " + dk + " " + inHM + "–" + outHM + (cross ? "（跨夜，下班记次日）" : "")
      + " · 该日现有 " + dayCount + " 条记录"
      + (log.holCleared ? " · 已同时取消这天的假期标记，工时与金额已计入" : "")
      + (log.offDay ? " · 这天是休息日：工时照记，但不计薪（要计薪先取消这天的「休」）" : "")
      + (orphan ? " · 回收了 " + orphan + " 条孤儿卡" : ""), "ok", 6000);
  } catch (e) {
    /* 1.1.191 的教训：async 里抛错没人接，表现就是「点了没反应」。这里必须说出来。 */
    log.code = "EXC"; log.msg = (e && e.message) || String(e);
    bfNote(log);
    try { Logger.error("backfill error: " + ((e && e.message) || e)); } catch (e0) {}
    toast("补录失败：" + ((e && e.message) || e), "bad", 8000);
  }
}

function saveEditShift() {
  /* v1.1.191：补录模式走另一条路（没有记录可改，要新增一组） */
  if (_editCreateMode) { return saveBackfillDay(_editCreateMode); }
  if (!_editShift) return;
  const val = $("#edit-time").value;
  if (!val) { toast("请选择时间", "warn"); return; }
  const newTime = new Date(val).getTime();
  
  if (_editDateMode) {
    /* v1.1.65 修复：这里原来写 DB.dailyEndTimeMap / dailyStartTimeMap，
       而这两个存储在 v1.1.39 已下线并并入 dayConfigMap（随后被清空），
       所以保存后 toast 提示成功、工时却完全不重算——用户看到的就是"点了没反应"。
       现在改成写 dayConfigMap（带 userEdited 标记），并同步该日记录的 cfg 快照。 */
    const dk = _editDateMode;
    const base = dayConfigOf(dk);
    const msg = [];

    let newStart = base.start || "09:00";
    let newEnd = base.end || "18:00";

    const outVal = $("#edit-time").value;
    if (outVal) {
      const ts = new Date(outVal).getTime();
      if (isNaN(ts)) { toast("下班时间无效", "warn"); return; }
      newEnd = fmtTime(ts);
      msg.push("下班 " + newEnd);
    }

    const inVal = $("#edit-start-time").value;
    if (inVal) {
      const ts = new Date(inVal).getTime();
      if (isNaN(ts)) { toast("上班时间无效", "warn"); return; }
      newStart = fmtTime(ts);
      msg.push("上班 " + newStart);
    }

    if (!msg.length) { toast("请至少修改一个时间", "warn"); return; }

    /* v1.1.194：动手之前先拍快照（下面的去重 + 清假期都可整体撤销） */
    try { dmSnapshot("编辑 " + dk + " 班次"); } catch (e) {}

    /* v1.1.194：同一天叠了多组记录时先收干净。
       用户反复点「补录」会留下 2 组（4 条）——这正是本次录屏里「同步 4 条记录」的来源。
       不去重的话，一旦清掉假期标记，这一天会突然显示 27.0h（13.5×2），
       比"看不到"更让人以为坏了。只保留最早的一组，其余软删除。 */
    let dup = 0;
    try { dup = _lastDayEditDup = dedupeDayShifts(dk); } catch (e) {}

    DB.dayConfigMap = DB.dayConfigMap || {};
    DB.dayConfigMap[dk] = Object.assign({}, base, {
      start: newStart,
      end: newEnd,
      breakMin: (base.breakMin != null ? base.breakMin : (parseInt(DB.breakMin, 10) || 30)),
      off: !!base.off,
      userEdited: true,
      src: "stats",          /* v1.1.195：来自统计表「修改」，不进「已修改的日期」 */
      editedAt: Date.now()
    });

    // 同步该日记录的快照，否则 computeShifts 仍按旧快照算
    let touched = 0;
    (DB.records || []).forEach(function (r) {
      if (!r || r.deleted) return;
      if ((r.dateKey || dateKey(new Date(r.time))) !== dk) return;
      r.cfg = Object.assign({}, r.cfg || {}, {
        start: newStart,
        end: newEnd,
        breakMin: DB.dayConfigMap[dk].breakMin,
        off: !!base.off
      });
      r.updatedAt = Date.now();
      touched++;
    });

    /* v1.1.194：这里就是这次事故的现场。
       1.1.192 只在「补录」那条路清了假期标记，可用户点的是**已经有记录的那一行**
       （他上次补录成功了），走的是「改账面班次」这条路 —— 保存成功、toast 明说
       「同步 4 条记录」，表格里却还是「—」，因为假期口径把整行遮住。
       同一条口径，第二次漏在别的分支上。现在两条路共用 clearHolidayMark()。 */
    const holCleared = clearHolidayMark(dk);

    const saved = saveDB();
    refreshAfterEdit();
    try { holRenderBar(); } catch (e) {}
    try { renderShiftOverrides(); } catch (e) {}
    try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (e) {}
    try { bfNote({ ok: !!saved, code: saved ? "EDIT_DAY" : "EDIT_SAVE_FAIL", dk: dk, inHM: newStart, outHM: newEnd, dayCount: touched, holCleared: holCleared, msg: dup ? "去重 " + dup + " 条" : "" }); } catch (e) {}

    if (!saved) { toast("保存失败：浏览器限制了本地存储", "bad", 8000); return; }   // 弹窗不关，可重试
    $("#dlg-edit").classList.remove("show");
    toast(dk + " " + msg.join(" · ") + "，工时已重新计算" + (touched ? "（同步 " + touched + " 条记录）" : "")
      + (holCleared ? " · 已同时取消这天的假期标记，工时与金额已计入" : "")
      + (dup ? " · 已清理 " + dup + " 条重复记录（只留最早一组）" : "")
      + " · 只改这一天，没动班次规则", "ok", 6000);
    _editShift = null; _editType = null; _editDateMode = null; _editCreateMode = null; return;
  }
  
  /* v1.1.65：同样改为写 dayConfigMap —— 下面两个分支原来也写 dailyEndTimeMap /
     dailyStartTimeMap（v1.1.39 已下线），点「修正下班/修正上班」同样无效果。 */
  if (_editType === "out") {
    if (isNaN(newTime) || newTime <= _editShift.in) {
      toast("下班时间必须晚于上班时间", "warn"); return;
    }
    const dk = dateKey(new Date(_editShift.in));
    const timeStr = fmtTime(newTime);
    applyDayShiftEdit(dk, null, timeStr);
    $("#dlg-edit").classList.remove("show");
    toast("下班时间已修正为 " + timeStr + "，工时已重新计算"
      + (_lastDayEditHol ? " · 已同时取消这天的假期标记，工时与金额已计入" : "")
      + (_lastDayEditDup ? " · 已清理 " + _lastDayEditDup + " 条重复记录" : ""), "ok", 6000);
    _editShift = null; _editType = null; _editDateMode = null; _editCreateMode = null; return;
  } else { // 修正上班时间
    if (isNaN(newTime)) { toast("请选择时间", "warn"); return; }
    const dk = dateKey(new Date(_editShift.in));
    const timeStr = fmtTime(newTime);
    applyDayShiftEdit(dk, timeStr, null);
    $("#dlg-edit").classList.remove("show");
    toast("上班时间已修正为 " + timeStr + "，工时已重新计算"
      + (_lastDayEditHol ? " · 已同时取消这天的假期标记，工时与金额已计入" : "")
      + (_lastDayEditDup ? " · 已清理 " + _lastDayEditDup + " 条重复记录" : ""), "ok", 6000);
    _editShift = null; _editType = null; _editDateMode = null; _editCreateMode = null; return;
  }
}

/* v1.1.65：按日改上下班时间的统一入口
   —— 写 dayConfigMap（userEdited）+ 同步该日记录快照 + 保存 + 刷新 */
function applyDayShiftEdit(dk, newStart, newEnd) {
  const base = dayConfigOf(dk);
  /* v1.1.353：修正打卡时刻走 applyDayCfgChange；partial 只把上下班/午休/休日 merge 进记录快照，
     不整份覆盖（rate/mode/hours 保持原快照，避免改时间把时薪/计费模式一起改掉） */
  var _dcEdit = applyDayCfgChange(dk, {
    start: newStart || base.start,
    end: newEnd || base.end,
    breakMin: (base.breakMin != null ? base.breakMin : (parseInt(DB.breakMin, 10) || 30)),
    off: !!base.off
  }, { userEdited: true, src: "record", partial: ["start", "end", "breakMin", "off"], sync: true });

  /* v1.1.194：这条「修正打卡时刻」的路同样要收口。
     rule 27：改口径要清点**所有能改这一天的入口**——补录、改账面班次、修正打卡时刻，
     三条路只要有一条不清假期标记，用户在假期日改完就还是「—」。 */
  try { _lastDayEditDup = dedupeDayShifts(dk); } catch (e) { _lastDayEditDup = 0; }

  let touched = _dcEdit.records || 0;

  _lastDayEditHol = clearHolidayMark(dk);

  if (!saveDB()) { toast("保存失败：浏览器限制了本地存储", "bad"); return false; }
  refreshAfterEdit();
  try { holRenderBar(); } catch (e) {}
  try { renderShiftOverrides(); } catch (e) {}
  try { if (window.CloudSync && typeof window.CloudSync.onRecordChange === "function") window.CloudSync.onRecordChange(); } catch (e) {}
  return touched;
}

/* ===== 历史记录按日期编辑（统计表格） ===== */
function openEditShiftByDate(dk) {
  const d = parseDateKey(dk);
  const dStart = dayStartTs(d);
  const dEnd = dayEndTs(d);
  const shifts = computeShifts(DB.records, dStart, dEnd);

  /* v1.1.191：没有打卡记录也照样能点开 —— 进「补录模式」。
     用户 2026-11-29：「每一个日期行都要留下（修改），可以修改每一天的数据，包括假期不签到的情况」。
     原来这里一句 toast「该日期暂无打卡记录」就把入口堵死了，等于那一天的数据永远改不了。 */
  if (!shifts.length) {
    _editShift = null;
    _editType = null;
    _editDateMode = null;
    _editCreateMode = dk;
    const cfg = dayConfigOf(dk);
    const inTime = cfg.start || DB.dailyStartTime || "09:00";
    const outTime = cfg.end || DB.dailyEndTime || "18:00";
    $("#edit-label").textContent = "补录 " + dk;
    $("#edit-hint").textContent = "这天没有打卡记录。填上下班时间后保存，会补一组记录（来源：管理补录），"
      + "工时按这两个时间算" + (isHolidayKey(dk) ? "。保存时会顺手取消这天的假期标记，否则这一行会一直显示「—」、不计入合计" : "") + "。";
    $("#edit-time-label").textContent = "下班时间";
    $("#edit-start-time-label").textContent = "上班时间";
    $("#edit-time").value = localInputVal(dk, outTime);
    $("#edit-start-time").value = localInputVal(dk, inTime);
    $("#dlg-edit").classList.add("show");
    return;
  }

  const s = shifts[0];
  /* v1.1.17：弹窗里的「当前上班/下班/午休」也取这条记录自己的快照，
     不能读实时设置——否则打开一个三个月前的日子，会看到今天的班次时间
     和今天的午休，接着一保存就把历史改成今天的口径了。 */
  const breakMin = (shifts.ctx && shifts.ctx.breakMin != null) ? shifts.ctx.breakMin
      : getDailyBreakMinutes(DB, dk);
  _editShift = s;
  _editType = "out"; // 日期编辑也修改下班时间
  _editDateMode = dk; // 标记为日期编辑模式，值为日期key
  _editCreateMode = null;
  
  const inTime = s.startStr
    || ((DB.dailyStartTimeMap && DB.dailyStartTimeMap[dk] !== undefined)
      ? DB.dailyStartTimeMap[dk] : (DB.dailyStartTime || "09:00"));
  const outTime = s.endStr
    || ((DB.dailyEndTimeMap && DB.dailyEndTimeMap[dk] !== undefined)
      ? DB.dailyEndTimeMap[dk] : (DB.dailyEndTime || "18:00"));
  
  // 设置弹窗内容
  $("#edit-label").textContent = "修改 " + dk;
  /* v1.1.191：把「改的是什么」写明白 —— 这里改的是账面班次（上下班时间/午休），
     实际打卡时刻不动；要改实际打卡时刻，去打卡记录里点那一条。 */
  /* v1.1.194：把「保存后会发生什么」提前写在弹窗里。
     原来这里只说改的是账面班次，用户点保存后 toast 说成功、表格里却全是「—」，
     没有任何一处告诉他「这天标着假期，所以不显示」——补上。 */
  const recsThatDay = (DB.records || []).filter(function (r) {
    return !r.deleted && (r.dateKey || dateKey(new Date(r.time))) === dk;
  });
  const dupGrp = recsThatDay.filter(function (r) { return r.type === "in"; }).length;
  $("#edit-hint").textContent = "这天用来算工时的时间段：上班 " + inTime + " / 下班 " + outTime
    + "（午休 " + breakMin + "min）。改这里只影响这一天，不动周期班次与默认班次，"
    + "也不会出现在设置页的「已修改的日期」里；实际打卡时刻不变。"
    + (isHolidayKey(dk) ? "这天标着假期，保存时会顺手取消假期标记（否则这一行会一直显示「—」、不计入合计）。" : "")
    + (dupGrp > 1 ? "注意：这天有 " + recsThatDay.length + " 条记录（" + dupGrp + " 组上班卡），保存时只保留最早一组，其余会清掉。" : "");
  $("#edit-time-label").textContent = "新下班时间";
  $("#edit-start-time-label").textContent = "新上班时间";
  
  // 预填充当前下班时间
  const baseDate = new Date(s.in);
  const [outH, outM] = outTime.split(":").map(Number);
  baseDate.setHours(outH, outM, 0, 0);
  const outLocalStr = new Date(baseDate.getTime() - baseDate.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $("#edit-time").value = outLocalStr;
  
  // 预填充当前上班时间
  const startBaseDate = new Date(s.in);
  const [inH, inM] = inTime.split(":").map(Number);
  startBaseDate.setHours(inH, inM, 0, 0);
  const inLocalStr = new Date(startBaseDate.getTime() - startBaseDate.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $("#edit-start-time").value = inLocalStr;
  
  $("#dlg-edit").classList.add("show");
}

// 删除班次（连带删除该班次对应的 in/out 记录）
function refreshAfterEdit() {
  /* v1.1.17：原来这里复制了一份概览刷新逻辑，读的是实时配置
     （DB.payRate、实时午休时长、实时班次），跟 renderOverview 的快照口径不一致——
     改设置后这里显示的「午休扣除」「目标」「金额」会又跟着变。
     现在统一委托给 renderOverview（它已全部走记录快照），只多刷三块内容，
     不碰地图，语义与原来一致。 */
  renderOverview();
  renderRecords();
  renderStats();
  renderSettings();
}

function deleteShift(idx) {
  const today = new Date();
  const start = dayStartTs(today), end = dayEndTs(today);
  const shifts = computeShifts(DB.records, start, end);
  const s = shifts[idx];
  if (!s) return;

  const dk = dateKey(new Date(s.in));
  // v107修复：软删除——标记 deleted 而非物理移除，删除动作随 updatedAt 上传云端，
  // 解决"小程序端删除后云端记录仍在、下次下载同步复活"的缺陷
  const recs = DB.records.filter(r => !r.deleted && r.dateKey === dk && (r.time === s.in || (s.out && r.time === s.out)));
  if (recs.length === 0) { toast("未找到对应记录", "bad"); return; }

  recs.forEach(r => { r.deleted = true; r.updatedAt = Date.now(); });
  if (!saveDB()) {
    recs.forEach(r => { r.deleted = false; }); // 回滚软删除标记
    toast("保存失败：浏览器限制了本地存储", "bad"); return;
  }
  refreshAfterEdit();
  if (window.CloudSync && typeof window.CloudSync.onRecordChange === 'function') window.CloudSync.onRecordChange();
  toast("已删除该班次记录", "ok");
}

