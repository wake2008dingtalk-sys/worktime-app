<script>
/* ===================== 日志器（v110：华为规范——生产代码不经裸console输出） ===================== */
// debug 级生产静默；warn/error 保留运行排障通道，经统一出口间接调用
let _c = window.console;
/* v1.1.187：补上 info —— 之前只有 debug/warn/error，而有 4 处代码在调 Logger.info。
   后果极其严重：v1.1.185 把 applyFenceViewLock() 插到 initBMapNow 里、
   在 anchorWorkLayer() 之前，它最后一行 Logger.info 抛 TypeError →
   整个 try 块中断 → 围栏层从未创建 → 地图上圈/三角/扇面全无（底图看着也像挂了）。
   教训：日志调用也是代码，接口不存在一样会炸，而且炸在建图关键路径上。 */
let Logger = {
  debug: function() {},
  info: function() {
    if (!_c) return;
    const f = _c.info || _c.log;
    if (f) f.apply(_c, arguments);
  },
  warn: function() { if (_c) _c.warn.apply(_c, arguments); },
  error: function() { if (_c) _c.error.apply(_c, arguments); }
};

/* v1.1.219：写链路的「出口」。
   体检量过：catch(e){} 共 129 处，其中 16 处就贴着写存储 / 写库 / 同步这一行，
   写失败时用户只看到「点了没反应」，重启后数据又回到旧值。
   这里只记录证据，不改控制流、不弹 toast —— 写一条设置失败不该打断用户正在做的事；
   真正必须让用户知道的（打记录失败）由调用方看返回值再 toast（saveDB 的样板）。
   观测：控制台 `__wtSilent()` 取最近 20 条。 */
const _SILENT_RING = [];
function _silent(tag, e) {
  try {
    const msg = (e && (e.message || e.errMsg)) || String(e || "unknown");
    _SILENT_RING.push({ tag: tag, msg: msg, at: Date.now() });
    if (_SILENT_RING.length > 20) _SILENT_RING.shift();
    window._lastSilent = _SILENT_RING[_SILENT_RING.length - 1];
    Logger.warn("[silent] " + tag + " :: " + msg);
  } catch (_) {}
}
window.__wtSilent = function () { return _SILENT_RING.slice(); };

/* ===== v1.1.375：网络防火墙 =====
   只放行 WorkTime 功能必要的域名，其余 http/https 请求一律拦截（防追踪、防恶意脚本偷偷联网）。
   相对 URL / data: / blob: / intent: 等非 http(s) 协议放行，不误伤。 */
const NET_ALLOWLIST = [
  "api.bigdatacloud.net", "api.github.com", "api.ipify.org",
  "api.map.baidu.com", "cdn.jsdelivr.net", "ghfast.top",
  "gh-proxy.com", "github.com", "lbsyun.baidu.com",
  "nominatim.openstreetmap.org", "open.bigmodel.cn",
  "raw.githubusercontent.com", "tcb.cloud.tencent.com",
  "tcloudbasegateway.com", "tencentcloudapi.com",
  "wake2008dingtalk-sys.github.io", "www.baidu.com"
];
function netAllowed(url) {
  try {
    const u = String(url || "");
    if (!/^https?:\/\//i.test(u)) return true;
    /* v1.1.377：host 提取必须把 / ? # 都当边界——否则带查询串但无路径的 URL（如 api.ipify.org?format=json）
       会把 ?format=json 一并算进 host，导致白名单误判拦截。 */
    const host = u.replace(/^https?:\/\//i, "").split(/[/?#]/)[0].split(":")[0].toLowerCase();
    for (let i = 0; i < NET_ALLOWLIST.length; i++) {
      const a = NET_ALLOWLIST[i];
      if (host === a || host.endsWith("." + a)) return true;
    }
    return false;
  } catch (e) { return true; }
}
if (typeof window.fetch === "function") {
  const _origFetch = window.fetch;
  window.fetch = function (url, opts) {
    if (!netAllowed(url)) {
      Logger.warn("[防火墙] 拦截非白名单请求:", String(url).slice(0, 120));
      return Promise.reject(new Error("网络请求被防火墙拦截"));
    }
    return _origFetch.apply(this, arguments);
  };
}

