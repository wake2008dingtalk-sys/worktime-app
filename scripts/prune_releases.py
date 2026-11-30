"""CI 用：自动清理旧 Release，保留最新 N 个（默认 60）。

安全规则（对应「发版不能出任何差错」）：
1. 保留最新 KEEP 个，按 published_at 倒序；draft 永不参与
2. 最新一个标签永不删除（双保险：drop 列表里出现就直接剔除）
3. 总量不超过 KEEP + 10 时直接跳过，不做无意义删除
4. 删除只清 tag 与附件，不动任何分支与代码
5. 失败不抛出非 0（在 workflow 里也配了 continue-on-error），发版优先

用法（CI 内）：
    python3 scripts/prune_releases.py --repo owner/name --keep 60 --apply
"""
import argparse
import json
import subprocess
import sys

MIN_KEEP = 10
BUFFER = 10


def gh(args):
    r = subprocess.run(['gh'] + args, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[:300])
    return r.stdout


def releases(repo):
    out = gh(['api', 'repos/%s/releases?per_page=100' % repo, '--paginate'])
    dec = json.JSONDecoder()
    idx, data = 0, []
    while idx < len(out):
        while idx < len(out) and out[idx] in ' \n\r\t':
            idx += 1
        if idx >= len(out):
            break
        obj, end = dec.raw_decode(out, idx)
        data.extend(obj if isinstance(obj, list) else [obj])
        idx = end
    return [r for r in data if not r.get('draft')]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--repo', required=True)
    ap.add_argument('--keep', type=int, default=60)
    ap.add_argument('--apply', action='store_true')
    a = ap.parse_args()

    keep_n = max(a.keep, MIN_KEEP)
    rels = releases(a.repo)
    rels.sort(key=lambda r: r.get('published_at') or r.get('created_at') or '', reverse=True)
    print('当前发布 %d 个，保留阈值 %d' % (len(rels), keep_n))

    if len(rels) <= keep_n + BUFFER:
        print('未超过阈值 + 缓冲（%d），跳过清理' % (keep_n + BUFFER))
        return 0

    keep = rels[:keep_n]
    keep_tags = {r['tag_name'] for r in keep}
    newest = rels[0]['tag_name']
    drop = [r for r in rels[keep_n:] if r['tag_name'] not in keep_tags and r['tag_name'] != newest]

    mb = sum((x.get('size') or 0) for r in drop for x in r.get('assets', [])) / 1048576
    print('将删除 %d 个，预计释放 %.0f MB；最新 %s 保留' % (len(drop), mb, newest))
    for r in drop[:5]:
        print('   -', r['tag_name'])
    if len(drop) > 5:
        print('   … 其余 %d 个' % (len(drop) - 5))

    if not a.apply:
        print('演练模式，未删除')
        return 0

    ok = fail = 0
    for r in drop:
        if r['tag_name'] in keep_tags or r['tag_name'] == newest:
            continue
        try:
            gh(['release', 'delete', r['tag_name'], '--repo', a.repo, '--cleanup-tag', '-y'])
            ok += 1
        except Exception as e:
            msg = str(e)
            # 已被另一条流程删掉（维护工作流与发版流程可能同时跑）→ 视为成功
            if 'not found' in msg.lower() or '404' in msg or 'Not Found' in msg:
                print('已不存在，跳过 %s' % r['tag_name'])
                ok += 1
            else:
                fail += 1
                print('删除失败 %s：%s' % (r['tag_name'], msg[:120]))

    left = len(releases(a.repo))
    print('完成：成功 %d，失败 %d，剩余 %d 个' % (ok, fail, left))
    if left < MIN_KEEP or fail:
        print('!! 结果异常，请人工确认')
        return 1
    print('清理正常，最新版本与附件未受影响')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:
        print('清理脚本异常（不阻断发版）：%s' % e)
        sys.exit(0)
