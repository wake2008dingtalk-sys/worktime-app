/* ===== v1.1.207 自定义壁纸 =====
   照片本地压缩后存 localStorage（长边 1440、JPEG 0.82，超大再降一档），
   亮度自动测量：偏亮时把遮罩加深，保证白字可读。 */
var WP_KEY = 'wt_wallpaper';
var _wpEdit = null;      // 弹窗内的草稿状态（含 auto / tone / 原图 _src）
var _wpSaved = null;     // 已保存状态

function __wtFont() {
  var wp = getNativePlugin();
  if (wp && wp.fontInfo) {
    return wp.fontInfo().then(function (info) {
      var cs = getComputedStyle(document.body);
      return { native: info, css: cs.fontFamily, ua: navigator.userAgent.slice(0, 80) };
    }).catch(function () { return { css: getComputedStyle(document.body).fontFamily }; });
  }
  var cs = getComputedStyle(document.body);
  var el = document.createElement('span');
  el.style.cssText = 'position:absolute;visibility:hidden;font-size:40px';
  el.textContent = '字体测试Ag';
  document.body.appendChild(el);
  var w = el.getBoundingClientRect().width;
  el.remove();
  return {
    css: cs.fontFamily,
    sysFontVar: getComputedStyle(document.documentElement).getPropertyValue('--sys-font').trim(),
    probeWidth: Math.round(w),
    dpr: window.devicePixelRatio
  };
}

function wpMix(base, d) { return Math.min(1, base + d * 0.75).toFixed(2); }

function wpApply(st) {
  var root = document.documentElement;
  if (st && st.d) {
    root.style.setProperty('--wp', 'url("' + st.d + '")');
  } else {
    root.style.removeProperty('--wp');
  }
  root.style.setProperty('--wp-fit', (st && st.fit === 'contain') ? 'contain' : 'cover');
  root.style.setProperty('--wp-blur', ((st && st.blur) || 0) + 'px');
  var d = ((st && st.dim != null) ? st.dim : 28) / 100;
  root.style.setProperty('--wp-dim1', wpMix(0.28, d));
  root.style.setProperty('--wp-dim2', wpMix(0.18, d));
  root.style.setProperty('--wp-dim3', wpMix(0.72, d * 0.6));
  try { wtAdaptStatusBar(); } catch (e) {}
}

/* v1.1.259：按壁纸亮度决定状态条字色。
   取壁纸在「状态条那一带」（画面高度 55%~68%）的平均亮度，
   再乘上暗色遮罩的衰减，>0.5 判浅色壁纸用黑字，否则白字。 */
function wtWallpaperSrc() {
  var fallback = 'city-bg.jpg';
  try {
    var raw = localStorage.getItem(WP_KEY);
    if (raw) {
      var st = JSON.parse(raw);
      if (st && st.d) return st.d;
    }
  } catch (e) { _silent("wp.src", e); }
  return fallback;
}
function wtAdaptStatusBar() {
  var bar = document.querySelector(".status-bar");
  if (!bar) return;
  var img = new Image();
  img.onload = function () {
    try {
      var c = document.createElement("canvas");
      c.width = 24; c.height = 24;
      var g = c.getContext("2d");
      var y0 = Math.floor(img.height * 0.55);
      var hh = Math.max(1, Math.floor(img.height * 0.13));
      g.drawImage(img, 0, y0, img.width, hh, 0, 0, 24, 24);
      var d = g.getImageData(0, 0, 24, 24).data;
      var sum = 0, n = d.length / 4;
      for (var i = 0; i < d.length; i += 4) {
        sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      }
      var L = sum / n;
      var dim = 0.28;
      try {
        var st = JSON.parse(localStorage.getItem(WP_KEY) || "null");
        if (st && st.dim != null) dim = st.dim / 100;
      } catch (e2) {}
      var eff = L * (1 - dim * 0.9);
      bar.classList.toggle("lt-text", eff > 0.5);
      bar.classList.toggle("dk-text", eff <= 0.5);
    } catch (e3) {
      _silent("wp.statusbar", e3);
      bar.classList.add("lt-text");
    }
  };
  img.onerror = function () { bar.classList.add("lt-text"); };
  img.src = wtWallpaperSrc();
}

function wpLoad() {
  try {
    var raw = localStorage.getItem(WP_KEY);
    if (!raw) { wpApply(null); return; }
    var st = JSON.parse(raw);
    if (!st || !st.d) { wpApply(null); return; }
    _wpSaved = st;
    wpApply(st);
    var el = document.getElementById('wallpaper-desc');
    if (el) el.textContent = '当前：自定义照片（' + Math.round(st.d.length * 0.75 / 1024) + ' KB）';
  } catch (e) { wpApply(null); }
}

function wpRenderEdit() {
  var pv = document.getElementById('wp-preview');
  if (pv) pv.src = (_wpEdit && _wpEdit.d) ? _wpEdit.d : '';
  var bv = document.getElementById('wp-blur-v');
  if (bv) bv.textContent = _wpEdit.blur + 'px';
  var dv = document.getElementById('wp-dim-v');
  if (dv) dv.textContent = _wpEdit.dim + '%';
  var fd = document.getElementById('wp-fit-desc');
  if (fd) fd.textContent = _wpEdit.fit === 'contain' ? '完整显示，可能留黑边' : '铺满屏幕，会裁掉边缘';
  var ab = document.getElementById('wp-auto');
  if (ab) ab.textContent = _wpEdit.auto ? '开启' : '关闭';
  var ad = document.getElementById('wp-auto-desc');
  if (ad) ad.textContent = _wpEdit.auto ? '按曝光 / 对比 / 饱和度自动校正' : '保持原图颜色';
  var tv = document.getElementById('wp-tone-v');
  if (tv) tv.textContent = _wpEdit.tone + '%';
  var tr = document.getElementById('wp-tone');
  if (tr) tr.value = _wpEdit.tone;
  var fs = document.getElementById('wp-size');
  if (fs) fs.textContent = _wpEdit.d ? ('已选照片 · ' + Math.round(_wpEdit.d.length * 0.75 / 1024) + ' KB') : '未选择照片';
  wpApply(_wpEdit.d ? _wpEdit : null);
}

function wpStats(cv) {
  // 在 160px 缩略图上统计：平均亮度、2%/98% 分位、平均饱和度
  var w = 160, h = Math.max(1, Math.round(cv.height / cv.width * 160));
  var t = document.createElement('canvas');
  t.width = w; t.height = h;
  var c = t.getContext('2d');
  c.drawImage(cv, 0, 0, w, h);
  var d = c.getImageData(0, 0, w, h).data;
  var lums = [], satSum = 0, n = 0;
  for (var i = 0; i < d.length; i += 4) {
    var r = d[i], g = d[i + 1], b = d[i + 2];
    var l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    lums.push(l);
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    satSum += mx === 0 ? 0 : (mx - mn) / mx;
    n++;
  }
  lums.sort(function (a, b) { return a - b; });
  var at = function (p) { return lums[Math.min(lums.length - 1, Math.max(0, Math.floor(p * lums.length)))]; };
  var sum = 0; for (var k = 0; k < lums.length; k++) sum += lums[k];
  return { luma: sum / lums.length, p02: at(0.02), p98: at(0.98), sat: satSum / Math.max(1, n) };
}

function wpTone(luma, p02, p98, sat, amt) {
  // 纯函数：给定图像统计量与调色强度，返回三项修正系数（可单测）
  var g = Math.log(0.46) / Math.log(Math.max(0.04, Math.min(0.96, luma)));
  var gamma = Math.max(0.55, Math.min(1.9, 1 + (g - 1) * amt));
  var contrast = Math.min(1.42, 1 + Math.max(0, 0.52 - (p98 - p02)) * 0.9 * amt);
  var saturation = Math.min(1.38, 1 + Math.max(0, 0.30 - sat) * 1.2 * amt);
  return { gamma: gamma, contrast: contrast, saturation: saturation };
}

function wpBuild() {
  if (!_wpSrc) return;
  var MAX = 1440;
  var w = _wpSrc.width, h = _wpSrc.height;
  var k = Math.min(1, MAX / Math.max(w, h));
  var cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
  var cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  var ctx = cv.getContext('2d');
  ctx.drawImage(_wpSrc, 0, 0, cw, ch);

  var st = wpStats(cv);
  var amt = _wpEdit.auto ? (_wpEdit.tone / 100) : 0;
  if (amt > 0.01) {
    // 曝光：把中位亮度拉向 0.46；gamma 越小越亮
    var tn = wpTone(st.luma, st.p02, st.p98, st.sat, amt);
    var gamma = tn.gamma;
    if (Math.abs(gamma - 1) > 0.02) {
      var img = ctx.getImageData(0, 0, cw, ch);
      var px = img.data, lut = new Uint8Array(256);
      for (var v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(255 * Math.pow(v / 255, gamma))));
      for (var i = 0; i < px.length; i += 4) {
        px[i] = lut[px[i]]; px[i + 1] = lut[px[i + 1]]; px[i + 2] = lut[px[i + 2]];
      }
      ctx.putImageData(img, 0, 0);
    }
    // 对比与饱和：用 canvas filter 二次绘制
    var contrast = tn.contrast;
    var sat = tn.saturation;
    if (Math.abs(contrast - 1) > 0.02 || Math.abs(sat - 1) > 0.02) {
      var t2 = document.createElement('canvas');
      t2.width = cw; t2.height = ch;
      var c2 = t2.getContext('2d');
      c2.filter = 'contrast(' + contrast.toFixed(2) + ') saturate(' + sat.toFixed(2) + ')';
      c2.drawImage(cv, 0, 0);
      cv = t2; ctx = c2;
    }
  }

  var after = wpStats(cv);
  var q = 0.82, url = cv.toDataURL('image/jpeg', q);
  while (url.length > 2200000 && q > 0.5) { q -= 0.1; url = cv.toDataURL('image/jpeg', q); }

  _wpEdit.d = url;
  _wpEdit.stat = after;
  if (after.luma > 0.62) {
    _wpEdit.dim = Math.min(60, Math.max(_wpEdit.dim, 42));
    _wpEdit.autoNote = '照片偏亮，已自动加深遮罩';
  } else if (after.luma < 0.16) {
    _wpEdit.autoNote = '照片偏暗，已自动提亮';
  } else {
    _wpEdit.autoNote = '';
  }
  wpRenderEdit();
}

function wpReadFile(file) {
  if (!file) return;
  if (!/^image\//.test(file.type)) { toast('请选择图片文件'); return; }
  var fr = new FileReader();
  fr.onload = function () {
    var img = new Image();
    img.onload = function () {
      _wpSrc = img;
      wpBuild();
      if (_wpEdit.autoNote) toast(_wpEdit.autoNote);
    };
    img.onerror = function () { toast('这张图片读不出来，换一张试试'); };
    img.src = fr.result;
  };
  fr.readAsDataURL(file);
}

(function () {
  function $(id) { return document.getElementById(id); }
  var openBtn = $('open-wallpaper');
  if (!openBtn) return;

  openBtn.onclick = function () {
    var saved = _wpSaved || { d: '', blur: 0, dim: 28, fit: 'cover' };
    _wpEdit = { d: saved.d, blur: saved.blur | 0, dim: saved.dim | 0, fit: saved.fit || 'cover',
                auto: saved.auto !== false, tone: (saved.tone != null ? saved.tone : 60) };
    wpRenderEdit();
    var m = $('dlg-wallpaper'); if (m) m.classList.add('show');
  };
  var reset = $('reset-wallpaper');
  if (reset) reset.onclick = function () {
    localStorage.removeItem(WP_KEY);
    _wpSaved = null; _wpEdit = null;
    wpApply(null);
    var el = $('wallpaper-desc'); if (el) el.textContent = '当前：默认城市背景';
    toast('已恢复默认背景');
  };
  var pick = $('wp-pick'), file = $('wp-file');
  if (pick && file) {
    pick.onclick = function () { file.click(); };
    file.onchange = function () { if (file.files && file.files[0]) wpReadFile(file.files[0]); };
  }
  var blur = $('wp-blur');
  if (blur) blur.oninput = function () { _wpEdit.blur = +blur.value; wpRenderEdit(); };
  var dim = $('wp-dim');
  if (dim) dim.oninput = function () { _wpEdit.dim = +dim.value; wpRenderEdit(); };
  var ab = $('wp-auto');
  if (ab) ab.onclick = function () { _wpEdit.auto = !_wpEdit.auto; wpBuild(); };
  var tone = $('wp-tone');
  if (tone) {
    var _toneTimer = null;
    tone.oninput = function () {
      _wpEdit.tone = +tone.value;
      var tv = $('wp-tone-v'); if (tv) tv.textContent = _wpEdit.tone + '%';
      clearTimeout(_toneTimer);
      _toneTimer = setTimeout(wpBuild, 160);
    };
  }
  var fc = $('wp-fit-cover');
  if (fc) fc.onclick = function () { _wpEdit.fit = 'cover'; wpRenderEdit(); };
  var ft = $('wp-fit-contain');
  if (ft) ft.onclick = function () { _wpEdit.fit = 'contain'; wpRenderEdit(); };
  var cancel = $('wp-cancel');
  if (cancel) cancel.onclick = function () {
    wpApply(_wpSaved); _wpEdit = null;
    var m = $('dlg-wallpaper'); if (m) m.classList.remove('show');
  };
  var save = $('wp-save');
  if (save) save.onclick = function () {
    if (!_wpEdit || !_wpEdit.d) { toast('先选一张照片'); return; }
    try {
      localStorage.setItem(WP_KEY, JSON.stringify(_wpEdit));
      _wpSaved = { d: _wpEdit.d, blur: _wpEdit.blur, dim: _wpEdit.dim, fit: _wpEdit.fit,
                   auto: _wpEdit.auto, tone: _wpEdit.tone };
      wpApply(_wpSaved);
      var el = $('wallpaper-desc');
      if (el) el.textContent = '当前：自定义照片（' + Math.round(_wpSaved.d.length * 0.75 / 1024) + ' KB）';
      var m = $('dlg-wallpaper'); if (m) m.classList.remove('show');
      toast('壁纸已保存');
    } catch (e) {
      toast('保存失败：存储空间不足，换张小一点的图');
    }
  };
  wpLoad();
})();

/* ===== v1.1.212 字体样式 =====
   安卓 WebView 不读系统主题字体（荣耀/华为官方口径），
   所以这里给三种内置字体族 + 自定义字体文件（存 IndexedDB，避免撑爆 localStorage）。 */
var FONT_KEY = 'wt_font';
var _fontDraft = null;
var _fontCustomUrl = null;

function fontFamilyOf(cfg) {
  if (!cfg) return 'sans-serif';
  if (cfg.mode === 'serif') return 'serif';
  if (cfg.mode === 'mono') return 'monospace';
  if (cfg.mode === 'custom') return '"wt-custom", sans-serif';
  return 'sans-serif';
}

function fontApply(cfg) {
  document.documentElement.style.setProperty('--ff-app', fontFamilyOf(cfg));
  var d = document.getElementById('font-desc');
  if (d) d.textContent = '当前：' + ((cfg && cfg.label) || '系统默认');
}

function fontInject(url) {
  var st = document.getElementById('wt-font-face');
  if (!st) { st = document.createElement('style'); st.id = 'wt-font-face'; document.head.appendChild(st); }
  st.textContent = '@font-face{font-family:"wt-custom";src:url("' + url + '");font-display:swap}';
}

function fontIDB() {
  return new Promise(function (res, rej) {
    var r = indexedDB.open('worktime_fonts', 1);
    r.onupgradeneeded = function () { r.result.createObjectStore('fonts'); };
    r.onsuccess = function () { res(r.result); };
    r.onerror = function () { rej(r.error); };
  });
}

function fontPut(blob) {
  return fontIDB().then(function (db) {
    return new Promise(function (res, rej) {
      var tx = db.transaction('fonts', 'readwrite');
      tx.objectStore('fonts').put(blob, 'custom');
      tx.oncomplete = function () { res(true); };
      tx.onerror = function () { rej(tx.error); };
    });
  });
}

function fontGet() {
  return fontIDB().then(function (db) {
    return new Promise(function (res) {
      var tx = db.transaction('fonts', 'readonly');
      var q = tx.objectStore('fonts').get('custom');
      q.onsuccess = function () { res(q.result || null); };
      q.onerror = function () { res(null); };
    });
  });
}

function fontLoadState() {
  var cfg = null;
  try { cfg = JSON.parse(localStorage.getItem(FONT_KEY) || 'null'); } catch (e) {}
  if (cfg && cfg.mode === 'custom') {
    fontGet().then(function (blob) {
      if (!blob) { fontApply({ mode: 'system', label: '系统默认' }); return; }
      if (_fontCustomUrl) URL.revokeObjectURL(_fontCustomUrl);
      _fontCustomUrl = URL.createObjectURL(blob);
      fontInject(_fontCustomUrl);
      fontApply(cfg);
    });
  } else {
    fontApply(cfg);
  }
}

(function () {
  function $(id) { return document.getElementById(id); }
  var openBtn = $('open-font');
  if (!openBtn) return;

  function setPreview(cfg) {
    var pv = $('ff-preview');
    if (!pv) return;
    pv.style.fontFamily = fontFamilyOf(cfg);
  }

  openBtn.onclick = function () {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(FONT_KEY) || 'null'); } catch (e) {}
    _fontDraft = saved ? { mode: saved.mode, label: saved.label } : { mode: 'system', label: '系统默认' };
    setPreview(_fontDraft);
    var st = $('ff-status');
    if (st) st.textContent = (_fontDraft.mode === 'custom') ? ('已上传：' + _fontDraft.label) : '未上传自定义字体';
    var m = $('dlg-font'); if (m) m.classList.add('show');
  };

  [['ff-system', 'system', '系统默认'], ['ff-serif', 'serif', '宋体'], ['ff-mono', 'mono', '等宽']]
    .forEach(function (t) {
      var b = $(t[0]);
      if (b) b.onclick = function () {
        _fontDraft = { mode: t[1], label: t[2] };
        setPreview(_fontDraft);
      };
    });

  var pick = $('ff-pick'), file = $('ff-file');
  if (pick && file) {
    pick.onclick = function () { file.click(); };
    file.onchange = function () {
      var f = file.files && file.files[0];
      if (!f) return;
      if (f.size > 30 * 1024 * 1024) { toast('字体文件超过 30 MB，换个小一点的'); return; }
      var fr = new FileReader();
      fr.onload = function () {
        var blob = new Blob([fr.result], { type: 'font/ttf' });
        fontPut(blob).then(function () {
          if (_fontCustomUrl) URL.revokeObjectURL(_fontCustomUrl);
          _fontCustomUrl = URL.createObjectURL(blob);
          fontInject(_fontCustomUrl);
          _fontDraft = { mode: 'custom', label: f.name };
          setPreview(_fontDraft);
          var st = $('ff-status'); if (st) st.textContent = '已上传：' + f.name;
          toast('字体已载入，点保存生效');
        }).catch(function () { toast('字体保存失败，换个小文件试试'); });
      };
      fr.onerror = function () { toast('这个字体文件读不出来'); };
      fr.readAsArrayBuffer(f);
    };
  }

  var cancel = $('ff-cancel');
  if (cancel) cancel.onclick = function () {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(FONT_KEY) || 'null'); } catch (e) {}
    fontApply(saved);
    var m = $('dlg-font'); if (m) m.classList.remove('show');
  };

  var save = $('ff-save');
  if (save) save.onclick = function () {
    if (!_fontDraft) return;
    try { localStorage.setItem(FONT_KEY, JSON.stringify(_fontDraft)); } catch (e) { _silent("font", e); }
    fontApply(_fontDraft);
    var m = $('dlg-font'); if (m) m.classList.remove('show');
    toast('字体已保存');
  };

  fontLoadState();
})();

