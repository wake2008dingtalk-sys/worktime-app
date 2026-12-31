// 云函数：adminAuth
// 功能：WorkTime 管理员授权锁——把 6 位验证码发到管理员个人邮箱；校验通过后把设备写入
//       管理员授权设备白名单（adminDevices），返回设备令牌；之后启动时用 check 复核。
// 安全说明：邮箱地址、SMTP 密码、盐都只放云函数环境变量/服务端，绝不下发到 APK。
//   环境变量：ADMIN_EMAIL（默认 3677877935@qq.com）、SMTP_HOST（默认 smtp.qq.com）、
//             SMTP_PORT（默认 465）、SMTP_USER（默认同 ADMIN_EMAIL）、SMTP_PASS（QQ 邮箱 SMTP 授权码，必需）。
//   （可选）AUTH_SALT：验证码哈希盐，建议在云开发控制台补一个随机串。
let __bootErr = null
let cloud = null
let crypto = null
let nodemailer = null
try {
  cloud = require('wx-server-sdk')
  crypto = require('crypto')
  nodemailer = require('nodemailer')
  cloud.init()
} catch (e) { __bootErr = e }
let db = null
let _ = null
if (!__bootErr) {
  try { db = cloud.database(); _ = db.command } catch (e) { __bootErr = e }
}

const C_CODES = 'adminAuthCodes'
const C_DEVICES = 'adminDevices'
const C_LOGS = 'adminAuthLogs'
const C_SUPER_CODES = 'adminSuperCodes'
const C_SUPER_SESSIONS = 'adminSuperSessions'
const C_SECURITY = 'adminSecurity'
const C_BINDINGS = 'bindings'
const C_BACKUPS = 'adminCloudBackups'
const C_WECHAT_PROFILE = 'adminWechat'
const C_WECHAT_REQS = 'adminWechatRequests'
const CODE_TTL_MS = 5 * 60 * 1000
const SUPER_SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000   // v1.1.316：超管会话长期登录（180 天，且每次校验通过滑动续期）
const SUPER_MAX_FAILS = 8
const SUPER_FAIL_WINDOW_MS = 15 * 60 * 1000
const SUPER_DAILY_LIMIT = 20
const COOLDOWN_MS = 60 * 1000
const MAX_TRIES = 5
const DAILY_LIMIT = 40
const DEVICE_RE = /^[A-Za-z0-9_-]{8,80}$/

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex')
}
function safeEq(a, b) {
  const x = String(a || ''), y = String(b || '')
  if (!x || !y || x.length !== y.length) return false
  try { return crypto.timingSafeEqual(Buffer.from(x), Buffer.from(y)) } catch (e) { return false }
}
function maskEmail(email) {
  const s = String(email || '')
  const at = s.indexOf('@')
  if (at <= 0) return '管理员邮箱'
  const name = s.slice(0, at), dom = s.slice(at)
  if (name.length <= 2) return name.slice(0, 1) + '*' + dom
  const head = name.length >= 6 ? name.slice(0, 3) : name.slice(0, 1)
  const tail = name.length >= 6 ? name.slice(-2) : name.slice(-1)
  return head + '***' + tail + dom
}
function loadLocalSecret() {
  /* 部署目录内本地密钥文件 smtp.local.json（仅本地封存、不入仓库/交付包）：
     { "SMTP_PASS": "...", "SUPER_PASS_SALT": "...", "SUPER_PASS_HASH": "..." }；
     云端环境变量优先于本地文件。 */
  try {
    const cfg = require('./smtp.local.json')
    return cfg && typeof cfg === 'object' ? cfg : {}
  } catch (e) { return {} }
}
function getCfg() {
  const sec = loadLocalSecret()
  const adminEmail = String(process.env.ADMIN_EMAIL || '3677877935@qq.com').trim()
  const port = Number(process.env.SMTP_PORT || 465)
  return {
    adminEmail,
    host: process.env.SMTP_HOST || 'smtp.qq.com',
    port,
    secure: port === 465,
    user: process.env.SMTP_USER || (typeof sec.SMTP_USER === 'string' ? sec.SMTP_USER : '') || adminEmail,
    pass: process.env.SMTP_PASS || (typeof sec.SMTP_PASS === 'string' ? sec.SMTP_PASS : '')
  }
}
function getSuperCfg() {
  const sec = loadLocalSecret()
  return {
    salt: String(process.env.SUPER_PASS_SALT || sec.SUPER_PASS_SALT || ''),
    hash: String(process.env.SUPER_PASS_HASH || sec.SUPER_PASS_HASH || '')
  }
}
async function loadSecurity() {
  try {
    const r = await db.collection(C_SECURITY).doc('superPass').get()
    return r && r.data ? r.data : null
  } catch (e) { return null }
}
async function getSuperCfgAsync() {
  const base = getSuperCfg()
  const sec = await loadSecurity()
  if (sec && typeof sec.hash === 'string' && sec.hash && typeof sec.salt === 'string' && sec.salt) {
    return { salt: sec.salt, hash: sec.hash, pwv: Number(sec.pwv || 0) }
  }
  return { salt: base.salt, hash: base.hash, pwv: 0 }
}
async function getCfgAsync() {
  const base = getCfg()
  const sec = await loadSecurity()
  const em = sec && typeof sec.adminEmail === 'string' ? sec.adminEmail.trim().toLowerCase() : ''
  if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return base
  return Object.assign({}, base, { adminEmail: em })
}
function maskOpenid(o) {
  const s = String(o || '')
  if (!s) return ''
  return s.length > 10 ? s.slice(0, 6) + '***' + s.slice(-4) : s.slice(0, 2) + '***'
}
function toMs(v) {
  if (v == null) return 0
  if (typeof v === 'number') return v
  if (typeof v.getTime === 'function') { try { return v.getTime() } catch (e) {} }
  const n = Number(new Date(v).getTime())
  return isFinite(n) ? n : 0
}
function hashSuperPass(pass, salt) {
  return crypto.pbkdf2Sync(String(pass || ''), String(salt || ''), 12000, 32, 'sha256').toString('hex')
}
function codeDocId(deviceId) { return 'c_' + sha256('code:' + deviceId).slice(0, 32) }
function deviceDocId(deviceId) { return 'd_' + sha256('dev:' + deviceId).slice(0, 32) }
function hashOfCode(deviceId, code) {
  const cfg = getCfg()
  const salt = process.env.AUTH_SALT || ('wt-admin-auth:' + cfg.user + ':' + cfg.pass)
  return sha256(salt + '|' + deviceId + '|' + code)
}
function dayStartMs() {
  const now = Date.now()
  const tz = 8 * 3600 * 1000
  return now - ((now + tz) % (24 * 3600 * 1000))
}
async function ensureCollections() {
  const names = [C_CODES, C_DEVICES, C_LOGS, C_SUPER_CODES, C_SUPER_SESSIONS, C_SECURITY, C_BINDINGS, C_BACKUPS, C_WECHAT_PROFILE, C_WECHAT_REQS]
  for (let i = 0; i < names.length; i++) {
    try { await db.createCollection(names[i]) } catch (e) {
      const m = (e && e.message) || ''
      if (m.indexOf('already exists') < 0 && m.indexOf('已存在') < 0) {
        console.log('[adminAuth] collection check:', names[i], m)
      }
    }
  }
}
async function getDoc(coll, id) {
  try {
    const r = await db.collection(coll).doc(id).get()
    return r && r.data ? r.data : null
  } catch (e) { return null }
}
async function dailyCount() {
  try {
    const res = await db.collection(C_LOGS).where({ at: _.gte(dayStartMs()), event: 'request' }).limit(200).get()
    return (res.data || []).length
  } catch (e) { return 0 }
}
async function sendCodeEmail(cfg, code, meta) {
  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 10000,
    greetingTimeout: 8000,
    socketTimeout: 15000
  })
  const kind = (meta && meta.kind) || 'auth'
  const isSuper = kind === 'super'
  const isChange = kind === 'change'
  const isDanger = kind === 'danger'
  const isEmailChange = kind === 'emailchange'
  const timeStr = new Date(meta.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
  const lines = [
    isChange ? 'WorkTime 超级管理员改密'
      : (isSuper ? 'WorkTime 超级管理员验证'
      : (isDanger ? 'WorkTime 超级管理员高危操作确认'
      : (isEmailChange ? 'WorkTime 管理员邮箱变更' : 'WorkTime 管理员授权锁'))),
    '',
    '验证码：' + code + '（5 分钟内有效，仅可使用一次）'
  ]
  if (isSuper) lines.push('用途：App 内获取超级管理员权限（查看/管理授权设备与验证日志）')
  if (isChange) lines.push('用途：修改 App 内超级管理员的专用混合密码')
  if (isDanger) lines.push('操作：' + (meta.extra || '高危操作') + '（请核对是否本人发起）')
  if (isEmailChange) lines.push('拟变更管理员邮箱为：' + (meta.extra || ''))
  lines.push(
    '申请设备：' + (meta.deviceName || '未知设备'),
    '设备标识尾号：' + String(meta.deviceId).slice(-6),
    '申请时间：' + timeStr,
    '',
    (isSuper || isChange || isDanger || isEmailChange) ? '如果这不是你本人发起的超级管理员操作，请立即忽略本邮件；不要把验证码告诉任何人。'
            : '如果这不是你本人发起的授权申请，请忽略本邮件；不要把验证码告诉不信任的人。'
  )
  const text = lines.join('\n')
  const subject = isChange ? 'WorkTime 超级管理员改密验证码'
    : (isSuper ? 'WorkTime 超级管理员验证码'
    : (isDanger ? 'WorkTime 高危操作确认码'
    : (isEmailChange ? 'WorkTime 管理员邮箱变更验证码' : 'WorkTime 管理员授权验证码')))
  await transporter.sendMail({
    from: '"WorkTime 管理员授权" <' + cfg.user + '>',
    to: cfg.adminEmail,
    subject: subject,
    text: text
  })
}

async function handleRequest(ev) {
  const deviceId = String(ev.deviceId || '')
  if (!DEVICE_RE.test(deviceId)) return { code: 400, message: '设备标识无效' }
  const now = Date.now()
  const cfg = await getCfgAsync()
  const cid = codeDocId(deviceId)
  const prev = await getDoc(C_CODES, cid)
  const lastSent = prev ? Number(prev.lastSentAt || prev.createdAt || 0) : 0
  if (lastSent && now - lastSent < COOLDOWN_MS) {
    const wait = Math.max(1, Math.ceil((COOLDOWN_MS - (now - lastSent)) / 1000))
    return { code: 429, message: '申请太频繁，请 ' + wait + ' 秒后再试', data: { retryAfter: wait } }
  }
  if (await dailyCount() >= DAILY_LIMIT) {
    return { code: 429, message: '今日验证码发送次数已达上限，请明天再试' }
  }
  if (!cfg.pass) {
    return { code: 503, message: '管理员尚未配置邮箱 SMTP 授权码（云函数环境变量 SMTP_PASS），暂时无法发送验证码' }
  }
  const code = String(parseInt(crypto.randomBytes(4).toString('hex'), 16) % 1000000).padStart(6, '0')
  const doc = {
    deviceId,
    codeHash: hashOfCode(deviceId, code),
    createdAt: now,
    lastSentAt: now,
    expiresAt: now + CODE_TTL_MS,
    tries: 0,
    used: false,
    deviceName: String(ev.deviceName || '').slice(0, 64)
  }
  await db.collection(C_CODES).doc(cid).set({ data: doc })
  try {
    await sendCodeEmail(cfg, code, { deviceId, deviceName: doc.deviceName, at: now })
  } catch (e) {
    console.error('[adminAuth] send mail failed:', e && (e.message || e))
    try {
      await db.collection(C_CODES).doc(cid).update({ data: { used: true, expiresAt: 0, lastSentAt: 0, sendFailed: true } })
    } catch (e2) {}
    try { db.collection(C_LOGS).add({ data: { event: 'request_fail', deviceId, at: now } }).catch(function () {}) } catch (e3) {}
    return { code: 502, message: '验证码邮件发送失败，请稍后重试（管理员需检查 QQ 邮箱 SMTP 授权码）' }
  }
  try { db.collection(C_LOGS).add({ data: { event: 'request', deviceId, at: now } }).catch(function () {}) } catch (e4) {}
  return { code: 0, data: { maskedEmail: maskEmail(cfg.adminEmail), expiresIn: CODE_TTL_MS / 1000, cooldown: COOLDOWN_MS / 1000 } }
}

/* ===== v1.1.295：设备名称/地区采集（IP 归属地，仅在服务端按 IP 解析并只存地区文本） ===== */
var _regionCache = {}
function getClientIpFromCtx() {
  try {
    const c = cloud.getWXContext()
    return String((c && (c.CLIENTIP || c.CLIENTIPV6)) || '').trim().replace(/^::ffff:/i, '')
  } catch (e) { return '' }
}
function isPublicIp(ip) {
  ip = String(ip || '').trim().replace(/^::ffff:/i, '')
  if (!ip || !/^[0-9a-fA-F:.]+$/.test(ip)) return false
  if (/^(10\.|127\.|192\.168\.|169\.254\.|0\.)/.test(ip)) return false
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return false
  if (/^(fc|fd|fe80|::1|loopback)/i.test(ip)) return false
  return true
}
function formatRegion(country, region, city) {
  const out = []
  ;[country, region, city].forEach(function (x) {
    const s = String(x || '').trim()
    if (s && out.indexOf(s) < 0) out.push(s)
  })
  return out.join(' · ').slice(0, 48)
}
function httpGetJson(urlStr) {
  return new Promise(function (resolve, reject) {
    let http
    try { http = require('http') } catch (e) { return reject(e) }
    let u
    try { u = new URL(urlStr) } catch (e) { return reject(e) }
    const req = http.request({ hostname: u.hostname, path: u.pathname + u.search, method: 'GET' }, function (res) {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', function (c) { raw += c })
      res.on('end', function () { try { resolve(JSON.parse(raw || '{}')) } catch (e) { reject(e) } })
    })
    req.setTimeout(1800, function () { try { req.destroy(new Error('timeout')) } catch (e) {} })
    req.on('error', reject)
    req.end()
  })
}
async function resolveRegionForRequest(ev) {
  let ip = getClientIpFromCtx()
  if (!isPublicIp(ip)) ip = String((ev && ev.clientIp) || '').trim().replace(/^::ffff:/i, '')
  if (!isPublicIp(ip)) return ''
  const now = Date.now()
  const hit = _regionCache[ip]
  if (hit && now - hit.at < 6 * 3600000) return hit.region
  let region = ''
  try {
    const r = await httpGetJson('http://ip-api.com/json/' + encodeURIComponent(ip) + '?lang=zh-CN&fields=status,country,regionName,city')
    if (r && r.status === 'success') region = formatRegion(r.country, r.regionName, r.city)
  } catch (e) {}
  if (!region) {
    try {
      const r2 = await httpsJson('GET', 'https://ipapi.co/' + encodeURIComponent(ip) + '/json/')
      if (r2 && !r2.error) region = formatRegion(r2.country_name, r2.region, r2.city)
    } catch (e) {}
  }
  if (Object.keys(_regionCache).length > 200) { for (const k in _regionCache) delete _regionCache[k] }
  _regionCache[ip] = { region: region, at: now }
  return region
}
function sanitizeDeviceName(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 48)
}
function sanitizeRegionHint(v) {
  const s = String(v == null ? '' : v).replace(/[^\u4e00-\u9fa5A-Za-z0-9·\-\s]/g, '').replace(/\s+/g, ' ').trim()
  return s.length >= 2 ? s.slice(0, 48) : ''
}
/* v1.1.302：设备地区诊断码（如 geo_err:1 / rev_fail:PERMISSION_UNFINISHED / rev_timeout）与 APP 版本 */
function sanitizeRegionDiag(v) {
  return String(v == null ? '' : v).replace(/[^A-Za-z0-9_:.\-]/g, '').slice(0, 48)
}
function sanitizeAppVersion(v) {
  return String(v == null ? '' : v).replace(/[^0-9A-Za-z.]/g, '').slice(0, 16)
}
/* v1.1.345：设备运行状态 rt（超管「实时监测」用）。设备随 1 秒轻量 check 一起上报；变化才写库；
   超管页每 5 秒调 superStatus 轻量轮询读取。
   rt = { fg:1 前台 / 0 已退到后台, att:今日考勤, loc:定位状态, bat:电量 0-100 或 null, chg:0|1, net:网络 } */
function sanitizeRtText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
}
function sanitizeRt(rt) {
  if (!rt || typeof rt !== 'object' || Array.isArray(rt)) return null
  const bat = Number(rt.bat)
  return {
    fg: (rt.fg === 0 || rt.fg === false || rt.fg === '0') ? 0 : 1,
    att: sanitizeRtText(rt.att, 24),
    loc: sanitizeRtText(rt.loc, 24),
    bat: (rt.bat == null || rt.bat === '' || !isFinite(bat) || bat < 0 || bat > 100) ? null : Math.round(bat),
    chg: (rt.chg === 1 || rt.chg === true || rt.chg === '1') ? 1 : 0,
    net: sanitizeRtText(rt.net, 16)
  }
}
function rtSame(a, b) {
  if (!a || !b) return false
  return Number(a.fg) === Number(b.fg) && String(a.att || '') === String(b.att || '') && String(a.loc || '') === String(b.loc || '') &&
    (a.bat == null ? null : Number(a.bat)) === (b.bat == null ? null : Number(b.bat)) && Number(a.chg) === Number(b.chg) && String(a.net || '') === String(b.net || '')
}

async function handleVerify(ev) {
  const deviceId = String(ev.deviceId || '')
  const code = String(ev.code || '').trim()
  if (!DEVICE_RE.test(deviceId)) return { code: 400, message: '设备标识无效' }
  if (!/^\d{6}$/.test(code)) return { code: 400, message: '请输入 6 位数字验证码' }
  const now = Date.now()
  const cid = codeDocId(deviceId)
  const rec = await getDoc(C_CODES, cid)
  if (!rec) return { code: 400, message: '请先申请授权码' }
  if (rec.used) return { code: 410, message: '验证码已使用，请重新申请' }
  if (now > Number(rec.expiresAt || 0)) return { code: 410, message: '验证码已过期，请重新申请' }
  if (Number(rec.tries || 0) >= MAX_TRIES) return { code: 429, message: '错误次数过多，请重新申请验证码' }
  const ok = safeEq(hashOfCode(deviceId, code), rec.codeHash)
  if (!ok) {
    const tries = Number(rec.tries || 0) + 1
    try { await db.collection(C_CODES).doc(cid).update({ data: { tries } }) } catch (e) {}
    return { code: 403, message: '验证码不正确，还可尝试 ' + (MAX_TRIES - tries) + ' 次', data: { remaining: MAX_TRIES - tries } }
  }
  const token = crypto.randomBytes(24).toString('hex')
  const did = deviceDocId(deviceId)
  const prevDev = await getDoc(C_DEVICES, did)
  const rhint = sanitizeRegionHint(ev.regionHint)
  const region = rhint || await resolveRegionForRequest(ev)
  const regionSource = region ? (rhint ? 'device' : 'ip') : ''
  await db.collection(C_CODES).doc(cid).update({ data: { used: true, usedAt: now } })
  await db.collection(C_DEVICES).doc(did).set({
    data: {
      deviceId,
      tokenHash: sha256(token),
      authorizedAt: now,
      lastSeenAt: now,
      expiresAt: null,
      deviceName: sanitizeDeviceName(ev.deviceName || rec.deviceName || '') || 'Android',
      region: region || (prevDev && prevDev.region ? String(prevDev.region) : ''),
      regionSource: region ? regionSource : ((prevDev && prevDev.regionSource) || ''),
      regionAt: region ? now : ((prevDev && prevDev.regionAt) || 0),
      note: prevDev && typeof prevDev.note === 'string' ? prevDev.note : '',
      frozen: false
    }
  })
  try { db.collection(C_LOGS).add({ data: { event: 'verify', deviceId, at: now } }).catch(function () {}) } catch (e) {}
  return { code: 0, data: { token, authorizedAt: now, expiresAt: null } }
}

async function handleCheck(ev) {
  const deviceId = String(ev.deviceId || '')
  const token = String(ev.token || '')
  if (!DEVICE_RE.test(deviceId) || token.length < 16) return { code: 0, data: { authorized: false, reason: 'bad_request' } }
  const did = deviceDocId(deviceId)
  const rec = await getDoc(C_DEVICES, did)
  if (!rec) return { code: 0, data: { authorized: false, reason: 'not_found' } }
  if (rec.expiresAt != null && Date.now() > Number(rec.expiresAt)) {
    return { code: 0, data: { authorized: false, reason: 'expired' } }
  }
  if (rec.frozen === true) {
    return { code: 0, data: { authorized: false, reason: 'frozen' } }
  }
  if (!safeEq(sha256(token), rec.tokenHash)) {
    return { code: 0, data: { authorized: false, reason: 'token_mismatch' } }
  }
  let regionNow = rec.region || ''
  let regionSourceNow = rec.regionSource || ''
  try {
    /* v1.1.338：前台 5 秒巡检时不再每次都写库 —— 15 秒内只刷 lastSeenAt 的直接跳过写（其它字段有变化照常写） */
    const patch = {}
    if (Date.now() - Number(rec.lastSeenAt || 0) > 15000) patch.lastSeenAt = Date.now()
    const dn = sanitizeDeviceName(ev.deviceName)
    if (dn && dn !== rec.deviceName) patch.deviceName = dn
    const rhint = sanitizeRegionHint(ev.regionHint)
    if (rhint) {
      /* v1.1.297：设备端定位逆地理得到的地区优先于 IP 归属地；变地区或纠正旧的 IP 结果时更新 */
      if (rhint !== rec.region || rec.regionSource !== 'device') {
        patch.region = rhint; patch.regionSource = 'device'; patch.regionAt = Date.now()
      }
    } else if (rec.regionSource !== 'device' && (!rec.region || Date.now() - Number(rec.regionAt || 0) > 6 * 3600000)) {
      const region = await resolveRegionForRequest(ev)
      if (region && (region !== rec.region || rec.regionSource !== 'ip')) {
        patch.region = region; patch.regionSource = 'ip'; patch.regionAt = Date.now()
      }
    }
    const rdiag = sanitizeRegionDiag(ev.regionDiag)
    if (rdiag && rdiag !== String(rec.regionDiag || '')) patch.regionDiag = rdiag
    const aver = sanitizeAppVersion(ev.appVersion)
    if (aver && aver !== String(rec.appVersion || '')) patch.appVersion = aver
    /* v1.1.345：运行状态 rt（前台/后台、考勤、定位、电量、网络）——只在与上次不同时写，避免 1 秒巡检放大写库 */
    const rtNow = sanitizeRt(ev.rt)
    if (rtNow && !rtSame(rtNow, rec.rt)) { patch.rt = rtNow; patch.rtAt = Date.now() }
    regionNow = patch.region || regionNow
    regionSourceNow = patch.regionSource || regionSourceNow
    if (Object.keys(patch).length) await db.collection(C_DEVICES).doc(did).update({ data: patch })
  } catch (e) {}
  return { code: 0, data: { authorized: true, authorizedAt: rec.authorizedAt || 0, expiresAt: rec.expiresAt == null ? null : rec.expiresAt, region: regionNow, regionSource: regionSourceNow } }
}


/* ===== v1.1.286 超级管理员：完整管理员邮箱 + 邮箱验证码 + 专用混合密码 =====
   进入 App 设置内的超级管理员页需要三项同时正确；通过后发 30 分钟有效的超级管理员会话令牌，
   设备列表/收回授权/日志接口全部强制校验该会话，不信任客户端开关。 */
function superCodeDocId(deviceId) { return 's_' + sha256('supercode:' + deviceId).slice(0, 32) }
function superSessionDocId(deviceId) { return 'ss_' + sha256('superSession:' + deviceId).slice(0, 32) }
function hashSuperCode(deviceId, email, code) {
  const cfg = getCfg()
  const salt = process.env.AUTH_SALT || ('wt-admin-auth:' + cfg.user + ':' + cfg.pass)
  return sha256(salt + '|super|' + deviceId + '|' + String(email || '').toLowerCase() + '|' + code)
}
async function superFailCount(deviceId, sinceMs) {
  try {
    const res = await db.collection(C_LOGS).where({ deviceId, event: 'super_fail' }).limit(200).get()
    return (res.data || []).filter(function (x) { return Number(x.at || 0) >= sinceMs }).length
  } catch (e) { return 0 }
}
function addAuthLog(data) {
  /* v1.1.338：审计日志改为后台写入、不再 await —— 原来每个动作都多一次串行 DB 往返（列表/冻结/收回都慢一截）；
     await 一个非 Promise 立即返回，所有调用点写法不变。 */
  try {
    var p = db.collection(C_LOGS).add({ data: data })
    if (p && typeof p.catch === 'function') p.catch(function (e) { console.error('[adminAuth] log:', e && (e.message || e)) })
  } catch (e) { console.error('[adminAuth] log:', e && (e.message || e)) }
}
async function checkSuperIdentity(ev) {
  /* v1.1.338：两份配置并行读（原来串行等两次 DB） */
  const _cfgPair = await Promise.all([getCfgAsync(), getSuperCfgAsync()])
  const cfg = _cfgPair[0]
  const scfg = _cfgPair[1]
  if (!scfg.hash || !scfg.salt) return { code: 503, message: '管理员尚未配置超级管理员混合密码' }
  const email = String(ev.email || '').trim().toLowerCase()
  const password = String(ev.password || '')
  const emailOk = !!email && email === cfg.adminEmail.toLowerCase()
  const passOk = !!password && safeEq(hashSuperPass(password, scfg.salt), scfg.hash)
  if (!emailOk || !passOk) return { code: 403, message: '邮箱或混合密码不正确' }
  return { code: 0, cfg, scfg }
}

async function handleSuperRequest(ev) {
  const deviceId = String(ev.deviceId || '')
  if (!DEVICE_RE.test(deviceId)) return { code: 400, message: '设备标识无效' }
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const cfg = idr.cfg || getCfg()
  if (!cfg.pass) {
    return { code: 503, message: '管理员尚未配置邮箱 SMTP 授权码（云函数环境变量 SMTP_PASS），暂时无法发送验证码' }
  }
  const cid = superCodeDocId(deviceId)
  const prev = await getDoc(C_SUPER_CODES, cid)
  const lastSent = prev ? Number(prev.lastSentAt || prev.createdAt || 0) : 0
  if (lastSent && now - lastSent < COOLDOWN_MS) {
    const wait = Math.max(1, Math.ceil((COOLDOWN_MS - (now - lastSent)) / 1000))
    return { code: 429, message: '申请太频繁，请 ' + wait + ' 秒后再试', data: { retryAfter: wait } }
  }
  try {
    const cres = await db.collection(C_LOGS).where({ event: 'super_request', at: _.gte(dayStartMs()) }).limit(200).get()
    if ((cres.data || []).length >= SUPER_DAILY_LIMIT) {
      return { code: 429, message: '今日验证码发送次数已达上限，请明天再试' }
    }
  } catch (e) {}
  const code = String(parseInt(crypto.randomBytes(4).toString('hex'), 16) % 1000000).padStart(6, '0')
  const email = String(ev.email || '').trim().toLowerCase()
  const doc = {
    deviceId,
    email,
    codeHash: hashSuperCode(deviceId, email, code),
    createdAt: now,
    lastSentAt: now,
    expiresAt: now + CODE_TTL_MS,
    tries: 0,
    used: false,
    deviceName: String(ev.deviceName || '').slice(0, 64)
  }
  await db.collection(C_SUPER_CODES).doc(cid).set({ data: doc })
  try {
    await sendCodeEmail(cfg, code, { deviceId, deviceName: doc.deviceName, at: now, kind: 'super' })
  } catch (e) {
    console.error('[adminAuth] super send mail failed:', e && (e.message || e))
    try {
      await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, expiresAt: 0, lastSentAt: 0, sendFailed: true } })
    } catch (e2) {}
    addAuthLog({ event: 'super_request_fail', deviceId, at: now })
    return { code: 502, message: '验证码邮件发送失败，请稍后重试（请检查管理员邮箱 SMTP 配置）' }
  }
  addAuthLog({ event: 'super_request', deviceId, at: now })
  return { code: 0, data: { maskedEmail: maskEmail(cfg.adminEmail), expiresIn: CODE_TTL_MS / 1000, cooldown: COOLDOWN_MS / 1000 } }
}

async function handleSuperVerify(ev) {
  const deviceId = String(ev.deviceId || '')
  const code = String(ev.code || '').trim()
  if (!DEVICE_RE.test(deviceId)) return { code: 400, message: '设备标识无效' }
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  if (!/^\d{6}$/.test(code)) return { code: 400, message: '请输入 6 位数字验证码' }
  const cid = superCodeDocId(deviceId)
  const rec = await getDoc(C_SUPER_CODES, cid)
  if (!rec) return { code: 400, message: '请先获取超级管理员验证码' }
  if (rec.used) return { code: 410, message: '验证码已使用，请重新获取' }
  if (now > Number(rec.expiresAt || 0)) return { code: 410, message: '验证码已过期，请重新获取' }
  if (Number(rec.tries || 0) >= MAX_TRIES) return { code: 429, message: '错误次数过多，请重新获取验证码' }
  const email = String(ev.email || '').trim().toLowerCase()
  const okSuper = safeEq(hashSuperCode(deviceId, email, code), rec.codeHash)
  if (!okSuper) {
    const tries = Number(rec.tries || 0) + 1
    try { await db.collection(C_SUPER_CODES).doc(cid).update({ data: { tries } }) } catch (e) {}
    return { code: 403, message: '验证码不正确，还可尝试 ' + (MAX_TRIES - tries) + ' 次', data: { remaining: MAX_TRIES - tries } }
  }
  const token = crypto.randomBytes(24).toString('hex')
  const expiresAt = now + SUPER_SESSION_TTL_MS
  await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, usedAt: now } })
  await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(deviceId)).set({
    data: { deviceId, tokenHash: sha256(token), createdAt: now, expiresAt, pwv: Number((idr.scfg && idr.scfg.pwv) || 0) }
  })
  try { markDevDevice(deviceId) } catch (eMD2) {}
  /* v1.1.313：超管登录也是进入方式——验证通过即给这台设备签发本机授权令牌（isDev 设备），
     客户端拿到 licenseToken 后写入本机授权并直接进入应用（同时打开超级管理员页）。
     只有「锁屏超管登录（needLicense:true）」或「本机无授权 / 被冻结 / 已过期」才换发新令牌；
     设置里已授权设备做超管验证（不带 needLicense）不动它的 tokenHash，免得把自己现有的授权顶掉。 */
  let licenseToken = ''
  let authorizedAt = now
  try {
    const did = deviceDocId(deviceId)
    const prevDev = await getDoc(C_DEVICES, did)
    authorizedAt = prevDev ? (Number(prevDev.authorizedAt || 0) || now) : now
    const devExpired = !!(prevDev && prevDev.expiresAt != null && Number(prevDev.expiresAt) <= now)
    const needRotate = ev.needLicense === true || !prevDev || prevDev.frozen === true || devExpired
    if (needRotate) {
      licenseToken = crypto.randomBytes(24).toString('hex')
      const patch = {
        tokenHash: sha256(licenseToken),
        authorizedAt,
        lastSeenAt: now,
        expiresAt: null,
        frozen: false,
        isDev: true,
        devAt: Number((prevDev && prevDev.devAt) || 0) || now
      }
      if (prevDev) {
        await db.collection(C_DEVICES).doc(did).update({ data: patch })
      } else {
        await db.collection(C_DEVICES).doc(did).set({
          data: Object.assign({
            deviceId,
            deviceName: sanitizeDeviceName(ev.deviceName || '') || 'Android',
            region: '',
            regionSource: '',
            regionAt: 0,
            note: ''
          }, patch)
        })
      }
    } else if (prevDev && prevDev.isDev !== true) {
      await db.collection(C_DEVICES).doc(did).update({ data: { isDev: true, devAt: now } })
    }
  } catch (e) {
    console.error('[adminAuth] super verify license:', e && (e.message || e))
    licenseToken = ''
  }
  addAuthLog({ event: 'super_verify', deviceId, at: now })
  return { code: 0, data: { superToken: token, expiresAt, ttlSec: SUPER_SESSION_TTL_MS / 1000, licenseToken, authorizedAt } }
}

/* v1.1.305：开发者本人设备标记。能通过超管验证（邮箱+混合密码+邮箱验证码）的这台设备即开发者设备，
   落 isDev=true 后，任何超管会话都不能冻结/收回/设过期它（换一台设备登超管也保护得到）。 */
async function markDevDevice(deviceId) {
  try {
    if (!DEVICE_RE.test(deviceId)) return
    const did = deviceDocId(deviceId)
    const rec = await getDoc(C_DEVICES, did)
    if (rec && rec.isDev !== true) {
      await db.collection(C_DEVICES).doc(did).update({ data: { isDev: true, devAt: Date.now() } })
    }
  } catch (e) { console.error('[adminAuth] markDevDevice:', e && (e.message || e)) }
}
async function verifySuperSession(ev) {
  const deviceId = String(ev.deviceId || '')
  const token = String(ev.superToken || ev.token || '')
  if (!DEVICE_RE.test(deviceId) || token.length < 16) return { code: 401, message: '请重新验证超级管理员身份' }
  /* v1.1.338：会话记录与安全配置并行读（原来串行两次 DB 往返）；markDevDevice 改后台执行，不再挡在响应前 */
  const _sesPair = await Promise.all([getDoc(C_SUPER_SESSIONS, superSessionDocId(deviceId)), getSuperCfgAsync()])
  const rec = _sesPair[0]
  const cur = _sesPair[1]
  if (!rec || !safeEq(sha256(token), rec.tokenHash) || Date.now() > Number(rec.expiresAt || 0)) {
    return { code: 401, message: '超级管理员验证已过期，请重新验证' }
  }
  if (Number(rec.pwv || 0) !== Number(cur.pwv || 0)) {
    return { code: 401, message: '混合密码已变更，请重新验证超级管理员' }
  }
  try { markDevDevice(deviceId) } catch (eMD) {}
  /* v1.1.316：长期登录——滑动续期：剩余有效期不足一半（90 天）就续到 now + 180 天，常用就永不过期；
     长期不用超过 180 天才需要重新验证。改密后仍按 pwv 立刻失效。 */
  try {
    const nowR = Date.now()
    if (Number(rec.expiresAt || 0) - nowR < SUPER_SESSION_TTL_MS / 2) {
      const nextExp = nowR + SUPER_SESSION_TTL_MS
      rec.expiresAt = nextExp
      try { db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(deviceId)).update({ data: { expiresAt: nextExp } }).catch(function () {}) } catch (eRN) {}
    }
  } catch (e) { console.error('[adminAuth] super session renew:', e && (e.message || e)) }
  return { code: 0, rec }
}

async function handleSuperList(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  let devices = []
  let logs = []
  let bindings = []
  let wechat = { bound: false, openidMasked: '', boundAt: 0 }
  /* v1.1.338：原来 wechat/bindings/devices/logs 四次 DB 查询串行（加上会话校验一次请求 5~7 次往返）→ 并行一次拉齐 */
  const _q = await Promise.all([
    getWechatProfile().catch(function (e) { console.error('[adminAuth] super list wechat:', e && (e.message || e)); return null }),
    db.collection(C_BINDINGS).where({ _id: _.exists(true) }).limit(100).get().catch(function (e) { console.error('[adminAuth] super list bindings:', e && (e.message || e)); return { data: [] } }),
    db.collection(C_DEVICES).where({ _id: _.exists(true) }).limit(100).get().catch(function (e) { console.error('[adminAuth] super list devices:', e && (e.message || e)); return { data: [] } }),
    db.collection(C_LOGS).where({ _id: _.exists(true) }).limit(200).get().catch(function (e) { console.error('[adminAuth] super list logs:', e && (e.message || e)); return { data: [] } })
  ])
  const prof = _q[0]
  if (prof) wechat = { bound: true, openidMasked: maskOpenid(prof.openid), boundAt: toMs(prof.boundAt) }
  bindings = ((_q[1] && _q[1].data) || []).map(function (b) {
    return {
      bindCode: String(b.bindCode || ''),
      deviceId: String(b.deviceId || ''),
      openidMasked: maskOpenid(b.openid),
      boundAt: toMs(b.updatedAt != null ? b.updatedAt : b.createdAt)
    }
  }).sort(function (a, b) { return (b.boundAt || 0) - (a.boundAt || 0) })
  devices = ((_q[2] && _q[2].data) || []).map(function (d) {
    return {
      deviceId: d.deviceId || '',
      deviceName: d.deviceName || '',
      authorizedAt: Number(d.authorizedAt || 0),
      lastSeenAt: Number(d.lastSeenAt || 0),
      expiresAt: d.expiresAt == null ? null : Number(d.expiresAt),
      note: typeof d.note === 'string' ? d.note : '',
      region: sanitizeDeviceName(d.region || ''),
      regionSource: d.regionSource === 'device' ? 'device' : (d.regionSource === 'ip' ? 'ip' : ''),
      regionDiag: sanitizeRegionDiag(d.regionDiag || ''),
      appVersion: sanitizeAppVersion(d.appVersion || ''),
      rt: (d.rt && typeof d.rt === 'object') ? sanitizeRt(d.rt) : null,
      rtAt: Number(d.rtAt || 0),
      frozen: d.frozen === true,
      isDev: d.isDev === true,
      current: d.deviceId === deviceId
    }
  }).sort(function (a, b) { return (b.lastSeenAt || 0) - (a.lastSeenAt || 0) })
  logs = ((_q[3] && _q[3].data) || []).map(function (x) {
    return { event: x.event || '', deviceId: x.deviceId || '', targetDeviceId: x.targetDeviceId || '', detail: String(x.detail || '').slice(0, 160), at: Number(x.at || 0) }
  }).sort(function (a, b) { return (b.at || 0) - (a.at || 0) }).slice(0, 50)
  addAuthLog({ event: 'super_list', deviceId, at: Date.now() })
  return { code: 0, data: { devices, logs, bindings, wechat, serverTime: Date.now() } }
}

async function handleSuperRevoke(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const target = String(ev.targetDeviceId || '')
  if (!DEVICE_RE.test(target)) return { code: 400, message: '目标设备标识无效' }
  if (target === deviceId) return { code: 403, message: '不能收回当前设备的授权' }
  const did = deviceDocId(target)
  const rec = await getDoc(C_DEVICES, did)
  if (!rec) return { code: 404, message: '设备不存在或已收回' }
  if (rec.isDev === true) return { code: 403, message: '开发者本人设备不可收回授权' }
  try {
    await db.collection(C_DEVICES).doc(did).remove()
  } catch (e) {
    console.error('[adminAuth] super revoke:', e && (e.message || e))
    return { code: 500, message: '收回失败，请稍后重试' }
  }
  try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(target)).remove() } catch (e2) {}
  addAuthLog({ event: 'super_revoke', deviceId, targetDeviceId: target, at: Date.now() })
  return { code: 0, message: '已收回该设备的授权' }
}

async function handleSuperLogout(ev) {
  const deviceId = String(ev.deviceId || '')
  if (DEVICE_RE.test(deviceId)) {
    try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(deviceId)).remove() } catch (e) {}
    addAuthLog({ event: 'super_logout', deviceId, at: Date.now() })
  }
  return { code: 0, message: '已退出超级管理员' }
}

/* ===== v1.1.287 超级管理员进阶：设备备注/有效期/冻结解冻、批量清理、SMTP 测试、改密、操作审计 ===== */
const SUPER_NOTE_MAX = 24
async function handleSuperUpdateDevice(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const target = String(ev.targetDeviceId || '')
  if (!DEVICE_RE.test(target)) return { code: 400, message: '目标设备标识无效' }
  const patch = {}
  const changes = []
  if (Object.prototype.hasOwnProperty.call(ev, 'note')) {
    const note = String(ev.note == null ? '' : ev.note).trim().slice(0, SUPER_NOTE_MAX)
    if (/[\u0000-\u001f]/.test(note)) return { code: 400, message: '备注含非法字符' }
    patch.note = note
    changes.push('note=' + (note || '(空)'))
  }
  if (Object.prototype.hasOwnProperty.call(ev, 'frozen')) {
    const frozen = !!ev.frozen
    if (target === deviceId && frozen) return { code: 403, message: '不能冻结当前设备' }
    patch.frozen = frozen
    changes.push('frozen=' + frozen)
  }
  if (Object.prototype.hasOwnProperty.call(ev, 'expiresAt')) {
    let exp = null
    if (ev.expiresAt !== null && ev.expiresAt !== undefined && ev.expiresAt !== '') {
      exp = Number(ev.expiresAt)
      if (!isFinite(exp) || exp <= 0) return { code: 400, message: '有效期时间无效' }
      if (target === deviceId && exp <= Date.now()) return { code: 403, message: '不能把当前设备设为已过期' }
    }
    patch.expiresAt = exp
    changes.push('expiresAt=' + (exp == null ? '长期' : exp))
  }
  if (!changes.length) return { code: 400, message: '没有可修改的内容' }
  const did = deviceDocId(target)
  const rec = await getDoc(C_DEVICES, did)
  if (!rec) return { code: 404, message: '设备不存在或已收回' }
  if (rec.isDev === true) {
    if (patch.frozen === true) return { code: 403, message: '开发者本人设备不可冻结' }
    if (Object.prototype.hasOwnProperty.call(patch, 'expiresAt') && patch.expiresAt != null && patch.expiresAt <= Date.now()) {
      return { code: 403, message: '开发者本人设备不可设为过期' }
    }
  }
  try {
    await db.collection(C_DEVICES).doc(did).update({ data: patch })
  } catch (e) {
    console.error('[adminAuth] super update device:', e && (e.message || e))
    return { code: 500, message: '保存失败，请稍后重试' }
  }
  addAuthLog({ event: 'super_update_device', deviceId, targetDeviceId: target, detail: changes.join('; ').slice(0, 120), at: Date.now() })
  return { code: 0, message: '已保存设备设置', data: patch }
}

async function handleSuperCleanupDevices(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  let days = Number(ev.days == null ? 90 : ev.days)
  if (!isFinite(days) || days < 1) days = 90
  if (days > 3650) days = 3650
  const cutoff = Date.now() - days * 86400000
  let removed = 0
  try {
    const dres = await db.collection(C_DEVICES).where({ _id: _.exists(true) }).limit(100).get()
    const list = dres.data || []
    for (let i = 0; i < list.length; i++) {
      const d = list[i]
      const id = String(d.deviceId || '')
      if (!DEVICE_RE.test(id) || id === deviceId) continue
      if (d.isDev === true) continue
      if (d.frozen === true) continue
      if (Number(d.lastSeenAt || 0) >= cutoff) continue
      try {
        await db.collection(C_DEVICES).doc(deviceDocId(id)).remove()
        try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(id)).remove() } catch (e2) {}
        removed++
      } catch (e3) { console.error('[adminAuth] cleanup device:', id, e3 && e3.message) }
    }
  } catch (e) {
    console.error('[adminAuth] super cleanup:', e && (e.message || e))
    return { code: 500, message: '清理失败，请稍后重试' }
  }
  addAuthLog({ event: 'super_cleanup', deviceId, detail: 'days=' + days + '; removed=' + removed, at: Date.now() })
  return { code: 0, message: removed > 0 ? '已清理 ' + removed + ' 台 ' + days + ' 天未活动设备' : '没有符合条件的设备', data: { removed, days } }
}

async function handleSuperTestMail(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const cfg = await getCfgAsync()
  if (!cfg.pass) return { code: 503, message: '管理员尚未配置邮箱 SMTP 授权码（云函数环境变量 SMTP_PASS），暂时无法发信' }
  try {
    const transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: { user: cfg.user, pass: cfg.pass },
      connectionTimeout: 10000,
      greetingTimeout: 8000,
      socketTimeout: 15000
    })
    await transporter.sendMail({
      from: '"WorkTime 管理员授权" <' + cfg.user + '>',
      to: cfg.adminEmail,
      subject: 'WorkTime 管理员授权 SMTP 测试',
      text: '这是一封 SMTP 连通性测试邮件。\n\n发送时间：' + new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) + '\n发起设备尾号：' + deviceId.slice(-6) + '\n\n收到本邮件说明管理员邮箱 SMTP 配置可用。'
    })
  } catch (e) {
    console.error('[adminAuth] super test mail failed:', e && (e.message || e))
    addAuthLog({ event: 'super_test_mail_fail', deviceId, at: Date.now() })
    return { code: 502, message: '测试邮件发送失败，请检查管理员邮箱 SMTP 配置' }
  }
  addAuthLog({ event: 'super_test_mail', deviceId, at: Date.now() })
  return { code: 0, message: '测试邮件已发送到管理员邮箱' }
}

function superPwCodeDocId(deviceId) { return 'p_' + sha256('superpwcode:' + deviceId).slice(0, 32) }
function hashSuperPwCode(deviceId, email, code) {
  const cfg = getCfg()
  const salt = process.env.AUTH_SALT || ('wt-admin-auth:' + cfg.user + ':' + cfg.pass)
  return sha256(salt + '|superpw|' + deviceId + '|' + String(email || '').toLowerCase() + '|' + code)
}

async function handleSuperPasswordRequest(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const cfg = idr.cfg || getCfg()
  if (!cfg.pass) return { code: 503, message: '管理员尚未配置邮箱 SMTP 授权码，暂时无法发送验证码' }
  const cid = superPwCodeDocId(deviceId)
  const prev = await getDoc(C_SUPER_CODES, cid)
  const lastSent = prev ? Number(prev.lastSentAt || prev.createdAt || 0) : 0
  if (lastSent && now - lastSent < COOLDOWN_MS) {
    const wait = Math.max(1, Math.ceil((COOLDOWN_MS - (now - lastSent)) / 1000))
    return { code: 429, message: '申请太频繁，请 ' + wait + ' 秒后再试', data: { retryAfter: wait } }
  }
  try {
    const cres = await db.collection(C_LOGS).where({ event: 'super_password_request', at: _.gte(dayStartMs()) }).limit(200).get()
    if ((cres.data || []).length >= 10) return { code: 429, message: '今日改密验证码发送次数已达上限，请明天再试' }
  } catch (e) {}
  const code = String(parseInt(crypto.randomBytes(4).toString('hex'), 16) % 1000000).padStart(6, '0')
  const email = String(ev.email || '').trim().toLowerCase()
  const doc = {
    deviceId, email, codeHash: hashSuperPwCode(deviceId, email, code),
    createdAt: now, lastSentAt: now, expiresAt: now + CODE_TTL_MS, tries: 0, used: false
  }
  await db.collection(C_SUPER_CODES).doc(cid).set({ data: doc })
  try {
    await sendCodeEmail(cfg, code, { deviceId, deviceName: '修改混合密码', at: now, kind: 'change' })
  } catch (e) {
    console.error('[adminAuth] super pw mail failed:', e && (e.message || e))
    try { await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, expiresAt: 0, lastSentAt: 0, sendFailed: true } }) } catch (e2) {}
    addAuthLog({ event: 'super_password_request_fail', deviceId, at: now })
    return { code: 502, message: '验证码邮件发送失败，请稍后重试（请检查管理员邮箱 SMTP 配置）' }
  }
  addAuthLog({ event: 'super_password_request', deviceId, at: now })
  return { code: 0, data: { maskedEmail: maskEmail(cfg.adminEmail), expiresIn: CODE_TTL_MS / 1000, cooldown: COOLDOWN_MS / 1000 } }
}

async function handleSuperPasswordChange(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const newPassword = String(ev.newPassword || '')
  if (newPassword.length < 8 || newPassword.length > 64 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
    return { code: 400, message: '新混合密码需 8–64 位且同时包含字母和数字' }
  }
  if (newPassword === String(ev.password || '')) return { code: 400, message: '新混合密码不能与旧密码相同' }
  const code = String(ev.code || '').trim()
  if (!/^\d{6}$/.test(code)) return { code: 400, message: '请输入 6 位数字验证码' }
  const cid = superPwCodeDocId(deviceId)
  const rec = await getDoc(C_SUPER_CODES, cid)
  if (!rec) return { code: 400, message: '请先获取改密验证码' }
  if (rec.used) return { code: 410, message: '改密验证码已使用，请重新获取' }
  if (now > Number(rec.expiresAt || 0)) return { code: 410, message: '改密验证码已过期，请重新获取' }
  if (Number(rec.tries || 0) >= MAX_TRIES) return { code: 429, message: '错误次数过多，请重新获取改密验证码' }
  const email = String(ev.email || '').trim().toLowerCase()
  if (!safeEq(hashSuperPwCode(deviceId, email, code), rec.codeHash)) {
    const tries = Number(rec.tries || 0) + 1
    try { await db.collection(C_SUPER_CODES).doc(cid).update({ data: { tries } }) } catch (e) {}
    return { code: 403, message: '验证码不正确，还可尝试 ' + (MAX_TRIES - tries) + ' 次', data: { remaining: MAX_TRIES - tries } }
  }
  const newSalt = crypto.randomBytes(16).toString('hex')
  const newHash = hashSuperPass(newPassword, newSalt)
  const curSec = await loadSecurity()
  const nextPwv = Number((curSec && curSec.pwv) || 0) + 1
  await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, usedAt: now } })
  const pwSecData = { salt: newSalt, hash: newHash, pwv: nextPwv, updatedAt: now, updatedBy: deviceId }
  if (curSec && typeof curSec.adminEmail === 'string' && curSec.adminEmail) pwSecData.adminEmail = curSec.adminEmail
  await db.collection(C_SECURITY).doc('superPass').set({ data: pwSecData })
  try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(deviceId)).remove() } catch (e2) {}
  addAuthLog({ event: 'super_change_password', deviceId, detail: '全部超级管理员会话已失效', at: now })
  return { code: 0, message: '混合密码已修改，全部超级管理员会话已失效，请用新密码重新验证' }
}


/* ===== v1.1.288 高危批次：解除微信绑定、高危操作确认码（清其他设备/清云端数据）、修改管理员邮箱 ===== */
const DANGER_OPS = {
  clear_devices: '清空其他设备授权（保留本机）',
  clear_cloud: '清空云端同步记录与设置（保留微信绑定）'
}
function dangerDocId(deviceId) { return 'x_' + sha256('superdanger:' + deviceId).slice(0, 32) }
function hashDangerCode(deviceId, email, op, code) {
  const cfg = getCfg()
  const salt = process.env.AUTH_SALT || ('wt-admin-auth:' + cfg.user + ':' + cfg.pass)
  return sha256(salt + '|danger|' + deviceId + '|' + String(email || '').toLowerCase() + '|' + op + '|' + code)
}
async function consumeDangerCode(deviceId, email, op, code, now) {
  code = String(code || '').trim()
  if (!/^\d{6}$/.test(code)) return { code: 400, message: '请输入 6 位数字确认码' }
  const cid = dangerDocId(deviceId)
  const rec = await getDoc(C_SUPER_CODES, cid)
  if (!rec) return { code: 400, message: '请先获取高危操作确认码' }
  if (rec.used) return { code: 410, message: '确认码已使用，请重新获取' }
  if (now > Number(rec.expiresAt || 0)) return { code: 410, message: '确认码已过期，请重新获取' }
  if (Number(rec.tries || 0) >= MAX_TRIES) return { code: 429, message: '错误次数过多，请重新获取确认码' }
  if (rec.op && rec.op !== op) return { code: 403, message: '确认码与当前操作不匹配，请重新获取' }
  if (!safeEq(hashDangerCode(deviceId, email, op, code), rec.codeHash)) {
    const tries = Number(rec.tries || 0) + 1
    try { await db.collection(C_SUPER_CODES).doc(cid).update({ data: { tries } }) } catch (e) {}
    return { code: 403, message: '确认码不正确，还可尝试 ' + (MAX_TRIES - tries) + ' 次', data: { remaining: MAX_TRIES - tries } }
  }
  await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, usedAt: now } })
  return { code: 0 }
}

async function handleSuperDangerRequest(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const op = String(ev.op || '')
  if (!Object.prototype.hasOwnProperty.call(DANGER_OPS, op)) return { code: 400, message: '不支持的高危操作' }
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const cfg = idr.cfg || getCfg()
  if (!cfg.pass) return { code: 503, message: '管理员尚未配置邮箱 SMTP 授权码，暂时无法发送确认码' }
  const cid = dangerDocId(deviceId)
  const prev = await getDoc(C_SUPER_CODES, cid)
  const lastSent = prev ? Number(prev.lastSentAt || prev.createdAt || 0) : 0
  if (lastSent && now - lastSent < COOLDOWN_MS) {
    const wait = Math.max(1, Math.ceil((COOLDOWN_MS - (now - lastSent)) / 1000))
    return { code: 429, message: '申请太频繁，请 ' + wait + ' 秒后再试', data: { retryAfter: wait } }
  }
  try {
    const cres = await db.collection(C_LOGS).where({ event: 'super_danger_request', at: _.gte(dayStartMs()) }).limit(200).get()
    if ((cres.data || []).length >= 10) return { code: 429, message: '今日确认码发送次数已达上限，请明天再试' }
  } catch (e) {}
  const code = String(parseInt(crypto.randomBytes(4).toString('hex'), 16) % 1000000).padStart(6, '0')
  const email = String(ev.email || '').trim().toLowerCase()
  const doc = {
    deviceId, email, op,
    codeHash: hashDangerCode(deviceId, email, op, code),
    createdAt: now, lastSentAt: now, expiresAt: now + CODE_TTL_MS, tries: 0, used: false
  }
  await db.collection(C_SUPER_CODES).doc(cid).set({ data: doc })
  try {
    await sendCodeEmail(cfg, code, { deviceId, deviceName: '高危操作确认', at: now, kind: 'danger', extra: DANGER_OPS[op] })
  } catch (e) {
    console.error('[adminAuth] danger mail failed:', e && (e.message || e))
    try { await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, expiresAt: 0, lastSentAt: 0, sendFailed: true } }) } catch (e2) {}
    addAuthLog({ event: 'super_danger_request_fail', deviceId, at: now })
    return { code: 502, message: '确认码邮件发送失败，请稍后重试（请检查管理员邮箱 SMTP 配置）' }
  }
  addAuthLog({ event: 'super_danger_request', deviceId, detail: 'op=' + op, at: now })
  return { code: 0, data: { maskedEmail: maskEmail(cfg.adminEmail), expiresIn: CODE_TTL_MS / 1000, cooldown: COOLDOWN_MS / 1000 } }
}

async function handleSuperClearDevices(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const email = String(ev.email || '').trim().toLowerCase()
  const dc = await consumeDangerCode(deviceId, email, 'clear_devices', ev.code, now)
  if (dc.code !== 0) return dc
  let removed = 0
  try {
    const res = await db.collection(C_DEVICES).where({ _id: _.exists(true) }).limit(100).get()
    const list = res.data || []
    for (let i = 0; i < list.length; i++) {
      const d = list[i]
      const id = String(d.deviceId || '')
      if (!DEVICE_RE.test(id) || id === deviceId) continue
      if (d.isDev === true) continue
      try {
        await db.collection(C_DEVICES).doc(deviceDocId(id)).remove()
        try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(id)).remove() } catch (e2) {}
        removed++
      } catch (e3) { console.error('[adminAuth] clear devices remove:', id, e3 && e3.message) }
    }
  } catch (e) {
    console.error('[adminAuth] super clear devices:', e && (e.message || e))
    return { code: 500, message: '清空设备授权失败，请稍后重试' }
  }
  addAuthLog({ event: 'super_clear_devices', deviceId, detail: 'removed=' + removed + ';kept=current', at: now })
  return { code: 0, message: removed > 0 ? '已清空 ' + removed + ' 台其他设备的授权（本机保留）' : '没有其他已授权设备', data: { removed } }
}

async function fetchAllDocs(collName, max) {
  const out = []
  const cap = max || 2000
  for (let off = 0; off < cap; off += 100) {
    const res = await db.collection(collName).where({ _id: _.exists(true) }).skip(off).limit(100).get()
    const rows = (res && res.data) || []
    for (let i = 0; i < rows.length; i++) out.push(rows[i])
    if (rows.length < 100) break
  }
  return out
}

async function handleSuperClearCloud(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const email = String(ev.email || '').trim().toLowerCase()
  const dc = await consumeDangerCode(deviceId, email, 'clear_cloud', ev.code, now)
  if (dc.code !== 0) return dc
  const targets = ['records', 'settings', 'syncLog']
  const counts = {}
  for (let t = 0; t < targets.length; t++) {
    const name = targets[t]
    let rows = []
    try { rows = await fetchAllDocs(name) } catch (e) { return { code: 500, message: '读取云端数据失败（' + name + '），未执行清空' } }
    try {
      await db.collection(C_BACKUPS).doc('latest_' + name).set({
        data: { collection: name, items: rows, count: rows.length, updatedAt: now, updatedBy: deviceId }
      })
    } catch (e) {
      console.error('[adminAuth] backup failed:', name, e && e.message)
      return { code: 500, message: '云端备份失败（' + name + '），未执行清空' }
    }
    let removed = 0
    for (let i = 0; i < rows.length; i++) {
      const id = rows[i] && rows[i]._id
      if (!id) continue
      try { await db.collection(name).doc(id).remove(); removed++ } catch (e2) {}
    }
    counts[name] = removed
  }
  addAuthLog({ event: 'super_clear_cloud', deviceId, detail: 'records=' + counts.records + ';settings=' + counts.settings + ';syncLog=' + counts.syncLog + ';backup=latest_*', at: now })
  return { code: 0, message: '已清空云端同步数据：记录 ' + counts.records + ' 条、设置 ' + counts.settings + ' 条、同步日志 ' + counts.syncLog + ' 条（清空前已备份到 adminCloudBackups）', data: counts }
}

async function handleSuperUnbind(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const bindCode = String(ev.bindCode || '').trim()
  if (!/^BIND_\d{10,16}_[A-Z0-9]{4,12}$/.test(bindCode)) return { code: 400, message: '绑定码格式不正确' }
  let rows = []
  try {
    const r = await db.collection(C_BINDINGS).where({ bindCode }).limit(1).get()
    rows = r.data || []
  } catch (e) {
    console.error('[adminAuth] super unbind query:', e && (e.message || e))
    return { code: 500, message: '查询绑定失败，请稍后重试' }
  }
  if (!rows.length) return { code: 404, message: '绑定不存在或已解除' }
  const row = rows[0]
  const id = row._id || ''
  if (!id) return { code: 500, message: '绑定记录缺少标识，无法解除' }
  try {
    await db.collection(C_BINDINGS).doc(id).remove()
  } catch (e) {
    console.error('[adminAuth] super unbind remove:', e && (e.message || e))
    return { code: 500, message: '解除绑定失败，请稍后重试' }
  }
  addAuthLog({ event: 'super_unbind', deviceId, detail: 'bindCode=' + bindCode.slice(-12), at: Date.now() })
  return { code: 0, message: '已解除该微信绑定；对应设备需重新扫码绑定后才能云同步' }
}

function superEmailCodeDocId(deviceId) { return 'e_' + sha256('superemail:' + deviceId).slice(0, 32) }
function hashSuperEmailCode(deviceId, curEmail, newEmail, code) {
  const cfg = getCfg()
  const salt = process.env.AUTH_SALT || ('wt-admin-auth:' + cfg.user + ':' + cfg.pass)
  return sha256(salt + '|superemail|' + deviceId + '|' + String(curEmail || '').toLowerCase() + '|' + String(newEmail || '').toLowerCase() + '|' + code)
}
function validEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '')) && String(s || '').length <= 80 }

async function handleSuperEmailRequest(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const cfg = idr.cfg || getCfg()
  if (!cfg.pass) return { code: 503, message: '管理员尚未配置邮箱 SMTP 授权码，暂时无法发送验证码' }
  const curEmail = String(cfg.adminEmail || '').toLowerCase()
  const newEmail = String(ev.newEmail || '').trim().toLowerCase()
  if (!validEmail(newEmail)) return { code: 400, message: '新管理员邮箱格式不正确' }
  if (newEmail === curEmail) return { code: 400, message: '新管理员邮箱不能与当前邮箱相同' }
  const cid = superEmailCodeDocId(deviceId)
  const prev = await getDoc(C_SUPER_CODES, cid)
  const lastSent = prev ? Number(prev.lastSentAt || prev.createdAt || 0) : 0
  if (lastSent && now - lastSent < COOLDOWN_MS) {
    const wait = Math.max(1, Math.ceil((COOLDOWN_MS - (now - lastSent)) / 1000))
    return { code: 429, message: '申请太频繁，请 ' + wait + ' 秒后再试', data: { retryAfter: wait } }
  }
  try {
    const cres = await db.collection(C_LOGS).where({ event: 'super_email_request', at: _.gte(dayStartMs()) }).limit(200).get()
    if ((cres.data || []).length >= 10) return { code: 429, message: '今日变更邮箱验证码发送次数已达上限，请明天再试' }
  } catch (e) {}
  const code = String(parseInt(crypto.randomBytes(4).toString('hex'), 16) % 1000000).padStart(6, '0')
  const doc = {
    deviceId, email: curEmail, newEmail,
    codeHash: hashSuperEmailCode(deviceId, curEmail, newEmail, code),
    createdAt: now, lastSentAt: now, expiresAt: now + CODE_TTL_MS, tries: 0, used: false
  }
  await db.collection(C_SUPER_CODES).doc(cid).set({ data: doc })
  try {
    await sendCodeEmail(cfg, code, { deviceId, deviceName: '变更管理员邮箱', at: now, kind: 'emailchange', extra: newEmail })
  } catch (e) {
    console.error('[adminAuth] email change mail failed:', e && (e.message || e))
    try { await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, expiresAt: 0, lastSentAt: 0, sendFailed: true } }) } catch (e2) {}
    addAuthLog({ event: 'super_email_request_fail', deviceId, at: now })
    return { code: 502, message: '验证码邮件发送失败，请稍后重试（请检查管理员邮箱 SMTP 配置）' }
  }
  addAuthLog({ event: 'super_email_request', deviceId, detail: 'newEmail=' + newEmail, at: now })
  return { code: 0, data: { maskedEmail: maskEmail(curEmail), expiresIn: CODE_TTL_MS / 1000, cooldown: COOLDOWN_MS / 1000 } }
}

async function handleSuperEmailChange(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = await checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const curEmail = String((idr.cfg && idr.cfg.adminEmail) || '').toLowerCase()
  const newEmail = String(ev.newEmail || '').trim().toLowerCase()
  if (!validEmail(newEmail)) return { code: 400, message: '新管理员邮箱格式不正确' }
  if (newEmail === curEmail) return { code: 400, message: '新管理员邮箱不能与当前邮箱相同' }
  const code = String(ev.code || '').trim()
  if (!/^\d{6}$/.test(code)) return { code: 400, message: '请输入 6 位数字验证码' }
  const cid = superEmailCodeDocId(deviceId)
  const rec = await getDoc(C_SUPER_CODES, cid)
  if (!rec) return { code: 400, message: '请先获取变更邮箱验证码' }
  if (rec.used) return { code: 410, message: '验证码已使用，请重新获取' }
  if (now > Number(rec.expiresAt || 0)) return { code: 410, message: '验证码已过期，请重新获取' }
  if (Number(rec.tries || 0) >= MAX_TRIES) return { code: 429, message: '错误次数过多，请重新获取验证码' }
  if (String(rec.newEmail || '').toLowerCase() !== newEmail) return { code: 403, message: '新管理员邮箱与申请时不一致，请重新获取验证码' }
  if (!safeEq(hashSuperEmailCode(deviceId, curEmail, newEmail, code), rec.codeHash)) {
    const tries = Number(rec.tries || 0) + 1
    try { await db.collection(C_SUPER_CODES).doc(cid).update({ data: { tries } }) } catch (e) {}
    return { code: 403, message: '验证码不正确，还可尝试 ' + (MAX_TRIES - tries) + ' 次', data: { remaining: MAX_TRIES - tries } }
  }
  const curSec = await loadSecurity()
  const base = getSuperCfg()
  const curSalt = curSec && typeof curSec.salt === 'string' && curSec.salt ? curSec.salt : base.salt
  const curHash = curSec && typeof curSec.hash === 'string' && curSec.hash ? curSec.hash : base.hash
  const nextPwv = Number((curSec && curSec.pwv) || 0) + 1
  await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, usedAt: now } })
  await db.collection(C_SECURITY).doc('superPass').set({
    data: { salt: curSalt, hash: curHash, pwv: nextPwv, adminEmail: newEmail, updatedAt: now, updatedBy: deviceId }
  })
  try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(deviceId)).remove() } catch (e2) {}
  addAuthLog({ event: 'super_change_email', deviceId, detail: 'newEmail=' + newEmail + ';全部会话失效', at: now })
  return { code: 0, message: '管理员邮箱已修改为 ' + newEmail + '，全部超级管理员会话已失效，请用新邮箱重新验证' }
}


/* ===== v1.1.289 微信授权：绑定管理员微信 + 小程序确认授权（代替手动输入邮箱/密码/验证码） ===== */
function getWxOpenid() {
  try {
    if (cloud && typeof cloud.getWXContext === 'function') {
      const ctx = cloud.getWXContext()
      const id = ctx && ctx.OPENID ? String(ctx.OPENID) : ''
      return /^o[A-Za-z0-9_-]{20,}$/.test(id) ? id : ''
    }
  } catch (e) {}
  return ''
}
async function getWechatProfile() {
  const p = await getDoc(C_WECHAT_PROFILE, 'profile')
  return p && typeof p.openid === 'string' && p.openid ? p : null
}
const WX_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function makeWechatBindCode() {
  const buf = crypto.randomBytes(8)
  let s = ''
  for (let i = 0; i < 8; i++) s += WX_CODE_ALPHABET.charAt(buf[i] % WX_CODE_ALPHABET.length)
  return s
}
function wxCodeDocId(code) { return 'wb_' + sha256('wxbind:' + code).slice(0, 32) }
function formatWxCode(code) { return code.slice(0, 4) + '-' + code.slice(4) }
function normalizeWxCode(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '') }
function wxReqDocId(deviceId) { return 'wr_' + sha256('wxreq:' + deviceId).slice(0, 32) }
async function verifyDeviceLicense(ev) {
  const deviceId = String(ev.deviceId || '')
  const token = String(ev.licenseToken || '')
  if (!DEVICE_RE.test(deviceId) || token.length < 16) return { code: 403, message: '设备授权无效，请先通过管理员授权锁' }
  const rec = await getDoc(C_DEVICES, deviceDocId(deviceId))
  if (!rec) return { code: 403, message: '设备未授权，请先通过管理员授权锁' }
  if (rec.frozen === true) return { code: 403, message: '设备已被冻结，请先解冻' }
  if (rec.expiresAt != null && Date.now() > Number(rec.expiresAt)) return { code: 403, message: '设备授权已过期，请重新授权' }
  if (!safeEq(sha256(token), rec.tokenHash)) return { code: 403, message: '设备授权令牌无效，请重新授权' }
  return { code: 0, rec }
}
async function issueSuperSession(deviceId) {
  const scfg = await getSuperCfgAsync()
  const token = crypto.randomBytes(24).toString('hex')
  const now = Date.now()
  const expiresAt = now + SUPER_SESSION_TTL_MS
  await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(deviceId)).set({
    data: { deviceId, tokenHash: sha256(token), createdAt: now, expiresAt, pwv: Number(scfg.pwv || 0) }
  })
  return { token, expiresAt }
}

async function handleSuperWechatBindStart(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  const code = makeWechatBindCode()
  const now = Date.now()
  await db.collection(C_SUPER_CODES).doc(wxCodeDocId(code)).set({
    data: { kind: 'wxbind', adminDeviceId: deviceId, createdAt: now, expiresAt: now + 10 * 60 * 1000, used: false }
  })
  addAuthLog({ event: 'super_wechat_bind_start', deviceId, at: now })
  return { code: 0, data: { bindCode: formatWxCode(code), expiresIn: 600 } }
}

async function handleSuperWechatBind(ev) {
  const openid = getWxOpenid()
  if (!openid) return { code: 403, message: '请在微信小程序内完成绑定' }
  const code = normalizeWxCode(ev.code)
  if (!/^[A-Z0-9]{8}$/.test(code)) return { code: 400, message: '微信绑定码格式不正确（8 位字母数字）' }
  const cid = wxCodeDocId(code)
  const rec = await getDoc(C_SUPER_CODES, cid)
  if (!rec || rec.kind !== 'wxbind') return { code: 404, message: '绑定码不存在或输入有误' }
  if (rec.used) return { code: 410, message: '绑定码已使用，请在 APK 重新生成' }
  if (Date.now() > Number(rec.expiresAt || 0)) return { code: 410, message: '绑定码已过期，请在 APK 重新生成' }
  const now = Date.now()
  await db.collection(C_SUPER_CODES).doc(cid).update({ data: { used: true, usedAt: now } })
  const baseProfile = { openid, boundAt: now, boundByDeviceId: String(rec.adminDeviceId || ''), updatedAt: now }
  await db.collection(C_WECHAT_PROFILE).doc('profile').set({ data: baseProfile })
  const prof = await refreshWechatScheme(baseProfile)
  addAuthLog({ event: 'super_wechat_bind', deviceId: String(rec.adminDeviceId || ''), detail: 'openid=' + maskOpenid(openid) + ';scheme=' + (prof.launchScheme ? '1' : '0'), at: now })
  return { code: 0, message: '已绑定为超级管理员微信', data: { launchSchemeReady: !!(prof.launchScheme && Number(prof.launchSchemeExp || 0) > Date.now() + 30000), schemeNote: prof.launchScheme ? '' : friendlySchemeNote(prof.launchSchemeError) } }
}

async function handleSuperWechatUnbind(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  try { await db.collection(C_WECHAT_PROFILE).doc('profile').remove() } catch (e) {}
  addAuthLog({ event: 'super_wechat_unbind', deviceId, at: Date.now() })
  return { code: 0, message: '已解除管理员微信绑定' }
}

function friendlySchemeNote(err) {
  const raw = String(err || '')
  if (!raw) return '未生成'
  if (/40002|85407|85408/.test(raw)) {
    const m = /(40002|85407|85408)/.exec(raw)
    return '当前小程序为个人主体或未开通 URL Scheme 权限（' + (m ? m[1] : '85407') + '），微信不支持自动跳转，请手动打开本页确认'
  }
  if (/85079/.test(raw)) return '小程序尚无正式发布版本（85079），请先发布或设为体验版'
  if (/40165/.test(raw)) return '当前小程序版本里没有授权页（40165），请先发布/设为体验版 1.1.81'
  if (/INVALID_WX_ACCESS_TOKEN|-501001/i.test(raw)) return '尚未缓存跳转链接：请先打开本页后再回 App 点微信授权'
  return raw.slice(0, 120)
}
async function generateSchemeOnce(envVersion) {
  try {
    if (!cloud || !cloud.openapi || !cloud.openapi.urlscheme || typeof cloud.openapi.urlscheme.generate !== 'function') {
      return { link: '', err: 'no_openapi' }
    }
    const res = await cloud.openapi.urlscheme.generate({
      jumpWxa: { path: '/pages/admin-auth/admin-auth', query: 'from=apk', envVersion: envVersion },
      isExpire: true,
      expireTime: Math.floor(Date.now() / 1000) + 86400
    })
    const link = res && (res.openlink || res.openLink || '')
    if (typeof link === 'string' && link.indexOf('weixin://') === 0) return { link: link, err: '' }
    return { link: '', err: 'empty' }
  } catch (e) {
    const code = e && (e.errCode != null ? e.errCode : (e.errcode != null ? e.errcode : ''))
    const msg = e && (e.errMsg || e.errmsg || e.message || 'error')
    console.error('[adminAuth] wxa scheme generate failed:', envVersion, code, msg)
    return { link: '', err: (code ? code + ':' : '') + String(msg || 'error') }
  }
}
async function createMiniProgramScheme() {
  const fixed = String(process.env.WX_SCHEME_ENV || '').trim()
  const versions = fixed ? [fixed] : ['release', 'trial']
  let lastErr = ''
  for (let i = 0; i < versions.length; i++) {
    const r = await generateSchemeOnce(versions[i])
    if (r.link) return r
    lastErr = r.err || 'empty'
    if (lastErr === 'no_openapi') break
  }
  return { link: '', err: lastErr || 'empty' }
}

/* 云调用 openapi 只在「小程序端触发」的云函数里可靠鉴权；APK 触发的调用拿不到微信上下文。
   所以在小程序绑定/列表/同意时预生成并缓存 scheme 到 adminWechat/profile，APK 发起授权时直接复用缓存。 */
async function refreshWechatScheme(profile) {
  const now = Date.now()
  const exp = Number(profile.launchSchemeExp || 0)
  if (profile.launchScheme && exp > now + 6 * 3600 * 1000) return profile
  const gen = await createMiniProgramScheme()
  const keepOld = !!(profile.launchScheme && exp > now + 30000)
  const next = Object.assign({}, profile, {
    launchScheme: gen.link || (keepOld ? profile.launchScheme : ''),
    launchSchemeExp: gen.link ? now + 86400 * 1000 - 60000 : exp,
    launchSchemeAt: gen.link ? now : Number(profile.launchSchemeAt || 0),
    launchSchemeError: gen.link ? '' : String(gen.err || 'empty').slice(0, 120),
    updatedAt: now
  })
  try {
    await db.collection(C_WECHAT_PROFILE).doc('profile').set({ data: next })
  } catch (e) {
    console.error('[adminAuth] refreshWechatScheme save:', e && (e.message || e))
  }
  return next
}

/* ===== v1.1.294：授权请求 60 秒有效 + 待授权微信订阅消息通知（一次性订阅） ===== */
var _wxAccessToken = { token: '', exp: 0 }
var _wxTplCache = {}
function pad2n(n) { return n < 10 ? '0' + n : '' + n }
function fmtCnTime(ms) {
  const d = new Date(Number(ms) + 8 * 3600000)
  return d.getUTCFullYear() + '年' + pad2n(d.getUTCMonth() + 1) + '月' + pad2n(d.getUTCDate()) + '日 ' + pad2n(d.getUTCHours()) + ':' + pad2n(d.getUTCMinutes())
}
function buildSubscribeData(content, deviceId, nowMs) {
  const src = String(content || '')
  const re = /\{\{\s*([a-zA-Z_]+?)(\d*)\s*\.DATA\s*\}\}/g
  let m
  const counters = {}
  const data = {}
  function valFor(prefix) {
    const n = counters[prefix] = (counters[prefix] || 0) + 1
    switch (prefix) {
      case 'thing': return n === 1 ? '超级管理员授权申请' : '请在60秒内小程序确认'
      case 'phrase': return n === 1 ? '待授权' : '待确认'
      case 'name': return n === 1 ? 'WorkTime' : '管理员'
      case 'time': return fmtCnTime(nowMs)
      case 'date': return fmtCnTime(nowMs).slice(0, 11)
      case 'number': return n === 1 ? '1' : '60'
      case 'character_string': {
        const clean = String(deviceId || 'ADMIN').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
        const tail = (clean.slice(-8) || 'ADMIN001')
        return n === 1 ? 'WT-' + tail : (n === 2 ? tail : 'ID-' + tail)
      }
      case 'const': return 'WorkTime'
      default: return '待确认'
    }
  }
  while ((m = re.exec(src))) {
    const key = m[1] + m[2]
    if (!(key in data)) data[key] = { value: valFor(m[1]) }
  }
  if (!Object.keys(data).length) data.thing1 = { value: '超级管理员授权申请' }
  return data
}
function httpsJson(method, urlStr, bodyObj) {
  return new Promise(function (resolve, reject) {
    let https
    try { https = require('https') } catch (e) { return reject(e) }
    let u
    try { u = new URL(urlStr) } catch (e) { return reject(e) }
    const body = bodyObj ? JSON.stringify(bodyObj) : ''
    const headers = body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: method, headers: headers }, function (res) {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', function (c) { raw += c })
      res.on('end', function () {
        try { resolve(JSON.parse(raw || '{}')) } catch (e) { reject(new Error('bad json: ' + raw.slice(0, 60))) }
      })
    })
    req.setTimeout(6000, function () { try { req.destroy(new Error('timeout')) } catch (e) {} })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}
function getNotifyCfg() {
  let sec = {}
  try { sec = require('./notify.local.json') || {} } catch (e) {}
  return {
    appid: String(process.env.WX_APPID || sec.WX_APPID || '').trim(),
    secret: String(process.env.WX_APPSECRET || sec.WX_APPSECRET || '').trim(),
    tplId: String(process.env.WX_SUBSCRIBE_TPL_ID || sec.WX_SUBSCRIBE_TPL_ID || '').trim(),
    state: String(process.env.WX_SUBSCRIBE_STATE || sec.WX_SUBSCRIBE_STATE || 'formal').trim()
  }
}
async function getWxAccessToken() {
  const ncfg = getNotifyCfg()
  const appid = ncfg.appid
  const secret = ncfg.secret
  if (!appid || !secret) return ''
  const now = Date.now()
  if (_wxAccessToken.token && _wxAccessToken.exp > now + 60000) return _wxAccessToken.token
  try {
    const r = await httpsJson('GET', 'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=' + encodeURIComponent(appid) + '&secret=' + encodeURIComponent(secret))
    if (r && r.access_token) {
      _wxAccessToken = { token: String(r.access_token), exp: now + Number(r.expires_in || 7200) * 1000 }
      return _wxAccessToken.token
    }
    console.error('[adminAuth] wx token failed:', r && r.errcode, r && r.errmsg)
  } catch (e) { console.error('[adminAuth] wx token err:', e && (e.message || e)) }
  return ''
}
async function sendWechatSubscribeNotify(profile, deviceId, nowMs) {
  const ncfg = getNotifyCfg()
  const tplId = ncfg.tplId
  if (!tplId || !profile || !profile.openid) return { sent: false, reason: 'not_configured' }
  const token = await getWxAccessToken()
  if (!token) return { sent: false, reason: 'no_token' }
  let content = ''
  try {
    if (_wxTplCache[tplId] !== undefined) content = _wxTplCache[tplId]
    else {
      const tl = await httpsJson('GET', 'https://api.weixin.qq.com/wxaapi/newtmpl/gettemplate?access_token=' + encodeURIComponent(token))
      const arr = (tl && tl.data) || []
      const hit = arr.filter(function (x) { return x && x.priTmplId === tplId })[0]
      content = (hit && hit.content) ? String(hit.content) : ''
      _wxTplCache[tplId] = content
    }
  } catch (e) { console.error('[adminAuth] subscribe template fetch err:', e && (e.message || e)) }
  const payload = {
    touser: profile.openid,
    template_id: tplId,
    page: 'pages/admin-auth/admin-auth',
    miniprogram_state: ncfg.state || 'formal',
    lang: 'zh_CN',
    data: buildSubscribeData(content, deviceId, nowMs)
  }
  try {
    const r = await httpsJson('POST', 'https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=' + encodeURIComponent(token), payload)
    if (r && Number(r.errcode) === 0) return { sent: true, reason: '' }
    return { sent: false, reason: String((r && (r.errcode + ':' + r.errmsg)) || 'send_failed').slice(0, 120) }
  } catch (e) { return { sent: false, reason: 'http_error' } }
}

async function handleSuperWechatStart(ev) {
  const deviceId = String(ev.deviceId || '')
  /* v1.1.318：授权锁屏上的「微信授权登录」允许设备在没有本机授权（wt_admin_license）时发起——
     此时设备还没解锁，本来就没有授权令牌。发起只创建一条待确认请求，真正放行由管理员微信在小程序里
     点「同意授权」把关；同意后轮询（needLicense）会换发本机授权令牌并标 isDev。带本机授权令牌的
     旧入口（超管页登录界面）行为不变。 */
  const fromLock = ev.needLicense === true
  const dv = await verifyDeviceLicense(ev)
  if (dv.code !== 0 && !fromLock) return dv
  if (fromLock && !DEVICE_RE.test(deviceId)) return { code: 400, message: '设备标识无效' }
  if (fromLock) {
    try {
      const prevReq = await getDoc(C_WECHAT_REQS, wxReqDocId(deviceId))
      if (prevReq && prevReq.status === 'pending' && Number(prevReq.createdAt || 0) > Date.now() - 5000) {
        return { code: 429, message: '授权指令刚刚已发送，请稍候再试' }
      }
    } catch (e) {}
  }
  const profile = await getWechatProfile()
  if (!profile) return { code: 503, message: '尚未绑定管理员微信：请先用邮箱+混合密码+验证码解锁，在管理页生成绑定码并在小程序绑定' }
  const now = Date.now()
  const pollKey = crypto.randomBytes(16).toString('hex')
  const rid = wxReqDocId(deviceId)
  const deviceName = String(ev.deviceName || (dv.rec && dv.rec.deviceName) || '').slice(0, 48)
  await db.collection(C_WECHAT_REQS).doc(rid).set({
    data: { deviceId, deviceName, pollHash: sha256(pollKey), status: 'pending', createdAt: now, expiresAt: now + 60000, consumed: false, needLicense: fromLock }
  })
  let launchScheme = ''
  let launchNote = ''
  const cachedExp = Number(profile.launchSchemeExp || 0)
  if (profile.launchScheme && cachedExp > now + 30000) {
    launchScheme = profile.launchScheme
  } else {
    const gen = await createMiniProgramScheme()
    launchScheme = gen.link || ''
    launchNote = gen.err || ''
    if (!launchScheme) {
      const raw = String(launchNote || '')
      if (/INVALID_WX_ACCESS_TOKEN|-501001/i.test(raw)) {
        launchNote = '尚未缓存跳转链接：请先手动打开小程序「设置 → 超级管理员授权」页一次，看到“APK 自动跳转：已生成”后再回 App 点微信授权'
      } else if (/40002|85407|85408/i.test(raw)) {
        launchNote = '小程序为个人主体或未开通 URL Scheme 权限（' + raw + '），无法自动跳转，请手动打开小程序授权页'
      } else if (/85079/.test(raw)) {
        launchNote = '小程序尚无正式发布版本（85079），请先发布或设为体验版'
      } else if (/40165/.test(raw)) {
        launchNote = '发布版小程序里还没有授权页（40165），请先发布含授权页的版本'
      }
    }
    if (launchScheme) {
      try {
        await db.collection(C_WECHAT_PROFILE).doc('profile').set({
          data: Object.assign({}, profile, { launchScheme: launchScheme, launchSchemeExp: now + 86400 * 1000 - 60000, launchSchemeAt: now, launchSchemeError: '', updatedAt: now })
        })
      } catch (e) {}
    }
  }
  addAuthLog({ event: 'super_wechat_start', deviceId, detail: 'launch=' + (launchScheme ? 'scheme' : 'manual'), at: now })
  let notify = { sent: false, reason: 'not_configured' }
  try { notify = await sendWechatSubscribeNotify(profile, deviceId, now) } catch (e) { notify = { sent: false, reason: 'notify_error' } }
  if (notify.sent) {
    addAuthLog({ event: 'super_wechat_notify', deviceId, detail: 'via=subscribe', at: now })
  } else if (notify.reason && notify.reason !== 'not_configured') {
    addAuthLog({ event: 'super_wechat_notify_fail', deviceId, detail: String(notify.reason).slice(0, 90), at: now })
  }
  return { code: 0, data: { requestId: rid, pollKey, expiresIn: 60, deviceName, launchScheme, launchNote: launchScheme ? '' : String(launchNote || 'not_ready').slice(0, 140), notifySent: !!notify.sent } }
}

async function handleSuperWechatPoll(ev) {
  const deviceId = String(ev.deviceId || '')
  const rid = String(ev.requestId || '')
  const pollKey = String(ev.pollKey || '')
  if (!/^wr_[a-f0-9]{32}$/.test(rid) || pollKey.length < 16) return { code: 400, message: '授权请求参数无效' }
  const rec = await getDoc(C_WECHAT_REQS, rid)
  if (!rec || rec.deviceId !== deviceId) return { code: 404, message: '授权请求不存在，请重新发起' }
  if (!safeEq(sha256(pollKey), rec.pollHash)) return { code: 403, message: '授权请求校验失败' }
  const now = Date.now()
  if (now > Number(rec.expiresAt || 0)) return { code: 410, message: '授权请求已过期，请重新发起', data: { status: 'expired' } }
  if (rec.status === 'pending') return { code: 1, message: '等待微信确认', data: { status: 'pending' } }
  if (rec.status === 'denied') return { code: 403, message: '管理员已拒绝授权', data: { status: 'denied' } }
  if (rec.status !== 'approved') return { code: 409, message: '授权请求状态异常，请重新发起' }
  if (rec.consumed) return { code: 410, message: '该授权请求已使用，请重新发起' }
  await db.collection(C_WECHAT_REQS).doc(rid).update({ data: { consumed: true, consumedAt: now } })
  const sess = await issueSuperSession(deviceId)
  /* v1.1.318：锁屏微信登录（rec.needLicense）在小程序点「同意授权」后，同时换发本机授权令牌并把设备标为
     开发者设备（isDev）——与邮箱登录（superVerify needLicense:true）一致：同意的是管理员本人的微信，
     设备随即解锁并进入超管形态。旧入口（设备已授权）不带 needLicense，仍只发超管会话。 */
  let licenseToken = ''
  let authorizedAt = now
  if (rec.needLicense === true) {
    try {
      const did = deviceDocId(deviceId)
      const prevDev = await getDoc(C_DEVICES, did)
      authorizedAt = prevDev ? (Number(prevDev.authorizedAt || 0) || now) : now
      licenseToken = crypto.randomBytes(24).toString('hex')
      const patch = {
        tokenHash: sha256(licenseToken),
        authorizedAt,
        lastSeenAt: now,
        expiresAt: null,
        frozen: false,
        isDev: true,
        devAt: Number((prevDev && prevDev.devAt) || 0) || now
      }
      if (prevDev) {
        await db.collection(C_DEVICES).doc(did).update({ data: patch })
      } else {
        await db.collection(C_DEVICES).doc(did).set({
          data: Object.assign({
            deviceId,
            deviceName: String(rec.deviceName || '') || 'Android',
            region: '',
            regionSource: '',
            regionAt: 0,
            note: ''
          }, patch)
        })
      }
    } catch (e) {
      console.error('[adminAuth] wechat license:', e && (e.message || e))
      licenseToken = ''
    }
  }
  addAuthLog({ event: 'super_wechat_login', deviceId, detail: 'via=wechat' + (rec.needLicense === true ? '+license' : ''), at: now })
  return { code: 0, message: '微信授权成功', data: { superToken: sess.token, expiresAt: sess.expiresAt, ttlSec: SUPER_SESSION_TTL_MS / 1000, licenseToken, authorizedAt } }
}

async function handleSuperWechatList(ev) {
  const openid = getWxOpenid()
  if (!openid) return { code: 403, message: '请在微信小程序内打开' }
  let profile = await getWechatProfile()
  if (!profile || !safeEq(openid, profile.openid)) return { code: 403, message: '当前微信未绑定为超级管理员' }
  profile = await refreshWechatScheme(profile)
  let list = []
  try {
    const res = await db.collection(C_WECHAT_REQS).where({ _id: _.exists(true) }).limit(100).get()
    const now = Date.now()
    list = (res.data || []).filter(function (r) { return r.status === 'pending' && Number(r.expiresAt || 0) > now }).map(function (r) {
      return {
        requestId: r._id,
        deviceName: String(r.deviceName || '未知设备'),
        deviceIdTail: String(r.deviceId || '').slice(-6),
        createdAt: Number(r.createdAt || 0)
      }
    }).sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) })
  } catch (e) { console.error('[adminAuth] wx list:', e && (e.message || e)) }
  const schemeReady = !!(profile.launchScheme && Number(profile.launchSchemeExp || 0) > Date.now() + 30000)
  return { code: 0, data: { bound: true, openidMasked: maskOpenid(openid), boundAt: toMs(profile.boundAt), list: list, launchSchemeReady: schemeReady, schemeNote: schemeReady ? '' : friendlySchemeNote(profile.launchSchemeError), subscribeTplId: getNotifyCfg().tplId } }
}

async function handleSuperWechatApprove(ev) {
  const openid = getWxOpenid()
  if (!openid) return { code: 403, message: '请在微信小程序内操作' }
  const profile = await getWechatProfile()
  if (!profile || !safeEq(openid, profile.openid)) return { code: 403, message: '当前微信未绑定为超级管理员' }
  const rid = String(ev.requestId || '')
  if (!/^wr_[a-f0-9]{32}$/.test(rid)) return { code: 400, message: '授权请求编号无效' }
  const d = String(ev.decision || '')
  if (d !== 'approve' && d !== 'deny') return { code: 400, message: '请选择同意或拒绝' }
  const rec = await getDoc(C_WECHAT_REQS, rid)
  if (!rec) return { code: 404, message: '授权请求不存在' }
  const now = Date.now()
  if (now > Number(rec.expiresAt || 0)) return { code: 410, message: '授权请求已过期' }
  if (rec.status !== 'pending') return { code: 409, message: '该请求已处理或已失效' }
  const status = d === 'approve' ? 'approved' : 'denied'
  await db.collection(C_WECHAT_REQS).doc(rid).update({
    data: { status: status, decidedAt: now, decidedBy: maskOpenid(openid) }
  })
  addAuthLog({ event: d === 'approve' ? 'super_wechat_approve' : 'super_wechat_reject', deviceId: String(rec.deviceId || ''), detail: 'by=' + maskOpenid(openid), at: now })
  return { code: 0, message: d === 'approve' ? '已同意授权' : '已拒绝授权', data: { status: status } }
}

/* v1.1.345：超管页「设备实时监测」轻量轮询——只回每台设备的心跳时间 + 运行状态 rt（读 1 次设备表，
   不拉绑定/日志/微信/日志审计），超管页停留时每 5 秒调一次。 */
async function handleSuperStatus(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  let devices = []
  try {
    const res = await db.collection(C_DEVICES).where({ _id: _.exists(true) }).limit(100).get()
    devices = ((res && res.data) || []).map(function (d) {
      return {
        deviceId: d.deviceId || '',
        lastSeenAt: Number(d.lastSeenAt || 0),
        frozen: d.frozen === true,
        rt: (d.rt && typeof d.rt === 'object') ? sanitizeRt(d.rt) : null,
        rtAt: Number(d.rtAt || 0)
      }
    })
  } catch (e) { console.error('[adminAuth] super status:', e && (e.message || e)) }
  return { code: 0, data: { devices: devices, serverTime: Date.now() } }
}

exports.main = async (event) => {
  const ev = event || {}
  if (__bootErr) {
    const msg = (__bootErr && (__bootErr.message || __bootErr)) || String(__bootErr)
    console.error('[adminAuth] boot error:', __bootErr && (__bootErr.stack || msg))
    return { code: 500, message: '云函数启动失败：' + msg }
  }
  try {
    await ensureCollections()
    if (ev.action === 'request') return await handleRequest(ev)
    if (ev.action === 'verify') return await handleVerify(ev)
    if (ev.action === 'check') return await handleCheck(ev)
    if (ev.action === 'superRequest') return await handleSuperRequest(ev)
    if (ev.action === 'superVerify') return await handleSuperVerify(ev)
    if (ev.action === 'superList') return await handleSuperList(ev)
    if (ev.action === 'superStatus') return await handleSuperStatus(ev)
    if (ev.action === 'superRevoke') return await handleSuperRevoke(ev)
    if (ev.action === 'superUpdateDevice') return await handleSuperUpdateDevice(ev)
    if (ev.action === 'superCleanupDevices') return await handleSuperCleanupDevices(ev)
    if (ev.action === 'superTestMail') return await handleSuperTestMail(ev)
    if (ev.action === 'superPasswordRequest') return await handleSuperPasswordRequest(ev)
    if (ev.action === 'superPasswordChange') return await handleSuperPasswordChange(ev)
    if (ev.action === 'superUnbind') return await handleSuperUnbind(ev)
    if (ev.action === 'superDangerRequest') return await handleSuperDangerRequest(ev)
    if (ev.action === 'superClearDevices') return await handleSuperClearDevices(ev)
    if (ev.action === 'superClearCloud') return await handleSuperClearCloud(ev)
    if (ev.action === 'superEmailRequest') return await handleSuperEmailRequest(ev)
    if (ev.action === 'superEmailChange') return await handleSuperEmailChange(ev)
    if (ev.action === 'superWechatBindStart') return await handleSuperWechatBindStart(ev)
    if (ev.action === 'superWechatBind') return await handleSuperWechatBind(ev)
    if (ev.action === 'superWechatUnbind') return await handleSuperWechatUnbind(ev)
    if (ev.action === 'superWechatStart') return await handleSuperWechatStart(ev)
    if (ev.action === 'superWechatPoll') return await handleSuperWechatPoll(ev)
    if (ev.action === 'superWechatList') return await handleSuperWechatList(ev)
    if (ev.action === 'superWechatApprove') return await handleSuperWechatApprove(ev)
    if (ev.action === 'superLogout') return await handleSuperLogout(ev)
    return { code: 400, message: '未知操作' }
  } catch (e) {
    console.error('[adminAuth] error:', e && (e.stack || e.message || e))
    return { code: 500, message: '授权服务异常，请稍后重试' }
  }
}
