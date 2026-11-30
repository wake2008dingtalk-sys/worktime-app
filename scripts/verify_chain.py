"""CI 用：更新链路体检。验证「用户点更新能装上」。

检查：
1. gh-pages 的 version.json 可访问且字段齐全
2. 对应 tag 的 Release 存在且带附件
3. apk 直链可达（官方 HEAD / 官方 Range / 镜像 Range 三通道之一）
4. 直链大小与 Release 附件大小一致

退出码 0 通过；1 有失败项（CI 里会让 job 变红，触发 GitHub 通知）。
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

VERSION_URL = os.environ.get(
    'VERSION_URL',
    'https://wake2008dingtalk-sys.github.io/worktime-app/version.json')
REPO = os.environ.get('GITHUB_REPOSITORY', 'wake2008dingtalk-sys/worktime-app')


def version_json():
    with urllib.request.urlopen('%s?t=%d' % (VERSION_URL, time.time()), timeout=20) as r:
        return json.loads(r.read().decode('utf-8'))


def releases():
    out = subprocess.run(['gh', 'api', 'repos/%s/releases?per_page=100' % REPO, '--paginate'],
                         capture_output=True, text=True)
    dec = json.JSONDecoder()
    idx, data = 0, []
    while idx < len(out.stdout):
        while idx < len(out.stdout) and out.stdout[idx] in ' \n\r\t':
            idx += 1
        if idx >= len(out.stdout):
            break
        obj, end = dec.raw_decode(out.stdout, idx)
        data.extend(obj if isinstance(obj, list) else [obj])
        idx = end
    return [r for r in data if not r.get('draft')]


def probe(url):
    """三通道探测，任一可达即通过；返回 (ok, 说明, 总大小)。"""
    def head(u):
        req = urllib.request.Request(u, method='HEAD')
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status

    def rng(u):
        req = urllib.request.Request(u, headers={'Range': 'bytes=0-0'})
        with urllib.request.urlopen(req, timeout=20) as r:
            total = r.headers.get('Content-Range', '').split('/')[-1]
            return r.status, int(total) if total.isdigit() else 0

    last = '未尝试'
    for u, label in ((url, '官方'), ('https://ghfast.top/' + url, '镜像')):
        try:
            if head(u) == 200:
                return True, '%s HEAD 200' % label, 0
        except Exception as e:
            last = '%s HEAD %s' % (label, str(e)[:60])
        try:
            st, total = rng(u)
            if st in (200, 206):
                return True, '%s Range %s' % (label, st), total
        except Exception as e:
            last = '%s Range %s' % (label, str(e)[:60])
    return False, last, 0


def main():
    fails = []
    vj = version_json()
    print('version.json: %s / %s' % (vj.get('versionName'), vj.get('versionCode')))
    for k in ('versionName', 'versionCode', 'apk', 'sha256'):
        if not vj.get(k):
            fails.append('version.json 缺字段 %s' % k)

    tag = 'v%s' % vj.get('versionCode')
    rel = [r for r in releases() if r['tag_name'] == tag]
    print('Release %s: %s' % (tag, '存在' if rel else '缺失'))
    if not rel:
        fails.append('Release %s 不存在' % tag)
    else:
        assets = rel[0].get('assets') or []
        print('  附件 %d 个' % len(assets))
        if not assets:
            fails.append('%s 无附件' % tag)

    ok, how, total = probe(vj.get('apk', ''))
    print('apk 直链: %s（%s）' % ('可达' if ok else '不可达', how))
    if not ok:
        fails.append('apk 直链不可达：%s' % how)
    elif rel and rel[0].get('assets') and total:
        size = rel[0]['assets'][0].get('size')
        if size and abs(total - size) > 1024:
            fails.append('直链大小 %s 与附件 %s 不一致' % (total, size))

    print('sha256: %s…' % str(vj.get('sha256'))[:16])
    if len(str(vj.get('sha256'))) != 64:
        fails.append('sha256 字段长度不是 64')

    if fails:
        print('\n链路体检未通过：')
        for f in fails:
            print(' -', f)
        return 1
    print('\n链路体检通过：更新可用')
    return 0


if __name__ == '__main__':
    sys.exit(main())
