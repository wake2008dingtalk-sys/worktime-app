/* ===================== 纯函数 ===================== */
const EARTH_R = 6371000;
function haversine(lat1, lng1, lat2, lng2) {
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR, dLng = (lng2 - lng1) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(a));
}
function dateKey(d) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}
function parseDateKey(s) {
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setHours(0, 0, 0, 0);
  return dt;
}
function fmtDur(min) {
  min = Math.max(0, Math.round(min));
  if (min < 60) return min + "分钟";
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h}小时${m}分` : `${h}小时`;
}
function fmtDurShort(min) {
  min = Math.max(0, Math.round(min));
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}
function fmtTime(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
function fmtClock(ts) {
  const d = new Date(ts);
  return `${fmtTime(ts)}:${String(d.getSeconds()).padStart(2, "0")}`;
}
/* v1.1.354：普通区自定义确认弹窗（跟随主题，返回 Promise<boolean>；节点缺失回落原生 confirm） */
var _wtConfirmResolve = null;
function wtConfirmBox(msg, opts) {
  opts = opts || {};
  return new Promise(function (resolve) {
    try {
      if (typeof document === "undefined") { resolve(window.confirm(msg)); return; }
      var mask = document.getElementById("wt-confirm-mask");
      if (!mask) { resolve(window.confirm(msg)); return; }
      var t = document.getElementById("wt-confirm-title");
      var m = document.getElementById("wt-confirm-msg");
      var ic = document.getElementById("wt-confirm-ic");
      var okb = document.getElementById("wt-confirm-ok");
      var ckb = document.getElementById("wt-confirm-cancel");
      if (t) t.textContent = opts.title || "确认";
      if (m) m.textContent = String(msg == null ? "" : msg);
      if (ic) ic.className = "wt-confirm-ic" + (opts.danger ? " danger" : "");
      if (okb) { okb.textContent = opts.ok || "确定"; okb.className = "fbtn primary wt-confirm-ok" + (opts.danger ? " danger" : ""); }
      if (ckb) ckb.textContent = opts.cancel || "取消";
      _wtConfirmResolve = resolve;
      mask.classList.add("on");
    } catch (e) { resolve(window.confirm(msg)); }
  });
}
function wtConfirmClose(val) {
  if (typeof document !== "undefined") {
    var mask = document.getElementById("wt-confirm-mask");
    if (mask) mask.classList.remove("on");
  }
  var r = _wtConfirmResolve; _wtConfirmResolve = null;
  if (r) r(!!val);
}
(function () {
  if (typeof document === "undefined") return;
  var mask = document.getElementById("wt-confirm-mask");
  if (!mask || mask.__wtConfirmBound) return;
  mask.__wtConfirmBound = 1;
  var ok = document.getElementById("wt-confirm-ok"), cancel = document.getElementById("wt-confirm-cancel");
  if (ok) ok.addEventListener("click", function () { wtConfirmClose(true); });
  if (cancel) cancel.addEventListener("click", function () { wtConfirmClose(false); });
  mask.addEventListener("click", function (e) { if (e.target === mask) wtConfirmClose(false); });
})();
