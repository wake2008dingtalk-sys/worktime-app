<!-- v1.0.1 商店合规模块：隐私政策/用户协议/第三方SDK清单 -->
<script>
(function () {
  var PRIVACY_URL = "https://wake2008dingtalk-sys.github.io/worktime/";
  var TERMS_URL = "https://wake2008dingtalk-sys.github.io/worktime/terms.html";
  var AGREE_KEY = "privacy_agreed_v1";

  var $ = function (id) { return document.getElementById(id); };

  // 跳转外链：原生环境用 intent 交给系统浏览器；网页环境直接新窗口
  function openExternal(url) {
    try {
      var isNative = !!(window.Capacitor && window.Capacitor.Plugins);
      if (isNative) {
        window.location.href = "intent:#Intent;action=android.intent.action.VIEW;data=" +
          encodeURIComponent(url) + ";end";
        return;
      }
    } catch (e) { /* 忽略，走下面兜底 */ }
    try { window.open(url, "_blank", "noopener"); }
    catch (e) { window.location.href = url; }
  }

  var DOC_PRIVACY_HTML = `<p class="doc-meta">更新日期：2026年12月30日 · 生效日期：2026年12月30日 · 适用应用：WorkTime</p>
<p><b>一句话说明：</b>WorkTime 是一款<b>数据存储在您本人设备上</b>的个人工时记录工具。开发者不运营任何收集您数据的服务器，<b>不收集、不上传、不分享</b>您的任何个人信息。云端同步等可选功能的对接方由您自行选择与配置。</p>
<h2>一、我们处理的权限及用途</h2>
<p>为实现「到达工作地点自动签到」等核心功能，应用会申请以下系统权限，<b>全部仅用于下表所列用途</b>：</p>
<table>
<tr><th>权限</th><th>用途</th><th>是否可关闭</th></tr>
<tr><td>精确位置（前台）</td><td>在地图上显示您的位置、设置与校准工作地点</td><td>可关闭（关闭后地图定位不可用）</td></tr>
<tr><td>后台位置</td><td>应用退至后台后持续检测是否进入工作地点围栏，以触发自动签到</td><td>可关闭（关闭后自动签到失效，手动打卡不受影响）</td></tr>
<tr><td>通知</td><td>签到成功/异常提醒、后台服务常驻通知</td><td>可关闭</td></tr>
<tr><td>前台服务（位置类型）</td><td>保持后台定位监控服务运行，防止被系统回收</td><td>系统强制显示常驻通知，可停止服务</td></tr>
<tr><td>精确闹钟</td><td>班前签到提醒的准时触发</td><td>可关闭</td></tr>
<tr><td>开机自启动</td><td>设备重启后自动恢复定位监控服务</td><td>可在系统设置中关闭</td></tr>
<tr><td>忽略电池优化</td><td>申请系统不限制本应用的后台运行（保活）</td><td>可拒绝，拒绝后自动签到可靠性下降</td></tr>
<tr><td>网络访问</td><td>加载地图数据、您自主配置的云端同步与微信授权</td><td>—</td></tr>
</table>
<h2>二、信息的存储与去向</h2>
<h3>2.1 本地存储</h3>
<p>打卡记录、工作地点、班次设置、主题偏好等<b>全部数据默认仅保存在您的设备本地</b>（浏览器存储与应用私有目录），卸载应用即删除。</p>
<h3>2.2 云端同步（可选，需绑定微信）</h3>
<p>如您开启云端同步，数据将发送至<b>腾讯云开发 CloudBase</b> 的云数据库，仅用于您的手机端与微信小程序端数据互通。不绑定则不会传输任何数据。</p>
<h3>2.3 微信授权与小程序（可选）</h3>
<p>仅在您主动使用微信同步、超级管理员微信授权等功能时，通过微信小程序完成身份确认；相关 openid 与设备标识仅用于设备管理与多端同步。</p>
<h3>2.4 第三方服务</h3>
<table>
<tr><th>服务方</th><th>用途</th><th>涉及数据</th><th>触发条件</th></tr>
<tr><td>百度地图开放平台（lbsyun.baidu.com）</td><td>地图显示、地点检索、坐标转换、逆地理编码、唤起导航</td><td>设备网络信息、您检索的地名关键词、您选点的坐标</td><td>打开地图页或使用地点搜索时</td></tr>
<tr><td>腾讯云开发 CloudBase（腾讯云）</td><td>可选功能「云端同步」「微信小程序绑定」，用于手机端与小程序端数据互通</td><td>您自主上传的打卡记录、设置项与设备授权信息</td><td>您在「设置→微信同步」中主动绑定后才启用</td></tr>
</table>
<p>本应用<b>未集成任何广告、统计或埋点类 SDK</b>。未开启上述任一可选功能时，不会产生对应的数据交互。</p>
<h2>三、我们不做的事</h2>
<ul>
<li>不要求登录，无账号体系；</li>
<li>不接入任何广告、统计、埋点 SDK；</li>
<li>不读取通讯录、短信、通话记录、相册、麦克风、摄像头；</li>
<li>不把您的任何数据发送至开发者控制的服务器（开发者没有此类服务器）。</li>
</ul>
<h2>四、您的权利</h2>
<ul>
<li><b>查看/导出</b>：应用内「统计」与「记录」页可查看全部打卡数据，支持导出备份与 CSV；</li>
<li><b>更正/删除</b>：记录页可逐条修正或删除打卡记录；设置中可清空全部数据；</li>
<li><b>撤回授权</b>：可随时在系统「设置→应用→WorkTime→权限」中关闭任一权限；</li>
<li><b>注销</b>：本应用无账号体系，卸载应用并删除本地数据即完成全部信息清除。</li>
</ul>
<h2>五、未成年人保护</h2>
<p>本应用为效率工具，不面向 14 周岁以下儿童提供服务。如您为未成年人，请在监护人指导下使用。</p>
<h2>六、政策更新与联系我们</h2>
<p>本政策更新时将在应用内本页面发布新版本并标注更新日期。如对本政策有任何疑问，可通过应用商店公示的开发者联系方式与我们联系，我们将在 7 个工作日内回复。</p>
<p class="doc-meta">首次启动时会弹出本政策提示，需您主动点击「同意并继续」后方可使用；您可随时在应用内「设置 → 关于与合规」再次查阅本政策、用户协议与第三方服务清单。</p>
<p class="doc-meta">本政策依据《中华人民共和国个人信息保护法》《中华人民共和国网络安全法》及《App违法违规收集使用个人信息行为认定方法》等规定制定。</p>`;
  var DOC_TERMS_HTML = `<p class="doc-meta">更新日期：2026年12月30日 · 生效日期：2026年12月30日 · 适用应用：WorkTime</p>
<p><b>一句话说明：</b>WorkTime 是一款本地优先的个人工时记录工具，仅为您提供打卡记录、工时统计与收入换算服务。您对本应用的使用受本协议约束。</p>
<h2>一、服务内容</h2>
<ul>
<li>手动或基于地理围栏的自动上下班打卡；</li>
<li>按日、周、月统计工时与收入；</li>
<li>可选的云端同步（腾讯云开发 CloudBase）、微信小程序查看；</li>
<li>可选的管理员设备管理与微信授权（仅限使用对应功能时）。</li>
</ul>
<h2>二、账号与数据</h2>
<p>本应用无强制注册账号体系。您的打卡数据默认仅保存在本机，卸载应用即删除。开启云端同步后，数据传输至您自主绑定与管理的云服务空间，请在删除前自行备份。</p>
<h2>三、使用规范</h2>
<ul>
<li>请仅在合法合规的场景下使用本工具，不得用于伪造考勤、骗取薪资或侵害用人单位合法权益；</li>
<li>请勿对应用进行反向工程、二次打包或以任何形式冒充官方版本分发。</li>
</ul>
<h2>四、免责声明</h2>
<ul>
<li>本工具按「现状」提供，我们不保证定位精度、自动打卡触发率与统计结果绝对准确，考勤结果请以用人单位系统为准；</li>
<li>因设备故障、系统省电策略、权限被收回、信号缺失等导致的打卡失败或未触发，本应用不承担由此产生的直接或间接损失；</li>
<li>可选功能中的第三方服务（地图、云服务）由对应服务商提供，其服务可用性以其自身承诺为准。</li>
</ul>
<h2>五、隐私条款</h2>
<p>个人信息处理规则详见应用内《WorkTime 隐私政策》，可在「设置 → 关于与合规」或下方「隐私政策」中查看。本协议与隐私政策不一致之处，以隐私政策为准。</p>
<h2>六、协议更新与联系我们</h2>
<p>本协议更新时将在应用内本页面发布新版本并标注更新日期。如对本协议有任何疑问，可通过应用商店公示的开发者联系方式与我们联系。</p>`;
  function showDoc(kind) {
    var dlg = $("dlg-doc"); if (!dlg) return;
    var t = $("doc-title"), b = $("doc-body");
    if (t) t.textContent = kind === "terms" ? "用户协议" : "隐私政策";
    if (b) b.innerHTML = kind === "terms" ? DOC_TERMS_HTML : DOC_PRIVACY_HTML;
    dlg.classList.add("show");
  }
  function closeDoc() { var d = $("dlg-doc"); if (d) d.classList.remove("show"); }
  function openPrivacy() { showDoc("privacy"); }
  function openTerms() { showDoc("terms"); }

  function exitApp() {
    try {
      if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App &&
          window.Capacitor.Plugins.App.exitApp) { window.Capacitor.Plugins.App.exitApp(); return; }
    } catch (e) { /* noop */ }
    try { if (navigator.app && navigator.app.exitApp) { navigator.app.exitApp(); return; } } catch (e) { /* noop */ }
    if (window.close) { window.close(); }
  }

  function maybeShowPrivacy() {
    try {
      if (localStorage.getItem(AGREE_KEY) === "1") return;
    } catch (e) { /* 无 localStorage 时不阻塞使用 */ return; }
    var dlg = $("dlg-privacy");
    if (!dlg) return;
    dlg.classList.add("show");
  }

  function bindUI() {
    var agree = $("privacy-agree"), disagree = $("privacy-disagree"), dlg = $("dlg-privacy");
    if (agree) agree.addEventListener("click", function () {
      try { localStorage.setItem(AGREE_KEY, "1"); } catch (e) { /* noop */ }
      if (dlg) dlg.classList.remove("show");
    });
    if (disagree) disagree.addEventListener("click", function () {
      alert("您未同意隐私政策，应用将退出。再次打开仍可查看《隐私政策》后再决定。");
      exitApp();
    });
    var p1 = $("privacy-open-policy"); if (p1) p1.addEventListener("click", openPrivacy);
    var p2 = $("privacy-open-terms"); if (p2) p2.addEventListener("click", openTerms);

    var b1 = $("btn-privacy"); if (b1) b1.addEventListener("click", openPrivacy);
    var b2 = $("btn-terms"); if (b2) b2.addEventListener("click", openTerms);

    /* v1.1.336：普通用户区「退出登录」——清本机授权令牌并回到管理员授权锁屏（本地数据保留） */
    var ulBtn = $("wt-user-logout");
    if (ulBtn) ulBtn.addEventListener("click", function () {
      wtUserLogoutSync();
      wtConfirmBox("退出登录？\n退出后本机清除登录授权，回到授权锁屏；再次进入需要重新输入授权码（或由超级管理员重新授权）。\n本机打卡记录与设置不会删除。", { title: "退出登录", ok: "确认退出", danger: true }).then(function (ok) {
        if (!ok) return;
        wtUserLogoutNow();
      });
    });

    var sdkBtn = $("btn-sdk-list"), sdkDlg = $("dlg-sdk"), sdkClose = $("sdk-close");
    if (sdkBtn && sdkDlg) sdkBtn.addEventListener("click", function () { sdkDlg.classList.add("show"); });
    if (sdkClose && sdkDlg) sdkClose.addEventListener("click", function () { sdkDlg.classList.remove("show"); });
    if (sdkDlg) sdkDlg.addEventListener("click", function (e) {
      if (e.target === sdkDlg) sdkDlg.classList.remove("show");
    });

    var docClose = $("doc-close"), docDlg = $("dlg-doc");
    if (docClose) docClose.addEventListener("click", closeDoc);
    if (docDlg) docDlg.addEventListener("click", function (e) {
      if (e.target === docDlg) closeDoc();
    });

    // 版本号展示（供应用商店截图与自查）
    var v = $("app-ver-label");
    if (v) {
      v.textContent = "版本 " + (window.APP_VERSION || "1.1.10");
      /* v1.1.30：连点 5 次可手动显示「诊断」行（平时只有出错才出现） */
      var _vTaps = 0, _vTimer = null;
      v.addEventListener("click", function () {
        _vTaps++; clearTimeout(_vTimer);
        _vTimer = setTimeout(function () { _vTaps = 0; }, 1500);
        if (_vTaps >= 5) {
          _vTaps = 0;
          window._bindDebug = !window._bindDebug;
          try { window.CloudSync.renderCloudBindStatus(); } catch (e) {}
          if (typeof toast === "function") toast(window._bindDebug ? "诊断信息已显示" : "诊断信息已隐藏", "ok", 2000);
        }
      });
      /* v1.1.178（P0）：同一元素上再挂一个 7 连点，开关「图层体检」 */
      installLayerDiagEntry();
      try {
        window.__wtLayerDiag = {
          on: function () { return setLayerDiag(true); },
          off: function () { return setLayerDiag(false); },
          report: function () { return layerDiagReport(); },
          copy: function () { return layerDiagCopy(); },
          state: function () { return mapState; },
          stat: function () { return diagStat; }
        };
      } catch (e) {}
    }
  }

  function boot() {
    bindUI();
    // 延迟一点，避免与首屏其它弹窗抢焦点
    setTimeout(maybeShowPrivacy, 600);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else { boot(); }
})();
</script>

