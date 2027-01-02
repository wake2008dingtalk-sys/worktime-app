(function () {
  var SESSION_KEY = "wt_super_session";
  /* v1.1.317：双形态（普通形态 / 超管形态）——超管皮肤清单、存储键、形态状态。
     形态只由「超管会话是否有效」决定：锁屏「以超级管理员身份登录」成功 / 本机已有有效超管会话 = 超管形态；否则普通形态。 */
  var SUPER_SKIN_KEY = "wt_super_skin";
  var SUPER_TOOLBAR_KEY = "wt_super_toolbar";
  var SUPER_SKINS = [
    { id: "violet", name: "紫曜控制台", en: "VIOLET CONSOLE" },
    { id: "emerald", name: "翡翠深庭", en: "EMERALD ATRIUM" },
    { id: "cobalt", name: "钴蓝深空", en: "COBALT ABYSS" },
    { id: "amber", name: "琥珀熔光", en: "AMBER FORGE" }
  ];
  var _superModeOn = false;
  var cdTimer = null;
  /* v1.1.308：最近一次 superList 的数据快照。冻结/解冻/收回/保存成功后只就地改这一份并重绘，
     不再整表重新拉 superList（一次要串 7~9 次 DB 往返，点完按钮要等 2~3 秒才见变化）。 */
  var lastListData = null;
  function localRenderDevices() {
    if (lastListData && lastListData.devices) renderDevices(lastListData.devices);
  }
  function localPatchDevice(id, patch) {
    if (!lastListData || !lastListData.devices) return;
    for (var i = 0; i < lastListData.devices.length; i++) {
      if (lastListData.devices[i].deviceId === id) { Object.assign(lastListData.devices[i], patch); break; }
    }
    localRenderDevices();
  }
  function localRemoveDevice(id) {
    if (!lastListData || !lastListData.devices) return;
    lastListData.devices = lastListData.devices.filter(function (x) { return x.deviceId !== id; });
    localRenderDevices();
  }

  function byId(id) { return document.getElementById(id); }
  function deviceId() {
    try { return typeof wtAdminGetDeviceId === "function" ? wtAdminGetDeviceId() : (localStorage.getItem("device_id") || ""); }
    catch (e) { return ""; }
  }
  function isAndroid() {
    try { return typeof wtAdminIsAndroidApp === "function" ? wtAdminIsAndroidApp() : false; }
    catch (e) { return false; }
  }
  function superApi(action, payload) {
    if (typeof wtAdminCloudCall !== "function") return Promise.reject(new Error("授权模块未加载"));
    return wtAdminCloudCall(action, payload || {});
  }
  function errText(e) {
    try { if (typeof wtAdminErrText === "function") return wtAdminErrText(e); } catch (x) {}
    return (e && (e.message || e.errMsg)) || String(e || "未知错误");
  }
  function readSession() {
    try {
      /* v1.1.315：sessionStorage 没有就回落到 localStorage（退后台被系统回收/重建 WebView 后 sessionStorage 会清空）；
         有效期仍按 expiresAt 严格判定，过期或设备号不符 → 两处一起清掉 */
      var raw = wtSuperSessionGet();
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token || !s.deviceId || s.deviceId !== deviceId() || Date.now() > Number(s.expiresAt || 0)) {
        try { wtSuperSessionClear(); } catch (x1) { _silent("super.session", x1); }
        return null;
      }
      try { if (sessionStorage.getItem(SESSION_KEY) !== raw) sessionStorage.setItem(SESSION_KEY, raw); } catch (x2) { _silent("super.session", x2); }
      return s;
    } catch (e) { return null; }
  }
  function writeSession(s) {
    try { wtSuperSessionSet(s); } catch (e) { _silent("super.session", e); }
    try { wtSuperModeSync(); } catch (e1) { _silent("super.mode", e1); }   // v1.1.317：拿到超管会话即切入超管形态
  }
  function clearSession() {
    try { wtSuperSessionClear(); } catch (e) { _silent("super.session", e); }
    try { wtSuperModeSync(); } catch (e1) { _silent("super.mode", e1); }   // v1.1.317：清掉超管会话即回落普通形态（移除超管节点与皮肤）
  }
  /* ===== v1.1.317：双形态核心 =====
     普通形态：不渲染任何超管节点（没有管理员分组、没有超管页、没有 SUPER 徽标、没有管理工具条）。
     超管形态：html[data-mode="super"] + data-super-skin → 整站换肤；设置页顶部注入「管理员」分组；
     顶栏注入 SUPER 徽标与常驻管理工具条；超管页由 wt-super-tpl 模板克隆进 body。
     退出 / 会话失效 / 401 → exitSuperMode：属性、皮肤、节点一并移除，恢复普通主题。 */
  function readSkin() {
    try {
      var v = localStorage.getItem(SUPER_SKIN_KEY);
      for (var i = 0; i < SUPER_SKINS.length; i++) if (SUPER_SKINS[i].id === v) return v;
    } catch (e) { _silent("super.skin", e); }
    return "violet";
  }
  function readToolbarPref() {
    try { return localStorage.getItem(SUPER_TOOLBAR_KEY) !== "0"; } catch (e) { return true; }
  }
  /* v1.1.318：超管主题选择器改为皮肤变量驱动的底部弹层（原生 select 的下拉是系统白底弹窗，暗色皮肤下无法适配）。
     renderSkinSelect 负责生成 4 个皮肤行（色板 + 中文名 + 英文副标 + 单选圈），syncSkinPick 同步触发器与选中态。 */
  function skinName(id) {
    for (var i = 0; i < SUPER_SKINS.length; i++) if (SUPER_SKINS[i].id === id) return SUPER_SKINS[i].name;
    return SUPER_SKINS[0].name;
  }
  function renderSkinSelect() {
    var cur = readSkin();
    var list = byId("wt-skin-list");
    if (list) {
      list.textContent = "";
      for (var i = 0; i < SUPER_SKINS.length; i++) {
        var s = SUPER_SKINS[i];
        var row = el("button");
        row.type = "button";
        row.className = "wt-skin-row" + (s.id === cur ? " on" : "");
        row.setAttribute("role", "option");
        row.setAttribute("data-skin", s.id);
        row.setAttribute("aria-selected", s.id === cur ? "true" : "false");
        var sw = el("i"); sw.className = "wt-skin-swatch"; sw.setAttribute("data-skin", s.id); row.appendChild(sw);
        var meta = el("span"); meta.className = "wt-skin-meta";
        meta.appendChild(el("b", s.name));
        var en = el("i", s.en || ""); meta.appendChild(en);
        row.appendChild(meta);
        var rd = el("span"); rd.className = "wt-skin-radio"; row.appendChild(rd);
        list.appendChild(row);
      }
    }
    syncSkinPick();
  }
  function isSkinSheetOpen() {
    var m = byId("wt-skin-sheet");
    return !!(m && !m.hidden);
  }
  function syncSkinPick() {
    var cur = readSkin();
    var nm = byId("wt-super-skin-name"); if (nm) nm.textContent = skinName(cur);
    var dot = byId("wt-super-skin-dot"); if (dot) dot.setAttribute("data-skin", cur);
    var trig = byId("wt-super-skin"); if (trig) trig.setAttribute("aria-expanded", isSkinSheetOpen() ? "true" : "false");
    var list = byId("wt-skin-list");
    if (list && list.children) {
      for (var i = 0; i < list.children.length; i++) {
        var r = list.children[i];
        var on = r.getAttribute && r.getAttribute("data-skin") === cur;
        r.className = "wt-skin-row" + (on ? " on" : "");
        r.setAttribute("aria-selected", on ? "true" : "false");
      }
    }
  }
  function openSkinSheet() {
    var m = byId("wt-skin-sheet");
    if (!m) return;
    /* v1.1.320：弹层挂到 body——留在 #settings-page(z-index 800) 里时受层叠上下文限制，底部会被 z-index 9999 的 tabbar 盖住 */
    if (document.body && m.parentNode !== document.body) document.body.appendChild(m);
    m.hidden = false;
    syncSkinPick();
  }
  function closeSkinSheet() {
    var m = byId("wt-skin-sheet");
    if (!m || m.hidden) return;
    m.hidden = true;
    syncSkinPick();
  }
  function setSuperSkin(id) {
    var pick = "violet";
    for (var i = 0; i < SUPER_SKINS.length; i++) if (SUPER_SKINS[i].id === id) pick = id;
    try { localStorage.setItem(SUPER_SKIN_KEY, pick); } catch (e) { _silent("super.skin", e); }
    if (_superModeOn) document.documentElement.setAttribute("data-super-skin", pick);
    try { if (_superModeOn && typeof syncSkinHome === "function" && typeof superSkinLayout === "function") syncSkinHome(superSkinLayout(pick)); } catch (eSK) { _silent("super.skinHome", eSK); }   // v1.1.328：换超管主题同时换对应首页布局
    syncSkinPick();
    return pick;
  }
  function setSuperToolbar(on) {
    try { localStorage.setItem(SUPER_TOOLBAR_KEY, on ? "1" : "0"); } catch (e) { _silent("super.toolbar", e); }
    applySuperToolbar();
  }
  function buildSuperToolbar() {
    var bar = el("div");
    bar.id = "wt-super-toolbar";
    bar.className = "wt-super-toolbar";
    var specs = [["devices", "设备管理", "hot"], ["security", "安全设置", ""], ["quit", "退出管理", "quit"]];
    for (var i = 0; i < specs.length; i++) {
      var b = el("button", specs[i][1]);
      b.type = "button";
      b.setAttribute("data-sp-action", specs[i][0]);
      if (specs[i][2]) b.className = specs[i][2];
      bar.appendChild(b);
    }
    bar.addEventListener("click", function (ev) {
      var t = ev && ev.target;
      while (t && t !== bar && !(t.getAttribute && t.getAttribute("data-sp-action"))) t = t.parentNode;
      if (!t || t === bar) return;
      var act = t.getAttribute("data-sp-action");
      if (act === "quit") { confirmLogout(); return; }
      openPage();
      if (readSession()) switchSpTab(act === "security" ? "security" : "devices");
    });
    return bar;
  }
  function applySuperToolbar() {
    var on = readToolbarPref();
    var bar = byId("wt-super-toolbar");
    if (_superModeOn && on) {
      if (!bar) {
        var topbar = document.querySelector(".topbar");
        if (topbar) { bar = buildSuperToolbar(); topbar.appendChild(bar); }
      }
    } else if (bar && bar.parentNode) {
      bar.parentNode.removeChild(bar);
    }
    var chk = byId("wt-super-toolbar-chk"); if (chk) chk.checked = on;
    var st = byId("wt-super-toolbar-state"); if (st) st.textContent = on ? "常驻显示" : "已隐藏";
  }
  function ensureSuperUi() {
    var host = document.body || document.documentElement;
    if (!byId("wt-super-page")) {
      var tpl = byId("wt-super-tpl");
      if (tpl && tpl.content && host) host.appendChild(document.importNode(tpl.content, true));
    }
    if (!byId("wt-super-badge")) {
      var brand = document.querySelector(".topbar .brand");
      if (brand) {
        var badge = el("span", "SUPER");
        badge.id = "wt-super-badge"; badge.className = "wt-super-badge";
        brand.appendChild(badge);
        /* v1.1.379：版本号移到 SUPER 徽章右侧（用户指定位置）；普通形态仍在 WorkTime 标题右侧 */
        var ver = byId("wt-ver");
        if (ver && ver.parentNode === brand) brand.appendChild(ver);
      }
    }
    if (!byId("wt-super-settings")) {
      var tpl2 = byId("wt-super-set-tpl");
      var sp = byId("settings-page");
      var anchor = sp ? sp.querySelector(".set-sec") : null;
      if (tpl2 && tpl2.content && anchor && anchor.parentNode) anchor.parentNode.insertBefore(document.importNode(tpl2.content, true), anchor);
    }
    renderSkinSelect();
    bindSuperDom();
    applySuperToolbar();
    try { setStatusRow(); } catch (e) { _silent("super.mode", e); }
  }
  function enterSuperMode() {
    if (!isAndroid()) return;
    if (_superModeOn) return;
    _superModeOn = true;
    var html = document.documentElement;
    html.setAttribute("data-mode", "super");
    html.removeAttribute("data-theme");   // 超管皮肤接管：把普通主题（含浅色规则）整体让位
    html.setAttribute("data-super-skin", readSkin());
    try { if (typeof syncSkinHome === "function" && typeof superSkinLayout === "function") syncSkinHome(superSkinLayout(readSkin())); } catch (eSH) { _silent("super.skinHome", eSH); }   // v1.1.328：超管首页改用与超管主题对应的普通同款布局（v1.1.380 换肤：紫曜→打卡盘 / 翡翠→手账 / 钴蓝→环形宫格 / 琥珀→极简）
    ensureSuperUi();
    var mapEl = byId("map");
    if (mapEl) mapEl.style.background = "var(--bg)";
    try { renderThemeButtons(getSavedTheme() || "light"); } catch (e) { _silent("super.mode", e); }
  }
  function exitSuperMode() {
    if (!_superModeOn) return;
    _superModeOn = false;
    try { closeSkinSheet(); } catch (e0) { _silent("super.skin", e0); }
    try { closePage(); } catch (e) { _silent("super.mode", e); }
    var ids = ["wt-super-page", "wt-super-toolbar", "wt-super-badge", "wt-super-settings"];
    for (var i = 0; i < ids.length; i++) {
      var n = byId(ids[i]);
      if (n && n.parentNode) n.parentNode.removeChild(n);
    }
    var sh0 = byId("wt-skin-sheet");   // v1.1.320：超管主题弹层打开后挂在 body，退出形态要一并移除
    if (sh0 && sh0.parentNode) sh0.parentNode.removeChild(sh0);
    var html = document.documentElement;
    html.removeAttribute("data-mode");
    html.removeAttribute("data-super-skin");
    try { applyTheme(getSavedTheme() || "light"); } catch (e2) { _silent("super.mode", e2); }
    try { if (typeof syncSkinHome === "function") syncSkinHome(readNormalSkin()); } catch (e3) { _silent("super.skinHome", e3); }   // v1.1.321：退出超管形态后重建普通皮肤的专属首页
  }
  function wtSuperModeSync() {
    var s = readSession();
    if (s) enterSuperMode(); else exitSuperMode();
  }
  function expireSession(msg) {
    clearSession();   // 清会话 → wtSuperModeSync 立即回落普通形态
    try { if (typeof toast === "function") toast(msg || "超级管理员会话已失效，已恢复普通形态", "warn", 3200); } catch (e) { _silent("super.mode", e); }
  }
  function pad2(n) { return n < 10 ? "0" + n : "" + n; }
  function fmtTs(ts) {
    if (!ts) return "—";
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return "—";
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function shortId(id) {
    id = String(id || "");
    return id.length > 16 ? id.slice(0, 8) + "…" + id.slice(-4) : id;
  }
  function el(tag, text) {
    var e = document.createElement(tag);
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function setMsg(text, isErr) {
    var m = byId("wt-super-msg");
    if (!m) return;
    m.textContent = text || "";
    m.style.color = isErr ? "#f87171" : "var(--dim)";
  }
  function setMgrMsg(text, isErr) {
    var m = byId("wt-super-mgr-msg");
    if (!m) return;
    m.textContent = text || "";
    m.style.color = isErr ? "#f87171" : "var(--dim)";
  }
  function setStatusRow() {
    var st = byId("wt-super-status"), btn = byId("wt-super-open");
    var s = readSession();
    if (st) st.textContent = s ? "已开启" : "未开启";
    if (btn) btn.textContent = s ? "进入 ›" : "验证身份";
  }
  /* v1.1.346：超管确认弹窗——终端确认（预览方案 D）。wtConfirmTerm(msg, {sub, subKind, ok, risk}) → Promise<boolean>。
     msg 的首行是标题（去掉句末问号放命令行），其余行作为 effect 影响说明；节点缺失时回落原生 window.confirm。 */
  var _wtCfResolve = null;
  function wtConfirmTerm(msg, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      try {
        var mask = byId("wt-cf-mask");
        if (!mask) { resolve(window.confirm(msg)); return; }
        var lines = String(msg == null ? "" : msg).split(/\n+/).filter(function (x) { return !!x; });
        var title = (lines.shift() || "操作确认").replace(/[？?]\s*$/, "");
        var risk = opts.risk || "高";
        var bd = byId("wt-cf-lines");
        if (bd) {
          bd.textContent = "";
          var cmd = el("div"); cmd.className = "wt-cf-cmd"; cmd.textContent = "› " + title; bd.appendChild(cmd);
          if (opts.sub) { var sub = el("div"); sub.className = "wt-cf-dim"; sub.textContent = (opts.subKind || "device") + " · " + opts.sub; bd.appendChild(sub); }
          lines.forEach(function (ln, i) {
            var d = el("div"); d.className = "wt-cf-warn";
            d.textContent = i === 0 ? ("effect · " + ln) : ("\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0" + ln);
            bd.appendChild(d);
          });
        }
        var rk = byId("wt-cf-risk"); if (rk) rk.textContent = "风险: " + risk;
        var okb = byId("wt-cf-ok"); if (okb) { okb.textContent = opts.ok || "确认"; okb.className = (risk === "低") ? "" : "ok"; }
        var ckb = byId("wt-cf-cancel"); if (ckb) ckb.textContent = opts.cancel || "取消";
        _wtCfResolve = resolve;
        mask.classList.add("on");
      } catch (e) { resolve(false); }
    });
  }
  function wtConfirmClose(val) {
    var mask = byId("wt-cf-mask"); if (mask) mask.classList.remove("on");
    var r = _wtCfResolve; _wtCfResolve = null;
    if (r) r(!!val);
  }
  function showAuth() {
    var a = byId("wt-super-auth"), m = byId("wt-super-mgr");
    if (a) a.style.display = "";
    if (m) m.style.display = "none";
    stopLivePoll();
  }
  function switchSpTab(name) {
    var page = byId("wt-super-page"); if (!page) return;
    var tabs = page.querySelectorAll(".wt-sp-tab");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute("data-tab") === name;
      tabs[i].classList.toggle("on", on);
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
    }
    var panels = page.querySelectorAll(".wt-sp-panel");
    for (var j = 0; j < panels.length; j++) {
      panels[j].classList.toggle("on", panels[j].getAttribute("data-panel") === name);
    }
    var sc = byId("wt-super-scroll"); if (sc) sc.scrollTop = 0;
  }
  function showMgr() {
    var a = byId("wt-super-auth"), m = byId("wt-super-mgr");
    if (a) a.style.display = "none";
    if (m) m.style.display = "";
    switchSpTab("devices");
  }
  function startCooldown(sec) {
    var btn = byId("wt-super-send");
    if (!btn) return;
    var left = Math.max(1, Math.ceil(Number(sec) || 60));
    btn.disabled = true;
    btn.textContent = left + " 秒后重发";
    if (cdTimer) clearInterval(cdTimer);
    cdTimer = setInterval(function () {
      left--;
      if (left <= 0) {
        clearInterval(cdTimer); cdTimer = null;
        btn.disabled = false; btn.textContent = "获取验证码";
      } else {
        btn.textContent = left + " 秒后重发";
      }
    }, 1000);
  }
  function deviceLabel(d) {
    return (d && d.note) ? d.note : ((d && d.deviceName) || "未知设备");
  }
  function appendKv(kv, k, v, strong, cls) {   // v1.1.345：cls 可选（st-on / st-away / st-off 状态配色）
    var a = el("div", k); a.className = "wt-sp-k";
    var b = el("div", String(v == null ? "" : v)); b.className = "wt-sp-v" + (strong ? " strong" : "") + (cls ? " " + cls : "");
    kv.appendChild(a); kv.appendChild(b);
  }
  /* v1.1.345：在线状态（纯心跳时间推导）——≤30 秒在线 / ≤2 分钟后台（刚离开）/ 更长离线；serverTime 校准本机时钟偏差 */
  var wtLiveSkew = 0;
  function liveNow() { return Date.now() + wtLiveSkew; }
  function liveStateOf(seen) { var t = Number(seen || 0); if (!t) return "off"; var age = liveNow() - t; return age <= 30000 ? "on" : (age <= 120000 ? "away" : "off"); }
  function fmtAgo(ms) { var s = Math.max(0, Math.round(Number(ms || 0) / 1000)); if (s < 3) return "刚刚"; if (s < 60) return s + " 秒前"; if (s < 3600) return Math.floor(s / 60) + " 分钟前"; if (s < 86400) return Math.floor(s / 3600) + " 小时前"; return Math.floor(s / 86400) + " 天前"; }
  function renderLiveSummary(list) {
    var lb = byId("wt-super-livebar"); if (!lb) return;
    var cOn = 0, cAway = 0, cOff = 0;
    (list || []).forEach(function (d) { var st = liveStateOf(d.lastSeenAt); if (st === "on") cOn++; else if (st === "away") cAway++; else cOff++; });
    lb.innerHTML = '<span><i class="on"></i>在线 <b>' + cOn + '</b></span>' +
      '<span><i class="away"></i>后台 <b>' + cAway + '</b></span>' +
      '<span><i class="off"></i>离线 <b>' + cOff + '</b></span>' +
      '<em>每 5 秒自动刷新</em>';
  }
  function renderDevices(list) {
    var wrap = byId("wt-super-devices");
    if (!wrap) return;
    wrap.textContent = "";
    var cnt = byId("wt-super-count");
    if (cnt) cnt.textContent = list && list.length ? "（" + list.length + " 台）" : "";
    if (!list || !list.length) { var em = el("div", "暂无已授权设备"); em.className = "wt-sp-empty"; wrap.appendChild(em); renderLiveSummary(list); return; }
    list.forEach(function (d) {
      var card = el("div"); card.className = "wt-sp-dev" + (d.current ? " current" : "");
      var head = el("div"); head.className = "wt-sp-devhead";
      var nm = el("span", deviceLabel(d)); nm.className = "wt-sp-devname"; head.appendChild(nm);
      /* v1.1.345：在线 / 后台 / 离线徽标（放最前） */
      var lvSt = liveStateOf(d.lastSeenAt);
      var lvB = el("span", lvSt === "on" ? "在线" : (lvSt === "away" ? "后台" : "离线")); lvB.className = "wt-sp-badge " + lvSt; head.appendChild(lvB);
      if (d.current) { var b1 = el("span", "本机"); b1.className = "wt-sp-badge info"; head.appendChild(b1); }
      if (d.isDev) { var bdev = el("span", "开发者设备"); bdev.className = "wt-sp-badge info"; head.appendChild(bdev); }
      if (d.frozen) { var b2 = el("span", "已冻结"); b2.className = "wt-sp-badge warn"; head.appendChild(b2); }
      var expired = d.expiresAt != null && Number(d.expiresAt) < Date.now();
      if (expired) { var b3 = el("span", "已过期"); b3.className = "wt-sp-badge warn"; head.appendChild(b3); }
      if (!d.frozen && !expired) { var b4 = el("span", "正常"); b4.className = "wt-sp-badge ok"; head.appendChild(b4); }
      /* v1.1.308：请求在途时给「处理中」徽标 + 禁用按钮（防连点重复提交，也让点击立刻有反馈） */
      if (d._busy) { var b5 = el("span", "处理中…"); b5.className = "wt-sp-badge info"; head.appendChild(b5); }
      var editBtn = el("button", d.current ? "编辑备注" : "编辑"); editBtn.type = "button"; editBtn.className = "wt-sp-devedit";
      if (d._busy) editBtn.disabled = true;
      head.appendChild(editBtn); card.appendChild(head);
      var kv = el("div"); kv.className = "wt-sp-kv";
      appendKv(kv, "设备名称", d.deviceName || "未知", true);
      appendKv(kv, "地区", wtT2S(d.region) || "未知", true);   /* v1.1.343：云端旧数据里的繁体地名在显示时转简 */
      /* v1.1.342：来源 / 诊断步骤 / 版本全部简体中文（诊断码内部存原值，显示走 wtRegionDiagZh 翻译） */
      if (d.regionSource || d.regionDiag || d.appVersion) appendKv(kv, "地区诊断", (d.regionSource === "device" ? "设备定位" : (d.regionSource === "ip" ? "网络归属地兜底" : "未知来源")) + (d.regionDiag ? " · " + wtRegionDiagZh(d.regionDiag) : "") + (d.appVersion ? " · 版本 " + d.appVersion : ""));
      appendKv(kv, "设备标识", shortId(d.deviceId));
      /* v1.1.345：「最近活动」升级为「在线状态」+ 运行状态四行（应用 / 今日考勤 / 定位 / 电量 / 网络），数据来自设备随心跳上报的 rt */
      var lvAge = d.lastSeenAt ? (liveNow() - Number(d.lastSeenAt)) : 0;
      var lvTxt = lvSt === "on" ? ("在线 · " + fmtAgo(lvAge) + "上报") : (lvSt === "away" ? ("后台 · " + fmtAgo(lvAge) + "上报") : ("离线 · 最后在线 " + fmtAgo(lvAge)));
      var lvRt = d.rt || {};
      var lvBat = (lvRt.bat == null) ? null : Number(lvRt.bat);
      var lvBatTxt = "—";
      if (lvSt !== "off" && lvBat != null) lvBatTxt = lvBat + "%" + (lvRt.chg ? " · 充电中" : "") + (lvBat <= 20 ? " · 电量偏低" : "");
      appendKv(kv, "在线状态", lvTxt, false, "st-" + lvSt);
      appendKv(kv, "应用状态", lvSt === "on" ? "前台运行" : (lvSt === "away" ? "已退到后台" : "—（未上报）"));
      appendKv(kv, "今日考勤", lvRt.att || "—");
      appendKv(kv, "定位状态", lvSt === "off" ? "—" : (lvRt.loc || "—"));
      appendKv(kv, "电量", lvBatTxt, false, (lvSt !== "off" && lvBat != null && lvBat <= 20) ? "st-away" : "");
      appendKv(kv, "网络", lvSt === "off" ? "—" : (lvRt.net || "—"));
      appendKv(kv, "授权时间", fmtTs(d.authorizedAt));
      appendKv(kv, "状态", d.frozen ? "已冻结（暂停放行，重新授权或解冻后恢复）" : "正常");
      appendKv(kv, "有效期", d.expiresAt == null ? "长期有效" : fmtTs(d.expiresAt));
      card.appendChild(kv);
      /* v1.1.305：除开发者本人设备外，其他用户设备卡片上直接给「冻结/解冻」「收回授权」两个动作 */
      if (d.current || d.isDev) {
        var acts0 = el("div"); acts0.className = "wt-sp-devacts";
        var tip0 = el("span", d.current ? (d.isDev ? "本机 · 开发者本人设备：不可冻结 / 收回" : "本机：不可冻结 / 收回") : "开发者本人设备：不可冻结 / 收回");
        tip0.style.cssText = "font-size:11.5px;color:var(--dim)";
        acts0.appendChild(tip0); card.appendChild(acts0);
      } else {
        var acts = el("div"); acts.className = "wt-sp-devacts";
        var fz = el("button", d._busy ? d._busy : (d.frozen ? "解冻恢复" : "冻结使用")); fz.type = "button"; fz.className = "fbtn";
        if (!d.frozen) fz.style.cssText = "color:var(--warn,#f59e0b);border-color:rgba(245,158,11,.45)";
        if (d._busy) fz.disabled = true;
        fz.addEventListener("click", function () { toggleFreezeDevice(d); });
        acts.appendChild(fz);
        var rv = el("button", "收回授权"); rv.type = "button"; rv.className = "fbtn";
        rv.style.cssText = "color:var(--bad);border-color:rgba(248,113,113,.45)";
        if (d._busy) rv.disabled = true;
        rv.addEventListener("click", function () { revokeDevice(d); });
        acts.appendChild(rv); card.appendChild(acts);
      }
      var editor = el("div"); editor.className = "wt-sp-edit"; editor.style.display = "none";
      var noteLbl = el("div", "备注（最多 24 字，设置后显示为设备名称）"); noteLbl.style.cssText = "font-size:11.5px;color:var(--dim);margin-bottom:4px;";
      editor.appendChild(noteLbl);
      var noteInput = document.createElement("input"); noteInput.type = "text"; noteInput.maxLength = 24; noteInput.placeholder = "如：爸爸的手机"; noteInput.value = d.note || "";
      editor.appendChild(noteInput);
      var frozenChk = null, expSel = null;
      if (!d.current && !d.isDev) {
        var rowF = el("div"); rowF.className = "wt-sp-editrow";
        var labF = document.createElement("label"); labF.style.cssText = "display:inline-flex;align-items:center;gap:4px;color:var(--dim);font-size:12px;";
        frozenChk = document.createElement("input"); frozenChk.type = "checkbox"; frozenChk.checked = !!d.frozen;
        labF.appendChild(frozenChk); labF.appendChild(el("span", "冻结该设备（暂停放行）"));
        rowF.appendChild(labF); editor.appendChild(rowF);
        var rowE = el("div"); rowE.className = "wt-sp-editrow";
        rowE.appendChild(el("span", "有效期："));
        expSel = document.createElement("select");
        [["keep", "保持当前"], ["null", "长期有效"], ["7", "7 天"], ["30", "30 天"], ["90", "90 天"]].forEach(function (o) {
          var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; expSel.appendChild(op);
        });
        rowE.appendChild(expSel); editor.appendChild(rowE);
      }
      var rowB = el("div"); rowB.className = "wt-sp-editrow";
      var saveBtn = el("button", "保存"); saveBtn.type = "button"; saveBtn.className = "fbtn primary";
      var cancelBtn = el("button", "取消"); cancelBtn.type = "button"; cancelBtn.className = "fbtn";
      rowB.appendChild(saveBtn); rowB.appendChild(cancelBtn); editor.appendChild(rowB);
      editBtn.addEventListener("click", function () {
        var on = editor.style.display === "none";
        editor.style.display = on ? "" : "none";
        if (on) noteInput.focus();
      });
      cancelBtn.addEventListener("click", function () { editor.style.display = "none"; });
      saveBtn.addEventListener("click", function () {
        var payload = { note: String(noteInput.value || "").trim() };
        if (!d.current && !d.isDev) {
          payload.frozen = !!(frozenChk && frozenChk.checked);
          var sel = expSel ? expSel.value : "keep";
          if (sel === "null") payload.expiresAt = null;
          else if (sel !== "keep") payload.expiresAt = Date.now() + Number(sel) * 86400000;
        }
        updateDevice(d, payload, saveBtn);
      });
      card.appendChild(editor);
      wrap.appendChild(card);
    });
    renderLiveSummary(list);
  }
  function updateDevice(d, payload, btn) {
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    if (d._busy) return;
    d._busy = "保存中…";
    localRenderDevices();
    setMgrMsg("正在保存…");
    superApi("superUpdateDevice", Object.assign({ deviceId: s.deviceId, superToken: s.token, targetDeviceId: d.deviceId }, payload)).then(function (res) {
      d._busy = "";
      if (res && res.code === 0) {
        setMgrMsg(res.message || "已保存");
        localPatchDevice(d.deviceId, payload);   // v1.1.308：就地改，不再整表重拉
      } else if (res && res.code === 401) { localRenderDevices(); expireSession(res && res.message); }
      else { localRenderDevices(); setMgrMsg((res && res.message) || "保存失败", true); }
    }).catch(function (e) { d._busy = ""; localRenderDevices(); setMgrMsg("保存失败：" + errText(e), true); });
  }
  function refreshAllWithMeta() {
    var s = readSession();
    if (!s) { loadAll(); return; }
    /* v1.1.338：先出列表，再后台推设备信息（GPS 逆地理 3.2s 超时 / 取 IP 1.5s 超时，原来全挡在列表前面，
       「打开超管页 / 刷新 / 改完回来」都要先干等「正在同步设备信息…」）；推完再静默刷一次。 */
    loadAll();
    if (typeof wtAdminPushDeviceMeta === "function") {
      wtAdminPushDeviceMeta(s.deviceId).then(function () { if (readSession()) loadAll(true); }, function () {});
    }
  }
  /* v1.1.345：超管页停留期间每 5 秒调一次轻量 superStatus（只取 lastSeenAt + rt），就地刷新设备卡；
     不重拉整表、不在编辑/处理中时打断用户、离开设备页或退到后台即跳过。 */
  var wtLiveTimer = null, wtLiveBusy = false;
  function stopLivePoll() { if (wtLiveTimer) { clearInterval(wtLiveTimer); wtLiveTimer = null; } }
  function editingNow(page) {
    try { var eds = page.querySelectorAll(".wt-sp-edit"); for (var i = 0; i < eds.length; i++) { if (eds[i].style.display !== "none") return true; } } catch (e) {}
    return false;
  }
  function liveTick() {
    try {
      var page = byId("wt-super-page"); if (!page || page.style.display === "none") return;
      if (document.hidden) return;
      var s = readSession(); if (!s) { stopLivePoll(); return; }
      if (!lastListData || !lastListData.devices || !lastListData.devices.length) return;
      var pn = page.querySelector('.wt-sp-panel[data-panel="devices"]'); if (pn && !pn.classList.contains("on")) return;
      if (wtLiveBusy || editingNow(page)) return;
      for (var k = 0; k < lastListData.devices.length; k++) if (lastListData.devices[k]._busy) return;
      wtLiveBusy = true;
      superApi("superStatus", { deviceId: s.deviceId, superToken: s.token }).then(function (res) {
        wtLiveBusy = false;
        if (!res || res.code !== 0 || !res.data) { if (res && res.code === 401) expireSession(res && res.message); return; }
        var d = res.data;
        if (d.serverTime) wtLiveSkew = Number(d.serverTime) - Date.now();
        var map = {}; (d.devices || []).forEach(function (x) { map[x.deviceId] = x; });
        (lastListData.devices || []).forEach(function (dv) {
          var nw = map[dv.deviceId]; if (!nw) return;
          dv.lastSeenAt = Number(nw.lastSeenAt || 0);
          dv.rt = nw.rt || null;
          if (typeof nw.frozen === "boolean") dv.frozen = nw.frozen;
        });
        renderDevices(lastListData.devices);
      }).catch(function () { wtLiveBusy = false; });
    } catch (e) { wtLiveBusy = false; }
  }
  function startLivePoll() { if (wtLiveTimer) return; wtLiveTimer = setInterval(liveTick, 5000); }
  function loadAll(silent) {
    var s = readSession();
    if (!s) { showAuth(); setStatusRow(); return; }
    var wrap = byId("wt-super-devices");
    if (wrap && !silent) wrap.textContent = "加载中…";
    superApi("superList", { deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (!res || res.code !== 0) {
        if (res && res.code === 401) {
          expireSession(res && res.message);
        } else {
          setMgrMsg((res && res.message) || "加载失败", true);
        }
        return;
      }
      var data = (res && res.data) || {};
      lastListData = data;
      if (data.serverTime) wtLiveSkew = Number(data.serverTime) - Date.now();
      renderDevices(data.devices || []);
      renderBindings(data.bindings || []);
      renderWechat(data.wechat || {});
      startLivePoll();
    }).catch(function (e) {
      if (wrap) wrap.textContent = "加载失败：" + errText(e);
    });
  }
  function openPage() {
    if (!isAndroid()) return;
    wtSuperModeSync();   // v1.1.317：超管页只在超管形态存在（普通形态不渲染），调用前先按会话校准形态
    var p = byId("wt-super-page");
    if (!p) return;
    p.style.display = "flex";
    setMsg(""); setMgrMsg("");
    if (readSession()) { showMgr(); refreshAllWithMeta(); } else { showAuth(); }
  }
  function closePage() {
    try { closeSkinSheet(); } catch (e0) { _silent("super.skin", e0); }
    wxPendingCtx = null;
    clearWxPoll();
    var p = byId("wt-super-page");
    if (p) p.style.display = "none";
    stopLivePoll();
    setStatusRow();
  }
  function sendCode() {
    var emailEl = byId("wt-super-email"), passEl = byId("wt-super-pass");
    var email = emailEl ? String(emailEl.value || "").trim() : "";
    var pass = passEl ? String(passEl.value || "") : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMsg("请输入完整的开发者邮箱地址", true); return; }
    if (pass.length < 8) { setMsg("请输入专用混合密码（至少 8 位，含大小写/数字/符号）", true); return; }
    var sendBtn = byId("wt-super-send");
    if (sendBtn && sendBtn.disabled) return;
    setMsg("正在发送验证码…");
    superApi("superRequest", { email: email, password: pass, deviceId: deviceId() }).then(function (res) {
      if (res && res.code === 0) {
        setMsg("验证码已发送到管理员邮箱（5 分钟内有效）");
        startCooldown((res.data && res.data.cooldown) || 60);
      } else if (res && res.code === 429 && res.data && res.data.retryAfter) {
        setMsg(res.message || "申请太频繁", true);
        startCooldown(res.data.retryAfter);
      } else {
        setMsg((res && res.message) || "验证码发送失败", true);
      }
    }).catch(function (e) { setMsg("无法连接授权服务：" + errText(e), true); });
  }
  function doVerify() {
    var email = String((byId("wt-super-email") || {}).value || "").trim();
    var pass = String((byId("wt-super-pass") || {}).value || "");
    var code = String((byId("wt-super-code") || {}).value || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMsg("请输入完整的开发者邮箱地址", true); return; }
    if (pass.length < 8) { setMsg("请输入专用混合密码（至少 8 位）", true); return; }
    if (!/^\d{6}$/.test(code)) { setMsg("请输入 6 位数字验证码", true); return; }
    var btn = byId("wt-super-verify");
    if (btn) btn.disabled = true;
    setMsg("正在验证…");
    superApi("superVerify", { email: email, password: pass, code: code, deviceId: deviceId() }).then(function (res) {
      if (btn) btn.disabled = false;
      if (res && res.code === 0 && res.data && res.data.superToken) {
        writeSession({ deviceId: deviceId(), token: res.data.superToken, expiresAt: Number(res.data.expiresAt) || (Date.now() + 15552000000) });
        var pe = byId("wt-super-pass"), ce = byId("wt-super-code");
        if (pe) pe.value = ""; if (ce) ce.value = "";
        setMsg(""); setMgrMsg(""); showMgr(); setStatusRow(); loadAll();
      } else {
        setMsg((res && res.message) || "超级管理员验证失败", true);
      }
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      setMsg("无法连接授权服务：" + errText(e), true);
    });
  }
  async function toggleFreezeDevice(d) {
    if (d._busy) return;
    var name = deviceLabel(d);
    var to = !d.frozen;
    var ask = to
      ? ("确定冻结「" + name + "」的 APK 使用权限？\n冻结后该设备约 1 秒内回到授权锁屏并暂停使用（本机数据保留）；解冻后自动恢复，无需重新授权。")
      : ("确定解冻「" + name + "」？\n解冻后该设备约 1 秒内自动恢复使用，无需重新授权。");
    if (!(await wtConfirmTerm(ask, { sub: name, ok: to ? "确认冻结" : "确认解冻", risk: "中" }))) return;
    var s = readSession();
    if (!s) { showAuth(); setStatusRow(); return; }
    /* v1.1.308：乐观更新——点完立刻把卡片翻成目标状态并禁用按钮（徽标「处理中…」），
       失败再回滚。原实现要等 superUpdateDevice + 整表 superList 两次云函数回来（2~3 秒）界面才动。 */
    var prevFrozen = !!d.frozen;
    d._busy = to ? "冻结中…" : "解冻中…";
    d.frozen = to;
    localRenderDevices();
    setMgrMsg(to ? "正在冻结…" : "正在解冻…");
    superApi("superUpdateDevice", { deviceId: s.deviceId, superToken: s.token, targetDeviceId: d.deviceId, frozen: to }).then(function (res) {
      d._busy = "";
      if (res && res.code === 0) { setMgrMsg(to ? "已冻结该设备的 APK 使用权限" : "已解冻该设备"); localRenderDevices(); }
      else if (res && res.code === 401) { d.frozen = prevFrozen; localRenderDevices(); expireSession(res && res.message); }
      else { d.frozen = prevFrozen; localRenderDevices(); setMgrMsg((res && res.message) || (to ? "冻结失败" : "解冻失败"), true); }
    }).catch(function (e) { d._busy = ""; d.frozen = prevFrozen; localRenderDevices(); setMgrMsg((to ? "冻结失败：" : "解冻失败：") + errText(e), true); });
  }
  async function revokeDevice(d) {
    if (d._busy) return;
    var name = deviceLabel(d);
    if (!(await wtConfirmTerm("确定收回设备「" + name + "」的授权？\n收回后该设备下次联网启动会回到授权锁屏，需要重新申请授权码。", { sub: name, ok: "确认收回", risk: "高" }))) return;
    var s = readSession();
    if (!s) { showAuth(); setStatusRow(); return; }
    /* v1.1.308：先置「收回中…」禁用按钮，成功后直接从本地列表移除并重绘，不再整表重拉 */
    d._busy = "收回中…";
    localRenderDevices();
    setMgrMsg("正在收回…");
    superApi("superRevoke", { deviceId: s.deviceId, superToken: s.token, targetDeviceId: d.deviceId }).then(function (res) {
      if (res && res.code === 0) { setMgrMsg("已收回该设备授权"); localRemoveDevice(d.deviceId); }
      else if (res && res.code === 401) { d._busy = ""; localRenderDevices(); expireSession(res && res.message); }
      else { d._busy = ""; localRenderDevices(); setMgrMsg((res && res.message) || "收回失败", true); }
    }).catch(function (e) { d._busy = ""; localRenderDevices(); setMgrMsg("收回失败：" + errText(e), true); });
  }
  async function cleanupDevices() {
    if (!(await wtConfirmTerm("确定清理超过 90 天未活动的已授权设备？\n已冻结和当前设备不会被清理；清理后对方需重新申请授权码。", { ok: "确认清理", risk: "中" }))) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setMgrMsg("正在清理…");
    superApi("superCleanupDevices", { deviceId: s.deviceId, superToken: s.token, days: 90 }).then(function (res) {
      if (res && res.code === 0) { setMgrMsg(res.message || "清理完成"); loadAll(); }
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setMgrMsg((res && res.message) || "清理失败", true);
    }).catch(function (e) { setMgrMsg("清理失败：" + errText(e), true); });
  }
  function testMail() {
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setMgrMsg("正在发送测试邮件…");
    superApi("superTestMail", { deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (res && res.code === 0) setMgrMsg(res.message || "测试邮件已发送到管理员邮箱");
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setMgrMsg((res && res.message) || "测试邮件发送失败", true);
    }).catch(function (e) { setMgrMsg("测试邮件发送失败：" + errText(e), true); });
  }
  var pwTimer = null;
  function setPwMsg(text, isErr) {
    var m = byId("wt-pw-msg");
    if (!m) return;
    m.textContent = text || "";
    m.style.color = isErr ? "#f87171" : "var(--dim)";
  }
  function startPwCooldown(sec) {
    var btn = byId("wt-pw-send");
    if (!btn) return;
    var left = Math.max(1, Math.ceil(Number(sec) || 60));
    btn.disabled = true; btn.textContent = left + " 秒后重发";
    if (pwTimer) clearInterval(pwTimer);
    pwTimer = setInterval(function () {
      left--;
      if (left <= 0) { clearInterval(pwTimer); pwTimer = null; btn.disabled = false; btn.textContent = "获取改密验证码"; }
      else btn.textContent = left + " 秒后重发";
    }, 1000);
  }
  function sendPwCode() {
    var email = String((byId("wt-pw-email") || {}).value || "").trim();
    var oldp = String((byId("wt-pw-old") || {}).value || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setPwMsg("请输入完整的开发者邮箱地址", true); return; }
    if (oldp.length < 8) { setPwMsg("请输入当前专用混合密码", true); return; }
    var btn = byId("wt-pw-send"); if (btn && btn.disabled) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setPwMsg("正在发送改密验证码…");
    superApi("superPasswordRequest", { email: email, password: oldp, deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (res && res.code === 0) { setPwMsg("改密验证码已发送到管理员邮箱（5 分钟内有效）"); startPwCooldown((res.data && res.data.cooldown) || 60); }
      else if (res && res.code === 429 && res.data && res.data.retryAfter) { setPwMsg(res.message || "申请太频繁", true); startPwCooldown(res.data.retryAfter); }
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setPwMsg((res && res.message) || "验证码发送失败", true);
    }).catch(function (e) { setPwMsg("无法连接授权服务：" + errText(e), true); });
  }
  function changePassword() {
    var email = String((byId("wt-pw-email") || {}).value || "").trim();
    var oldp = String((byId("wt-pw-old") || {}).value || "");
    var newp = String((byId("wt-pw-new") || {}).value || "");
    var code = String((byId("wt-pw-code") || {}).value || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setPwMsg("请输入完整的开发者邮箱地址", true); return; }
    if (oldp.length < 8) { setPwMsg("请输入当前专用混合密码", true); return; }
    if (newp.length < 8 || newp.length > 64 || !/[A-Za-z]/.test(newp) || !/\d/.test(newp)) { setPwMsg("新混合密码需 8–64 位且同时包含字母和数字", true); return; }
    if (newp === oldp) { setPwMsg("新混合密码不能与旧密码相同", true); return; }
    if (!/^\d{6}$/.test(code)) { setPwMsg("请输入 6 位数字验证码", true); return; }
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    var btn = byId("wt-pw-save"); if (btn) btn.disabled = true;
    setPwMsg("正在修改…");
    superApi("superPasswordChange", { email: email, password: oldp, newPassword: newp, code: code, deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (btn) btn.disabled = false;
      if (res && res.code === 0) {
        clearSession(); showAuth(); setStatusRow();
        ["wt-pw-old", "wt-pw-new", "wt-pw-code"].forEach(function (id) { var e = byId(id); if (e) e.value = ""; });
        setPwMsg(""); setMgrMsg("");
        setMsg(res.message || "混合密码已修改，请用新密码重新验证");
      } else if (res && res.code === 401) {
        expireSession(res && res.message);
      } else setPwMsg((res && res.message) || "修改失败", true);
    }).catch(function (e) { if (btn) btn.disabled = false; setPwMsg("修改失败：" + errText(e), true); });
  }
  function renderBindings(list) {
    var wrap = byId("wt-super-bindings");
    if (!wrap) return;
    wrap.textContent = "";
    var cnt = byId("wt-super-bindcount");
    if (cnt) cnt.textContent = list && list.length ? "（" + list.length + " 条）" : "";
    if (!list || !list.length) { var em = el("div", "暂无微信绑定"); em.className = "wt-sp-empty"; wrap.appendChild(em); return; }
    list.forEach(function (b) {
      var item = el("div"); item.className = "wt-sp-bind";
      var ico = el("div"); ico.className = "wt-sp-bindico";
      ico.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z"/></svg>';
      item.appendChild(ico);
      var main = el("div"); main.className = "wt-sp-bindmain";
      var t = el("div", "绑定码尾号 " + String(b.bindCode || "").slice(-8)); t.className = "wt-sp-bindtitle"; main.appendChild(t);
      var sub = el("div"); sub.className = "wt-sp-bindsub";
      sub.appendChild(el("div", "OpenID：" + (b.openidMasked || "—")));
      sub.appendChild(el("div", "关联设备：" + (b.deviceId ? shortId(b.deviceId) : "—") + " · 绑定时间：" + fmtTs(b.boundAt)));
      main.appendChild(sub);
      var acts = el("div"); acts.className = "wt-sp-bindacts";
      var btn = el("button", "解除绑定"); btn.type = "button"; btn.className = "fbtn";
      btn.style.cssText = "color:var(--bad);border-color:rgba(248,113,113,.45)";
      btn.addEventListener("click", function () { unbindBinding(b); });
      acts.appendChild(btn); main.appendChild(acts);
      item.appendChild(main); wrap.appendChild(item);
    });
  }
  async function unbindBinding(b) {
    var tail = String(b && b.bindCode || "").slice(-8);
    if (!(await wtConfirmTerm("确定解除绑定「" + tail + "」？\n解除后对应设备的云端同步将停止，需要在手机端重新扫码绑定。", { sub: tail, subKind: "bind", ok: "确认解绑", risk: "中" }))) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setMgrMsg("正在解除绑定…");
    superApi("superUnbind", { deviceId: s.deviceId, superToken: s.token, bindCode: b.bindCode }).then(function (res) {
      if (res && res.code === 0) { setMgrMsg(res.message || "已解除绑定"); loadAll(); }
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setMgrMsg((res && res.message) || "解除绑定失败", true);
    }).catch(function (e) { setMgrMsg("解除绑定失败：" + errText(e), true); });
  }
  var dangerTimer = null;
  function setDangerMsg(text, isErr) {
    var m = byId("wt-danger-msg"); if (!m) return;
    m.textContent = text || ""; m.style.color = isErr ? "#f87171" : "var(--dim)";
  }
  function startDangerCooldown(sec) {
    var btn = byId("wt-danger-send"); if (!btn) return;
    var left = Math.max(1, Math.ceil(Number(sec) || 60));
    btn.disabled = true; btn.textContent = left + " 秒后重发";
    if (dangerTimer) clearInterval(dangerTimer);
    dangerTimer = setInterval(function () {
      left--;
      if (left <= 0) { clearInterval(dangerTimer); dangerTimer = null; btn.disabled = false; btn.textContent = "获取确认码"; }
      else btn.textContent = left + " 秒后重发";
    }, 1000);
  }
  function dangerOpLabel(op) {
    return op === "clear_cloud" ? "清空云端同步数据（保留微信绑定）" : "清空其他设备授权（保留本机）";
  }
  function sendDangerCode() {
    var email = String((byId("wt-danger-email") || {}).value || "").trim();
    var pass = String((byId("wt-danger-pass") || {}).value || "");
    var op = String((byId("wt-danger-op") || {}).value || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setDangerMsg("请输入完整的开发者邮箱地址", true); return; }
    if (pass.length < 8) { setDangerMsg("请输入专用混合密码", true); return; }
    if (!op) { setDangerMsg("请选择高危操作", true); return; }
    var btn = byId("wt-danger-send"); if (btn && btn.disabled) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setDangerMsg("正在发送确认码…");
    superApi("superDangerRequest", { email: email, password: pass, op: op, deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (res && res.code === 0) { setDangerMsg("确认码已发送到管理员邮箱（5 分钟内有效，仅对所选操作有效）"); startDangerCooldown((res.data && res.data.cooldown) || 60); }
      else if (res && res.code === 429 && res.data && res.data.retryAfter) { setDangerMsg(res.message || "申请太频繁", true); startDangerCooldown(res.data.retryAfter); }
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setDangerMsg((res && res.message) || "确认码发送失败", true);
    }).catch(function (e) { setDangerMsg("无法连接授权服务：" + errText(e), true); });
  }
  async function runDangerOp() {
    var email = String((byId("wt-danger-email") || {}).value || "").trim();
    var pass = String((byId("wt-danger-pass") || {}).value || "");
    var op = String((byId("wt-danger-op") || {}).value || "");
    var code = String((byId("wt-danger-code") || {}).value || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setDangerMsg("请输入完整的开发者邮箱地址", true); return; }
    if (pass.length < 8) { setDangerMsg("请输入专用混合密码", true); return; }
    if (!/^\d{6}$/.test(code)) { setDangerMsg("请输入 6 位数字确认码", true); return; }
    var tip = op === "clear_cloud"
      ? "确定清空云端同步数据（所有用户的 records / settings / syncLog）？\n清空前会自动备份到 adminCloudBackups；绑定关系不会删除，但云端历史记录将不再存在。"
      : "确定清空其他全部已授权设备？\n本机保留；被清空的设备下次联网启动会回到授权锁屏，需要重新验证。";
    if (!(await wtConfirmTerm(tip, { sub: op === "clear_cloud" ? "云端同步数据" : "除本机外的已授权设备", subKind: "target", ok: "确认执行", risk: "高" }))) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    var btn = byId("wt-danger-run"); if (btn) btn.disabled = true;
    setDangerMsg("正在执行…");
    superApi(op === "clear_cloud" ? "superClearCloud" : "superClearDevices", { email: email, password: pass, code: code, deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (btn) btn.disabled = false;
      if (res && res.code === 0) { setDangerMsg(res.message || "操作完成"); var ce = byId("wt-danger-code"); if (ce) ce.value = ""; loadAll(); }
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setDangerMsg((res && res.message) || "操作失败", true);
    }).catch(function (e) { if (btn) btn.disabled = false; setDangerMsg("操作失败：" + errText(e), true); });
  }
  var emTimer = null;
  function setEmMsg(text, isErr) {
    var m = byId("wt-em-msg"); if (!m) return;
    m.textContent = text || ""; m.style.color = isErr ? "#f87171" : "var(--dim)";
  }
  function startEmCooldown(sec) {
    var btn = byId("wt-em-send"); if (!btn) return;
    var left = Math.max(1, Math.ceil(Number(sec) || 60));
    btn.disabled = true; btn.textContent = left + " 秒后重发";
    if (emTimer) clearInterval(emTimer);
    emTimer = setInterval(function () {
      left--;
      if (left <= 0) { clearInterval(emTimer); emTimer = null; btn.disabled = false; btn.textContent = "获取验证码"; }
      else btn.textContent = left + " 秒后重发";
    }, 1000);
  }
  function sendEmailCode() {
    var email = String((byId("wt-em-email") || {}).value || "").trim();
    var pass = String((byId("wt-em-pass") || {}).value || "");
    var newEmail = String((byId("wt-em-new") || {}).value || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setEmMsg("请输入当前完整的开发者邮箱地址", true); return; }
    if (pass.length < 8) { setEmMsg("请输入专用混合密码", true); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) { setEmMsg("请输入正确的新管理员邮箱地址", true); return; }
    if (newEmail.toLowerCase() === email.toLowerCase()) { setEmMsg("新管理员邮箱不能与当前邮箱相同", true); return; }
    var btn = byId("wt-em-send"); if (btn && btn.disabled) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setEmMsg("正在发送变更验证码…");
    superApi("superEmailRequest", { email: email, password: pass, newEmail: newEmail, deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (res && res.code === 0) { setEmMsg("验证码已发送到当前管理员邮箱（5 分钟内有效）"); startEmCooldown((res.data && res.data.cooldown) || 60); }
      else if (res && res.code === 429 && res.data && res.data.retryAfter) { setEmMsg(res.message || "申请太频繁", true); startEmCooldown(res.data.retryAfter); }
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setEmMsg((res && res.message) || "验证码发送失败", true);
    }).catch(function (e) { setEmMsg("无法连接授权服务：" + errText(e), true); });
  }
  async function changeAdminEmail() {
    var email = String((byId("wt-em-email") || {}).value || "").trim();
    var pass = String((byId("wt-em-pass") || {}).value || "");
    var newEmail = String((byId("wt-em-new") || {}).value || "").trim();
    var code = String((byId("wt-em-code") || {}).value || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setEmMsg("请输入当前完整的开发者邮箱地址", true); return; }
    if (pass.length < 8) { setEmMsg("请输入专用混合密码", true); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) { setEmMsg("请输入正确的新管理员邮箱地址", true); return; }
    if (!/^\d{6}$/.test(code)) { setEmMsg("请输入 6 位数字验证码", true); return; }
    if (!(await wtConfirmTerm("确定把管理员邮箱改为 " + newEmail + "？\n修改后全部超级管理员会话失效，之后所有验证码将发送到新邮箱。", { sub: newEmail, subKind: "mail", ok: "确认修改", risk: "高" }))) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    var btn = byId("wt-em-save"); if (btn) btn.disabled = true;
    setEmMsg("正在修改…");
    superApi("superEmailChange", { email: email, password: pass, newEmail: newEmail, code: code, deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (btn) btn.disabled = false;
      if (res && res.code === 0) {
        clearSession(); showAuth(); setStatusRow();
        ["wt-em-pass", "wt-em-new", "wt-em-code"].forEach(function (id) { var e = byId(id); if (e) e.value = ""; });
        setEmMsg(""); setMgrMsg("");
        setMsg(res.message || "管理员邮箱已修改，请用新邮箱重新验证");
      } else if (res && res.code === 401) {
        expireSession(res && res.message);
      } else setEmMsg((res && res.message) || "修改失败", true);
    }).catch(function (e) { if (btn) btn.disabled = false; setEmMsg("修改失败：" + errText(e), true); });
  }
  var wxPollTimer = null;
  var wxPendingCtx = null;
  function setWxLoginMsg(text, isErr, isTip) {
    var m = byId("wt-wx-login-msg"); if (!m) return;
    /* v1.1.294：正常只显示「授权指令已发送（60 秒有效）」一行；其余过程提示不显示；仅真正失败时保留一行错误 */
    if (!isErr && !isTip) { m.textContent = ""; return; }
    m.textContent = text || ""; m.style.color = isErr ? "#f87171" : "var(--ok)";
  }
  function setWxMsg(text, isErr) {
    var m = byId("wt-wx-msg"); if (!m) return;
    m.textContent = text || ""; m.style.color = isErr ? "#f87171" : "var(--dim)";
  }
  function clearWxPoll() { if (wxPollTimer) { clearTimeout(wxPollTimer); wxPollTimer = null; } }
  function renderWechat(w) {
    var st = byId("wt-wx-status"); if (!st) return;
    var ub = byId("wt-wx-unbind");
    st.textContent = "";
    var bound = !!(w && w.bound);
    st.className = "wt-sp-wxstatus" + (bound ? "" : " off");
    var dot = el("span"); dot.className = "wt-sp-dot"; st.appendChild(dot);
    var box = el("div");
    var t1 = el("div", bound ? "已绑定管理员微信" : "未绑定管理员微信"); t1.className = "wt-sp-wxt1"; box.appendChild(t1);
    var t2 = el("div", bound
      ? ((w.openidMasked || "—") + (w.boundAt ? " · 绑定时间 " + fmtTs(w.boundAt) : ""))
      : "先用邮箱 + 混合密码 + 验证码解锁，再点「生成微信绑定码」，到微信小程序「设置 → 超级管理员授权」输入绑定码完成绑定。");
    t2.className = "wt-sp-wxt2"; box.appendChild(t2);
    st.appendChild(box);
    if (ub) ub.style.display = bound ? "" : "none";
  }
  function bindWechatStart() {
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setWxMsg("正在生成微信绑定码…");
    var codeEl = byId("wt-wx-code"); if (codeEl) codeEl.textContent = "";
    superApi("superWechatBindStart", { deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (res && res.code === 0 && res.data && res.data.bindCode) {
        setWxMsg("");
        if (codeEl) codeEl.textContent = "微信绑定码：" + res.data.bindCode + "（10 分钟内有效，仅可使用一次）\n请打开本小程序 → 设置 → 超级管理员授权 → 输入绑定码完成绑定。";
      } else if (res && res.code === 401) {
        expireSession(res && res.message);
      } else setWxMsg((res && res.message) || "生成绑定码失败", true);
    }).catch(function (e) { setWxMsg("生成绑定码失败：" + errText(e), true); });
  }
  async function unbindWechat() {
    if (!(await wtConfirmTerm("确定解除当前管理员微信绑定？\n解除后 App 不能再用微信授权登录超级管理员，需要重新生成绑定码绑定。", { ok: "确认解绑", risk: "中" }))) return;
    var s = readSession(); if (!s) { showAuth(); setStatusRow(); return; }
    setWxMsg("正在解除微信绑定…");
    superApi("superWechatUnbind", { deviceId: s.deviceId, superToken: s.token }).then(function (res) {
      if (res && res.code === 0) { setWxMsg(res.message || "已解除管理员微信绑定"); var c = byId("wt-wx-code"); if (c) c.textContent = ""; loadAll(); }
      else if (res && res.code === 401) { expireSession(res && res.message); }
      else setWxMsg((res && res.message) || "解除绑定失败", true);
    }).catch(function (e) { setWxMsg("解除绑定失败：" + errText(e), true); });
  }
  function pollWechat(requestId, pollKey, startedAt) {
    clearWxPoll();
    wxPendingCtx = { requestId: requestId, pollKey: pollKey, startedAt: startedAt };
    if (Date.now() - startedAt > 65000) { wxPendingCtx = null; setWxLoginMsg("授权指令已过期（60 秒），请重新点击微信授权", true); return; }
    superApi("superWechatPoll", { deviceId: deviceId(), requestId: requestId, pollKey: pollKey }).then(function (res) {
      if (res && res.code === 0 && res.data && res.data.superToken) {
        wxPendingCtx = null;
        writeSession({ deviceId: deviceId(), token: res.data.superToken, expiresAt: Number(res.data.expiresAt) || (Date.now() + 15552000000) });
        setWxLoginMsg(""); setMsg(""); showMgr(); setStatusRow(); loadAll();
        return;
      }
      if (res && res.code === 1) {
        wxPollTimer = setTimeout(function () { pollWechat(requestId, pollKey, startedAt); }, 2000);
        return;
      }
      wxPendingCtx = null;
      setWxLoginMsg((res && res.message) || "微信授权失败", true);
    }).catch(function (e) {
      wxPollTimer = setTimeout(function () { pollWechat(requestId, pollKey, startedAt); }, 3000);
    });
  }
  function startWechatLogin() {
    clearWxPoll(); wxPendingCtx = null;
    var lic = typeof wtAdminReadLicense === "function" ? wtAdminReadLicense() : null;
    var licenseToken = lic && lic.token ? String(lic.token) : "";
    if (!licenseToken) { setWxLoginMsg("未找到本机授权令牌，请先通过管理员授权锁", true); return; }
    setWxLoginMsg("");
    superApi("superWechatStart", {
      deviceId: deviceId(), licenseToken: licenseToken,
      deviceName: typeof wtAdminDeviceLabel === "function" ? wtAdminDeviceLabel() : "Android"
    }).then(function (res) {
      if (res && res.code === 0 && res.data && res.data.requestId) {
        var d = res.data;
        pollWechat(d.requestId, d.pollKey, Date.now());
        setWxLoginMsg("授权指令已发送，请在 60 秒内到微信小程序「超级管理员授权」页确认（同意后自动返回 App）", false, true);
        if (d.launchScheme && isAndroid()) {
          try {
            window.location.href = "intent:#Intent;action=android.intent.action.VIEW;data=" + encodeURIComponent(d.launchScheme) + ";end";
          } catch (e) {}
        }
      } else {
        setWxLoginMsg((res && res.message) || "发起微信授权失败", true);
      }
    }).catch(function (e) { setWxLoginMsg("无法连接授权服务：" + errText(e), true); });
  }
  function logout() {
    wxPendingCtx = null; clearWxPoll();
    var s = readSession();
    if (s) superApi("superLogout", { deviceId: s.deviceId, superToken: s.token }).catch(function () {});
    clearSession();   // 清会话 → wtSuperModeSync 立刻回落普通形态（移除全部超管节点与皮肤）
    try { if (typeof toast === "function") toast("已退出超级管理员，正在返回授权锁屏…", "ok", 1800); } catch (e) {}
    /* v1.1.317：形态切换入口只有授权锁屏（选项一）——退出管理时清掉本机授权并重载，
       重载后必显授权锁屏，可再次「以超级管理员身份登录」或用授权码以普通用户进入 */
    try { if (typeof wtAdminWipeLicense === "function") wtAdminWipeLicense(); } catch (e1) { _silent("super.mode", e1); }
    setTimeout(function () { try { location.reload(); } catch (e2) {} }, 900);
  }
  async function confirmLogout() {
    if (!(await wtConfirmTerm("退出超级管理员？\n退出后本机回到授权锁屏：可再次「以超级管理员身份登录」，或用授权码以普通用户进入。", { ok: "确认退出", risk: "低" }))) return;
    logout();
  }
  function bindSuperDom() {
    function bind(id, fn) {
      var e = byId(id);
      if (e && !e.__wtSuperBound) { e.__wtSuperBound = 1; e.addEventListener("click", fn); }
    }
    bind("wt-super-open", openPage);
    bind("wt-super-sec-open", function () { openPage(); if (readSession()) switchSpTab("security"); });
    bind("wt-super-back", closePage);
    bind("wt-super-send", sendCode);
    bind("wt-super-verify", doVerify);
    bind("wt-super-refresh", refreshAllWithMeta);
    bind("wt-super-logout", confirmLogout);
    bind("wt-super-cleanup", cleanupDevices);
    bind("wt-super-testmail", testMail);
    bind("wt-pw-send", sendPwCode);
    bind("wt-pw-save", changePassword);
    bind("wt-danger-send", sendDangerCode);
    bind("wt-danger-run", runDangerOp);
    bind("wt-em-send", sendEmailCode);
    bind("wt-em-save", changeAdminEmail);
    bind("wt-wx-login", startWechatLogin);
    bind("wt-wx-bind", bindWechatStart);
    bind("wt-wx-unbind", unbindWechat);
    var pickBtn = byId("wt-super-skin");
    if (pickBtn && !pickBtn.__wtSuperBound) {
      pickBtn.__wtSuperBound = 1;
      pickBtn.addEventListener("click", function () { if (isSkinSheetOpen()) closeSkinSheet(); else openSkinSheet(); });
    }
    var skinList = byId("wt-skin-list");
    if (skinList && !skinList.__wtSuperBound) {
      skinList.__wtSuperBound = 1;
      skinList.addEventListener("click", function (ev) {
        var t = ev && ev.target;
        while (t && t !== skinList && !(t.getAttribute && t.getAttribute("data-skin"))) t = t.parentNode;
        if (!t || t === skinList) return;
        setSuperSkin(t.getAttribute("data-skin"));
        closeSkinSheet();
      });
    }
    var skinMask = byId("wt-skin-sheet");
    if (skinMask && !skinMask.__wtSuperBound) {
      skinMask.__wtSuperBound = 1;
      skinMask.addEventListener("click", function (ev) { if (ev && ev.target === skinMask) closeSkinSheet(); });
    }
    var skinCancel = byId("wt-skin-close");
    if (skinCancel && !skinCancel.__wtSuperBound) { skinCancel.__wtSuperBound = 1; skinCancel.addEventListener("click", closeSkinSheet); }
    var chk = byId("wt-super-toolbar-chk");
    if (chk && !chk.__wtSuperBound) { chk.__wtSuperBound = 1; chk.addEventListener("change", function () { setSuperToolbar(!!chk.checked); }); }
    var spTabs = document.querySelectorAll("#wt-super-page .wt-sp-tab");
    Array.prototype.forEach.call(spTabs, function (t) {
      if (t.__wtSuperBound) return; t.__wtSuperBound = 1;
      t.addEventListener("click", function () { switchSpTab(t.getAttribute("data-tab")); });
    });
    var spAccs = document.querySelectorAll("#wt-super-page .wt-sp-acchead");
    Array.prototype.forEach.call(spAccs, function (h) {
      if (h.__wtSuperBound) return; h.__wtSuperBound = 1;
      h.addEventListener("click", function () {
        var item = h.closest ? h.closest(".wt-sp-acc") : null;
        if (!item) return;
        var body = item.querySelector(".wt-sp-accbody");
        if (!body) return;
        var open = !item.classList.contains("open");
        try {
          var siblings = item.parentNode ? item.parentNode.querySelectorAll(".wt-sp-acc") : [];
          Array.prototype.forEach.call(siblings, function (other) {
            if (other === item) return;
            other.classList.remove("open");
            var ob = other.querySelector(".wt-sp-accbody"); if (ob) ob.style.display = "none";
            var oh = other.querySelector(".wt-sp-acchead"); if (oh) oh.setAttribute("aria-expanded", "false");
          });
        } catch (e) {}
        item.classList.toggle("open", open);
        body.style.display = open ? "" : "none";
        h.setAttribute("aria-expanded", open ? "true" : "false");
      });
    });
    /* v1.1.346：终端确认弹窗按钮（只绑一次） */
    var cfMask = byId("wt-cf-mask");
    if (cfMask && !cfMask.__wtCfBound) {
      cfMask.__wtCfBound = 1;
      var cfCancel = byId("wt-cf-cancel"), cfOk = byId("wt-cf-ok");
      if (cfCancel) cfCancel.addEventListener("click", function () { wtConfirmClose(false); });
      if (cfOk) cfOk.addEventListener("click", function () { wtConfirmClose(true); });
      cfMask.addEventListener("click", function (e) { if (e.target === cfMask) wtConfirmClose(false); });
    }
  }
  /* v1.1.317：启动 / 回前台时按超管会话校准形态。
     普通形态不会进 bindSuperDom（没有任何超管节点可绑）；超管节点只在 ensureSuperUi 注入后绑定。 */
  function initSuper() {
    try { renderSkinSelect(); } catch (e) {}
    wtSuperModeSync();
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return;
    try { wtSuperModeSync(); } catch (e) {}   // 回前台复核一次：超管会话过期 → 立刻回落普通形态
    if (wxPendingCtx) {
      var c = wxPendingCtx;
      pollWechat(c.requestId, c.pollKey, c.startedAt);
    }
  });
  try { window.__wtSuperOpen = openPage; } catch (e) {}   // v1.1.313：锁屏「超级管理员登录」成功后自动打开设备管理页
  try { window.__wtSuperModeSync = wtSuperModeSync; } catch (e) {}   // v1.1.317：锁屏超管登录成功 / 回前台时按超管会话校准形态（普通形态 ↔ 超管形态）
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initSuper);
  else initSuper();
})();
</script>
