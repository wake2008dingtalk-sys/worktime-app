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
const CODE_TTL_MS = 5 * 60 * 1000
const SUPER_SESSION_TTL_MS = 30 * 60 * 1000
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
    user: process.env.SMTP_USER || adminEmail,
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
  const names = [C_CODES, C_DEVICES, C_LOGS, C_SUPER_CODES, C_SUPER_SESSIONS]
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
  const isSuper = !!(meta && meta.kind === 'super')
  const timeStr = new Date(meta.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
  const lines = [
    isSuper ? 'WorkTime 超级管理员验证' : 'WorkTime 管理员授权锁',
    '',
    '验证码：' + code + '（5 分钟内有效，仅可使用一次）'
  ]
  if (isSuper) lines.push('用途：App 内获取超级管理员权限（查看/管理授权设备与验证日志）')
  lines.push(
    '申请设备：' + (meta.deviceName || '未知设备'),
    '设备标识尾号：' + String(meta.deviceId).slice(-6),
    '申请时间：' + timeStr,
    '',
    isSuper ? '如果这不是你本人发起的超级管理员验证，请忽略本邮件；不要把验证码告诉任何人。'
            : '如果这不是你本人发起的授权申请，请忽略本邮件；不要把验证码告诉不信任的人。'
  )
  const text = lines.join('\n')
  await transporter.sendMail({
    from: '"WorkTime 管理员授权" <' + cfg.user + '>',
    to: cfg.adminEmail,
    subject: isSuper ? 'WorkTime 超级管理员验证码' : 'WorkTime 管理员授权验证码',
    text
  })
}

async function handleRequest(ev) {
  const deviceId = String(ev.deviceId || '')
  if (!DEVICE_RE.test(deviceId)) return { code: 400, message: '设备标识无效' }
  const now = Date.now()
  const cfg = getCfg()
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
    try { await db.collection(C_LOGS).add({ data: { event: 'request_fail', deviceId, at: now } }) } catch (e3) {}
    return { code: 502, message: '验证码邮件发送失败，请稍后重试（管理员需检查 QQ 邮箱 SMTP 授权码）' }
  }
  try { await db.collection(C_LOGS).add({ data: { event: 'request', deviceId, at: now } }) } catch (e4) {}
  return { code: 0, data: { maskedEmail: maskEmail(cfg.adminEmail), expiresIn: CODE_TTL_MS / 1000, cooldown: COOLDOWN_MS / 1000 } }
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
  await db.collection(C_CODES).doc(cid).update({ data: { used: true, usedAt: now } })
  await db.collection(C_DEVICES).doc(did).set({
    data: {
      deviceId,
      tokenHash: sha256(token),
      authorizedAt: now,
      lastSeenAt: now,
      expiresAt: null,
      deviceName: String(ev.deviceName || rec.deviceName || '').slice(0, 64)
    }
  })
  try { await db.collection(C_LOGS).add({ data: { event: 'verify', deviceId, at: now } }) } catch (e) {}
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
  if (!safeEq(sha256(token), rec.tokenHash)) {
    return { code: 0, data: { authorized: false, reason: 'token_mismatch' } }
  }
  try { await db.collection(C_DEVICES).doc(did).update({ data: { lastSeenAt: Date.now() } }) } catch (e) {}
  return { code: 0, data: { authorized: true, authorizedAt: rec.authorizedAt || 0, expiresAt: rec.expiresAt == null ? null : rec.expiresAt } }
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
async function addAuthLog(data) {
  try { await db.collection(C_LOGS).add({ data: data }) } catch (e) {}
}
function checkSuperIdentity(ev) {
  const cfg = getCfg()
  const scfg = getSuperCfg()
  if (!scfg.hash || !scfg.salt) return { code: 503, message: '管理员尚未配置超级管理员混合密码' }
  const email = String(ev.email || '').trim().toLowerCase()
  const password = String(ev.password || '')
  const emailOk = !!email && email === cfg.adminEmail.toLowerCase()
  const passOk = !!password && safeEq(hashSuperPass(password, scfg.salt), scfg.hash)
  if (!emailOk || !passOk) return { code: 403, message: '邮箱或混合密码不正确' }
  return { code: 0 }
}

async function handleSuperRequest(ev) {
  const deviceId = String(ev.deviceId || '')
  if (!DEVICE_RE.test(deviceId)) return { code: 400, message: '设备标识无效' }
  const now = Date.now()
  if (await superFailCount(deviceId, now - SUPER_FAIL_WINDOW_MS) >= SUPER_MAX_FAILS) {
    return { code: 429, message: '尝试次数过多，请 15 分钟后再试' }
  }
  const idr = checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) await addAuthLog({ event: 'super_fail', deviceId, at: now })
    return idr
  }
  const cfg = getCfg()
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
    await addAuthLog({ event: 'super_request_fail', deviceId, at: now })
    return { code: 502, message: '验证码邮件发送失败，请稍后重试（请检查管理员邮箱 SMTP 配置）' }
  }
  await addAuthLog({ event: 'super_request', deviceId, at: now })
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
  const idr = checkSuperIdentity(ev)
  if (idr.code !== 0) {
    if (idr.code === 403) await addAuthLog({ event: 'super_fail', deviceId, at: now })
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
    data: { deviceId, tokenHash: sha256(token), createdAt: now, expiresAt }
  })
  await addAuthLog({ event: 'super_verify', deviceId, at: now })
  return { code: 0, data: { superToken: token, expiresAt, ttlSec: SUPER_SESSION_TTL_MS / 1000 } }
}

async function verifySuperSession(ev) {
  const deviceId = String(ev.deviceId || '')
  const token = String(ev.superToken || ev.token || '')
  if (!DEVICE_RE.test(deviceId) || token.length < 16) return { code: 401, message: '请重新验证超级管理员身份' }
  const rec = await getDoc(C_SUPER_SESSIONS, superSessionDocId(deviceId))
  if (!rec || !safeEq(sha256(token), rec.tokenHash) || Date.now() > Number(rec.expiresAt || 0)) {
    return { code: 401, message: '超级管理员验证已过期，请重新验证' }
  }
  return { code: 0, rec }
}

async function handleSuperList(ev) {
  const vr = await verifySuperSession(ev)
  if (vr.code !== 0) return vr
  const deviceId = String(ev.deviceId || '')
  let devices = []
  let logs = []
  try {
    const dres = await db.collection(C_DEVICES).where({ _id: _.exists(true) }).limit(100).get()
    devices = (dres.data || []).map(function (d) {
      return {
        deviceId: d.deviceId || '',
        deviceName: d.deviceName || '',
        authorizedAt: Number(d.authorizedAt || 0),
        lastSeenAt: Number(d.lastSeenAt || 0),
        expiresAt: d.expiresAt == null ? null : Number(d.expiresAt),
        current: d.deviceId === deviceId
      }
    }).sort(function (a, b) { return (b.lastSeenAt || 0) - (a.lastSeenAt || 0) })
  } catch (e) { console.error('[adminAuth] super list devices:', e && (e.message || e)) }
  try {
    const lres = await db.collection(C_LOGS).where({ _id: _.exists(true) }).limit(200).get()
    logs = (lres.data || []).map(function (x) {
      return { event: x.event || '', deviceId: x.deviceId || '', targetDeviceId: x.targetDeviceId || '', at: Number(x.at || 0) }
    }).sort(function (a, b) { return (b.at || 0) - (a.at || 0) }).slice(0, 50)
  } catch (e) { console.error('[adminAuth] super list logs:', e && (e.message || e)) }
  return { code: 0, data: { devices, logs, serverTime: Date.now() } }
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
  try {
    await db.collection(C_DEVICES).doc(did).remove()
  } catch (e) {
    console.error('[adminAuth] super revoke:', e && (e.message || e))
    return { code: 500, message: '收回失败，请稍后重试' }
  }
  try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(target)).remove() } catch (e2) {}
  await addAuthLog({ event: 'super_revoke', deviceId, targetDeviceId: target, at: Date.now() })
  return { code: 0, message: '已收回该设备的授权' }
}

async function handleSuperLogout(ev) {
  const deviceId = String(ev.deviceId || '')
  if (DEVICE_RE.test(deviceId)) {
    try { await db.collection(C_SUPER_SESSIONS).doc(superSessionDocId(deviceId)).remove() } catch (e) {}
  }
  return { code: 0, message: '已退出超级管理员' }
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
    if (ev.action === 'superRevoke') return await handleSuperRevoke(ev)
    if (ev.action === 'superLogout') return await handleSuperLogout(ev)
    return { code: 400, message: '未知操作' }
  } catch (e) {
    console.error('[adminAuth] error:', e && (e.stack || e.message || e))
    return { code: 500, message: '授权服务异常，请稍后重试' }
  }
}
