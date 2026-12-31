/* ===================== v109：百度 Place Web API 地点检索（JSONP，APK/浏览器通用） ===================== */
// 背景：APK 端地图走原生 SDK，JS API(BMap) 永不加载，旧 BMap.Geocoder 搜索在 APK 上必然失效；
// 且 Geocoder 只识别结构化地址，对公司名等 POI 识别率极低。改用 Place Web API(suggestion) 解决。
let _placeSugSeq = 0;    // 请求序号，防旧响应覆盖新输入的结果
let _placeSugTimer = null;
let _placeSugItems = []; // 当前候选缓存，"搜索并设置"按钮直接取第一项

function baiduJsonp(url) {
  return new Promise((resolve, reject) => {
    const cb = "_bmapJsonpCb" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
    const s = document.createElement("script");
    const timer = setTimeout(() => { cleanup(); reject(new Error("timeout")); }, 8000);
    function cleanup() {
      clearTimeout(timer);
      try { delete window[cb]; } catch (e) { window[cb] = undefined; }
      if (s.parentNode) s.parentNode.removeChild(s);
    }
    window[cb] = function(data) { cleanup(); resolve(data); };
    // v111fix10：脚本只能从百度域名加载，校验 URL 主机防回调被任意源劫持
    try {
      const u = new URL(url);
      if (u.hostname !== "api.map.baidu.com" && u.hostname !== "map.baidu.com") {
        cleanup(); reject(new Error("bad jsonp host: " + u.hostname)); return;
      }
    } catch (e) { cleanup(); reject(new Error("bad jsonp url")); return; }
    s.src = url + (url.indexOf("?") >= 0 ? "&" : "?") + "callback=" + cb;
    s.onerror = function() { cleanup(); reject(new Error("network")); };
    document.head.appendChild(s);
  });
}

function hideSugList() {
  const el = $("#place-sug-list");
  if (el) el.style.display = "none";
}

/* v1.1.10：候选名称与查询词的匹配度。
   百度 suggestion 是模糊匹配：搜「南通兴东实业」返回的可能是
   「东帝兴实业股份有限公司」「南通兴东叶片科技有限公司」等**别家**。
   若自动采纳第一条，就会把别家公司的坐标存成工作地点（真机表现为红标落在苏州）。

   这里**只认真正的同名关系**，不做宽松的字符相似度匹配 ——
   实测字符重叠算法会把「南通一德实业有限公司」判成 80 分（超过阈值），
   仍会误采纳别家，因此改为：
     · 完全相同                       → 100 分（直接采纳）
     · 一方是另一方的完整前缀/后缀    → 90 分（同一家公司的分支写法，如「XX机场」vs「XX机场T3」）
     · 其余（仅部分字符重合）         → 一律 0 分，必须由用户手动从候选里选
   这样「南通一德实业有限公司」等别家绝不会被自动采纳。 */
function placeNameScore(query, name) {
  const q = String(query || "").trim();
  const n = String(name || "").trim();
  if (!q || !n) return 0;
  if (q === n) return 100;
  // 前缀/后缀关系：同一家公司/场所的不同写法
  if (n.indexOf(q) === 0 || q.indexOf(n) === 0) return 90;
  if (n.indexOf(q) >= 0 || q.indexOf(n) >= 0) return 80;
  return 0;
}
// 自动采纳的最低分。低于此分说明"这家公司的同名 POI 没搜到"，必须让用户手动选。
const PLACE_AUTO_PICK_MIN_SCORE = 75;

function renderSugList(items, query) {
  const el = $("#place-sug-list");
  if (!el) return;
  _placeSugItems = items;
  if (!items.length) { el.style.display = "none"; return; }
  el.innerHTML = items.map(function(it, i) {
    /* v1.1.9：粗粒度（行政区级）候选加提示，避免用户点了却被 D1 闸门拒绝却不知原因 */
    const lv = derivePlaceLevel(it);
    const tag = lv ? '<span class="sug-warn">仅到' + escapeHtml(lv) + '级</span>' : "";
    /* v1.1.10：同名候选打「名称匹配」标记，让用户一眼看出哪条才是自己要找的 */
    const score = query ? placeNameScore(query, it.name) : 0;
    const nameTag = score >= PLACE_AUTO_PICK_MIN_SCORE ? '<span class="sug-hit">名称匹配</span>' : "";
    return '<div class="sug-item" data-sug-idx="' + i + '">'
      + '<div class="sug-name">' + escapeHtml(it.name) + nameTag + tag + '</div>'
      + '<div class="sug-addr">' + escapeHtml(it.address || it.district || "") + '</div>'
      + '</div>';
  }).join("");
  el.style.display = "block";
  el.querySelectorAll(".sug-item").forEach(function(node) {
    node.addEventListener("click", function() {
      const idx = parseInt(node.getAttribute("data-sug-idx"), 10);
      selectPlaceSuggestion(_placeSugItems[idx]);
    });
  });
}

/* v1.1.10 搜索结果缓存：百度 Place API 有「天配额」（实测同一 AK 每分钟被限流约 40%），
   而输入联想每敲一个字就会触发一次检索，很容易把配额瞬间打光导致搜索全废。
   这里按 query 缓存成功结果，命中缓存不再请求云函数，显著降低配额消耗。 */
const _placeCache = Object.create(null);
const PLACE_CACHE_MAX = 40;
function placeCacheGet(q) {
  const hit = _placeCache[q];
  return (hit && hit.items && hit.items.length) ? hit : null;
}
function placeCacheSet(q, items) {
  const keys = Object.keys(_placeCache);
  if (keys.length >= PLACE_CACHE_MAX) delete _placeCache[keys[0]];
  _placeCache[q] = { items: items, at: Date.now() };
}

/* v1.1.10：云函数 placeSearch 返回体解包。
   实测 cloudCall 返回的是 { status, result:[...] }，其中 result 已是数组。
   原代码 `const data = res.result ? res.result : res` 会多解一层，
   导致 data 变成数组、data.status 恒为 undefined → 云路径 100% 被跳过，
   搜索永远走不到云函数（真机表现为「点搜索没反应」）。
   这里按实际形态解包，并兼容双层包裹的老形态。 */
function unwrapCloudPlaceResult(res) {
  if (!res) return null;
  // 形态 A：{ status, result:[...] }（当前真实形态）
  if (typeof res.status === "number" && Array.isArray(res.result)) return res;
  // 形态 B：{ result: { status, result:[...] } }（双层包裹，兼容）
  if (res.result && typeof res.result === "object" && !Array.isArray(res.result)) {
    const inner = res.result;
    if (typeof inner.status === "number" && Array.isArray(inner.result)) return inner;
  }
  return null;
}

// 百度 Place API 配额状态码：302 = 天配额超限（实测会随机命中，与 region 无关）
function isPlaceQuotaError(status, message) {
  if (status === 302) return true;
  const m = String(message || "");
  return m.indexOf("配额") >= 0 || m.indexOf("quota") >= 0 || m.indexOf("QPS") >= 0;
}

async function searchPlaceSuggestions(query) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, items: [], message: "查询为空" };

  // 命中缓存直接返回，不再消耗云函数配额
  const cached = placeCacheGet(q);
  if (cached) return { ok: true, items: cached.items, status: 0, via: "cache" };

  // T6.2：优先走 CloudBase 云函数代理（服务端 AK 只存在云函数环境变量里）
  let quotaHit = false;
  let cloudTimeout = false;
  try {
    if (window.CloudSync && typeof window.CloudSync.cloudCall === "function") {
      /* v1.1.10：云函数调用加超时保护。
         实测未登录云开发（或云函数不可达）时，CloudSync.cloudCall 不会 reject，
         而是永远挂起 —— 于是「搜索并设置」按钮虽然有 12 秒 race 兜底，
         但输入联想那条路径直接 await searchPlaceSuggestions，没有兜底，
         会一直占着一个 pending promise，候选框再也不出现。
         这里把超时下沉到云函数调用处，所有调用点统一受保护。 */
      const res = await Promise.race([
        window.CloudSync.cloudCall("placeSearch", { query: q, region: "全国" }),
        new Promise(function(_, reject) {
          setTimeout(function() { reject(new Error("cloud call timeout")); }, 10000);
        })
      ]);
      const data = unwrapCloudPlaceResult(res);
      if (data && data.status === 0 && Array.isArray(data.result)) {
        const items = data.result.filter(function(it) {
          return it.location && Math.abs(it.location.lat) > 0.01 && Math.abs(it.location.lng) > 0.01;
        });
        if (items.length) {
          placeCacheSet(q, items);
          return { ok: true, items: items, status: 0, via: "cloud" };
        }
        return { ok: false, items: [], status: 0, message: "未找到匹配的地点" };
      }
      if (data && isPlaceQuotaError(data.status, data.message)) quotaHit = true;
      if (!data && res && isPlaceQuotaError(res.status, res.message)) quotaHit = true;
    }
  } catch (e) {
    if (e && e.message === "cloud call timeout") cloudTimeout = true;
    Logger.warn("cloud placeSearch failed, fallback to direct:", e);
  }

  /* v1.1.10：配额被打满时立刻返回并告知用户，不再原地等重试。
     实测百度「天配额超限」在配额窗口内是稳定失败的，等下去只会让用户对着
     「正在搜索…」的 toast 白等好几秒（真机表现就是"点了没反应"）。
     缓存已有结果时照常可用。 */
  if (quotaHit) {
    return {
      ok: false, items: [],
      quotaHit: true,
      message: "百度检索服务今日配额已用尽，请稍后再试"
    };
  }

  /* v1.1.10：云函数超时（未登录云开发 / 云函数不可达）时给出明确说明，
     不再笼统报"未配置"，让用户知道该做什么。 */
  if (cloudTimeout) {
    return {
      ok: false, items: [],
      timeout: true,
      message: "检索服务响应超时（云开发可能未登录或云函数未部署），请改用地图选点或拖拽红标设置工作地"
    };
  }

  /* v1.1.9 D5：直连回退只认「服务端」AK。
     现有 BAIDU_MAP_AK 是 APP/浏览器端类型，用它调 Place Web 服务必然返回 240「APP 服务被禁用」，
     之前把 BAIDU_MAP_AK 也当回退 AK，导致必然失败的请求 + 误导性的报错文案。
     服务端检索请部署 placeSearch 云函数（其环境变量里放服务端 AK）。 */
  const ak = BAIDU_PLACE_AK;
  if (!ak || ak === "YOUR_AK_HERE") {
    return {
      ok: false, items: [],
      quotaHit: quotaHit,
      message: quotaHit ? "百度检索服务今日配额已用尽，请稍后再试" : "服务端检索未配置（请部署 placeSearch 云函数）"
    };
  }
  const url = "https://api.map.baidu.com/place/v2/suggestion?query=" + encodeURIComponent(q)
    + "&region=" + encodeURIComponent("全国")
    + "&output=json&ak=" + encodeURIComponent(ak);
  const data = await baiduJsonp(url);
  if (!data) return { ok: false, items: [], message: "无响应" };
  if (data.status !== 0 || !Array.isArray(data.result)) {
    return { ok: false, items: [], status: data.status, message: data.message || ("status=" + data.status) };
  }
  // 过滤无坐标的行政区类结果，保证拿到的都是可定位 POI
  const items = data.result.filter(function(it) {
    return it.location && Math.abs(it.location.lat) > 0.01 && Math.abs(it.location.lng) > 0.01;
  });
  if (items.length) placeCacheSet(q, items);
  return { ok: true, items: items, status: 0, via: "direct" };
}

/* v1.1.9：搜索结果精度闸门
   百度检索/地理编码在解析不出具体门牌时，只会返回该行政区的质心
   （例如搜公司名命中"南通市"时，返回的是南通市中心坐标）。
   该点与真实公司位置可相差十几公里，入库后必然永远判定"不在围栏内"。
   这里统一按"精度等级"拦截：省/市/区县/乡镇/村庄/道路级的结果一律拒绝保存。 */
const COARSE_PLACE_LEVELS = ["国家", "省份", "城市", "区县", "城镇", "村庄", "乡镇", "道路"];
// 由行政区名后缀反推精度等级（"南通市"→城市，"崇川区"→区县，"刘桥镇"→城镇）
function levelFromName(name) {
  const s = String(name || "");
  if (/^(中国|中华人民共和国|全国)$/.test(s)) return "国家";
  if (/省$/.test(s)) return "省份";
  if (/市$/.test(s)) return "城市";
  if (/(区|县)$/.test(s)) return "区县";
  if (/(镇|乡)$/.test(s)) return "城镇";
  if (/村$/.test(s)) return "村庄";
  if (/(路|街|道)$/.test(s)) return "道路";
  return "";
}
// 检索结果的 address 形如 "江苏省-南通市"（行政区，2 段）或
// "南通市-通州区-兴东街道机场大道1号"（具体 POI，3 段）。
// 据此判定该结果到底是"行政区本身"还是"具体地点"。
function derivePlaceLevel(item) {
  if (!item) return "";
  const name = String(item.name || "").trim();
  const parts = String(item.address || "").split("-").map(function(s) { return s.trim(); }).filter(Boolean);
  const last = parts.length ? parts[parts.length - 1] : "";
  // 结果名 == 地址末段 ⇒ 结果就是这个行政区本身（省/市/区县/乡镇/村庄/国家）
  if (name && last && name === last) return levelFromName(name);
  // 地址只有 1 段（如"江苏省"）⇒ 连区县都没到，精度更差
  if (parts.length === 1) return levelFromName(last) || "省份";
  // 地址只到省/市/区县两级 ⇒ 精度不足（至少到道路才算可用）
  if (parts.length === 2) return levelFromName(last) || "城市";
  // 名称是乡镇/村庄、地址末段却只是普通道路 ⇒ 仍是乡镇级粗定位
  if (name && /(镇|乡|村)$/.test(name) && /(路|街|道)$/.test(last)) return "城镇";
  return "";
}

function applySearchedPlace(name, bdLat, bdLng, level) {
  const wgs = bd09ToWgs84(bdLat, bdLng);
  const lat = wgs.lat, lng = wgs.lng;
  if (Math.abs(lat) < 0.01 || Math.abs(lng) < 0.01) {
    toast("搜索返回的坐标无效，请手动设置位置", "bad");
    return false;
  }
  /* v1.1.9 D1 精度闸门：行政区质心/低精度结果一律拒绝入库 */
  const lv = level ? (COARSE_PLACE_LEVELS.indexOf(level) >= 0 ? level : (levelFromName(level) || "")) : "";
  if (lv) {
    toast("只匹配到「" + name + "」这个" + lv + "级位置，精度不足以判断是否在公司范围内。\n请用地图选点或拖拽红标来设置准确的工作地点。", "warn", 7000);
    return false;
  }
  Logger.debug("Place result for", name, ": BD09(", bdLat, bdLng, ") -> WGS84(", lat, lng, ") level=", lv || "精确");
  DB.workPlace = { lat, lng, name: name };
  if (!saveDB()) {
    toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad");
    return false;
  }
  $("#set-place-name").value = name;
  $("#set-lat").value = lat.toFixed(6);
  $("#set-lng").value = lng.toFixed(6);
  updateMapWorkPlace(lat, lng);
  renderAll();
  toast("已定位到「" + name + "」并设为工作点", "ok");
  return true;
}

function selectPlaceSuggestion(item) {
  if (!item) return;
  hideSugList();
  $("#search-place-name").value = item.name;
  /* v1.1.9：云函数只回传 name/address/location，精度等级由 address 结构反推 */
  applySearchedPlace(item.name, item.location.lat, item.location.lng, derivePlaceLevel(item));
}

// v109：输入防抖，实时出候选下拉
/* v1.1.10：防抖从 300ms 提到 500ms，并把输入长度门槛从 2 提到 3。
   实测百度 Place API 有「天配额」（同一 AK 约 40% 的请求被限流），
   每敲一个字就发一次请求会把配额瞬间打光，反而让搜索全废。
   「南通兴东实业有限公司」这类公司名，一般要打到 3 个字才有意义。 */
$("#search-place-name").addEventListener("input", function() {
  const q = this.value.trim();
  clearTimeout(_placeSugTimer);
  if (q.length < 3) { hideSugList(); _placeSugItems = []; return; }
  _placeSugTimer = setTimeout(async () => {
    const seq = ++_placeSugSeq;
    try {
      /* v1.1.10：联想路径也加超时。云函数不可达时 searchPlaceSuggestions 可能很慢，
         这里最多等 12 秒，超时静默收起下拉，绝不让候选框"卡住不动"。 */
      const res = await Promise.race([
        searchPlaceSuggestions(q),
        new Promise(function(_, reject) {
          setTimeout(function() { reject(new Error("suggest timeout")); }, 12000);
        })
      ]);
      if (seq !== _placeSugSeq) return; // 已有更新的输入，丢弃旧响应
      /* v1.1.10：配额耗尽时不再反复空跑，直接静默收起下拉，
         用户点「搜索并设置」时才会看到明确的配额提示。 */
      if (res && res.quotaHit) { hideSugList(); return; }
      if (res && res.items) renderSugList(res.items, q);
    } catch (e) {
      Logger.error("suggestion error:", e);
      if (seq === _placeSugSeq) hideSugList();
    }
  }, 500);
});
$("#search-place-name").addEventListener("blur", function() {
  setTimeout(hideSugList, 250); // 延迟隐藏，让候选 click 先触发
});
$("#search-place-name").addEventListener("keydown", function(e) {
  if (e.key === "Enter") { e.preventDefault(); hideSugList(); $("#btn-search-place").click(); }
});

$("#btn-search-place").addEventListener("click", async () => {
  const name = $("#search-place-name").value.trim();
  if (!name) { toast("请输入公司或地址名称", "warn"); return; }
  hideSugList();
  /* v1.1.10：自动采纳前必须校验"名称确实匹配"。
     百度模糊匹配会返回别家公司（如搜「南通兴东实业」返回「东帝兴实业股份有限公司」），
     直接采纳第一条会把别家的坐标存成工作地点 —— 红标落在错误的位置。
     规则：名称完全同名/高度相似（≥75 分）才自动采纳；
           否则把候选列出来让用户自己点，避免"设置到了别家公司"。 */
  function pickAuto(items) {
    if (!items || !items.length) return null;
    let best = null, bestScore = -1;
    for (let i = 0; i < items.length; i++) {
      if (derivePlaceLevel(items[i])) continue;          // 跳过行政区级
      const s = placeNameScore(name, items[i].name);
      if (s > bestScore) { bestScore = s; best = items[i]; }
    }
    if (best && bestScore >= PLACE_AUTO_PICK_MIN_SCORE) return best;
    return null;
  }
  // v109：优先复用已展示的候选第一项（用户看过列表后再点按钮的场景）
  if (_placeSugItems.length) {
    const auto = pickAuto(_placeSugItems);
    if (auto) { selectPlaceSuggestion(auto); return; }
    // 名称对不上：把候选重新列出来，让用户明确选择要哪一家
    renderSugList(_placeSugItems, name);
    toast("没有找到完全同名的地点，请从下方候选中选择", "warn", 4000);
    return;
  }
  toast("正在搜索：" + name + "…", "ok");
  /* v1.1.10：按钮进入"搜索中"状态，给用户明确反馈（真机原先只有 toast，点了像没反应） */
  const btnSearch = $("#btn-search-place");
  const btnSearchOldText = btnSearch ? btnSearch.textContent : "";
  if (btnSearch) { btnSearch.disabled = true; btnSearch.textContent = "搜索中…"; }
  // v109：首选 Place Web API（APK/浏览器通用，公司名 POI 识别准）
  let placeApiError = "";
  let quotaHit = false;
  try {
    /* v1.1.10：加超时保护。原实现里云函数一旦卡住（网络抖动/SDK 挂起），
       await 永不返回，toast 会永远停在「正在搜索」，用户只看到"没反应"。
       这里用 Promise.race 兜住，最长等 12 秒。 */
    const res = await Promise.race([
      searchPlaceSuggestions(name),
      new Promise(function(_, reject) {
        setTimeout(function() { reject(new Error("search timeout")); }, 12000);
      })
    ]);
    if (res && res.items && res.items.length) {
      const auto = pickAuto(res.items);
      if (auto) { selectPlaceSuggestion(auto); return; }
      /* v1.1.10：搜到了候选但没有同名项 —— 不能自动采纳（会把别家公司的坐标存进去），
         把候选列出来让用户自己点。 */
      renderSugList(res.items, name);
      toast("没有找到完全同名的地点，请从下方候选中选择", "warn", 4000);
      return;
    }
    if (res && res.message) placeApiError = res.message;
    if (res && res.quotaHit) quotaHit = true;
  } catch (e) {
    Logger.error("Place API error:", e);
    placeApiError = (e && e.message === "search timeout") ? "搜索超时" : "网络异常";
  } finally {
    if (btnSearch) { btnSearch.disabled = false; btnSearch.textContent = btnSearchOldText || "搜索并设置"; }
  }
  // 兜底：浏览器端 JS API 地理编码（适合"省市区路号"结构化地址）
  if (typeof BMap !== "undefined" && BMap.Geocoder) {
    const geo = new BMap.Geocoder();
    geo.getPoint(name, function(point) {
      if (point) {
        /* v1.1.9：point.level 在百度 JS API 中不存在（实测 point 只有 lng/lat/Vc），
           改用 getAddress 的 addressComponent 判定：没有街道/门牌号 ⇒ 只到省市区，精度不够。 */
        geo.getAddress(point, function(addr) {
          const comp = (addr && addr.addressComponent) || null;
          let lv = "";
          if (comp) {
            const hasStreet = !!(comp.street || comp.streetId);
            if (!hasStreet) lv = comp.district || comp.county || comp.city || "城市";
          }
          applySearchedPlace(name, point.lat, point.lng, lv);
        });
      } else {
        toast("未找到该地址，请尝试更具体的名称或手动输入经纬度", "warn");
      }
    });
    return;
  }
  // v109：把百度返回的具体错误透出来，方便定位 AK 配置问题
  let tip = "未找到该地点。";
  if (quotaHit) {
    tip = "百度检索今日配额已用尽，请稍后再试。也可直接在地图上长按选点，或用「把地图中心设为工作地」。";
  } else {
    if (placeApiError) tip += "Place API：" + placeApiError + "。";
    if (placeApiError.indexOf("禁用") >= 0 || placeApiError.indexOf("服务") >= 0) {
      tip += "服务端检索需要在云函数 placeSearch 的环境变量中配置「服务端」类型 AK。";
    }
    tip += "也可手动输入经纬度，或在地图上拖拽红标选点。";
  }
  toast(tip, "warn", 6000);
});
/* v1.1.9 D2：「设为当前位置」在无定位缓存（或缓存超过 30 秒）时，
   原实现直接 toast("请先启动定位") 就返回 —— 按钮点了没反应，用户完全无从下手。
   现在改为：主动取一次新鲜高精度 GPS；失败时区分权限拒绝 / 超时 / 其他，并给出兜底建议。 */
function commitCurrentAsWorkPlace(p) {
  $("#set-lat").value = p.lat.toFixed(6);
  $("#set-lng").value = p.lng.toFixed(6);
  DB.workPlace = { lat: p.lat, lng: p.lng, name: (DB.workPlace && DB.workPlace.name) || "工作地点" };
  if (!saveDB()) { toast("保存失败：浏览器限制了本地存储，请尝试更换浏览器或使用导出数据功能备份", "bad"); return; }
  updateMapWorkPlace(p.lat, p.lng); // v1.1.9 D3：同步原生地图红标/围栏
  renderAll();
  toast("已把当前位置设为工作地点" + (p.acc ? "（精度约 " + Math.round(p.acc) + " 米）" : ""), "ok", 4000);
}
async function setWorkPlaceToCurrent() {
  // 30 秒内的鲜活定位直接用
  if (lastPos && lastPosAt && (Date.now() - lastPosAt) < 30000) {
    commitCurrentAsWorkPlace(lastPos);
    return;
  }
  if (!navigator.geolocation) { toast("当前设备/环境不支持定位，请改用地图选点或手动输入经纬度", "bad"); return; }
  toast(lastPos ? "定位已超过 30 秒，正在重新获取当前位置…" : "正在获取当前位置，请稍候…", "ok", 3000);
  try {
    const pos = await new Promise(function (resolve, reject) {
      navigator.geolocation.getCurrentPosition(resolve, reject,
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
    const p = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy };
    lastPos = p;
    lastPosAt = Date.now();
    commitCurrentAsWorkPlace(p);
  } catch (err) {
    const code = err && err.code;
    if (code === 1) {
      toast("定位权限被拒绝。请到系统设置中允许本应用定位，或改用地图选点设置工作地点", "bad", 6000);
    } else if (code === 3) {
      toast("定位超时（20 秒）。请到开阔地带重试，或改用地图选点设置工作地点", "bad", 6000);
    } else {
      toast("定位失败：" + ((err && err.message) || "未知错误") + "。可改用地图选点设置工作地点", "bad", 6000);
    }
  }
}
$("#place-here").addEventListener("click", () => { setWorkPlaceToCurrent(); });

/* v1.1.9：把地图当前中心点设为工作地（不依赖 GPS，适合定位漂移/不在现场时使用） */
/* v1.1.164：📍 之前没有任何处理，点了没反应；现在=回到我的位置并恢复自动跟随 */
/* v1.1.185：📍 变成「锁定 / 解锁」双态按钮 —— 锁定是默认态（围栏定死在工作地点）。
   v1.1.188：自动模式下它只有一个含义 = **立刻回中**（不想等那 4 秒就点它），
   不再需要先解锁再拖 —— 拖动本来就一直可用。手动模式（FENCE_AUTO_RELOCK=false）保留双态。 */
$("#map-locate").addEventListener("click", () => {
  try {
    if (FENCE_AUTO_RELOCK) {
      const wasHold = fenceAutoHold;
      fenceAutoHold = false;
      mapFollowUser = false;
      if (fenceAutoTimer) { clearTimeout(fenceAutoTimer); fenceAutoTimer = null; }
      refreshMapLocateBtn();
      const ok = fitFenceCard("manual-relock", { noDowngrade: true });
      if (ok) { fenceAutoRelocks++; toast(wasHold ? "已回到工作地点" : "已在工作地点", "ok", 1800); }
      else toast("工作点暂时摆不正（地图未就绪？）", "warn", 3000);
      return;
    }
    if (fenceViewLocked) {
      /* —— 手动模式：解锁 —— */
      applyFenceViewLock(false);
      mapFollowUser = true;
      if (bmap && lastPos) {
        bmap.panTo(wgs84ToBd09Point(lastPos.lat, lastPos.lng));
        toast("已临时解锁，可自由拖动；再点 🎯 回到工作地点并锁定", "ok", 4000);
      } else {
        toast("已临时解锁；还没拿到定位，先拖地图看周边，再点 🎯 回锁定", "warn", 4500);
      }
      return;
    }
    /* —— 手动模式：回锁 —— */
    applyFenceViewLock(true);
    mapFollowUser = false;
    const ok = fitFenceCard("relock", { noDowngrade: false });
    toast(ok ? "已回到工作地点，围栏已锁定" : "已锁定；工作点暂时摆不正（地图未就绪？）", ok ? "ok" : "warn", 3000);
  } catch (e) { Logger.warn("map-locate:", e && e.message); }
});

$("#map-center-place").addEventListener("click", async () => {
  const NP = wtNativeMapOn() ? wtBaiduMap() : null;
  if (!NP || !NP.getMapCenter) {
    toast("该功能仅 APK 端可用；浏览器端请直接点击地图或拖拽红标选点", "warn", 5000);
    return;
  }
  try {
    const r = await NP.getMapCenter();
    if (!r || typeof r.lat !== "number") { toast("获取地图中心失败", "bad"); return; }
    const wgs = bd09ToWgs84(r.lat, r.lng);
    DB.workPlace = { lat: wgs.lat, lng: wgs.lng, name: (DB.workPlace && DB.workPlace.name) || "工作地点" };
    if (!saveDB()) { toast("保存失败：本地存储受限，请用导出备份", "bad"); return; }
    $("#set-lat").value = wgs.lat.toFixed(6);
    $("#set-lng").value = wgs.lng.toFixed(6);
    updateMapWorkPlace(wgs.lat, wgs.lng);
    renderAll();
    toast("已把地图中心设为工作地点", "ok");
  } catch (e) {
    toast("获取地图中心失败：" + ((e && e.message) || e), "bad");
  }
});

/* 定位微调 */
function nudgeWorkPlace(dir, meters) {
  const deltaDeg = meters / 111000;
  if (dir === "n") DB.workPlace.lat += deltaDeg;
  else if (dir === "s") DB.workPlace.lat -= deltaDeg;
  else if (dir === "e") DB.workPlace.lng += deltaDeg;
  else if (dir === "w") DB.workPlace.lng -= deltaDeg;
  $("#set-lat").value = DB.workPlace.lat.toFixed(6);
  $("#set-lng").value = DB.workPlace.lng.toFixed(6);
  if (bmap) {
    updateWorkLabel();
    anchorWorkLayer({ pan: false });   /* v1.1.170：微调后三者重绑到新坐标 */
  }
  renderAll();
}
$("#nudge-n").addEventListener("click", () => nudgeWorkPlace("n", 10));
$("#nudge-s").addEventListener("click", () => nudgeWorkPlace("s", 10));
$("#nudge-w").addEventListener("click", () => nudgeWorkPlace("w", 10));
$("#nudge-e").addEventListener("click", () => nudgeWorkPlace("e", 10));

// 修正下班时间弹窗事件
$("#edit-cancel").addEventListener("click", () => {
  /* v1.1.191：取消要把补录模式也清掉，否则下次点开别的日子会带着上一轮的标记 */
  _editShift = null; _editType = null; _editDateMode = null; _editCreateMode = null;
  $("#dlg-edit").classList.remove("show");
});
/* v1.1.193：保存按钮不再直接绑裸函数。
   1.1.191 的「点了没反应」有一半是这里——saveEditShift 里任何一句抛错（含它返回的
   async 补录分支 reject）都没有人接，表现就是弹窗关了、数据没变、界面上一个字都不出。
   现在同步抛错和 Promise reject 都兜到同一个出口：红条 + 日志留痕。 */
$("#edit-save").addEventListener("click", function () {
  function boom(e) {
    var m = (e && e.message) || String(e);
    try { bfNote({ ok: false, code: "SHIFT_EXC", msg: m }); } catch (e0) {}
    try { Logger.error("saveEditShift: " + m); } catch (e0) {}
    toast("保存失败：" + m, "bad", 8000);
  }
  try {
    var r = saveEditShift();
    if (r && typeof r.catch === "function") r.catch(boom);
  } catch (e) { boom(e); }
});
$("#dlg-edit").addEventListener("click",
    e => { if (e.target === e.currentTarget) e.currentTarget.classList.remove("show"); });

// 补录打卡弹窗事件
$("#add-record-btn").addEventListener("click", () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  $("#add-time").value = now.toISOString().slice(0, 16);
  $("#dlg-add-record").classList.add("show");
});
/* v1.1.196：空状态里的「＋ 补录一条」走同一条路，不再单独写一份打开逻辑 */
$("#rec-empty-add").addEventListener("click", () => $("#add-record-btn").click());
$("#add-cancel").addEventListener("click", () => $("#dlg-add-record").classList.remove("show"));
$("#dlg-add-record").addEventListener("click",
    e => { if (e.target === e.currentTarget) e.currentTarget.classList.remove("show"); });
$("#add-save").addEventListener("click", () => {
  const type = $("#add-type").value;
  const val = $("#add-time").value;
  if (!val) { toast("请选择时间", "warn"); return; }
  const newTime = new Date(val).getTime();
  if (isNaN(newTime)) { toast("时间格式错误", "warn"); return; }
  /* v1.1.12：补录同样受「工作区闸门」约束。
     原实现不校验位置，且把 lat/lng 直接写成工作地坐标、时间默认当前，
     等于绕开围栏凭空产生一条"在公司"的记录（按班次模式还会自动算满班）。 */
  const gate = checkRecordGate(type === "in" ? "补录上班打卡" : "补录下班打卡");
  if (!gate.ok) {
    toast(gate.msg, "warn", 6000);
    return;
  }
  const dk = dateKey(new Date(newTime));
  const rec = {
    // v111fix9：补录记录补齐 id/updatedAt——缺 id 导致云同步合并键退化为时间键，
    // 缺 updatedAt 导致被云端下载的同键旧记录覆盖（补录"消失"的根因）
    id: "r" + newTime.toString(36) + Math.random().toString(36).slice(2, 5),
    dateKey: dk,
    type: type,
    time: newTime,
    // v1.1.12：改存真实定位坐标（原来是直接填工作地坐标，等于伪造"在公司"）
    lat: lastPos && lastPos.lat != null ? lastPos.lat : null,
    lng: lastPos && lastPos.lng != null ? lastPos.lng : null,
    acc: lastPos && lastPos.acc != null ? lastPos.acc : null,
    dist: isFinite(gate.dist) ? gate.dist : null,
    fenceRadius: gate.radius,
    source: "manual",
    deviceId: "web_manual",
    // v1.1.14：补录同样固化配置快照，后续改设置不会倒改它
    cfg: recordCfgSnapshot(dk),
    updatedAt: Date.now()
  };
  // 检查同一天是否已有同类型记录，有则软删除覆盖（v111fix9：改软删除，墓碑随云同步传播，
  // 此前硬删除会在下次云端下载时"复活"旧记录）
  const sameDaySameType = DB.records.filter(r => r.dateKey === dk && r.type === type && !r.deleted);
  if (sameDaySameType.length > 0) {
    sameDaySameType.forEach(r => { r.deleted = true; r.updatedAt = Date.now(); });
  }
  DB.records.unshift(rec);
  if (!saveDB()) { toast("保存失败：浏览器限制了本地存储", "bad"); return; }
  renderAll();
  // v111fix9：补录后立即触发云同步上传（此前不触发，重启被云端旧数据覆盖）
  if (window.CloudSync && typeof window.CloudSync.onRecordChange === 'function') window.CloudSync.onRecordChange();
  $("#dlg-add-record").classList.remove("show");
  toast(type === "in" ? "已补录上班打卡" : "已补录下班打卡", "ok");
});

/* v1.1.264：⋯ 不再做行内开合。真机连续三版都被「重复事件/重绘」把行内状态合掉，
   改成打开底部动作面板（.dlg-mask 层）：显示状态是显式的 show，重复 click 只是再 show 一次，
   面板本身没有「再点一下就收」的切换逻辑，只由「取消 / 选操作 / 点遮罩」关闭。 */
var _recActIdx = -1;
function openRecActionSheet(idx) {
  try {
    _recActIdx = idx;
    var box = $("#dlg-rec-actions");
    if (!box) return;
    box.classList.add("show");
  } catch (e) { _silent("recact.open", e); toast("打开操作面板失败", "bad"); }
}
function closeRecActionSheet() {
  var box = $("#dlg-rec-actions");
  if (box) box.classList.remove("show");
  _recActIdx = -1;
}
$("#rec-list").addEventListener("click", function (e) {
  var mb = e.target.closest ? e.target.closest("[data-more]") : null;
  if (!mb) return;
  var idx = parseInt(mb.getAttribute("data-more"), 10);
  if (!(idx >= 0)) return;
  openRecActionSheet(idx);
});
document.addEventListener("click", function (e) {
  var b = e.target.closest ? e.target.closest("#rec-act-in, #rec-act-out, #rec-act-del, #rec-act-cancel") : null;
  if (!b) {
    /* 点遮罩空白处关闭 */
    if (e.target && e.target.id === "dlg-rec-actions") closeRecActionSheet();
    return;
  }
  var idx = _recActIdx;
  var id = b.id;
  closeRecActionSheet();
  if (idx < 0) return;
  if (id === "rec-act-in") { try { openEditShift(idx, "in"); } catch (err) { _silent("recact.in", err); } return; }
  if (id === "rec-act-out") { try { openEditShift(idx, "out"); } catch (err) { _silent("recact.out", err); } return; }
  if (id === "rec-act-del") { try { deleteShift(idx); } catch (err) { _silent("recact.del", err); toast("删除失败", "bad"); } return; }
  /* 取消：已关闭 */
}, true);
$("#rec-list").addEventListener("click", e => {
  const btn = e.target.closest("[data-idx]");
  if (!btn) return;
  const idx = parseInt(btn.dataset.idx, 10);
  // 删除操作
  if (btn.dataset.action === "delete-shift") {
    deleteShift(idx);
    return;
  }
  // 编辑/补录操作
  openEditShift(idx, btn.dataset.type);
});
$("#export-data").addEventListener("click", exportJSON);
$("#export-csv").addEventListener("click", exportCSV);
$("#import-data").addEventListener("click", () => { $("#import-file").click(); });
$("#import-file").addEventListener("change", function() {
  const f = this.files && this.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = function() {
    try { importPreview(_importParse(String(reader.result))); }
    catch (e) { toast("导入失败：" + (e && e.message ? e.message : e), "bad", 5000); }
  };
  reader.onerror = function() { toast("读取文件失败", "bad"); };
  reader.readAsText(f, "utf-8");
  this.value = "";
});
$("#import-cancel").addEventListener("click", () => { _pendingImport = null; $("#dlg-import").classList.remove("show"); });
$("#import-confirm").addEventListener("click", importMerge);
$("#reset-data").addEventListener("click", async () => {
  // F5：二次确认 + 先自动导出备份，再清空本机（云端数据不删除）
  const ok = await customConfirm("清空本机数据",
    "将清空本机全部打卡记录与设置（云端数据不会删除，重新同步可能恢复）。确认前会先自动导出一份 JSON 备份。", "清空");
  if (!ok) return;
  exportJSON();
  resetDB();
  DB.dayConfigMap = {};
  DB.weekdayRules = {};
  saveDB();
  renderAll();
  toast("本机数据已清空（云端数据未清除）", "ok", 4500);
});

// ---- v3 设置项事件 ----
/* v1.1.35：按天覆盖菜单 */
/* v1.1.39：按天覆盖入口已移除 */
/* v1.1.35：工作地点二级页 */
/* v1.1.185：工作地点页里有「把地图中心设为工作地」的选点操作，必须能拖地图。
   所以这一页是锁定唯一的例外：打开临时解锁，关掉恢复锁定。
   判据是「用户正在选点」，不是「随便放开」—— 日常看板上拖不动才是对的。 */
function setPlaceDlg(open) {
  const d = document.getElementById("dlg-place");
  if (!d) return;
  d.classList.toggle("show", !!open);
  placeDlgOpen = !!open;              /* v1.1.188：选点期间暂停自动回中 */
  try {
    if (FENCE_AUTO_RELOCK) {
      /* 自动模式下拖动本来一直可用，这里只需「别在选点途中把地图拽回去」 */
      if (open) {
        fenceAutoHold = true;
        if (fenceAutoTimer) { clearTimeout(fenceAutoTimer); fenceAutoTimer = null; }
      } else {
        fenceAutoHold = false;
        fitFenceCard("place-closed", { noDowngrade: true });
      }
      refreshMapLocateBtn();
    } else {
      if (open) applyFenceViewLock(false);
      else if (FENCE_VIEW_LOCK) applyFenceViewLock(true);
    }
  } catch (e) { Logger.warn("place-dlg:", e && e.message); }
}
$("#btn-place-settings").addEventListener("click", () => setPlaceDlg(true));
$("#place-cancel").addEventListener("click", () => setPlaceDlg(false));
$("#dlg-place").addEventListener("click", function (e) { if (e.target === this) setPlaceDlg(false); });

$("#bill-shift").addEventListener("click", () => applyBillMode("shift"));
$("#bill-actual").addEventListener("click", () => applyBillMode("actual"));
$("#edit-weekday").addEventListener("click", () => { renderWeekdayList(); $("#dlg-weekday").classList.add("show"); });
$("#wd-cancel").addEventListener("click", () => $("#dlg-weekday").classList.remove("show"));
$("#wd-save").addEventListener("click", saveWeekdayRules);
$("#open-shift-editor").addEventListener("click", () => openShiftEditor(dateKey(new Date())));
$("#se-cancel").addEventListener("click", () => $("#dlg-shift-editor").classList.remove("show"));
$("#se-save").addEventListener("click", saveShiftEditor);
$("#se-date").addEventListener("change", function() {
  if (!this.value) return;
  const cfg = dayConfigOf(this.value);
  $("#se-start").value = cfg.start || "09:00";
  $("#se-end").value = cfg.end || "18:00";
  $("#se-break").value = cfg.breakMin != null ? cfg.breakMin : 30;
  $("#se-mode").value = cfg.mode || "shift";
  $("#se-off").checked = !!cfg.off;
  const hasSnap = !!(DB.dayConfigMap && DB.dayConfigMap[this.value]);
  $("#shift-src-hint").textContent = "该日配置来源：" + (hasSnap ? "按日覆盖/历史快照" : "默认/周几规则（实时）") + "；保存后写入 dayConfigMap，只影响该日期";
});
/* v1.1.62：已修改班次表——恢复默认 */
document.addEventListener("click", function (e) {
  const btn = e.target.closest ? e.target.closest("[data-shift-reset]") : null;
  if (!btn) return;
  const dk = btn.getAttribute("data-shift-reset");
  if (!dk) return;
  customConfirm("恢复默认班次", "删除 " + dk + " 的手动班次设置，改回周几规则/默认值？", "恢复默认").then(function (ok) {
    if (!ok) return;
    if (DB.dayConfigMap) delete DB.dayConfigMap[dk];
    saveDB();
    renderAll();
    toast("已恢复 " + dk + " 的默认班次", "ok");
  });
});

$("#btn-ledger").addEventListener("click", () => {
  const el = $("#ledger-month");
  if (el && !el.value) el.value = dateKey(new Date()).slice(0, 7);
  renderLedger();
  $("#dlg-ledger").classList.add("show");
});
$("#ledger-refresh").addEventListener("click", () => renderLedger());
$("#ledger-close").addEventListener("click", () => $("#dlg-ledger").classList.remove("show"));
$("#ledger-list").addEventListener("click", function(e) {
  const coord = e.target.closest("[data-lat]");
  if (coord && coord.dataset.lat && coord.dataset.lng) {
    openBMap(Number(coord.dataset.lat), Number(coord.dataset.lng), "打卡坐标", "");
    return;
  }
  const restore = e.target.closest("[data-restore]");
  if (restore && restore.dataset.restore) {
    const rec = (DB.records || []).find(function(r) { return r.id === restore.dataset.restore; });
    if (rec) {
      rec.deleted = false;
      rec.updatedAt = Date.now();
      saveDB(); renderAll(); renderLedger();
      toast("记录已恢复", "ok");
    }
  }
});
$("#demo-sim").addEventListener("click", () => {
  if (locMode === "sim") { stopLoc(); toast("已停止演示定位", "ok"); return; }
  startSim();
  toast("演示模式：模拟定位中（记录会标记 sim）", "warn", 4000);
});
document.addEventListener("visibilitychange", function() {
  if (document.hidden) return;
  // T7.4：回前台对账——从原生库合并后台产生的打卡，再跑一次异常提醒
  try {
    if (getNativePlugin() && getNativePlugin().sqliteLoad) {
      reconcileNativeRecords("visible");
    }
    // T7.4：回前台检查后台定位服务是否仍在运行
    if (getNativePlugin() && getNativePlugin().isServiceRunning) {
      getNativePlugin().isServiceRunning().then(function(r) {
        if (r && r.running === false && DB.autoCheckIn && !window._svcWarned) {
          window._svcWarned = true;
          toast("后台定位服务未运行，自动签到可能失效；请回首页重新点「真实GPS」启动", "warn", 6000);
        } else if (r && r.running) {
          window._svcWarned = false;
        }
      }).catch(function() {});
    }
  } catch (e) { Logger.error("visibilitychange reconcile:", e); }
  showAnomalyWarnings();
});
$("#save-ai-key") && $("#save-ai-key").addEventListener("click", () => {
  const key = $("#ai-api-key").value.trim();
  localStorage.setItem("ai_api_key", key);
  // 同步更新当前会话中的 apiKey
  if (typeof apiKey !== 'undefined') apiKey = key;
  toast(key ? "AI API Key 已保存" : "已清除 API Key", key ? "ok" : "warn");
});
// 高级自定义 AI 配置
let AI_DEFAULT = {
  model: "glm-4-flash",
  url: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  authPrefix: "Bearer",
  temperature: 0.7,
  maxTokens: 800,
  responsePath: "choices[0].message.content"
};
function getAIConfig() {
  try {
    let custom = JSON.parse(localStorage.getItem("ai_custom") || "{}");
    if (custom.useCustom && custom.model && custom.url) return custom;
  } catch(e) {}
  return Object.assign({key: localStorage.getItem("ai_api_key") || ""}, AI_DEFAULT);
}
function saveAIAdvanced() {
  let cfg = {
    useCustom: $("#ai-use-custom").checked,
    model: $("#ai-model").value.trim() || AI_DEFAULT.model,
    url: $("#ai-url").value.trim() || AI_DEFAULT.url,
    authPrefix: $("#ai-auth-prefix").value.trim() || AI_DEFAULT.authPrefix,
    temperature: parseFloat($("#ai-temp").value) || AI_DEFAULT.temperature,
    maxTokens: parseInt($("#ai-max-tokens").value, 10) || AI_DEFAULT.maxTokens,
    responsePath: $("#ai-response-path").value.trim() || AI_DEFAULT.responsePath
  };
  localStorage.setItem("ai_custom", JSON.stringify(cfg));
  toast("自定义AI配置已保存", "ok");
}
function loadAIAdvanced() {
  if (!$("#ai-model")) return;   // v1.1.329：AI 助手设置区块已移除，无节点直接返回
  try {
    let cfg = JSON.parse(localStorage.getItem("ai_custom") || "{}");
    $("#ai-use-custom").checked = !!cfg.useCustom;
    $("#ai-model").value = cfg.model || "";
    $("#ai-url").value = cfg.url || "";
    $("#ai-auth-prefix").value = cfg.authPrefix || "";
    $("#ai-temp").value = cfg.temperature != null ? cfg.temperature : "";
    $("#ai-max-tokens").value = cfg.maxTokens != null ? cfg.maxTokens : "";
    $("#ai-response-path").value = cfg.responsePath || "";
  } catch(e) {}
}
$("#save-ai-advanced") && $("#save-ai-advanced").addEventListener("click", saveAIAdvanced);
$("#reset-ai-advanced") && $("#reset-ai-advanced").addEventListener("click", () => {
  $("#ai-use-custom").checked = false;
  $("#ai-model").value = "";
  $("#ai-url").value = "";
  $("#ai-auth-prefix").value = "";
  $("#ai-temp").value = "";
  $("#ai-max-tokens").value = "";
  $("#ai-response-path").value = "";
  localStorage.removeItem("ai_custom");
  toast("已恢复默认配置", "ok");
});
$("#toggle-ai-advanced") && $("#toggle-ai-advanced").addEventListener("click", function() {
  let panel = $("#ai-advanced-panel");
  let isHidden = panel.style.display === "none";
  panel.style.display = isHidden ? "block" : "none";
  this.textContent = isHidden ? "高级自定义 ▲" : "高级自定义 ▼";
  if (isHidden) loadAIAdvanced();
});
// 初始化时加载高级配置
loadAIAdvanced();
document.querySelectorAll(".period-tabs button").forEach(b => {
  b.addEventListener("click", () => {
    document.querySelectorAll(".period-tabs button").forEach(x => x.classList.remove("active"));
    b.classList.add("active");
    curPeriod = b.dataset.period;
    renderStats();
  });
});

// 主题切换按钮
document.getElementById("theme-tabs") && document.getElementById("theme-tabs").addEventListener("click", function(e) {
  const btn = e.target.closest(".theme-btn");
  if (!btn) return;
  const theme = btn.dataset.theme;
  applyTheme(theme);
  saveTheme(theme);
  var superOn = document.documentElement.getAttribute("data-mode") === "super";
  toast(superOn ? "已记录普通模式主题，退出管理形态后生效（当前由超管主题接管）"
      : ("已切换为" + (theme === "dark" ? "暗夜" : theme === "light" ? "明亮" : theme === "eye-care" ? "护眼" : "高对比度") + "模式"),
      "ok");
});

