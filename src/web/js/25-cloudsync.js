  /* ===================== 云同步模块 ===================== */
  const CLOUD_ENV = "cloudbase-d6gju7uved0ea9d0a"; // 微信云开发环境ID（v110: 换成小程序实际绑定的环境）
  let cloudSyncState = {
    isLoggedIn: false,
    openid: localStorage.getItem("cloud_openid") || "",
    deviceId: localStorage.getItem("device_id") || "",
    lastSync: parseInt(localStorage.getItem("cloud_last_sync") || "0"),
    /* v1.1.19：下载游标单独一个。以前上传和下载共用一个 lastSync，
       上传也会把它推到"现在"，于是刚上传完再下载时，窗口前移，
       会把小程序在那一小段时间里改过的记录漏掉。 */
    lastDownloadAt: parseInt(localStorage.getItem("cloud_last_download") || "0"),
    syncInterval: null
  };
  /* v1.1.29：轮询间隔必须声明在任何可能触发自动同步的代码之前。
     它们原来在 68xx 行，而 initCloudSync 在 60xx 行被调用 → TDZ 崩溃。 */
  const SYNC_FG_MS = 3 * 60 * 1000;
  const SYNC_BG_MS = 30 * 60 * 1000;

  // 生成设备唯一ID
  function ensureDeviceId() {
    if (!cloudSyncState.deviceId) {
      cloudSyncState.deviceId = "apk_" + Date.now() + "_" + Math.random().toString(36).substr(2, 9);
      localStorage.setItem("device_id", cloudSyncState.deviceId);
    }
    return cloudSyncState.deviceId;
  }

  // 初始化设备ID
  ensureDeviceId();
  /* v1.1.39：并入历史按天设置（只跑一次） */
  try { migrateDailyMapsToDayConfig(); } catch (e) { Logger.warn('daily map migrate failed:', e); }
  /* v1.1.29：这里原来还有一次 initCloudSync()，删掉。
     它在 60xx 行，而 SYNC_FG_MS / SYNC_BG_MS 是 68xx 行才声明的 const——
     一旦本地有 openid（绑定过），initCloudSync → startAutoSync → scheduleNextSync
     → _syncTickMs 就会读到"尚未初始化"的 const，抛
       ReferenceError: Cannot access 'SYNC_FG_MS' before initialization
     整个 IIFE 就此中断，window.CloudSync 永远挂不上、绑定区一片空白。
     统一改为文件末尾那一次调用（已在所有 const 之后，且带 try/catch）。 */

  // 微信扫码登录：生成二维码让小程序扫描绑定
  function generateBindQR() {
    // v110修复：15 分钟内复用已有绑定码，避免每次打开弹窗换码导致小程序输入失效
    const existing = localStorage.getItem("pending_bind_code");
    if (existing) {
      try {
        const prev = JSON.parse(existing);
        if (prev.bindCode && Date.now() - (prev.createdAt || 0) < 15 * 60 * 1000) {
          return prev.bindCode;
        }
      } catch (e) {
        Logger.warn("pending_bind_code parse error:", e);
      }
    }
    const bindCode = "BIND_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6).toUpperCase();
    const bindData = {
      deviceId: cloudSyncState.deviceId,
      deviceName: (function () { var m = navigator.userAgent && navigator.userAgent.match(/\(([^)]+)\)/); return (m && m[1]) || "Android设备"; })(),
      platform: "apk",
      bindCode: bindCode,
      createdAt: Date.now()
    };
    /* v1.1.28：写本地存储失败也要把码显示出来。
       如果 localStorage 满了（绑定成功时会一次性重写整份 DB，很容易撞到配额），
       原来的 setItem 会抛异常，整个绑定区就渲染不出来——表现正是"一片空白"。 */
    try { localStorage.setItem("pending_bind_code", JSON.stringify(bindData)); }
    catch (e) {
      Logger.warn("pending_bind_code 写入失败（存储可能已满）:", e);
      if (typeof writeBindDiag === "function") writeBindDiag("本地存储写入失败，绑定码无法保存：" + ((e && e.message) || e));
    }
    return bindCode;
  }

  // 检查绑定状态（轮询云端）
  async function checkBindStatus() {
    const pending = localStorage.getItem("pending_bind_code");
    if (!pending) return null;
    
    try {
      const bindData = JSON.parse(pending);
      // 调用云函数查询绑定状态
      const res = await cloudCall("checkBind", { bindCode: bindData.bindCode });
      if (res.code === 0 && res.data.openid) {
        // 绑定成功
        cloudSyncState.openid = res.data.openid;
        cloudSyncState.isLoggedIn = true;
        localStorage.setItem("cloud_openid", res.data.openid);
        // v107修复：持久化绑定码，后续 sync/updateSettings 调用附带它供云函数鉴权
        localStorage.setItem("bound_bind_code", bindData.bindCode);
        /* v1.1.25：再往 DB 里存一份。
           只放 localStorage 的话，一旦 WebView 清了 localStorage（而 DB 是从
           IndexedDB 备份恢复回来的），就会出现"工作点还在、绑定却没了"——
           正是重启后变「未绑定微信」的那种现场。DB 会跟着备份走，稳。 */
        try {
          DB.cloudOpenid = res.data.openid;
          DB.cloudBindCode = bindData.bindCode;
          saveDB();
        } catch (e) {}
        localStorage.removeItem("pending_bind_code");
        /* v1.1.16：绑定（含重新绑定）成功后必须全量重传。
           增量游标按每条记录的 syncedAt，换绑/换微信号后云端是新的数据集，
           本地记录却都标着"已同步"，导致一条都不传——小程序侧永远空白。 */
        let reset = 0;
        (DB.records || []).forEach(function(r) { r.syncedAt = 0; reset++; });
        _settingsDirty = true;
        // v1.1.19：换绑后必须从头下载，否则会沿用旧账号的下载游标，漏掉全部历史
        cloudSyncState.lastDownloadAt = 0;
        localStorage.removeItem("cloud_last_download");
        saveDB();
        toast("设备绑定成功，开始全量云同步（" + reset + " 条记录）", "ok", 4000);
        startAutoSync();
        return res.data;
      }
    } catch (e) {
      Logger.error("checkBind error:", e);
    }
    return null;
  }

  // v110：CloudBase Web SDK 初始化（匿名登录，替代原 HTTP 触发方案）
  let _cbApp = null;
  let _cbReady = null;
  function _ensureCloudbase() {
    if (!_cbApp && window.cloudbase) {
      _cbApp = window.cloudbase.init({ env: CLOUD_ENV });
      const auth = _cbApp.auth({ persistence: "local" });
      _cbReady = auth.signInAnonymously().catch(e => {
        Logger.error("cloudbase anonymous sign-in failed:", e);
        _cbApp = null; _cbReady = null;
        throw e;
      });
    }
    return _cbReady;
  }

  // 通用云函数调用
  async function cloudCall(functionName, data) {
    // 方式1：如果已集成微信JSSDK
    if (window.wx && window.wx.cloud) {
      return new Promise((resolve, reject) => {
        window.wx.cloud.callFunction({
          name: functionName,
          data: data,
          success: res => resolve(res.result),
          fail: err => reject(err)
        });
      });
    }

    // 方式2：CloudBase Web SDK（匿名登录 + callFunction）
    try {
      await _ensureCloudbase();
      if (!_cbApp) throw new Error("CloudBase SDK 未加载");
      const res = await _cbApp.callFunction({ name: functionName, data: data });
      window._lastCloudErr = null;
      return res.result;
    } catch (e) {
      // v111fix5：记录真实错误供诊断 toast 显示
      window._lastCloudErr = (e && (e.message || e.errMsg || e.code)) ? String(e.message || e.errMsg || e.code) : String(e);
      // 若是登录态问题，清空 SDK 缓存的会话键，下次调用强制重新匿名登录
      if (window._lastCloudErr.indexOf("登录") >= 0 || window._lastCloudErr.indexOf("auth") >= 0 || window._lastCloudErr.indexOf("credential") >= 0 || window._lastCloudErr.indexOf("CREDENTIAL") >= 0) {
        try {
          Object.keys(localStorage).forEach(k => {
            if (/cloudbase|tcb|@cloudbase/i.test(k)) localStorage.removeItem(k);
          });
          _cbApp = null; _cbReady = null;
        } catch (_) {}
      }
      throw e;
    }
  }

  // 同步设置到云端
  async function syncSettingsToCloud() {
    if (!cloudSyncState.isLoggedIn || !cloudSyncState.openid) return { ok: false, skipped: "未绑定" };
    // v107修复：设置未真实变更时不上传——此前每次同步都推进 updatedAt，
    // 云端 >= 比较导致小程序端的设置修改永远被 APK 覆盖
    if (!_settingsDirty) { Logger.debug("Settings unchanged, skip upload"); return { ok: true, changed: false }; }

    try {
      const settings = {
        workPlace: DB.workPlace,
        fenceRadius: DB.fenceRadius || 200,
        dailyStartTime: DB.dailyStartTime || "09:00",
        dailyEndTime: DB.dailyEndTime || "18:00",
        dailyBreakMinutes: DB.dailyBreakMinutes || 30,
        dailyHours: DB.dailyHours || 8,
        payRate: DB.payRate || 25,
        autoCheckIn: DB.autoCheckIn !== false,
        autoLeaveMiss: DB.autoLeaveMiss !== false,
        followTodayOnChange: DB.followTodayOnChange !== false,
        autoLeaveSince: autoLeaveSince(),
        fenceSeen: fenceSeenMap(),
        powerMode: DB.powerMode || "standard",
        pollInterval: DB.pollInterval || 30,
        // v107修复：按日自定义班次此前不上传，经小程序中转后全部丢失
        dailyStartTimeMap: DB.dailyStartTimeMap || {},
        dailyEndTimeMap: DB.dailyEndTimeMap || {},
        dailyBreakMap: DB.dailyBreakMap || {},
        dailyHoursMap: DB.dailyHoursMap || {},
        // v3：账面配置层随云同步（多设备/小程序端保持一致，避免历史快照与周几规则丢在单端）
        dayConfigMap: DB.dayConfigMap || {},
        weekdayRules: DB.weekdayRules || {},
        weekdayRuleSync: 271,
        billMode: DB.billMode || "shift",
        vpnKeepAlive: DB.vpnKeepAlive || "manual",
        // v1.1.56：假期日期数组随设置同步（更新设置云函数为整对象写入，不会被白名单丢弃）
        holidays: Array.isArray(DB.holidays) ? DB.holidays : [],
        holidaysUpdatedAt: Number(DB.holidaysUpdatedAt) || 0,
        updatedAt: Date.now(),
        updatedBy: "apk"
      };

      const res = await cloudCall("updateSettings", {
        settings: settings,
        deviceId: cloudSyncState.deviceId,
        // v107修复：附带绑定码供云函数鉴权（HTTP 调用无微信上下文，云函数不得信任客户端明文 openid）
        bindCode: localStorage.getItem("bound_bind_code") || ""
      });

      if (res.code === 0) {
        /* v1.1.280：用云端返回的 updatedAt 校准本地已同步时间戳，并清掉待上传标记；
           之前上传后不更新 _cloudUpdatedAt，下一次拉取总判「云端更新」，会把更新前没传上去的本地改动盖回旧值 */
        var _srvTs280 = Date.now();
        try {
          var _rawTs280 = res && res.data && res.data.updatedAt;
          if (_rawTs280) { var _pt280 = new Date(_rawTs280).getTime(); if (_pt280) _srvTs280 = _pt280; }
        } catch (e) {}
        DB._cloudUpdatedAt = _srvTs280;
        DB._localSettingsUpdatedAt = _srvTs280;
        delete DB._settingsPending;
        _settingsDirty = false;
        try { saveDB(); } catch (e) { _silent("settings.uploadSave", e); }
        Logger.debug("Settings synced to cloud");
        return { ok: true, changed: true };
      }
      /* v1.1.16：把云函数真实返回码/消息透出来。
         原实现 code !== 0 时什么都不做，上层照样提示"同步完成"，
         于是"APK 说同步好了、小程序没数据"这种假成功查不出原因。 */
      Logger.warn("updateSettings 返回非 0:", res && res.code, res && (res.msg || res.message));
      return { ok: false, code: res && res.code, msg: (res && (res.msg || res.message)) || "" };
    } catch (e) {
      Logger.error("syncSettingsToCloud error:", e);
      return { ok: false, err: (e && (e.message || e.errMsg)) || String(e) };
    }
  }

  /* v1.1.18：记录上传改为「分批」。原因有两个，都是实测会直接导致
     "APK 说同步成功、小程序一条都没有"的硬故障：
     ① 请求体过大 —— 一次性把所有待传记录 + 每条记录的 cfg 快照塞进一个
        callFunction，历史记录一多就超过云函数请求体上限，云函数根本收不到，
        客户端只拿到一个笼统错误，旧版本还会当成成功弹"同步完成"。
     ② 云函数超时 —— sync 里对每条记录要做 1~2 次数据库查询，几百条累积
        很容易超过云函数默认超时，整批失败；失败后游标没推进，下次又整批重来，
        永远传不完。
     现在每批 30 条、逐批推进游标并落盘：中途失败时已成功的批次不会重传，
     失败批次会明确报出「第几批、错误码」，不再是一句含糊的"同步失败"。 */
  const UPLOAD_CHUNK = 30;
  /* v1.1.19：一批 30 条、3 路并发。
     云函数里每条记录是"逐条查库 + 逐条写库"，单批 30 条约 90 次往返；
     串行发 10 批就是 10 倍排队。3 路并发只增加并发度、不放大单次请求体，
     总耗时压到约 1/3；微信云开发的函数并发配额远高于 3，不会打满。 */
  const UPLOAD_CONCURRENCY = 3;
  function _recPayload(r, opts) {
    const noCfg = !!(opts && opts.noCfg);
    const p = {
      id: r.id || undefined,
      dateKey: r.dateKey || dateKey(new Date(r.time)),
      type: r.type,
      time: r.time,
      lat: r.lat || 0,
      lng: r.lng || 0,
      acc: r.acc || 0,
      source: r.source || "auto",
      deleted: r.deleted === true, // v107修复：软删除墓碑随上传传播
      updatedAt: r.updatedAt || r.time,
      adminAdd: r.adminAdd === true,
      deviceId: cloudSyncState.deviceId
    };
    /* v1.1.20：有快照才带 cfg，没有就整个字段都不发。
       原来写的是 cfg: r.cfg || null —— 云数据库在 update 已有文档时会把嵌套对象
       拆成点路径（cfg.breakMin、cfg.start…）再写；如果云端那条文档里 cfg 是 null，
       MongoDB 无法在 null 下面建子字段，直接报
         Cannot create field 'breakMin' in element {cfg: null}
       而且是整批一起失败（一次 update 里多条 write error）。
       不发这个字段就完全绕开点路径展开，旧文档里的 cfg 保持原样。 */
    if (!noCfg && r.cfg && typeof r.cfg === "object") p.cfg = r.cfg;
    return p;
  }

  // 同步记录到云端（分批 + 3 路并发）
  async function syncRecordsToCloud() {
    if (!cloudSyncState.isLoggedIn || !cloudSyncState.openid) return { ok: false, skipped: "未绑定" };

    const tStart = Date.now();
    try {
      const records = DB.records || [];
      // v107修复：增量游标改为每条记录的 syncedAt/updatedAt
      // 此前用 r.time > lastSync：①打卡 time 固定为当天上班时刻，下载同步又把 lastSync
      // 置为当前时间——同步之后新打卡永不补传；②编辑历史记录（time 不变）漏传；
      // ③删除动作无墓碑可传，云端记录复活
      const pendingRecords = records.filter(r => !r.syncedAt || (r.updatedAt || r.time) > r.syncedAt);
      if (pendingRecords.length === 0) return { ok: true, uploaded: 0, pending: 0, total: records.length, chunks: 0, ms: Date.now() - tStart };

      /* v1.1.19：批次改为 3 路并发。
         串行时一批要等上一批跑完（云函数里每条记录还要逐条查库+写库），
         10 批就是 10 倍排队时间。并发 3 路后总耗时约降到 1/3，
         且不增加任何单批的请求体大小。失败时立即停止领取新批次。 */
      const batches = [];
      for (let i = 0; i < pendingRecords.length; i += UPLOAD_CHUNK) {
        batches.push(pendingRecords.slice(i, i + UPLOAD_CHUNK));
      }
      let uploaded = 0, chunks = 0, cursor = 0, failInfo = null;

      const runBatch = async function () {
        while (true) {
          if (failInfo) return;              // 已有失败：不再领新批
          const idx = cursor++;
          if (idx >= batches.length) return;
          const batch = batches[idx];
          chunks++;
          const pushBatch = function (opts) {
            return cloudCall("sync", {
              direction: "upload",
              dataType: "records",
              records: batch.map(function (r) { return _recPayload(r, opts); }),
              deviceId: cloudSyncState.deviceId,
              bindCode: localStorage.getItem("bound_bind_code") || ""
            });
          };
          let res = null, thrown = "";
          try {
            res = await pushBatch();
          } catch (e) {
            thrown = (e && (e.message || e.errMsg)) || String(e);
          }
          /* v1.1.20：容错兜底。若云端那条旧文档的 cfg 是 null，写 cfg 对象会被
             "Cannot create field 'breakMin' …" 拒绝（云数据库把嵌套对象拆成点路径）。
             云函数补丁能根治，但万一还没部署，这里去掉 cfg 再试一次——
             宁可这条记录的快照晚点补，也别让整批同步卡死。 */
          const cfgErr = !thrown && res && res.code !== 0 &&
            /Cannot create field|502001/i.test(String((res && (res.msg || res.message)) || ""));
          if (cfgErr) {
            Logger.warn("cfg 点路径冲突，去掉 cfg 重试第 " + (idx + 1) + " 批");
            try {
              const retry = await pushBatch({ noCfg: true });
              if (retry && retry.code === 0) { res = retry; thrown = ""; }
              else res = retry || res;
            } catch (e2) {
              thrown = (e2 && (e2.message || e2.errMsg)) || String(e2);
            }
          }
          if (thrown || !res || res.code !== 0) {
            Logger.warn("sync 上传批次失败:", idx + 1, thrown || (res && res.code));
            failInfo = {
              ok: false,
              code: thrown ? null : (res && res.code),
              msg: thrown ? "" : ((res && (res.msg || res.message)) || ""),
              err: thrown,
              failedBatch: idx + 1,
              batchSize: batch.length
            };
            return;
          }
          uploaded += batch.length;
          const now = Date.now();
          batch.forEach(r => { r.syncedAt = now; });
          saveDB(); // 逐批落盘：即使进程被杀也不会把已传过的再传一遍
        }
      };

      const workers = [];
      for (let w = 0; w < UPLOAD_CONCURRENCY; w++) workers.push(runBatch());
      await Promise.all(workers);

      if (failInfo) {
        return Object.assign(failInfo, {
          uploaded: uploaded, chunks: chunks,
          attempted: pendingRecords.length, total: records.length,
          ms: Date.now() - tStart
        });
      }

      cloudSyncState.lastSync = Date.now();
      localStorage.setItem("cloud_last_sync", cloudSyncState.lastSync);
      const ms = Date.now() - tStart;
      Logger.debug(`Synced ${uploaded} records to cloud in ${chunks} chunk(s), ${ms}ms`);
      return { ok: true, uploaded: uploaded, total: records.length, chunks: chunks, ms: ms };
    } catch (e) {
      Logger.error("syncRecordsToCloud error:", e);
      return { ok: false, err: (e && (e.message || e.errMsg)) || String(e), uploaded: 0, ms: Date.now() - tStart };
    }
  }

  // 从云端下载设置和记录
  async function syncFromCloud() {
    if (!cloudSyncState.isLoggedIn || !cloudSyncState.openid) return { ok: false, skipped: "未绑定" };

    const tStart = Date.now();
    try {
      const res = await cloudCall("sync", {
        direction: "download",
        dataType: "all",
        deviceId: cloudSyncState.deviceId,
        /* v1.1.19：带上"上次下载完的时刻"，云函数据此只回增量。
           以前这个参数传的是共用的 lastSync（上传也会推进它），
           服务端又完全没用它 —— 于是每次都是全量分页，记录越多越慢。 */
        lastSyncTime: cloudSyncState.lastDownloadAt || 0,
        bindCode: localStorage.getItem("bound_bind_code") || ""
      });

      if (res.code === 0 && res.data) {
        const { settings, records } = res.data;

        // v111fix3：云端 updatedAt 是 Date 对象，JSON 传输后变为 ISO 字符串，
        // 直接与数字比较恒为 false 导致云端更新永不生效——统一转为时间戳再比较
        const cloudSettingsTs = settings && settings.updatedAt ? new Date(settings.updatedAt).getTime() || 0 : 0;

        // v111fix4：本地 _cloudUpdatedAt 可能是旧版本原样存入的 ISO 字符串，
        // 数字与字符串比较恒 false——比较前同样归一化为时间戳
        const localCloudTs = DB._cloudUpdatedAt ? (typeof DB._cloudUpdatedAt === "number" ? DB._cloudUpdatedAt : new Date(DB._cloudUpdatedAt).getTime() || 0) : 0;

        /* v1.1.280：本地有未上传的更新改动（且比云端新）→ 不采用云端旧设置，保留本地并等上传；
           之前更新后重启这里会无条件被云端旧值覆盖，表现就是少数设置回到默认/旧值 */
        const localEditTs280 = Number(DB._localSettingsUpdatedAt) || 0;
        const localPendingNewer280 = !!DB._settingsPending && localEditTs280 > cloudSettingsTs;
        if (localPendingNewer280) {
          _settingsDirty = true;
          Logger.debug("Local pending settings newer than cloud; keep local");
        }
        // 更新设置（以云端为准，如果云端更新）
        if (settings && cloudSettingsTs > localCloudTs && !localPendingNewer280) {
          DB.workPlace = settings.workPlace || DB.workPlace;
          DB.fenceRadius = settings.fenceRadius || DB.fenceRadius;
          /* v1.1.170：云端换了工作地址，三件套立刻重绑——否则别处改的地址下来后圈还停在本机老位置 */
          anchorWorkLayer({ pan: false });
          DB.dailyStartTime = settings.dailyStartTime || DB.dailyStartTime;
          DB.dailyEndTime = settings.dailyEndTime || DB.dailyEndTime;
          DB.dailyBreakMinutes = settings.dailyBreakMinutes || DB.dailyBreakMinutes;
          DB.dailyHours = settings.dailyHours || DB.dailyHours;
          DB.payRate = settings.payRate || DB.payRate;
          DB.autoCheckIn = settings.autoCheckIn !== undefined ? settings.autoCheckIn : DB.autoCheckIn;
          if (settings.autoLeaveMiss !== undefined) DB.autoLeaveMiss = settings.autoLeaveMiss !== false;
          if (settings.followTodayOnChange !== undefined) DB.followTodayOnChange = settings.followTodayOnChange !== false;
          /* v1.1.267：到达证据/启用日随云端设置同步——本机与云端取并集（按时间戳大者） */
          try {
            if (settings.autoLeaveSince && /^\d{4}-\d{2}-\d{2}$/.test(settings.autoLeaveSince) && !localStorage.getItem(AUTO_LEAVE_SINCE_KEY)) {
              localStorage.setItem(AUTO_LEAVE_SINCE_KEY, settings.autoLeaveSince);
            }
            if (settings.fenceSeen && typeof settings.fenceSeen === "object") {
              var _lm = fenceSeenMap();
              Object.keys(settings.fenceSeen).forEach(function (k) {
                if (settings.fenceSeen[k] && (!_lm[k] || Number(settings.fenceSeen[k]) > Number(_lm[k]))) _lm[k] = settings.fenceSeen[k];
              });
              localStorage.setItem(FENCE_SEEN_KEY, JSON.stringify(_lm));
            }
          } catch (eFS) { _silent("fenceSeen.dl", eFS); }
          DB.powerMode = settings.powerMode || DB.powerMode;
          DB.pollInterval = settings.pollInterval || DB.pollInterval;
          // v107修复：恢复按日自定义班次（此前下载不还原，一经小程序中转即丢失）
          DB.dailyStartTimeMap = settings.dailyStartTimeMap || DB.dailyStartTimeMap;
          DB.dailyEndTimeMap = settings.dailyEndTimeMap || DB.dailyEndTimeMap;
          DB.dailyBreakMap = settings.dailyBreakMap || DB.dailyBreakMap;
          DB.dailyHoursMap = settings.dailyHoursMap || DB.dailyHoursMap;
          // v3：恢复账面配置层（历史快照/周几规则/计费模式不因换设备或小程序中转丢失）
          if (settings.dayConfigMap && typeof settings.dayConfigMap === "object") DB.dayConfigMap = settings.dayConfigMap;
          if (settings.weekdayRules && typeof settings.weekdayRules === "object") DB.weekdayRules = settings.weekdayRules;
          /* v1.1.272：云端来自旧版（无 weekdayRuleSync:271 标记）→ 拉下来后同样对齐一次并回传 */
          if (settings.weekdayRuleSync !== 271) {
            DB._weekdayRuleSync271 = 1;
            try { if (_weekdayRules271On(DB) > 0) DB._migratedCloud271 = true; } catch (e) {}
          }
          if (settings.billMode) DB.billMode = settings.billMode;
          if (settings.vpnKeepAlive) DB.vpnKeepAlive = settings.vpnKeepAlive;
          /* v1.1.57：假期按自己的时间戳判定，不被整体 settings 覆盖
             —— 云端假期更新才采用云端；本地更新则标记待上传，下次同步推上去 */
          var _keepDirty280 = false;
          (function () {
            var cloudHolTs = Number(settings.holidaysUpdatedAt) || 0;
            var localHolTs = Number(DB.holidaysUpdatedAt) || 0;
            if (Array.isArray(settings.holidays) && cloudHolTs > localHolTs) {
              DB.holidays = settings.holidays;
              DB.holidaysUpdatedAt = cloudHolTs;
            } else if (localHolTs > cloudHolTs) {
              _keepDirty280 = true;
            }
          })();
          DB._cloudUpdatedAt = cloudSettingsTs;
          DB._localSettingsUpdatedAt = Math.max(localEditTs280, cloudSettingsTs);
          delete DB._settingsPending;
          // v107修复：云端设置落地后重置指纹与脏标记，避免把刚下载的设置当作用户修改回传覆盖
          _lastSettingsFp = settingsFingerprint(); _settingsDirty = _keepDirty280;
          if (_keepDirty280) DB._settingsPending = 1;
          /* v1.1.272：云端旧规则被就地迁移过 → 标记脏，下次同步把对齐后的规则回传云端 */
          if (DB._migratedCloud271) { delete DB._migratedCloud271; _settingsDirty = true; DB._settingsPending = 1; }
          saveDB();
          renderAll();
          Logger.debug("Settings updated from cloud");
        }

        // 合并记录（v107修复：合并键 id 优先、dateKey_type_time 兜底——
        // 本地记录此前缺 dateKey，键恒为 undefined_in_… 与云端永不命中，同一打卡每次下载翻倍；
        // 软删除墓碑双向传播，云端 deleted:true 会同步标记本地记录）
        let mergedCount = 0, cloudTotal = 0;
        /* v1.1.18：取云端记录里带的 _openid 尾号，和本地绑定到的 openid 尾号比对。
           两者不一致就说明「云端那份数据写在了另一个身份下」——APK 自己读得到、
           小程序永远读不到，这是"上传成功但对端空白"最典型的成因，
           以前只能靠猜，现在直接报出来。 */
        let cloudOpenidTail = "";
        /* v1.1.19：优先用云函数直接回传的 ownerOpenid（它就是写入时用的身份），
           比从记录里取样更可靠——增量下载可能一条都不返回，取样会落空。 */
        if (res.data && res.data.ownerOpenid) {
          cloudOpenidTail = String(res.data.ownerOpenid).slice(-6);
        }
        if (!cloudOpenidTail && Array.isArray(records)) {
          for (let i = 0; i < records.length; i++) {
            const rr = records[i];
            if (rr && rr._openid) { cloudOpenidTail = String(rr._openid).slice(-6); break; }
          }
        }
        const localOpenidTail = String(cloudSyncState.openid || "").slice(-6);
        if (records && records.length > 0) {
          cloudTotal = records.length;
          let changed = false;
          records.forEach(r => {
            if (!r || typeof r.time !== "number") return;
            if (!r.dateKey) r.dateKey = dateKey(new Date(r.time));
            // v111fix3：updatedAt 可能为 ISO 字符串（云端 Date 序列化），归一化为时间戳
            if (r.updatedAt && typeof r.updatedAt !== "number") r.updatedAt = new Date(r.updatedAt).getTime() || 0;
            if (!r.updatedAt) r.updatedAt = r.time;
            const key = `${r.dateKey}_${r.type}_${r.time}`;
            const localIdx = DB.records.findIndex(x =>
              (r.id && x.id === r.id) || `${x.dateKey}_${x.type}_${x.time}` === key);
            if (localIdx >= 0) {
              const local = DB.records[localIdx];
              if ((r.updatedAt || r.time) >= (local.updatedAt || local.time)) {
                DB.records[localIdx] = Object.assign({}, local, r, { syncedAt: Date.now() });
                changed = true;
              }
            } else if (!r.deleted) {
              // 云端新增（本地不存在的非墓碑记录才补入）
              DB.records.push(Object.assign({}, r, { syncedAt: Date.now() }));
              changed = true;
            }
          });
          if (changed) {
            mergedCount = records.length;
            DB.records.sort((a, b) => b.time - a.time);
            saveDB();
            renderAll();
            Logger.debug("Downloaded records merged from cloud");
          }
        }

        cloudSyncState.lastSync = Date.now();
        localStorage.setItem("cloud_last_sync", cloudSyncState.lastSync);
        /* v1.1.19：云函数现在只回增量，并额外回一个 total（该账号云端总条数）。
           cloudTotal 统一用 total，避免"增量只回 3 条"被误读成"云端只有 3 条"。 */
        if (res.data && typeof res.data.total === "number") cloudTotal = res.data.total;
        cloudSyncState.lastDownloadAt = Date.now();
        localStorage.setItem("cloud_last_download", cloudSyncState.lastDownloadAt);
        return { ok: true, merged: mergedCount, cloudTotal: cloudTotal,
                 returned: (records && records.length) || 0,
                 cloudSettings: !!settings, ms: Date.now() - tStart,
                 cloudOpenidTail: cloudOpenidTail, localOpenidTail: localOpenidTail };
      }
      Logger.warn("sync 下载返回非 0:", res && res.code, res && (res.msg || res.message));
      return { ok: false, code: res && res.code, msg: (res && (res.msg || res.message)) || "" };
    } catch (e) {
      Logger.error("syncFromCloud error:", e);
      return { ok: false, err: (e && (e.message || e.errMsg)) || String(e) };
    }
  }

  // 双向同步（上传本地 + 下载云端）
  async function bidirectionalSync(opts) {
    const silent = !!(opts && opts.silent);
    if (!cloudSyncState.isLoggedIn) {
      Logger.debug("Not logged in, skip sync");
      if (!silent) toast("尚未绑定微信，无法同步。请先在设置里绑定", "warn", 5000);
      return { ok: false, reason: "not_bound" };
    }

    if (!silent) toast("正在同步数据...", "ok", 1500);

    let st = { ok: true }, up = { ok: true, uploaded: 0 }, dn = { ok: true };
    const tAll = Date.now();
    try {
      // 先上传本地数据
      st = (await syncSettingsToCloud()) || { ok: true };
      up = (await syncRecordsToCloud()) || { ok: true, uploaded: 0 };
      /* v1.1.19：没有新东西要传、且两分钟内刚下载过，就不必再拉一遍全量。
         后台静默轮询时这一条能省掉绝大多数空转；手动同步不受影响。 */
      const fresh = cloudSyncState.lastDownloadAt &&
        (Date.now() - cloudSyncState.lastDownloadAt < 120000);
      if (silent && fresh && !(up.uploaded > 0) && !st.changed) {
        dn = { ok: true, skipped: "fresh" };
        Logger.debug("Skip download: nothing uploaded & recently synced");
      } else {
        dn = (await syncFromCloud()) || { ok: true };
      }
    } catch (e) {
      Logger.error("bidirectionalSync error:", e);
      if (!silent) toast("同步失败：" + ((e && (e.message || e.errMsg)) || e), "bad", 7000);
      return { ok: false, err: String(e) };
    }

    /* v1.1.16：不再无条件报"同步完成"。
       任何一步返回非 0 都必须如实说明是哪一步、错误码是什么——
       之前的假成功让人无法判断"小程序没数据"到底卡在上传、鉴权还是下载。 */
    const bad = [["设置", st], ["记录上传", up], ["数据下载", dn]]
      .find(([, r]) => r && r.ok === false && !r.skipped);
    if (bad) {
      const [step, r] = bad;
      let raw, detail;
      if (r.code != null) {
        raw = (r.msg || "");
        detail = "错误码 " + r.code + (raw ? "：" + raw : "");
        // v1.1.18：分批上传时指明是第几批失败，便于判断是不是记录太多
        if (step === "记录上传" && r.failedBatch) {
          detail += "（第 " + r.failedBatch + " 批失败，该批 " + (r.batchSize || 0) + " 条；已成功上传 "
            + (r.uploaded || 0) + " / 共 " + (r.attempted || 0) + " 条）";
        }
      } else {
        raw = r.err || window._lastCloudErr || "";
        detail = raw || "网络或云函数不可达";
        if (step === "记录上传" && r.uploaded) detail += "（已成功上传 " + r.uploaded + " 条）";
      }
      Logger.warn("同步失败步骤:", step, r);
      /* v1.1.20：云函数有时会回一大串原始报错（带文档链接、多层 write errors），
         toast 弹出来会糊满整屏。这里只截前 160 字用于提示，
         完整内容仍在 console 日志和「自检」报告里。 */
      const brief = detail.length > 160 ? detail.slice(0, 160) + "…（详见自检）" : detail;
      if (!silent) toast(step + "失败 · " + brief, "bad", 9000);
      return { ok: false, step: step, code: r.code, msg: detail };
    }

    if (up.uploaded > 0 && dn.cloudTotal === 0) {
      // 上传成功但云端立刻读回 0 条：典型是两端不在同一账号/绑定关系下
      if (!silent) toast("已上传 " + up.uploaded + " 条，但云端读回 0 条——请确认小程序登录的是同一个微信号", "warn", 9000);
      return { ok: false, step: "云端校验", msg: "uploaded but cloud empty" };
    }

    /* v1.1.18：身份一致性校验。云端记录的 _openid 尾号与本地绑定到的 openid
       尾号不同 → 数据写到了另一个身份下（例如云函数用了 Web SDK 的匿名 uid
       而不是绑定码对应的微信 openid）。这种状态下 APK 自己能读回、小程序永远空白
       ——正是"同步完成但收不到"的典型，必须直接点明。 */
    if (dn.cloudOpenidTail && dn.localOpenidTail && dn.cloudOpenidTail !== dn.localOpenidTail) {
      const m = "云端记录属于账号 …" + dn.cloudOpenidTail + "，而小程序账号是 …" + dn.localOpenidTail
        + "：数据写进了另一个身份，所以小程序看不到。请在云函数里改为「绑定码优先」解析身份。";
      Logger.warn("身份不一致:", dn.cloudOpenidTail, dn.localOpenidTail);
      if (!silent) toast(m, "bad", 12000);
      return { ok: false, step: "身份不一致", msg: m,
               cloudOpenidTail: dn.cloudOpenidTail, localOpenidTail: dn.localOpenidTail };
    }

    const totalMs = Date.now() - tAll;
    if (!silent) {
      toast("同步完成：上传 " + (up.uploaded || 0) + " 条" + (up.chunks ? "（" + up.chunks + " 批）" : "")
        + " · 云端共 " + (dn.cloudTotal || 0) + " 条"
        + (dn.returned != null && dn.returned !== dn.cloudTotal ? "（本次新增/变更 " + dn.returned + "）" : "")
        + (st.changed ? " · 设置已更新" : "")
        + " · 耗时 " + (totalMs / 1000).toFixed(1) + "s", "ok", 4500);
    }
    return { ok: true, uploaded: up.uploaded || 0, cloudTotal: dn.cloudTotal || 0,
             returned: dn.returned, ms: totalMs };
  }

  /* v1.1.16：全量重传。
     增量游标按每条记录的 syncedAt 判断，换绑新绑定码/换微信号/重装后
     云端是另一份数据集，而本地记录都标着"已同步"，于是一条都不传，
     表现出来就是"APK 说同步完成、小程序永远是空的"。 */
  async function forceFullResync() {
    if (!cloudSyncState.isLoggedIn) { toast("请先绑定微信后再试", "warn", 5000); return; }
    const n = (DB.records || []).length;
    /* v1.1.30：这一步会把所有记录的时间戳刷新为当前时刻并重传，
       用来让对端重新拉取全量；误点会把对端的"较新版本"判成本机更新，所以先确认。 */
    const go = await customConfirm("全量重传",
      "将把本地 " + n + " 条记录的时间戳刷新为当前时刻并重新上传，用于让小程序重新拉取全部数据。"
      + "如果你只是日常同步，不需要点这个。", "开始重传");
    if (!go) return;
    const nowTs = Date.now();
    /* v1.1.23：光把 syncedAt 清零没用。
       云函数写库前会比对 updatedAt：只有「本地 updatedAt ≥ 云端 updatedAt」才允许覆盖。
       本地记录的 updatedAt 是它被创建/编辑的时刻，一定早于上次上传时间，
       于是整批都会被判成"云端更新"而跳过——云端 updatedAt 永远不会被刷新。
       对端（小程序）是按 lastSyncTime 取增量的，它只认云端 updatedAt，
       所以它那边的游标一旦走到前面（比如早先同步失败却推进了游标），
       就再也拉不到历史，表现就是"云端有数据、小程序永远空白"。
       这里把本地记录的 updatedAt 一并推到当前时刻，强制云端重写一遍时间戳，
       对端下次同步就能把 83 条全部重新取回。 */
    (DB.records || []).forEach(function(r) { r.syncedAt = 0; r.updatedAt = nowTs; });
    _settingsDirty = true;
    cloudSyncState.lastDownloadAt = 0;          // 顺带重新拉一遍云端全量
    localStorage.removeItem("cloud_last_download");
    saveDB();
    toast("已重置 " + n + " 条记录并刷新时间戳，开始全量上传…", "ok", 3000);
    await bidirectionalSync();
  }

  /* v1.1.25：核对绑定状态。
     已绑定态也能查一次：云端那条 binding 还在不在、openid 与本机是否同一个。
     常见场景是——本地显示已绑定，但云端记录被清/被别处解绑，同步一直报 -1。 */
  async function verifyBindStatus() {
    const code = localStorage.getItem("bound_bind_code") || "";
    if (!code) { toast("本地没有绑定码，请解绑后重新绑定", "warn", 5000); return; }
    toast("正在核对云端绑定…", "ok", 1200);
    try {
      const res = await cloudCall("checkBind", { bindCode: code });
      if (res && res.code === 0 && res.data && res.data.openid) {
        const cloudOid = String(res.data.openid);
        const same = !!cloudSyncState.openid && cloudOid === cloudSyncState.openid;
        if (same) {
          toast("绑定有效：云端与本机是同一个微信账号（尾号 " + cloudOid.slice(-6) + "）", "ok", 6000);
        } else {
          toast("绑定已变化：云端是 …" + cloudOid.slice(-6) + "，本机是 …"
            + String(cloudSyncState.openid || "").slice(-6) + "，建议解绑后重新绑定", "warn", 8000);
        }
      } else {
        toast("云端查不到这个绑定码（可能已在别处解绑），请解绑后重新绑定", "warn", 7000);
      }
    } catch (e) {
      toast("核对失败：" + ((e && (e.message || e.errMsg)) || e), "bad", 6000);
    }
  }

  /* v1.1.18：云同步自检。
     目的：不再靠"同步完成"这种含糊提示猜问题。一次跑完 4 项并把结论写清楚：
       ① 本地绑定态（openid 尾号 / 绑定码在不在）
       ② checkBind 云端怎么回（绑没绑、绑到哪个 openid）
       ③ 上传：待传多少条、分几批、每批结果
       ④ 下载：云端到底有多少条、这些记录的 _openid 尾号是否等于本机绑定到的 openid
     第 ④ 项是决定性的：不一致就说明数据写进了另一个身份，APK 自己读得到、
     小程序永远读不到。报告可一键复制发给别人排查。 */
  function showSelfCheckReport(text) {
    const old = document.getElementById("selfcheck-ov");
    if (old) old.remove();
    const ov = document.createElement("div");
    ov.id = "selfcheck-ov";
    ov.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:14px";
    const box = document.createElement("div");
    box.style.cssText = "background:#0b1220;color:#dbe7ff;border:1px solid #22314f;border-radius:12px;max-width:560px;width:100%;max-height:86vh;display:flex;flex-direction:column;overflow:hidden";
    box.innerHTML = '<div style="padding:10px 14px;border-bottom:1px solid #22314f;font-weight:600;font-size:13px">云同步自检结果</div>'
      + '<pre id="selfcheck-pre" style="margin:0;padding:12px 14px;overflow-y:auto;overflow-x:hidden;flex:1;font-size:11.5px;line-height:1.65;white-space:pre-wrap;word-break:break-all"></pre>'
      + '<div style="padding:10px 14px;border-top:1px solid #22314f;display:flex;gap:8px;justify-content:flex-end">'
      + '<button id="selfcheck-copy" class="fbtn">复制报告</button>'
      + '<button id="selfcheck-close" class="fbtn primary">关闭</button></div>';
    ov.appendChild(box);
    document.body.appendChild(ov);
    box.querySelector("#selfcheck-pre").textContent = text;
    box.querySelector("#selfcheck-close").addEventListener("click", () => ov.remove());
    box.querySelector("#selfcheck-copy").addEventListener("click", function() {
      const done = function() { toast("报告已复制，可直接粘贴发送", "ok"); };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function() { fallback(); });
        } else { fallback(); }
      } catch (e) { fallback(); }
      function fallback() {
        const ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        try { document.execCommand("copy"); done(); } catch (e2) { toast("复制失败，请长按选择文本", "warn"); }
        ta.remove();
      }
    });
  }

  async function cloudSelfCheck() {
    if (!cloudSyncState.isLoggedIn) { toast("请先绑定微信后再自检", "warn", 5000); return; }
    const bindCode = localStorage.getItem("bound_bind_code") || "";
    const localTail = String(cloudSyncState.openid || "").slice(-6);
    const L = [];
    L.push("WorkTime v" + APP_VERSION + " 云同步自检");
    L.push("时间 " + new Date().toLocaleString());
    L.push("设备 " + String(cloudSyncState.deviceId || "-").slice(0, 16));
    L.push("本地 openid 尾号 " + (localTail || "（空！）"));
    L.push("绑定码 " + (bindCode || "（本地没有！这会导致云函数认不出你是谁）"));
    L.push("");

    // ① checkBind
    let cb = null, cbErr = "";
    try { cb = await cloudCall("checkBind", { bindCode: bindCode }); }
    catch (e) { cbErr = (e && (e.message || e.errMsg)) || String(e); }
    if (cbErr) {
      L.push("[绑定查询] 调用失败：" + cbErr);
    } else {
      const cbo = (cb && cb.data && cb.data.openid) ? String(cb.data.openid) : "";
      L.push("[绑定查询] code=" + (cb && cb.code) + " 已绑定=" + (!!(cb && cb.data && cb.data.bound))
        + " 绑定到 openid 尾号 " + (cbo ? cbo.slice(-6) : "（无）"));
      if (cbo && localTail && cbo.slice(-6) !== localTail) {
        L.push("  ⚠ 云端绑定记录里的 openid 与本地缓存的不一致，建议先「解绑」再重新绑定");
      }
    }
    L.push("");

    // ② 上传
    const up = await syncRecordsToCloud();
    if (up.skipped) {
      L.push("[上传] 跳过：" + up.skipped);
    } else if (up.ok) {
      L.push("[上传] 成功 " + (up.uploaded || 0) + " 条（" + (up.chunks || 0) + " 批，并发 "
        + UPLOAD_CONCURRENCY + "，耗时 " + ((up.ms || 0) / 1000).toFixed(2) + "s），本地共 "
        + (up.total || 0) + " 条");
    } else {
      L.push("[上传] 失败 code=" + (up.code != null ? up.code : "-") + " msg=" + (up.msg || up.err || "-")
        + (up.failedBatch ? "（第 " + up.failedBatch + " 批，每批 " + up.batchSize + " 条；已成功 " + up.uploaded + " 条，耗时 " + ((up.ms || 0) / 1000).toFixed(2) + "s）" : ""));
    }
    L.push("");

    // ③ 下载探针（带上次下载游标，顺带验证增量是否生效）
    let dn = null, dnErr = "", dnMs = 0;
    const dnT0 = Date.now();
    try {
      dn = await cloudCall("sync", { direction: "download", dataType: "all",
        deviceId: cloudSyncState.deviceId, lastSyncTime: cloudSyncState.lastDownloadAt || 0,
        bindCode: bindCode });
    } catch (e) { dnErr = (e && (e.message || e.errMsg)) || String(e); }
    dnMs = Date.now() - dnT0;
    let cloudRecs = [], cloudTotalNum = 0;
    if (dnErr) {
      L.push("[下载] 调用失败：" + dnErr);
    } else if (!dn || dn.code !== 0) {
      L.push("[下载] 返回非 0：code=" + (dn && dn.code) + " msg=" + ((dn && (dn.msg || dn.message)) || "-"));
    } else {
      cloudRecs = (dn.data && dn.data.records) || [];
      cloudTotalNum = (dn.data && typeof dn.data.total === "number") ? dn.data.total : cloudRecs.length;
      /* v1.1.23：把"墓碑"拆出来。云端条数常常比本地多，多出来的基本都是
         被覆盖/删除后留下的 deleted:true 墓碑（小程序渲染时会过滤掉），
         不拆开看会误以为"云端多了一堆脏数据"。 */
      const delN = cloudRecs.filter(function (r) { return r && r.deleted; }).length;
      const liveN = cloudRecs.length - delN;
      const localLive = (DB.records || []).filter(function (r) { return !r.deleted; }).length;
      L.push("[下载] code=0，云端共 " + cloudTotalNum + " 条 = 正常 " + liveN + " + 墓碑 " + delN
        + "；本次返回 " + cloudRecs.length + " 条，耗时 " + (dnMs / 1000).toFixed(2) + "s，设置"
        + (dn.data && dn.data.settings ? "存在" : "不存在"));
      L.push("[本地] 正常记录 " + localLive + " 条" + (localLive === liveN ? "（与云端一致）" : "（与云端正常条数不一致）"));
    }
    L.push("");

    // ④ 身份比对（决定性）
    let cloudTail = "";
    if (dn && dn.data && dn.data.ownerOpenid) cloudTail = String(dn.data.ownerOpenid).slice(-6);
    for (let i = 0; i < cloudRecs.length && !cloudTail; i++) {
      if (cloudRecs[i] && cloudRecs[i]._openid) { cloudTail = String(cloudRecs[i]._openid).slice(-6); break; }
    }
    L.push("[身份比对] 云端写入身份尾号 " + (cloudTail || "（云端未返回）")
      + " / 本地绑定 " + (localTail || "（空）"));
    L.push("");
    L.push("—— 结论 ——");
    if (!bindCode) {
      L.push("本地没有绑定码：云函数无法识别你的账号，上传会返回「未授权 -1」。请在设置里解绑后重新绑定。");
    } else if (up.ok && (up.uploaded || 0) === 0 && cloudTotalNum === 0) {
      L.push("本地没有待传记录，云端也是空的：说明这些记录早已标记为已同步，但云端确实没有。");
      L.push("请点「全量重传」再自检一次。");
    } else if (cloudTotalNum > 0 && cloudTail && localTail && cloudTail !== localTail) {
      L.push("★ 身份不一致：数据写进了账号 …" + cloudTail + "，而本机绑定的是 …" + localTail + "。");
      L.push("  所以 APK 自己读得到、小程序永远空白。需要在云函数里把身份解析改成");
      L.push("  「绑定码优先、微信上下文兜底」（只需重新部署云函数，不用改小程序代码）。");
    } else if (cloudTotalNum > 0 && !cloudTail) {
      L.push("云端没返回写入身份，且记录里也找不到 _openid：小程序按 _openid 查会永远查不到。");
      L.push("  需要云函数写入时显式带上 _openid（值为绑定码解析出的 openid）。");
    } else if (cloudTotalNum > 0 && cloudTail === localTail) {
      L.push("身份一致、云端已有 " + cloudTotalNum + " 条：APK 侧链路是通的。");
      L.push("  若小程序仍空白，问题在小程序读的那一端（未登录同一微信号 / 本地缓存未刷新）。");
    } else {
      L.push("上传未成功且云端为空：请按上面的错误码排查（-1 未授权 / -2 记录过多 / 超时）。");
    }
    showSelfCheckReport(L.join("\n"));
  }

  /* v1.1.19：分级轮询——前台 3 分钟、后台 30 分钟。
     原来固定 30 分钟一趟，打卡完要等最多半小时另一端才看得到。
     用 setTimeout 链而不用 setInterval，间隔才能随前后台切换动态调整；
     回到前台时立即补一次，并把节奏切回前台档。 */
  function _syncTickMs() {
    try {
      return (typeof document !== "undefined" && document.visibilityState === "hidden")
        ? SYNC_BG_MS : SYNC_FG_MS;
    } catch (e) { return SYNC_FG_MS; }
  }
  function scheduleNextSync(delay) {
    if (cloudSyncState.syncInterval) {
      clearTimeout(cloudSyncState.syncInterval);
      cloudSyncState.syncInterval = null;
    }
    const wait = (typeof delay === "number" && delay >= 0) ? delay : _syncTickMs();
    cloudSyncState.syncInterval = setTimeout(async function() {
      try { await bidirectionalSync({ silent: true }); } catch (e) { Logger.warn("auto sync error:", e); }
      scheduleNextSync();
    }, wait);
  }

  // 启动自动同步（前台 3 分钟 / 后台 30 分钟）
  function startAutoSync() {
    bidirectionalSync();
    scheduleNextSync();
    Logger.debug("Auto sync started: fg=" + (SYNC_FG_MS / 60000) + "min bg=" + (SYNC_BG_MS / 60000) + "min");
  }

  // 停止自动同步
  function stopAutoSync() {
    if (cloudSyncState.syncInterval) {
      clearTimeout(cloudSyncState.syncInterval);
      cloudSyncState.syncInterval = null;
    }
  }

  // 前后台切换：回前台补一次并提速，切后台降频
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", function() {
      /* v1.1.26：无论是否登录都补渲染一次绑定区，避免某次重绘把它冲空后没人补 */
      try { renderCloudBindStatus(); } catch (e) {}
      if (!cloudSyncState.isLoggedIn) return;
      if (document.visibilityState === "visible") {
        // 刚同步过（15 秒内）就不重复跑，避免每次切页都打一遍云函数
        if (!cloudSyncState.lastSync || Date.now() - cloudSyncState.lastSync > 15000) {
          bidirectionalSync({ silent: true });
        }
        scheduleNextSync(SYNC_FG_MS);
      } else {
        scheduleNextSync(SYNC_BG_MS);
      }
    });
  }

  // 初始化云同步状态
  function initCloudSync() {
    /* v1.1.19：先把 CloudBase 的匿名会话预热起来（后台静默），
       这样用户第一次点同步时不用再等匿名登录 + 云函数冷启动那 1~3 秒。 */
    try { _ensureCloudbase().catch(function() {}); } catch (e) {}
    /* v1.1.25：localStorage 丢了但 DB 里还有绑定信息 → 救回来。
       重启后显示"未绑定微信"却又让你重新输绑定码，多半就是这一层断的。 */
    if (!cloudSyncState.openid && DB && DB.cloudOpenid) {
      cloudSyncState.openid = DB.cloudOpenid;
      if (DB.cloudBindCode) localStorage.setItem("bound_bind_code", DB.cloudBindCode);
      localStorage.setItem("cloud_openid", DB.cloudOpenid);
      Logger.warn("绑定信息从 DB 备份恢复:", DB.cloudOpenid);
    }
    // 如果有openid，尝试恢复登录状态
    if (cloudSyncState.openid) {
      cloudSyncState.isLoggedIn = true;
      Logger.debug("Cloud sync restored, openid:", cloudSyncState.openid);
      /* v1.1.269：等 SQLite 首读合并完再开自动同步——否则云同步里的 saveDB 可能先写库 */
      wtWaitBootData().then(function() { startAutoSync(); });
    } else {
      Logger.debug("Cloud sync not bound, waiting for bind");
    }
  }

  // initCloudSync() 已在页面初始化时调用（ensureDeviceId 之后）

  /* ===================== 绑定UI ===================== */
  // 在设置面板中添加绑定入口
  /* v1.1.24：通用复制。WebView 里 navigator.clipboard 在非 https/无权限时会失败，
     失败就用隐藏 textarea + execCommand 兜底，两条路都不通才提示手动长按。 */
  function copyText(text, okMsg) {
    const done = function () { toast(okMsg || "已复制", "ok"); };
    const fallback = function () {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        const ok = document.execCommand("copy");
        ta.remove();
        if (ok) done(); else toast("复制失败，请长按文字手动选择", "warn", 5000);
      } catch (e) {
        toast("复制失败，请长按文字手动选择", "warn", 5000);
      }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else { fallback(); }
    } catch (e) { fallback(); }
  }

  /* v1.1.26：绑定区自诊断。
     目的：出现"整块消失"时不用再猜——版本、登录态、openid 尾号、
     容器在不在、渲染了几次、上次报什么错，全写在这一行。
     它是独立元素，即使绑定区渲染失败也照样会写。 */
  let _bindRenderCount = 0, _bindLastErr = "";
  function updateBindDiag() {
    try {
      const el = document.getElementById("bind-diag");
      if (!el) return;
      const c = document.getElementById("cloud-bind-status");
      const hasErr = !!_bindLastErr || !!window._lastJsErr;
      if (!hasErr && !window._bindDebug) { el.textContent = ""; el.style.display = "none"; return; }
      el.style.display = "";
      el.style.color = hasErr ? "#ff9a9a" : "var(--faint)";
      el.textContent = (_bindLastErr || "诊断") + " · v" + APP_VERSION
        + " · 登录 " + (cloudSyncState.isLoggedIn ? "是" : "否")
        + " · openid " + ((cloudSyncState.openid || "").slice(-6) || "-")
        + " · 绑定码 " + ((localStorage.getItem("bound_bind_code") || "").slice(-6) || "-")
        + " · 容器 " + (c ? "有" : "无")
        + " · 子节点 " + (c ? c.children.length : 0)
        + " · 渲染 " + _bindRenderCount + " 次"
        + (_bindLastErr ? " · 错误 " + _bindLastErr : "");
    } catch (e) {}
  }

  function renderCloudBindStatus() {
    const container = $("#cloud-bind-status");
    if (!container) { _bindLastErr = "容器不存在"; updateBindDiag(); return; }
    _bindRenderCount++;
    _bindLastErr = "";
    window._lastJsErr = "";
    /* v1.1.24：内容没变就不重绘。
       原来 renderAll 每次都会重建这块 innerHTML —— 长按选绑定码时刚出现选择手柄，
       一次重绘就把选区清掉，用户看到的就是"不让我复制"。 */
    /* v1.1.27：撤掉 v1.1.24 的"内容没变就跳过渲染"。
       那段跳过的初衷只是让长按选绑定码时不被重绘冲掉选区，但代价是：
       只要有一次渲染被判定为"没变化"，这块就可能一直停在旧内容、
       甚至停在上面的静态占位——也就是你看到的"整块消失"。
       现在既然有了「复制绑定码」按钮，长按选区已经不重要，直接每次都渲染，简单可靠。 */

    if (cloudSyncState.isLoggedIn) {
      container.innerHTML = `
        <div class="cloud-status online">
          <span class="cloud-dot"></span>
          <span>已绑定微信 (${(cloudSyncState.openid || "").substr(0, 8)}...)</span>
          <button class="fbtn" id="btn-sync-now">立即同步</button>
          <button class="fbtn" id="btn-full-resync">全量重传</button>
          <button class="fbtn" id="btn-self-check">自检</button>
          <button class="fbtn" id="btn-verify-bind">检查绑定</button>
          <button class="fbtn" id="btn-unbind">解绑</button>
        </div>
        <div class="hint set-note" style="margin-top:6px;font-size:10.5px">
          账号 ${escapeHtml((cloudSyncState.openid || "").split("").slice(-6).join(""))}… · 设备 ${escapeHtml((cloudSyncState.deviceId || "").slice(0, 10))}…
          · 小程序需登录同一微信号才能看到这份数据
        </div>
      `;
      updateBindDiag();
      $("#btn-sync-now").addEventListener("click", function() { bidirectionalSync(); });
      $("#btn-full-resync").addEventListener("click", forceFullResync);
      $("#btn-self-check").addEventListener("click", function() { cloudSelfCheck(); });
      $("#btn-verify-bind").addEventListener("click", function() { verifyBindStatus(); });
      $("#btn-unbind").addEventListener("click", () => {
        wtConfirmBox("确定解除绑定吗？解绑后数据不再同步", { title: "解除绑定", ok: "确认解绑", danger: true }).then(function (ok) {
          if (!ok) return;
          cloudSyncState.isLoggedIn = false;
          cloudSyncState.openid = "";
          localStorage.removeItem("cloud_openid");
          localStorage.removeItem("bound_bind_code"); // v107修复：解绑时一并清除绑定码
          cloudSyncState.lastDownloadAt = 0;
          localStorage.removeItem("cloud_last_download");
          try { delete DB.cloudOpenid; delete DB.cloudBindCode; saveDB(); } catch (e) { _silent("db.unbind", e); }
          stopAutoSync();
          renderCloudBindStatus();
          toast("已解除绑定", "ok");
        });
      });
    } else {
      const bindCode = generateBindQR();
      container.innerHTML = `
        <div class="cloud-status offline">
          <span class="cloud-dot"></span>
          <span>未绑定微信</span>
          <div class="bind-section">
            <div class="bind-code" id="bind-code-text">${bindCode}</div>
            <div class="bind-desc set-note">在小程序「我的」→「设备绑定」中输入此代码（点一下代码也能复制）</div>
            <button class="fbtn" id="btn-copy-bind">复制绑定码</button>
            <button class="fbtn primary" id="btn-check-bind">检查绑定状态</button>
          </div>
        </div>
      `;
      $("#btn-copy-bind").addEventListener("click", function () {
        copyText(bindCode, "绑定码已复制：" + bindCode);
      });
      $("#bind-code-text").addEventListener("click", function () {
        copyText(bindCode, "绑定码已复制：" + bindCode);
      });
      updateBindDiag();
      $("#btn-check-bind").addEventListener("click", async () => {
        toast("正在查询云端...", "ok", 1200);
        try {
          const res = await checkBindStatus();
          if (res) {
            renderCloudBindStatus();
          } else if (window._lastCloudErr) {
            // v111fix5：诊断模式——把真实云端报错显示出来
            toast("云端调用失败: " + window._lastCloudErr, "warn", 6000);
          } else {
            toast("云端返回：该码未绑定（请核对小程序输入的是否为此码）", "warn", 4000);
          }
        } catch (e) {
          toast("异常: " + (e && e.message ? e.message : e), "warn", 6000);
        }
      });
    }
  }

  // 每次打卡后触发同步
  function onRecordChange() {
    /* v1.1.19：打卡后 3 秒内合并上传（原来 5 秒），
       并且只管"上传"——不连带跑一遍全量下载，点完签到很快就进云端。 */
    if (cloudSyncState.isLoggedIn) {
      clearTimeout(window._syncDebounceTimer);
      window._syncDebounceTimer = setTimeout(async () => {
        try {
          const up = await syncRecordsToCloud();
          if (up && up.ok && up.uploaded > 0) {
            Logger.debug("打卡已上传 " + up.uploaded + " 条，耗时 " + up.ms + "ms");
          }
        } catch (e) { Logger.warn("onRecordChange upload error:", e); }
      }, 3000);
    }
  }

  // 监听设置变更
  function onSettingsChange() {
    if (cloudSyncState.isLoggedIn) {
      clearTimeout(window._settingsSyncTimer);
      window._settingsSyncTimer = setTimeout(() => {
        syncSettingsToCloud();
      }, 3000);
    }
  }

  /* ===================== 原有AI聊天代码... ===================== */
  if (aiSend) aiSend.addEventListener("click", sendMessage);
  if (aiInput) aiInput.addEventListener("keydown", function(e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });

  // 初始化云同步（v1.1.28：单独 try，避免它抛错导致 window.CloudSync 永远挂不上）
  try { initCloudSync(); } catch (e) {
    writeBindDiag("云同步初始化失败: " + ((e && e.message) || e));
  }

  // v107修复：把云同步接口暴露到全局作用域——
  // 此前 onRecordChange/renderCloudBindStatus/syncFromCloud/cloudSyncState 全部困在
  // initAIChat 闭包内，addRecord、tryRestoreIDB、renderSettings 的调用全部静默失败：
  // 打卡后云同步从不触发、绑定 UI 不渲染、"本地无备份从云端恢复"永不执行
  window.CloudSync = {
    state: cloudSyncState,
    onRecordChange: onRecordChange,
    onSettingsChange: onSettingsChange,
    syncFromCloud: syncFromCloud,
    syncRecordsToCloud: syncRecordsToCloud,
    syncSettingsToCloud: syncSettingsToCloud,
    // v111fix7：供早退确认流程标记设置变更（dailyEndTimeMap 改动需同步）
    markSettingsDirty: function() { _settingsDirty = true; },
    bidirectionalSync: bidirectionalSync,
    forceFullResync: forceFullResync,
    // v1.1.18：云同步自检（输出可复制的诊断报告）
    cloudSelfCheck: cloudSelfCheck,
    verifyBindStatus: verifyBindStatus,
    renderCloudBindStatus: renderCloudBindStatus,
    checkBindStatus: checkBindStatus,
    // T6.2：暴露 cloudCall 给 Place 检索等场景复用（匿名登录态 + 云函数）
    cloudCall: cloudCall
  };

  /* v1.1.25：导出之后立刻渲染一次绑定区。
     之前只有 renderSettings 末尾那一处调用，若那次调用发生在 window.CloudSync
     赋值之前（脚本加载顺序），这块就会停在上面的静态占位——
     也就是"未绑定微信"下面一片空白、连绑定码都没有的样子。 */
  try { renderCloudBindStatus(); } catch (e) {
    _bindLastErr = (e && e.message) || String(e);
    Logger.warn("renderCloudBindStatus on boot failed:", e);
    updateBindDiag();
  }
}


