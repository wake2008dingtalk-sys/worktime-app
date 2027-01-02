/* ===================== 主题系统 ===================== */
const THEME_KEY = "worktime_theme";
const THEME_AUTO_KEY = "worktime_theme_auto";

function getSavedTheme() {
  try { return localStorage.getItem(THEME_KEY); } catch(e) { return null; }
}
function saveTheme(name) {
  try { localStorage.setItem(THEME_KEY, name); } catch (e) { _silent("theme", e); }
}
function getAutoTheme() {
  try { return localStorage.getItem(THEME_AUTO_KEY) === "1"; } catch(e) { return true; }
}
function setAutoTheme(v) {
  try { localStorage.setItem(THEME_AUTO_KEY, v ? "1" : "0"); } catch (e) { _silent("theme.auto", e); }
}

function applyTheme(name) {
  const html = document.documentElement;
  /* v1.1.317：超管形态下整站由超管皮肤接管——普通主题只记录选择、不落到 html（否则浅色/护眼规则会盖掉超管皮肤）；退出超管后 applyTheme 恢复 */
  if (html.getAttribute("data-mode") === "super") {
    html.removeAttribute("data-theme");
    renderThemeButtons(name);
    return;
  }
  /* v1.1.320：普通形态专属皮肤接管期间（data-normal-skin 存在）整站配色由皮肤负责——浅/深主题只记录选择、不落 html；
     选回「经典」时 applyNormalSkin 会清掉皮肤并 applyTheme 恢复用户原来的明/暗主题 */
  if (html.getAttribute("data-normal-skin")) {
    html.removeAttribute("data-theme");
    renderThemeButtons(name);
    return;
  }
  if (!name || name === "dark") {
    html.removeAttribute("data-theme");
  } else {
    html.setAttribute("data-theme", name);
  }
  // 同步更新百度地图容器背景
  const mapEl = document.getElementById("map");
  if (mapEl) {
    if (name === "light") mapEl.style.background = "#e2e8f0";
    else if (name === "eye-care") mapEl.style.background = "#e8e0d0";
    else if (name === "high-contrast") mapEl.style.background = "#0a0a0a";
    else mapEl.style.background = "#0c1524";
  }
  renderThemeButtons(name);
}

function renderThemeButtons(active) {
  const container = document.getElementById("theme-tabs");
  if (!container) return;
  container.querySelectorAll(".theme-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.theme === active);
  });
  const desc = document.getElementById("theme-desc");
  if (desc) {
    const map = { dark: "暗夜模式（默认）", light: "明亮模式", "eye-care": "护眼模式", "high-contrast": "高对比度" };
    desc.textContent = map[active] || "暗夜模式（默认）";
  }
}

/* ===== v1.1.320：普通形态专属布局 + 主题（A 晨雾青柠 / B 暖阳手账 / C 夜航深蓝 / D 墨白极简 + classic 经典） ===== */
const NORMAL_SKIN_KEY = "wt_normal_skin";
const NORMAL_SKINS = [
  { id: "a", name: "晨雾青柠", en: "FRESH MINT" },
  { id: "b", name: "暖阳手账", en: "WARM JOURNAL" },
  { id: "c", name: "夜航深蓝", en: "NIGHT COMPASS" },
  { id: "d", name: "墨白极简", en: "MONO EDITORIAL" }
];
function normalSkinValid(id) {
  for (var i = 0; i < NORMAL_SKINS.length; i++) if (NORMAL_SKINS[i].id === id) return id;
  return "";
}
function readNormalSkin() {
  try {
    var v = localStorage.getItem(NORMAL_SKIN_KEY);
    if (normalSkinValid(v)) return v;
  } catch (e) { _silent("normalSkin.read", e); }
  return "a";   // 默认 A 晨雾青柠；v1.1.327 起「经典（原主题）」已移除，旧数据里的 classic/非法值一律按 A 处理
}
function normalSkinName(id) {
  for (var i = 0; i < NORMAL_SKINS.length; i++) if (NORMAL_SKINS[i].id === id) return NORMAL_SKINS[i].name;
  return NORMAL_SKINS[0].name;
}
function applyNormalSkin(id) {
  var html = document.documentElement;
  var pick = normalSkinValid(id) || "a";   // v1.1.327：普通形态只有 A/B/C/D 四套专属皮肤，不再有「经典」
  html.setAttribute("data-normal-skin", pick);
  html.removeAttribute("data-theme");   // 专属皮肤自带整套配色：让普通明/暗主题规则让位（与超管形态同一做法）
  try { renderThemeButtons(getSavedTheme() || "light"); } catch (e1) { _silent("normalSkin.theme", e1); }
  try { ensureNormalGreet(pick); } catch (e2) { _silent("normalSkin.greet", e2); }
  try { syncSkinHome(pick); } catch (e2b) { _silent("normalSkin.home", e2b); }
  try { syncNormalSkinUi(pick); } catch (e3) { _silent("normalSkin.ui", e3); }
  return pick;
}
function setNormalSkin(id) {
  var pick = normalSkinValid(id) || "a";
  try { localStorage.setItem(NORMAL_SKIN_KEY, pick); } catch (e) { _silent("normalSkin.save", e); }
  if (document.documentElement.getAttribute("data-mode") === "super") return pick;   // 超管形态不受普通皮肤影响
  applyNormalSkin(pick);
  return pick;
}
/* v1.1.328：超管 4 套主题的首页布局与普通 4 套一一对应（用户选方案一）；
   v1.1.380 超管主题换新（紫曜保留原样）：violet 紫曜控制台 → c 夜航深蓝（中央打卡盘）
   emerald 翡翠深庭 → b 暖阳手账（手账便签 + 印章）/ cobalt 钴蓝深空 → a 晨雾青柠（环形主卡 + 2×2 宫格）
   amber 琥珀熔光 → d 墨白极简（大数字 + 细线列表） */
var SUPER_SKIN_LAYOUT = { violet: "c", emerald: "b", cobalt: "a", amber: "d" };
function superSkinLayout(id) { return SUPER_SKIN_LAYOUT[id] || "c"; }
function ensureNormalGreet(pick) {
  var main = document.querySelector("main");
  var old = document.getElementById("wt-greet");
  if (pick === "classic" || !main) { if (old && old.parentNode) { old.parentNode.removeChild(old); try { _tabNodes = null; } catch (e00) {} } return; }
  if (!old) {
    var d = new Date();
    var wk = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
    var mo = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][d.getMonth()];
    var hr = d.getHours();
    var hi = hr < 6 ? "夜深了" : hr < 11 ? "早上好" : hr < 13 ? "中午好" : hr < 18 ? "下午好" : "晚上好";
    var g = document.createElement("div");
    g.id = "wt-greet"; g.className = "wt-greet";
    g.innerHTML = '<div class="wtg-cal"><small>' + mo + '</small><b>' + d.getDate() + '</b></div>' +
      '<div class="wtg-txt"><b class="wtg-hi">' + hi + '</b><span class="wtg-date">' + (d.getMonth() + 1) + '月' + d.getDate() + '日 星期' + wk + '</span></div>' +
      '<span class="wtg-av">W</span><span class="wtg-stamp">TODAY</span>';
    main.insertBefore(g, main.firstChild);
    try { _tabNodes = null; } catch (e01) {}   // 让标签切换重新收集首页节点（含 #wt-greet）
    old = g;
  }
  old.setAttribute("data-skin", pick);
}
function syncNormalSkinUi(pick) {
  var nm = document.getElementById("wt-normal-skin-name"); if (nm) nm.textContent = normalSkinName(pick);
  var dot = document.getElementById("wt-normal-skin-dot"); if (dot) dot.setAttribute("data-skin", pick);
  var trig = document.getElementById("wt-normal-skin");
  if (trig) { var m0 = document.getElementById("wt-nskin-sheet"); trig.setAttribute("aria-expanded", (m0 && !m0.hidden) ? "true" : "false"); }
  var list = document.getElementById("wt-nskin-list");
  if (list && list.children) {
    for (var i = 0; i < list.children.length; i++) {
      var r = list.children[i];
      var on = r.getAttribute && r.getAttribute("data-skin") === pick;
      r.className = "wt-skin-row" + (on ? " on" : "");
      r.setAttribute("aria-selected", on ? "true" : "false");
    }
  }
}

/* ===== v1.1.321：普通形态专属首页（按预览重排；真实节点搬家 + 数值同步，不造假数据） ===== */
var _wtSkinObs = null;
var _WT_SKIN_BIND = ["ov-hours", "ov-pay", "ov-progress", "ov-target", "ov-hours-sub", "ov-pay-sub", "loc-txt", "loc-detail", "check"];
function skinHomeHtml(pick) {
  if (pick === "a") {
    return '' +
      '<div class="wt-sh-a-hero">' +
        '<div class="wt-sh-a-ring"><svg viewBox="0 0 128 128"><defs><linearGradient id="wtShAGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34d399"/><stop offset="1" stop-color="#0d9488"/></linearGradient></defs>' +
        '<circle class="track" cx="64" cy="64" r="52" fill="none" stroke-width="11"/>' +
        '<circle class="bar" data-ring="326.7" cx="64" cy="64" r="52" fill="none" stroke-width="11" stroke="url(#wtShAGrad)" stroke-linecap="round" stroke-dasharray="0 326.7"/></svg>' +
        '<div class="wt-sh-a-ringin"><b data-bind="ov-hours">0h</b><span>今日工时</span></div></div>' +
        '<div class="wt-sh-a-side"><div class="wt-sh-a-k">今日收入</div><div class="wt-sh-a-money" data-bind="ov-pay">¥0.00</div>' +
        '<div class="wt-sh-a-chip"><i></i><span data-bind="loc-txt">定位未启动</span></div>' +
        '<div class="wt-sh-a-mini"><span data-bind="ov-target">目标 8h</span> · 已完成 <span data-bind="ov-progress">0%</span><br><span data-bind="ov-hours-sub">--</span></div></div>' +
      '</div>' +
      '<div class="wt-sh-a-grid">' +
        '<button type="button" class="wt-sh-a-tile main" data-act="check"><span class="ic"><svg viewBox="0 0 24 24"><path d="M12 21s7-5.5 7-11a7 7 0 10-14 0c0 5.5 7 11 7 11z"/><circle cx="12" cy="10" r="2.4"/></svg></span><b data-bind="check">上班签到</b><small>到岗定位打卡</small></button>' +
        '<button type="button" class="wt-sh-a-tile" data-act="gps"><span class="ic"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg></span><b>真实 GPS</b><small>定位开关</small></button>' +
        '<button type="button" class="wt-sh-a-tile" data-act="bmap"><span class="ic"><svg viewBox="0 0 24 24"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/></svg></span><b>百度地图</b><small>查看位置</small></button>' +
        '<button type="button" class="wt-sh-a-tile" data-act="add"><span class="ic"><svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M8 3v4M16 3v4M4 10h16M8 14h3"/></svg></span><b>补卡记录</b><small>补录一条</small></button>' +
      '</div>' +
      '<div class="wt-sh-a-map"><div class="wt-sh-map" data-slot="map"></div><div class="wt-sh-addr" data-slot="addr"></div><button type="button" class="wt-map-x" data-act="maptoggle" aria-label="展开地图">展开</button></div>' +
      '<div class="wt-sh-a-status" data-slot="status"></div>';
  }
  if (pick === "b") {
    return '' +
      '<div class="wt-sh-b-main"><div class="wt-sh-b-tape"></div><div class="wt-sh-b-lab">今日工时</div><div class="wt-sh-b-big" data-bind="ov-hours">0h</div>' +
        '<div class="wt-sh-b-line"><span>今日收入</span><b data-bind="ov-pay">¥0.00</b></div>' +
        '<div class="wt-sh-b-line"><span>今日目标</span><b><span data-bind="ov-target">目标 8h</span> · <span data-bind="ov-progress">0%</span></b></div>' +
        '<div class="wt-sh-b-prog"><i data-bar></i></div></div>' +
      '<div class="wt-sh-b-row">' +
        '<button type="button" class="wt-sh-b-stamp" data-act="check"><i><svg viewBox="0 0 24 24"><path d="M12 21s7-5.5 7-11a7 7 0 10-14 0c0 5.5 7 11 7 11z"/></svg></i><b data-bind="check">上班签到</b><span>TAP TO STAMP</span></button>' +
        '<div class="wt-sh-b-col">' +
          '<button type="button" class="wt-sh-b-btn" data-act="gps"><i></i>真实 GPS<small>定位开关</small></button>' +
          '<button type="button" class="wt-sh-b-btn" data-act="bmap"><i></i>百度地图<small>查看位置</small></button>' +
          '<button type="button" class="wt-sh-b-btn" data-act="add"><i></i>补卡记录<small>补录一条</small></button>' +
        '</div>' +
      '</div>' +
      '<div class="wt-sh-b-ticket"><div class="wt-sh-map" data-slot="map"></div><div class="wt-sh-addr" data-slot="addr"></div><button type="button" class="wt-map-x" data-act="maptoggle" aria-label="展开地图">展开</button></div>' +
      '<div class="wt-sh-b-status" data-slot="status"></div>';
  }
  if (pick === "c") {
    return '' +
      '<div class="wt-sh-c-dial"><div class="glow"></div>' +
        '<svg class="ring" viewBox="0 0 248 248"><defs><linearGradient id="wtShCGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#818cf8"/></linearGradient></defs>' +
        '<circle class="rk" cx="124" cy="124" r="104" fill="none" stroke-width="10"/>' +
        '<circle class="bar" data-ring="653.5" cx="124" cy="124" r="104" fill="none" stroke-width="10" stroke="url(#wtShCGrad)" stroke-linecap="round" stroke-dasharray="0 653.5"/></svg>' +
        '<div class="ticks"></div>' +
        '<div class="orbit o1"><i></i><span data-bind="loc-txt">定位未启动</span></div>' +
        '<div class="orbit o2"><i></i><span data-bind="ov-target">目标 8h</span></div>' +
        '<div class="core"><div class="t">TODAY</div><div class="h" data-bind="ov-hours">0h</div><button type="button" class="btn" data-act="check"><span data-bind="check">上班签到</span></button></div>' +
      '</div>' +
      '<div class="wt-sh-c-cards">' +
        '<div class="wt-sh-c-card"><div class="k">今日收入</div><div class="v ok" data-bind="ov-pay">¥0.00</div><div class="s" data-bind="ov-pay-sub">--</div></div>' +
        '<div class="wt-sh-c-card"><div class="k">目标进度</div><div class="v" data-bind="ov-progress">0%</div><div class="s" data-bind="ov-hours-sub">--</div></div>' +
      '</div>' +
      '<div class="wt-sh-c-chips">' +
        '<button type="button" class="hot" data-act="gps">📡 真实 GPS</button>' +
        '<button type="button" data-act="bmap">🗺 百度地图</button>' +
        '<button type="button" data-act="add">📒 补卡</button>' +
      '</div>' +
      '<div class="wt-sh-c-map"><div class="wt-sh-map" data-slot="map"></div><div class="wt-sh-addr" data-slot="addr"></div><button type="button" class="wt-map-x" data-act="maptoggle" aria-label="展开地图">展开</button></div>' +
      '<div class="wt-sh-c-status" data-slot="status"></div>';
  }
  if (pick === "d") {
    return '' +
      '<div class="wt-sh-d-hero"><div class="wt-sh-d-lab"><span>TODAY · 今日工时</span><em data-bind="ov-target">目标 8h</em></div>' +
        '<div class="wt-sh-d-huge"><b data-bind="ov-hours">0h</b><span class="goal">已完成 <span data-bind="ov-progress">0%</span></span></div>' +
        '<div class="wt-sh-d-under"><i data-bar></i></div></div>' +
      '<div class="wt-sh-d-two">' +
        '<div><div class="k">收入 INCOME</div><div class="v" data-bind="ov-pay">¥0.00</div><div class="s" data-bind="ov-pay-sub">--</div></div>' +
        '<div><div class="k">工时 HOURS</div><div class="v" data-bind="ov-hours-sub">--</div><div class="s">目标进度 <span data-bind="ov-progress">0%</span></div></div>' +
      '</div>' +
      '<div class="wt-sh-d-cta">' +
        '<button type="button" class="main" data-act="check"><svg viewBox="0 0 24 24"><path d="M12 21s7-5.5 7-11a7 7 0 10-14 0c0 5.5 7 11 7 11z"/><circle cx="12" cy="10" r="2.4"/></svg><span data-bind="check">上班签到</span></button>' +
        '<button type="button" class="sub" data-act="gps">GPS</button>' +
      '</div>' +
      '<div class="wt-sh-d-list">' +
        '<div class="item wt-sh-d-addr" data-slot="addr"></div>' +
        '<button type="button" class="item" data-act="bmap"><span class="no">02</span>百度地图<small>查看位置</small><span class="arr">›</span></button>' +
        '<button type="button" class="item" data-act="add"><span class="no">03</span>补卡记录<small>补录一条</small><span class="arr">›</span></button>' +
      '</div>' +
      '<div class="wt-sh-d-map"><div class="wt-sh-map" data-slot="map"></div><button type="button" class="wt-map-x" data-act="maptoggle" aria-label="展开地图">展开</button></div>' +
      '<div class="wt-sh-d-status" data-slot="status"></div>';
  }
  return "";
}
function applySkinMapState(host) {
  if (!host) return;
  var on = false;
  try { on = host.classList.contains("wt-map-open"); } catch (e) {}
  var btns = host.querySelectorAll('[data-act="maptoggle"]');
  for (var i = 0; i < btns.length; i++) {
    btns[i].textContent = on ? "收起" : "展开";
    btns[i].setAttribute("aria-label", on ? "收起地图" : "展开地图");
  }
}
function toggleSkinMap(host) {
  if (!host) return;
  host.classList.toggle("wt-map-open");
  /* v1.1.326：按用户要求恢复老规矩——地图不记住上次展开态，每次启动/重建默认收起；会话内点「展开」只临时放大 */
  applySkinMapState(host);
  try { window.dispatchEvent(new Event("resize")); } catch (e2) {}
  setTimeout(function () { try { window.dispatchEvent(new Event("resize")); } catch (e3) {} }, 90);   // 高度过渡结束后再让地图重算尺寸
}
/* v1.1.326：退到后台（或切走再回来）地图自动收起——皮肤首页移除 wt-map-open，经典布局给 .map-wrap 加回 collapsed */
function collapseSkinMap() {
  var host = document.getElementById("wt-skin-home");
  if (host) {
    var on = false;
    try { on = host.classList.contains("wt-map-open"); } catch (e) {}
    if (!on) return;
    try { host.classList.remove("wt-map-open"); } catch (e1) {}
    applySkinMapState(host);
    try { window.dispatchEvent(new Event("resize")); } catch (e2) {}
    return;
  }
  var mw = document.querySelector(".map-wrap");
  if (mw && mw.classList && !mw.classList.contains("collapsed")) {
    mw.classList.add("collapsed");
    try { localStorage.setItem("wt_map_collapsed", "1"); } catch (e3) { _silent("map.collapse", e3); }
    try { if (typeof fitFenceCard === "function") fitFenceCard({ noDowngrade: true }); } catch (e4) {}
    try { if (typeof positionWorkLayer === "function") positionWorkLayer(); } catch (e5) {}
  }
}
function paintSkinHome() {
  var host = document.getElementById("wt-skin-home");
  if (!host) return;
  var cb = document.getElementById("btn-check");
  var binds = host.querySelectorAll("[data-bind]");
  for (var i = 0; i < binds.length; i++) {
    var k = binds[i].getAttribute("data-bind");
    var txt = "";
    if (k === "check") {
      txt = cb ? String(cb.textContent || "").replace(/^[^\u4e00-\u9fffA-Za-z0-9]+/, "").trim() : "上班签到";
    } else {
      var src = document.getElementById(k);
      txt = src ? String(src.textContent || "") : "";
    }
    if (binds[i].textContent !== txt) binds[i].textContent = txt;
  }
  var cbtns = host.querySelectorAll('[data-act="check"]');
  for (var j = 0; j < cbtns.length; j++) {
    if (cb && cb.disabled) cbtns[j].setAttribute("disabled", "disabled");
    else cbtns[j].removeAttribute("disabled");
  }
  var pct = 0;
  var pEl = document.getElementById("ov-progress");
  var mm = pEl ? /([\d.]+)\s*%/.exec(String(pEl.textContent || "")) : null;
  if (mm) pct = Math.max(0, Math.min(100, parseFloat(mm[1]) || 0));
  var rings = host.querySelectorAll("[data-ring]");
  for (var r = 0; r < rings.length; r++) {
    var C = parseFloat(rings[r].getAttribute("data-ring")) || 0;
    rings[r].setAttribute("stroke-dasharray", (C * pct / 100).toFixed(1) + " " + C.toFixed(1));
  }
  var bars = host.querySelectorAll("[data-bar]");
  for (var b = 0; b < bars.length; b++) bars[b].style.width = pct + "%";
}
function bindSkinHome(host) {
  if (!host || host.__wtShBound) return;
  host.__wtShBound = 1;
  host.addEventListener("click", function (ev) {
    var t = ev && ev.target;
    while (t && t !== host && !(t.getAttribute && t.getAttribute("data-act"))) t = t.parentNode;
    if (!t || t === host) return;
    var act = t.getAttribute("data-act");
    if (act === "maptoggle") { toggleSkinMap(host); return; }
    var id = act === "check" ? "btn-check" : act === "gps" ? "btn-gps" : act === "bmap" ? "btn-bmap" : act === "add" ? "add-record-btn" : "";
    var btn = id ? document.getElementById(id) : null;
    if (btn) { try { btn.click(); } catch (e) { _silent("normalSkin.act", e); } }
  });
}
function startSkinHomeObserver() {
  if (_wtSkinObs || typeof MutationObserver === "undefined") return;
  try {
    _wtSkinObs = new MutationObserver(function () { try { paintSkinHome(); } catch (e) { _silent("normalSkin.paint", e); } });
    var ids = ["ov-hours", "ov-pay", "ov-progress", "ov-target", "ov-hours-sub", "ov-pay-sub", "loc-txt", "loc-detail", "btn-check", "pg-bar"];
    for (var i = 0; i < ids.length; i++) {
      var n = document.getElementById(ids[i]);
      if (n) _wtSkinObs.observe(n, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["style", "disabled", "class"] });
    }
  } catch (e) { _silent("normalSkin.obs", e); }
}
function syncSkinHome(pick) {
  var main = document.querySelector("main");
  if (!main) return;
  var old = document.getElementById("wt-skin-home");
  var mapWrap = main.querySelector(".map-wrap");
  var workAddr = main.querySelector(".work-addr-bar");
  var statusBar = main.querySelector(".status-bar");
  var ov = main.querySelector(".overview");
  var ovCard = ov ? ov.closest(".card") : null;
  if (!pick || pick === "classic") {
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var qr = main.querySelector(".quick-row");
    if (qr) {
      if (workAddr) main.insertBefore(workAddr, qr);
      if (mapWrap) main.insertBefore(mapWrap, qr);
      if (statusBar) main.insertBefore(statusBar, qr);
    }
    if (ovCard) ovCard.classList.remove("wt-ovcard");
    try { _tabNodes = null; } catch (e0) {}
    return;
  }
  var html = skinHomeHtml(pick);
  if (!html) return;
  var host = document.createElement("div");
  host.id = "wt-skin-home"; host.className = "wt-skin-home"; host.setAttribute("data-skin", pick);
  host.innerHTML = html;
  var greet = document.getElementById("wt-greet");
  main.insertBefore(host, greet ? greet.nextSibling : main.firstChild);
  var sMap = host.querySelector('[data-slot="map"]'); if (sMap && mapWrap) sMap.appendChild(mapWrap);
  var sAddr = host.querySelector('[data-slot="addr"]'); if (sAddr && workAddr) sAddr.appendChild(workAddr);
  var sSt = host.querySelector('[data-slot="status"]'); if (sSt && statusBar) sSt.appendChild(statusBar);
  if (ovCard) ovCard.classList.add("wt-ovcard");
  if (old && old.parentNode) old.parentNode.removeChild(old);
  bindSkinHome(host);
  applySkinMapState(host);
  paintSkinHome();
  try { _tabNodes = null; } catch (e1) {}
  try { window.dispatchEvent(new Event("resize")); } catch (e2) {}
}
function initTheme() {
  try { applyNormalSkin(readNormalSkin()); } catch (e0) { _silent("normalSkin.init", e0); }
  const saved = getSavedTheme();
  const auto = getAutoTheme();
  if (saved && saved !== "dark") {
    applyTheme(saved);
  } else if (auto && window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    if (mq.matches) applyTheme("light");
    mq.addEventListener("change", e => {
      if (getAutoTheme() && !getSavedTheme()) {
        applyTheme(e.matches ? "light" : "dark");
      }
    });
  }
}


