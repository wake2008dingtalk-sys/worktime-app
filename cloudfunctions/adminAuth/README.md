# adminAuth 云函数（管理员授权锁）部署与配置

APK v1.1.285 起的「管理员授权锁」依赖本云函数。环境：`cloudbase-d6gju7uved0ea9d0a`。

## 一次部署
1. 打开微信开发者工具，项目选 `_mpbuild`（左上角项目目录切换或直接打开该目录）。
2. 左侧 `cloud/functions/adminAuth` 右键 →「**上传并部署：云端安装依赖**」（必须选云端安装依赖，因为要用到 `nodemailer`）。
3. 云开发控制台 → 云函数 → `adminAuth` → 版本与配置 / 环境变量，新增：

| 变量 | 值 | 说明 |
|---|---|---|
| `SMTP_PASS` | QQ 邮箱的 **16 位 SMTP 授权码** | 必需；不是 QQ 登录密码 |
| `ADMIN_EMAIL` | `3677877935@qq.com` | 可选；不填默认就是它，验证码发到这个邮箱 |
| `SMTP_USER` | `3677877935@qq.com` | 可选；不填默认同 `ADMIN_EMAIL` |
| `SMTP_HOST` | `smtp.qq.com` | 可选 |
| `SMTP_PORT` | `465` | 可选 |
| `AUTH_SALT` | 随便一串 16 位以上随机字符 | 可选但建议配：验证码哈希盐 |

### 获取 QQ 邮箱 SMTP 授权码
1. 电脑浏览器登录 QQ 邮箱（mail.qq.com）→ 设置 → 账号（新版叫「账户」）。
2. 找到「POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV 服务」→ 开启「POP3/SMTP 服务」或「IMAP/SMTP 服务」。
3. 按提示用手机发短信验证 → 页面给出一串 **16 位字母授权码**，复制它填进上面的 `SMTP_PASS`。
4. 环境变量保存后立即生效，不需要重新部署代码。

## 功能与集合
- `adminAuthCodes`：每次申请验证码生成/覆盖一台设备的一条记录，只存哈希（`codeHash`），5 分钟有效、一次性、错 5 次作废；同设备 60 秒冷却；全站每天最多 40 封。
- `adminDevices`：管理员授权设备白名单。验证码通过后写入 `deviceId / tokenHash / authorizedAt / expiresAt(null 长期) / deviceName`。**删除某条记录即收回该设备授权**（该设备下次联网启动会回到授权锁）。
- `adminAuthLogs`：申请/验证日志（用于每日上限统计与排查）。

## 注意
- `ADMIN_EMAIL`、`SMTP_PASS` 只在云函数环境变量里，**绝不能写进 APK 或仓库**。
- 首次升级到 v1.1.285 后，本机也会先出现授权锁：点「申请授权码」→ 到你 QQ 邮箱看 6 位码 → 填入解锁。之后这台设备写入白名单长期免输。
- 未配置 `SMTP_PASS` 时，点「申请授权码」会明确提示「管理员尚未配置邮箱 SMTP 授权码」，不会静默失败。
