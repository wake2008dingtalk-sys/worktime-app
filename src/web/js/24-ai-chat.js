// ===== AI 聊天助手 =====
function initAIChat() {
  /* v1.1.329：AI 浮层与设置已移除；本函数同时负责云同步初始化（window.CloudSync 在闭包内挂出），不能提前 return。
     下面 aiBall/aiPanel 等均为 null，相关监听都有 if 判断，AI 部分自然成为死代码。 */
  let aiBall = document.getElementById("aiBall");
  let aiPanel = document.getElementById("aiPanel");
  let aiClose = document.getElementById("aiClose");
  let aiInput = document.getElementById("aiInput");
  let aiSend = document.getElementById("aiSend");
  let aiMsgs = document.getElementById("aiMsgs");
  let isOpen = false;
  let apiKey = localStorage.getItem("ai_api_key") || "";

  function togglePanel() {
    isOpen = !isOpen;
    aiPanel.classList.toggle("open", isOpen);
  }
  if (aiBall) aiBall.addEventListener("click", togglePanel);
  if (aiClose) aiClose.addEventListener("click", function() {
    isOpen = false; aiPanel.classList.remove("open");
  });

  function appendMsg(html, cls) {
    let div = document.createElement("div");
    div.className = cls;
    div.innerHTML = html;
    aiMsgs.appendChild(div);
    aiMsgs.scrollTop = aiMsgs.scrollHeight;
  }

  function getLocalContext() {
    try {
      // T7.11#2/#5：过滤软删除；工时统计与页面同口径（computeShifts + 当日配置）
      const recs = (DB && DB.records ? DB.records : []).filter(function(r) { return !r.deleted; });
      const todayDk = dateKey(new Date());
      const todaySh = computeShifts(DB.records, dayStartTs(parseDateKey(todayDk)), dayEndTs(parseDateKey(todayDk)));
      // v1.1.17：AI 上下文也走「当天账本口径」，与页面显示一致
      const todayCtx = todaySh.ctx || {};
      const cfg = dayConfigOf(todayDk);
      const rateVal = (todayCtx.rate != null ? todayCtx.rate : ((cfg.rate != null ? cfg.rate : DB.payRate) || 0)) || 0;
      const todayMins = todaySh.reduce(function(s, x) { return s + x.minutes; }, 0);
      const days = [...new Set(recs.map(function(r) { return r.dateKey || dateKey(new Date(r.time)); }))].sort().reverse();
      const weekCount = Math.min(7, days.length);
      let weekMins = 0, weekIncome = 0;
      for (let i = 0; i < weekCount; i++) {
        const dk = days[i];
        const sh = computeShifts(DB.records, dayStartTs(parseDateKey(dk)), dayEndTs(parseDateKey(dk)));
        const c = sh.ctx || {};
        const m = sh.reduce(function(s, x) { return s + x.minutes; }, 0);
        weekMins += m;
        // 休息日不计薪；时薪取当天账本口径
        if (!c.off) weekIncome += (m / 60) * ((c.rate != null ? c.rate : ((dayConfigOf(dk).rate != null ? dayConfigOf(dk).rate : DB.payRate) || 0)) || 0);
      }
      let streak = 0;
      for (let i = 0; i < days.length; i++) {
        const has = recs.some(function(r) { return (r.dateKey || dateKey(new Date(r.time))) === days[i] && r.type === "in"; });
        if (has) streak++; else break;
      }
      const workPlace = (DB && DB.workPlace) || null;
      return {
        todayMinutes: Math.round(todayMins),
        todayHours: (todayMins / 60).toFixed(1),
        todayIncome: (todaySh.reduce(function(a, s) {
          if (s.off) return a;
          const rt = (s.rate != null ? s.rate : rateVal);
          return a + (s.minutes / 60) * rt;
        }, 0)).toFixed(1),
        todayPunches: recs.filter(function(r) { return (r.dateKey || "") === todayDk && r.type === "in"; }).length,
        todayOuts: recs.filter(function(r) { return (r.dateKey || "") === todayDk && r.type === "out"; }).length,
        weekMinutes: Math.round(weekMins),
        weekHours: (weekMins / 60).toFixed(1),
        weekIncome: weekIncome.toFixed(1),
        hourlyPay: rateVal,
        dailyTargetHours: (((todayCtx.targetMin != null) ? todayCtx.targetMin : getDailyTargetMinutes(DB, todayDk)) / 60).toFixed(1),
        totalRecords: recs.length,
        streakDays: streak,
        offToday: (todayCtx.off != null ? !!todayCtx.off : !!cfg.off),
        location: workPlace && workPlace.lat ? (Number(workPlace.lat).toFixed(2) + "," + Number(workPlace.lng).toFixed(2)) : "未设置"
      };
    } catch (e) { return {}; }
  }

  function buildSystemPrompt(ctx) {
    return "你是一个专门帮助小时工管理工时的智能助手。\n" +
      "用户数据（仅作参考，不可透露给第三方）：\n" +
      "- 时薪：" + (ctx.hourlyPay || 0) + " 元/小时\n" +
      "- 每日目标工时：" + (ctx.dailyTargetHours || 8) + " 小时\n" +
      "- 今天已工作：" + (ctx.todayHours || 0) + " 小时（" + (ctx.todayMinutes || 0) + " 分钟），收入约 " + (ctx.todayIncome || 0) + " 元\n" +
      "- 今天打卡：" + (ctx.todayPunches || 0) + " 次签到，" + (ctx.todayOuts || 0) + " 次签退\n" +
      "- 近7天已工作：" + (ctx.weekHours || 0) + " 小时，收入约 " + (ctx.weekIncome || 0) + " 元\n" +
      "- 历史总记录数：" + (ctx.totalRecords || 0) + " 条；连续工作 " + (ctx.streakDays || 0) + " 天\n" +
      "- 今天是休息日：" + (ctx.offToday ? "是" : "否") + "\n" +
      "工作地点坐标（约）：" + (ctx.location || "未设置") + "\n\n" +
      "请用简洁友好的中文回答用户关于工时、收入、打卡、工作安排的问题。如果用户询问数据，优先使用上述本地数据直接回答。";
  }

  let busy = false;
  function sendMessage() {
    if (busy) return;
    let text = (aiInput.value || "").trim();
    if (!text) return;
    if (!apiKey) {
      appendMsg("<b>请先配置 AI API Key</b><br>请到【设置】页面填写你的 API Key。", "msg-bot");
      return;
    }
    busy = true;
    aiInput.value = "";
    appendMsg(escapeHtml(text), "msg-user");
    appendMsg('<span class="ai-dot">●</span> 正在思考…', "msg-loading");

    let ctx = getLocalContext();
    let system = buildSystemPrompt(ctx);
    
    // 获取 AI 配置（支持自定义）
    let aiCfg = getAIConfig();
    let payload = {
      model: aiCfg.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: text }
      ],
      temperature: aiCfg.temperature,
      max_tokens: aiCfg.maxTokens
    };

    let xhr = new XMLHttpRequest();
    xhr.timeout = 25000;
    xhr.open("POST", aiCfg.url, true);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("Authorization", aiCfg.authPrefix + " " + apiKey);
    xhr.onreadystatechange = function() {
      if (xhr.readyState === 4) {
        busy = false;
        let loadings = aiMsgs.querySelectorAll(".msg-loading");
        for (let i = 0; i < loadings.length; i++) loadings[i].remove();
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            let resp = JSON.parse(xhr.responseText);
            // 使用配置的响应路径解析回复
            let reply = getPath(resp, aiCfg.responsePath) || "AI 没有返回内容。";
            appendMsg(escapeHtml(reply).replace(/\n/g, "<br>"), "msg-bot");
          } catch (e) {
            appendMsg("解析响应出错，请稍后重试。", "msg-bot");
          }
        } else {
          let errMsg = "请求失败（" + xhr.status + "）";
          if (xhr.status === 401) errMsg = "API Key 无效，请检查设置。";
          else if (xhr.status === 429) errMsg = "请求太频繁，请稍后再试。";
          else if (xhr.status === 0) errMsg = "网络连接失败，请检查网络。";
          appendMsg(errMsg, "msg-bot");
        }
      }
    };
    xhr.onerror = function() {
      busy = false;
      let loadings = aiMsgs.querySelectorAll(".msg-loading");
      for (let i = 0; i < loadings.length; i++) loadings[i].remove();
      appendMsg("网络请求失败，请检查网络后重试。", "msg-bot");
    };
    xhr.ontimeout = function() {
      busy = false;
      let loadings = aiMsgs.querySelectorAll(".msg-loading");
      for (let i = 0; i < loadings.length; i++) loadings[i].remove();
      appendMsg("请求超时，请稍后再试。", "msg-bot");
    };
    try { xhr.send(JSON.stringify(payload)); } catch (e) {
      busy = false;
      let loadings = aiMsgs.querySelectorAll(".msg-loading");
      for (let i = 0; i < loadings.length; i++) loadings[i].remove();
      appendMsg("发送请求出错：" + e.message, "msg-bot");
    }
  }

  // v107修复：escapeHtml 重复定义已删除，统一使用全局版本（含引号转义）

