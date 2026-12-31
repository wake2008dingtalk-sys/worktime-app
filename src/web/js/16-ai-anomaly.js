/* ===================== AI 工时分析 ===================== */
/* ===================== 异常检测（唯一实现，v3 起生效）===================== */
function detectAnomalies() {
  const records = (DB.records || []).filter(r => !r.deleted); // 忽略软删除墓碑
  const anomalies = [];
  const todayKey = dateKey(new Date());
  const todayRecs = records.filter(r => (r.dateKey || dateKey(new Date(r.time))) === todayKey);
  /* v1.1.106：假期日不算工作日——不提示"已签到未签退" */
  const todayIsHoliday = isHolidayKey(todayKey);
  /* v1.1.278：今天未签退提示只在下班时间之后提示——上班/午休返回在岗是正常状态，不能整天挂黄条 */
  var _todayEndMs278 = 0;
  try { if (typeof cfgTimesFor === "function" && typeof dayConfigOf === "function") _todayEndMs278 = cfgTimesFor(todayKey, dayConfigOf(todayKey)).endMs || 0; } catch (e) {}
  if (!todayIsHoliday && (!_todayEndMs278 || Date.now() > _todayEndMs278) && todayRecs.some(r => r.type === "in") && !todayRecs.some(r => r.type === "out")) {
    anomalies.push("今天已上班签到，但还未签退");
  }
  /* v1.1.37：移除「连续工作 N 天，建议适当休息」提示（用户反馈不需要） */
  // 昨日未签退
  const yest = new Date(); yest.setDate(yest.getDate() - 1);
  const yestKey = dateKey(yest);
  const yestRecs = records.filter(r => (r.dateKey || dateKey(new Date(r.time))) === yestKey);
  if (!isHolidayKey(yestKey) && yestRecs.some(r => r.type === "in") && !yestRecs.some(r => r.type === "out")) {
    anomalies.push("昨日（" + yestKey + "）上班签到但未签退");
  }
  return anomalies;
}

function showAnomalyWarnings() {
  const anomalies = detectAnomalies();
  const box = document.getElementById("anomaly-box");
  if (box) {
    if (anomalies.length) {
      box.style.display = "block";
      box.innerHTML = anomalies.map(a => '<div class="anomaly-item">⚠ ' + escapeHtml(a) + '</div>').join("");
    } else {
      box.style.display = "none"; box.innerHTML = "";
    }
  }
  if (anomalies.length > 0) {
    const warnKey = "anomaly_warned_" + dateKey(new Date());
    if (!localStorage.getItem(warnKey)) {
      notify("考勤异常提醒", anomalies.join("；"));
      localStorage.setItem(warnKey, "1");
    }
  }
}

