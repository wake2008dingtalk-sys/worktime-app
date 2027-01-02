<script>
/* v1.1.320：普通形态专属主题选择器交互（A/B/C/D；v1.1.327 起移除经典） */
(function () {
  function $(id) { return document.getElementById(id); }
  var OPTIONS = [
    { id: "a", name: "晨雾青柠", en: "FRESH MINT · 浅色清爽" },
    { id: "b", name: "暖阳手账", en: "WARM JOURNAL · 暖色手账" },
    { id: "c", name: "夜航深蓝", en: "NIGHT COMPASS · 深色" },
    { id: "d", name: "墨白极简", en: "MONO EDITORIAL · 黑白极简" }
  ];
  function buildList() {
    var list = $("wt-nskin-list");
    if (!list) return;
    var html = "";
    for (var i = 0; i < OPTIONS.length; i++) {
      var s = OPTIONS[i];
      html += '<button type="button" class="wt-skin-row" role="option" data-skin="' + s.id + '" aria-selected="false">' +
        '<i class="wt-skin-swatch" data-skin="' + s.id + '"></i>' +
        '<span class="wt-skin-meta"><b>' + s.name + '</b><i>' + s.en + '</i></span>' +
        '<span class="wt-skin-radio"></span></button>';
    }
    list.innerHTML = html;
  }
  function isOpen() { var m = $("wt-nskin-sheet"); return !!(m && !m.hidden); }
  function refresh() { try { if (typeof syncNormalSkinUi === "function") syncNormalSkinUi(typeof readNormalSkin === "function" ? readNormalSkin() : "a"); } catch (e) {} }
  function openSheet() { var m = $("wt-nskin-sheet"); if (!m) return; buildList(); m.hidden = false; refresh(); }
  function closeSheet() { var m = $("wt-nskin-sheet"); if (!m || m.hidden) return; m.hidden = true; refresh(); }
  function bind() {
    buildList();
    try { if (typeof applyNormalSkin === "function") applyNormalSkin(readNormalSkin()); } catch (e0) {}
    try { if (typeof startSkinHomeObserver === "function") startSkinHomeObserver(); } catch (e00) {}
    try { localStorage.removeItem("wt_skin_map_open"); } catch (e01) {}   // v1.1.326：旧版「记住展开」的键清掉，不再使用
    try {
      document.addEventListener("visibilitychange", function () {
        if (!document.hidden) return;
        try { if (typeof collapseSkinMap === "function") collapseSkinMap(); } catch (e02) { _silent("normalSkin.mapHide", e02); }
      });
    } catch (e03) {}
    var trig = $("wt-normal-skin");
    if (trig) trig.addEventListener("click", function () { if (isOpen()) closeSheet(); else openSheet(); });
    var list = $("wt-nskin-list");
    if (list) list.addEventListener("click", function (ev) {
      var t = ev && ev.target;
      while (t && t !== list && !(t.getAttribute && t.getAttribute("data-skin"))) t = t.parentNode;
      if (!t || t === list) return;
      var id = t.getAttribute("data-skin");
      if (typeof setNormalSkin === "function") setNormalSkin(id);
      closeSheet();
      try { if (typeof toast === "function") toast("已切换专属主题：" + (typeof normalSkinName === "function" ? normalSkinName(id) : id), "ok", 1800); } catch (e1) {}
    });
    var mask = $("wt-nskin-sheet");
    if (mask) mask.addEventListener("click", function (ev) { if (ev && ev.target === mask) closeSheet(); });
    var cancel = $("wt-nskin-close");
    if (cancel) cancel.addEventListener("click", closeSheet);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
</script>
<script>
/* =====================================================================
   v1.1.383：自绘时间选择器（方案 A）—— 底部滚轮 时/分 双列 + 常用时间胶囊
   为什么：<input type="time"> 点击弹的是系统原生白色表盘（跟深色主题不搭）。
   做法：把所有 time 输入框设为 readonly（拦掉原生弹窗），点击/聚焦时弹自绘弹层；
         选完写回 value 并派发 input + change 事件（各处原有保存/联动逻辑不用改）。
   配色：普通区吃主题变量（皮肤 A/B/C/D、明暗主题自动跟），超管区由 02-super.css 覆盖成终端青绿。
   ===================================================================== */
(function () {
  if (window.__wtTimePicker) return;
  window.__wtTimePicker = true;
  var ITEM = 44;               /* 每行 44px，与 CSS .wt-tp-i/.wt-tp-sp 高度一致 */
  var PRESETS = ["06:00", "07:00", "08:00", "09:00", "12:00", "18:00", "21:00", "22:00"];
  var mask, sheet, colH, colM, hEl, mEl, chipsEl, curInput = null, h = 8, m = 0, built = false;

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function mk(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  function sil(k, e) { try { if (window._silent) _silent(k, e); } catch (x) {} }

  function fill(col, n) {
    var html = '<div class="wt-tp-sp"></div>';
    for (var i = 0; i < n; i++) html += '<div class="wt-tp-i" data-v="' + i + '">' + pad(i) + '</div>';
    html += '<div class="wt-tp-sp"></div>';
    col.innerHTML = html;
  }

  function build() {
    if (built) return;
    built = true;
    mask = mk("div", "wt-tp-mask"); mask.id = "wt-tp-mask";
    sheet = mk("div", "wt-tp-sheet");

    var hd = mk("div", "wt-tp-hd");
    var cancel = mk("span", "wt-tp-cancel", "取消"); cancel.id = "wt-tp-cancel";
    var title = mk("b", null, "选择时间");
    var ok = mk("span", "wt-tp-ok", "确定"); ok.id = "wt-tp-ok";
    hd.appendChild(cancel); hd.appendChild(title); hd.appendChild(ok);
    sheet.appendChild(hd);

    var big = mk("div", "wt-tp-big");
    hEl = mk("em", null, "08"); mEl = mk("em", null, "00");
    big.appendChild(hEl); big.appendChild(mk("i", null, ":")); big.appendChild(mEl);
    sheet.appendChild(big);

    var wh = mk("div", "wt-tp-wheels");
    wh.appendChild(mk("div", "wt-tp-hl"));
    colH = mk("div", "wt-tp-col"); colH.id = "wt-tp-colh";
    colM = mk("div", "wt-tp-col"); colM.id = "wt-tp-colm";
    fill(colH, 24); fill(colM, 60);
    wh.appendChild(colH);
    wh.appendChild(mk("span", "wt-tp-c", ":"));
    wh.appendChild(colM);
    sheet.appendChild(wh);

    chipsEl = mk("div", "wt-tp-chips");
    chipsEl.innerHTML = PRESETS.map(function (t) { return '<span data-t="' + t + '">' + t + '</span>'; }).join("");
    sheet.appendChild(chipsEl);

    mask.appendChild(sheet);
    document.body.appendChild(mask);

    mask.addEventListener("click", function (ev) { if (ev.target === mask) close(); });
    cancel.addEventListener("click", close);
    ok.addEventListener("click", commit);
    chipsEl.addEventListener("click", function (ev) {
      var t = ev.target && ev.target.getAttribute && ev.target.getAttribute("data-t");
      if (!t) return;
      var p = t.split(":");
      h = Math.max(0, Math.min(23, parseInt(p[0], 10) || 0));
      m = Math.max(0, Math.min(59, parseInt(p[1], 10) || 0));
      scrollToSel(); paint();
    });
    colH.addEventListener("scroll", onScroll, { passive: true });
    colM.addEventListener("scroll", onScroll, { passive: true });
  }

  /* 滚轮滚动 → 取居中项（scrollTop/44 四舍五入） */
  var raf = 0;
  function onScroll() {
    if (raf) return;
    raf = requestAnimationFrame(function () {
      raf = 0;
      var nh = Math.max(0, Math.min(23, Math.round(colH.scrollTop / ITEM)));
      var nm = Math.max(0, Math.min(59, Math.round(colM.scrollTop / ITEM)));
      if (nh !== h || nm !== m) { h = nh; m = nm; paint(); }
    });
  }

  function scrollToSel() {
    try { colH.scrollTop = h * ITEM; colM.scrollTop = m * ITEM; } catch (e) { sil("tp.scroll", e); }
  }
  function mark(col, val) {
    var items = col.querySelectorAll(".wt-tp-i");
    for (var i = 0; i < items.length; i++) {
      var on = parseInt(items[i].getAttribute("data-v"), 10) === val;
      if (on) items[i].classList.add("on"); else items[i].classList.remove("on");
    }
  }
  function paint() {
    hEl.textContent = pad(h); mEl.textContent = pad(m);
    mark(colH, h); mark(colM, m);
    var cs = chipsEl.children, cur = pad(h) + ":" + pad(m);
    for (var i = 0; i < cs.length; i++) {
      if (cs[i].getAttribute("data-t") === cur) cs[i].classList.add("on"); else cs[i].classList.remove("on");
    }
  }

  function open(input) {
    build();
    curInput = input || null;
    var v = (input && input.value) || "";
    var mm = /^(\d{1,2}):(\d{1,2})/.exec(v);
    h = mm ? Math.max(0, Math.min(23, parseInt(mm[1], 10))) : 8;
    m = mm ? Math.max(0, Math.min(59, parseInt(mm[2], 10))) : 0;
    mask.classList.add("on");
    /* 显示后立即定位 + 绘制；再在下一帧补一次（防止部分 WebView 首帧布局未落定导致 scrollTop 被重置） */
    scrollToSel(); paint();
    requestAnimationFrame(function () { scrollToSel(); paint(); });
  }

  function close() {
    if (mask) mask.classList.remove("on");
    curInput = null;
  }

  function commit() {
    var inp = curInput;
    if (inp) {
      var val = pad(h) + ":" + pad(m);
      try {
        inp.value = val;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        inp.dispatchEvent(new Event("change", { bubbles: true }));
      } catch (e) { sil("tp.commit", e); }
    }
    close();
  }

  /* 把所有 time 输入框改成 readonly：点它不再弹系统原生表盘，改由我们接管 */
  function prep(inp) {
    if (!inp || inp.tagName !== "INPUT" || inp.type !== "time") return;
    if (inp.disabled) return;
    if (!inp.readOnly) inp.readOnly = true;
    inp.setAttribute("data-wt-tp", "1");
  }
  function scan() {
    var l = document.querySelectorAll('input[type="time"]');
    for (var i = 0; i < l.length; i++) prep(l[i]);
  }

  /* 捕获阶段拦截点击：先阻止默认（原生弹窗），再弹自绘弹层 */
  document.addEventListener("click", function (ev) {
    var t = ev.target;
    if (!t || !t.matches || !t.matches('input[type="time"]')) return;
    if (t.disabled) return;
    prep(t);
    ev.preventDefault();
    open(t);
    /* v1.1.384：立刻 blur，别让 readonly 输入框留在聚焦态（否则输入框上还挂着焦点描边） */
    try { t.blur(); } catch (eB) {}
  }, true);
  /* 键盘聚焦（外接键盘 / Tab）也接管 */
  document.addEventListener("focusin", function (ev) {
    var t = ev.target;
    if (!t || !t.matches || !t.matches('input[type="time"]') || t.disabled) return;
    prep(t);
    if (!mask || !mask.classList.contains("on")) open(t);
  });
  document.addEventListener("keydown", function (ev) {
    var t = ev.target;
    if (!t || !t.matches || !t.matches('input[type="time"]')) return;
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(t); }
    if (ev.key === "Escape") close();
  });

  /* 新插入的时间输入框（弹窗 / 班次行是动态生成的）也标记 readonly */
  try {
    if (window.MutationObserver) {
      var mo = new MutationObserver(function () { scan(); });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  } catch (e) { sil("tp.mo", e); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan); else scan();
})();
</script>
</body>
</html>