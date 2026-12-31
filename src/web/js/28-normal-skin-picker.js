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
</body>
</html>