#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build_index.py —— 把 src/web/ 的 36 个源片段按原顺序拼回 worktime-app/index.html。

背景（v1.1.350 · P1 源码拆分）：
  index.html 曾是 87 万字符 / 17196 行的单文件（HTML + CSS + JS 混写）。P1 把其中 36 段连续区间
  原样搬到 src/web/（纯搬家、字节等价），本脚本是唯一的“拼回去”入口：
    · 默认：拼接 → 写 worktime-app/index.html，并在每段开头写一行「分区标题」注释（① 分区标记）
    · --banner=off：不写分区标题（P1 验收用：拼出来与拆分前逐字节相同，sha256 应一致）
    · --check：只拼不写，与磁盘上的 index.html 比对（CI 用，防手改生成物）；不一致 exit 1
    · --out PATH：写到指定路径（验收/比对用）

硬约束：
  1. 顺序 = 执行顺序（顶层 const/let 共享全局词法环境有 TDZ）→ MANIFEST 顺序就是原文件行号顺序，不许乱动；
  2. 每段是文件整体搬运（含 <style>/<script> 标签或位于 <script> 内部的纯 JS），由本脚本决定注释写在哪一行；
  3. 生成物 index.html 提交进 git（发布/测试/CI 都读它）；任何人改了它没改 src → --check 会红。
"""
import hashlib
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # worktime-app/
SRC = os.path.join(ROOT, 'src', 'web')
OUT = os.path.join(ROOT, 'index.html')

# (清单编号, 相对 src/web 的路径, 描述) —— 顺序 = 原 index.html 行号顺序（唯一权威顺序）
MANIFEST = [
    (1, '00-head.html', '文档头 meta / 启动前主题脚本 / cloudbase-sdk 引用'),
    (2, 'styles/01-core.css', '主样式：变量·主题·布局·组件·记录表·月表·弹窗'),
    (3, 'body/01-home-settings.html', '结构：首页·记录·统计卡 + 设置页'),
    (4, 'styles/02-super.css', '超管样式：四皮肤·超管页·终端确认弹窗·HUD 数据表'),
    (5, 'templates/01-super-set.html', '模板：管理员分组（wt-super-set-tpl）'),
    (6, 'templates/02-super-page.html', '模板：超管页 + 终端确认弹窗（wt-super-tpl）'),
    (7, 'body/02-datamgr-dialogs.html', '结构：总数据管理 + 19 个弹窗 + toast'),
    (9, 'js/01-config.js', '配置：百度地图 / 地点检索 AK 常量'),
    (10, 'js/02-log.js', 'Logger 日志器 / _silent 静默出口'),
    (11, 'js/03-util.js', '纯函数：haversine / dateKey / parseDateKey / fmtTime / parseHM'),
    (12, 'js/04-daycfg.js', '账面配置层 v3：dayConfigMap / 周几规则 / dayConfigOf / cfgTimesFor'),
    (13, 'js/05-snapshot.js', '记录级配置快照 recordCfgSnapshot / _cfgForRecord / 回填'),
    (14, 'js/06-rules-follow.js', '当日跟随 / 周几规则 / changeDefaults / 计薪 computePay / notify'),
    (15, 'js/07-geo.js', '坐标转换 WGS84 ↔ BD09'),
    (16, 'js/08-map-vars.js', '百度地图全局变量 / 地图状态'),
    (17, 'js/09-idb.js', 'IndexedDB 持久化'),
    (18, 'js/10-theme-skins.js', '主题系统 + 普通四皮肤布局 / 首页重排'),
    (19, 'js/11-db.js', '数据层：DB / seedData / normalizeDB'),
    (20, 'js/12-wallpaper-font.js', '自定义壁纸 + 字体'),
    (21, 'js/13-native-sqlite.js', '原生桥 / SQLite / saveDB / loadDB / addRecord'),
    (22, 'js/14-shift-holiday.js', '计费模式 / 班次编辑 / 周期班次 / 假期 / 自动休假 / 通知'),
    (23, 'js/15-map-fence.js', '地图初始化 / 围栏 / 雷达扇面 / 自绘底图'),
    (24, 'js/16-ai-anomaly.js', '异常检测 detectAnomalies'),
    (25, 'js/17-render.js', '渲染 / 补录 / 改行 / 删除（renderAll·renderRecords·renderStats·renderSettings…）'),
    (26, 'js/18-location.js', '定位逻辑（融合定位 / 轮询 / applyPos / pollCheckIn）'),
    (27, 'js/19-events.js', '事件绑定'),
    (28, 'js/20-place-rec-action.js', '地点检索 / 记录动作面板 / AI 配置'),
    (29, 'js/21-datamgr.js', '总数据管理整页逻辑'),
    (30, 'js/22-back-update-net.js', '返回键 / 应用内更新 / 联网探测'),
    (31, 'js/23-admin-lock-super.js', '管理员授权锁 / 超管 / 微信授权登录'),
    (32, 'js/24-ai-chat.js', 'AI 聊天（v1.1.329 删 UI 但保留 initAIChat：内含云同步初始化）'),
    (33, 'js/25-cloudsync.js', '云同步模块 + 绑定 UI'),
    (34, 'js/26-super-mode.js', '双形态超管 IIFE（整段，不可切）'),
    (35, 'js/27-privacy-docs.js', '隐私政策 / 用户协议弹窗'),
    (8, 'body/03-tabbar-skinsheet.html', '结构：tabbar + 普通形态主题选择器'),
    (36, 'js/28-normal-skin-picker.js', '普通形态主题选择器（A/B/C/D）'),
]


def _banner(no, rel, desc, kind):
    tag = '[%02d/36] %s · %s' % (no, rel, desc)
    if kind == 'css':
        return '/* ===== %s ===== */' % tag
    if kind == 'js':
        return '/* ===== %s ===== */' % tag
    return '<!-- ===== %s ===== -->' % tag


def _render(rel, no, desc, banner_on):
    path = os.path.join(SRC, rel)
    if not os.path.isfile(path):
        raise SystemExit('缺少源片段：' + rel)
    raw = io.open(path, 'r', encoding='utf-8', newline='').read()
    if not banner_on:
        return raw
    lines = raw.split('\n')
    first = lines[0] if lines else ''
    if first.startswith('<style'):
        b = _banner(no, rel, desc, 'css')
        return '\n'.join([first, b] + lines[1:])
    if first.startswith('<script'):
        b = _banner(no, rel, desc, 'js')
        return '\n'.join([first, b] + lines[1:])
    if first.startswith('<!DOCTYPE'):
        b = _banner(no, rel, desc, 'html')
        return '\n'.join([first, b] + lines[1:])
    if first.startswith('<!--'):
        # HTML 注释开头的片段（如 js/27-privacy-docs.js）：banner 也必须用 HTML 注释，
        # 否则 JS 注释 /* */ 落在 HTML 正文里会被浏览器当文字显示出来
        b = _banner(no, rel, desc, 'html')
        return b + '\n' + raw
    if first.startswith('<') and not first.startswith('<!') or rel.startswith(('body/', 'templates/', '00-head')):
        b = _banner(no, rel, desc, 'html')
        return b + '\n' + raw
    if rel.startswith('js/'):
        b = _banner(no, rel, desc, 'js')
        return b + '\n' + raw
    b = _banner(no, rel, desc, 'html')
    return b + '\n' + raw


def build(banner_on=True):
    parts = []
    for no, rel, desc in MANIFEST:
        parts.append(_render(rel, no, desc, banner_on))
    return ''.join(parts)


def main():
    args = sys.argv[1:]
    banner_on = '--banner=off' not in args
    check = '--check' in args
    out = OUT
    for a in args:
        if a.startswith('--out='):
            out = a.split('=', 1)[1]
    data = build(banner_on)
    enc = data.encode('utf-8')
    sha = hashlib.sha256(enc).hexdigest()
    if check:
        cur = io.open(out, 'rb').read()
        print('build sha256 : %s (%d bytes)' % (sha, len(enc)))
        print('disk  sha256 : %s (%d bytes)' % (hashlib.sha256(cur).hexdigest(), len(cur)))
        if cur == enc:
            print('OK: index.html 与 src/web 36 段拼接结果一致')
            return 0
        print('FAIL: index.html 与源片段不一致（有人直接改了生成物？先改 src/web 再跑 build_index.py）')
        return 1
    io.open(out, 'w', encoding='utf-8', newline='').write(data)
    print('wrote %s  sha256=%s  (%d bytes, %d 段, banner=%s)' % (out, sha, len(enc), len(MANIFEST), 'on' if banner_on else 'off'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
