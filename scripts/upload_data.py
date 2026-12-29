#!/usr/bin/env python3
"""
把词库数据上传到对象存储（Cloudflare R2 / 任意 S3 兼容服务）
==================================================================
为什么需要它：410MB 词库不进前端包，生产环境从对象存储按需拉取。
选 R2 的关键理由是**出口流量免费** —— 词库会被反复读取，走 CDN 计费的
服务（如 S3 + CloudFront）账单会失控。

前置条件
--------
  1. 已在 Cloudflare 建好 R2 桶，并开启了公开访问（或绑定自定义域名）
  2. 已创建 R2 API 令牌（Access Key / Secret Key）
  3. 本地有 data/linguabase/v1/ 数据（由 export_full_to_shushu.py 生成）
  4. pip install boto3   （仅正式上传需要；--dry-run 不需要）

环境变量（**不要把密钥写进代码或提交到仓库**）
----------------------------------------------
  S3_ENDPOINT        R2 的 S3 端点，如 https://<account_id>.r2.cloudflarestorage.com
  S3_BUCKET          桶名，如 shushu-data
  S3_PREFIX          对象前缀，默认 linguabase/$VITE_DATA_VERSION（即 linguabase/v1）
  VITE_DATA_VERSION  数据版本号，默认 v1；发新版数据改成 v2 即可并存（见下）
  AWS_ACCESS_KEY_ID  R2 API 令牌的 Access Key ID
  AWS_SECRET_ACCESS_KEY  R2 API 令牌的 Secret Access Key
  AWS_DEFAULT_REGION 默认 auto（R2 要求）

用法
----
  python scripts/upload_data.py --dry-run      # 先看要传什么、用什么缓存头
  python scripts/upload_data.py                # 正式上传（并发 8）
  python scripts/upload_data.py --jobs 16      # 调并发
  python scripts/upload_data.py --prefix x/y   # 换前缀（配合多版本数据）

断点续传与重试（2026-12-09 加）
------------------------------
  409MB 走公网/代理时中途断线是常态，原先「一个对象失败就整轮中止」会导致
  永远传不完。现在：
    * 逐对象重试（--retries，默认 3，指数退避）
    * 已存在且大小一致的对象直接跳过（--no-resume 可关掉强制重传）
    * 单个对象最终失败不再中止整轮，末尾汇总失败清单并以非零码退出
  因为路径带版本号且分片 immutable，「大小一致即视为同一内容」是安全的。

缓存策略（这是本脚本的核心价值，比裸 rsync 重要的地方）
------------------------------------------------------
  * 版本化分片（books/ themes/<id>.json bank/L*.json defs/*.json）
      → Cache-Control: public, max-age=31536000, immutable
      路径里带 v1，内容永不变；模型：发新版=发 v2 目录，老客户端不受影响
  * 稳定索引（index.json manifest.json catalog.json themes/index.json bank/index.json）
      → Cache-Control: public, max-age=300
      允许短缓存，改词库时不至于让用户长时间读到旧目录
  * 另：分片带 immutable 也**不影响** PWA 的 Service Worker 更新
      —— SW 的缓存名带版本，且由 sw.js 自身控制失效。
  * 检索索引、search-slices/ 前缀切片与 words/ 微词分片默认 Content-Encoding: gzip
      （r2.dev 不会替 application/json 做传输压缩）。浏览器 fetch 自动解压。
      `--no-gzip` 可关掉。不要对已经带 Content-Encoding 的对象再开一层压缩。
      公开读地址优先用 Cloudflare 代理的自定义域名（如 https://data.tallshu.com/linguabase/v1/），
      前端只改 VITE_DATA_BASE_URL 并重新构建。翻译语料是另一条基址，不要写进这个前缀。
"""

from __future__ import annotations

import argparse
import concurrent.futures as futures
import gzip
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# 版本号与前端 dataClient 的 DATA_VERSION 同源（都读 VITE_DATA_VERSION，默认 v1）。
# 发新版数据：把 VITE_DATA_VERSION=v2 后跑本脚本，即可把新数据传成 linguabase/v2/，
# 老版本 v1 不受影响 —— 「路径即版本」，可灰度可回滚。
DATA_VERSION = os.environ.get('VITE_DATA_VERSION', 'v1')
DATA_DIR = ROOT / 'data' / 'linguabase' / DATA_VERSION

# 需要短缓存的「稳定索引」：改名/改词库后要能较快生效
SHORT_CACHE_NAMES = {
    'index.json',
    'manifest.json',
    'catalog.json',
}
SHORT_CACHE_REL = {
    'themes/index.json',
    'bank/index.json',
    'words/index.json',
    'search-slices/index.json',
}

# 这些 JSON 在 r2.dev 上目前是明文（实测 search-index.json 无 Content-Encoding，
# Content-Length 等于未压缩体积）。上传时加上 Content-Encoding: gzip，
# 浏览器 fetch 会自动解压，回源体积立刻下降。已经带 Content-Encoding 的对象
# 不要再套一层 Cloudflare 压缩规则，否则会双重 gzip。
# 整本词书和 defs 不在这里 gzip：体积大，且详情热路径已改为 words/ 微词分片。
# search-slices/ 是搜索索引按两位前缀切开的小文件，和 words/ 一样要 gzip。
# 若要让 books/ 与 defs/ 也压缩，把桶绑到走 Cloudflare 代理的自定义域名，
# 并加一条只匹配「响应还没有 Content-Encoding」的压缩规则。
GZIP_ROOT_NAMES = {
    'search-index.json',
    'index.json',
    'catalog.json',
    'manifest.json',
}
SHORT_CACHE_SECONDS = 300
LONG_CACHE_SECONDS = 31536000  # 1 年


def content_type_for(name: str) -> str:
    if name.endswith('.md'):
        return 'text/plain; charset=utf-8'
    if name.endswith('.json'):
        return 'application/json; charset=utf-8'
    if name.endswith('.png'):
        return 'image/png'
    if name.endswith('.ico'):
        return 'image/x-icon'
    return 'application/octet-stream'


def should_gzip(rel: str, enabled: bool) -> bool:
    if not enabled or not rel.endswith('.json'):
        return False
    name = rel.rsplit('/', 1)[-1]
    if rel in SHORT_CACHE_REL:
        return True
    if name in GZIP_ROOT_NAMES and '/' not in rel:
        return True
    return rel.startswith(('words/', 'search-slices/', 'foundation/'))


def cache_control_for(rel: str) -> str:
    """rel 是相对于数据根目录的 POSIX 路径，如 bank/L1.json"""
    name = rel.rsplit('/', 1)[-1]
    if rel in SHORT_CACHE_REL or (name in SHORT_CACHE_NAMES and rel.count('/') == 0):
        return f'public, max-age={SHORT_CACHE_SECONDS}'
    return f'public, max-age={LONG_CACHE_SECONDS}, immutable'


def build_plan(prefix: str, gzip_lookup: bool) -> list[dict]:
    if not DATA_DIR.is_dir():
        sys.exit(
            f'找不到数据目录：{DATA_DIR}\n'
            '请先运行 export_full_to_shushu.py 生成数据，或修正 DATA_DIR。'
        )
    plan: list[dict] = []
    for path in sorted(DATA_DIR.rglob('*')):
        if not path.is_file():
            continue
        rel = path.relative_to(DATA_DIR).as_posix()
        plan.append(
            {
                'local': path,
                'rel': rel,
                'key': f'{prefix.rstrip("/")}/{rel}',
                'size': path.stat().st_size,
                'content_type': content_type_for(path.name),
                'cache_control': cache_control_for(rel),
                'gzip': should_gzip(rel, gzip_lookup),
            }
        )
    return plan


def human(n: float) -> str:
    for unit in ('B', 'KB', 'MB', 'GB'):
        if n < 1024 or unit == 'GB':
            return f'{n:.1f} {unit}'
        n /= 1024
    return f'{n:.1f} GB'


def print_plan(plan: list[dict], prefix: str) -> None:
    total = sum(p['size'] for p in plan)
    print(f'数据目录 : {DATA_DIR}')
    print(f'对象前缀 : {prefix}/')
    gzipped = [p for p in plan if p['gzip']]
    print(f'文件数   : {len(plan)}')
    print(f'总体积   : {human(total)}')
    print(f'gzip 上传 : {len(gzipped)} 个检索 JSON（Content-Encoding: gzip）')
    print()
    print('缓存头分布：')
    buckets: dict[str, int] = {}
    for p in plan:
        buckets[p['cache_control']] = buckets.get(p['cache_control'], 0) + 1
    for cc, cnt in sorted(buckets.items()):
        print(f'  {cnt:>4} 个  {cc}')
    print()
    print('前 5 个对象：')
    for p in plan[:5]:
        print(f'  {p["key"]:<52} {human(p["size"]):>10}  {p["content_type"]}')
    if len(plan) > 5:
        print(f'  ... 其余 {len(plan) - 5} 个')


def upload_body(item: dict) -> tuple[bytes | None, int]:
    """gzip 对象返回压缩后的字节与长度；明文对象返回 (None, 本地大小)。"""
    if item['gzip']:
        payload = gzip.compress(Path(item['local']).read_bytes(), compresslevel=6)
        return payload, len(payload)
    return None, int(item['size'])


def already_uploaded(client, bucket: str, item: dict, expected: int, gzipped: bool) -> bool:
    """远端已有同名且大小一致的对象 → 视为同一内容（版本化路径 + immutable）。

    gzip 对象比的是压缩后体积，并且必须已经带 Content-Encoding: gzip。
    明文旧对象大小即使碰巧相等，也会重传成 gzip。
    """
    try:
        head = client.head_object(Bucket=bucket, Key=item['key'])
    except Exception:  # noqa: BLE001 - 不存在 / 无权限 / 网络抖动都按「未上传」处理
        return False
    try:
        remote = int(head.get('ContentLength', -1))
    except (TypeError, ValueError):
        return False
    if gzipped:
        encoding = str(head.get('ContentEncoding') or '').lower()
        if 'gzip' not in encoding:
            return False
    return remote == expected


def upload_one(client, bucket: str, item: dict, retries: int = 3, resume: bool = True) -> tuple[str, int, str]:
    payload, expected = upload_body(item)
    if resume and already_uploaded(client, bucket, item, expected, payload is not None):
        return item['key'], expected, 'skipped'
    last: Exception | None = None
    for attempt in range(max(1, retries)):
        try:
            if payload is not None:
                client.put_object(
                    Bucket=bucket,
                    Key=item['key'],
                    Body=payload,
                    ContentType=item['content_type'],
                    CacheControl=item['cache_control'],
                    ContentEncoding='gzip',
                )
            else:
                client.upload_file(
                    str(item['local']),
                    bucket,
                    item['key'],
                    ExtraArgs={
                        'ContentType': item['content_type'],
                        'CacheControl': item['cache_control'],
                    },
                )
            return item['key'], expected, 'uploaded'
        except Exception as exc:  # noqa: BLE001 - 交给上层汇总，不静默吞掉
            last = exc
            if attempt + 1 < max(1, retries):
                time.sleep(2 ** attempt)
    raise RuntimeError(f"{item['key']} 上传失败（重试 {max(1, retries)} 次）：{last}")


def main() -> None:
    ap = argparse.ArgumentParser(description='上传词库数据到 S3 兼容对象存储')
    ap.add_argument('--dry-run', action='store_true', help='只打印计划，不实际上传')
    ap.add_argument(
        '--prefix', default=os.environ.get('S3_PREFIX', f'linguabase/{DATA_VERSION}')
    )
    ap.add_argument('--jobs', type=int, default=8, help='并发上传数，默认 8')
    ap.add_argument(
        '--no-gzip',
        action='store_true',
        help='检索索引、search-slices/ 与 words/ 也按明文上传（默认对这些 JSON 设置 Content-Encoding: gzip）',
    )
    ap.add_argument('--retries', type=int, default=3, help='单对象重试次数，默认 3')
    ap.add_argument('--no-resume', action='store_true', help='不跳过已存在对象，强制重传')
    args = ap.parse_args()

    plan = build_plan(args.prefix, gzip_lookup=not args.no_gzip)
    print_plan(plan, args.prefix)

    if args.dry_run:
        print('\n--dry-run：未执行上传。')
        return

    endpoint = os.environ.get('S3_ENDPOINT')
    bucket = os.environ.get('S3_BUCKET')
    if not endpoint or not bucket:
        sys.exit('缺少 S3_ENDPOINT / S3_BUCKET 环境变量（见文件头部说明）')
    if not os.environ.get('AWS_ACCESS_KEY_ID') or not os.environ.get('AWS_SECRET_ACCESS_KEY'):
        sys.exit('缺少 AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY 环境变量')

    try:
        import boto3  # 延迟导入：--dry-run 无需安装
    except ImportError:
        sys.exit('未安装 boto3，请先执行：pip install boto3')

    client = boto3.client(
        's3',
        endpoint_url=endpoint,
        region_name=os.environ.get('AWS_DEFAULT_REGION', 'auto'),
    )

    resume = not args.no_resume
    print(
        f'\n开始上传到 {endpoint} / {bucket} '
        f'（并发 {args.jobs}，重试 {args.retries}，续传 {"开" if resume else "关"}）…'
    )
    done = 0
    uploaded_bytes = 0
    skipped = 0
    failures: list[str] = []
    total = len(plan)
    with futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
        tasks = [
            pool.submit(upload_one, client, bucket, item, args.retries, resume) for item in plan
        ]
        for task in futures.as_completed(tasks):
            try:
                _key, size, status = task.result()
            except Exception as exc:  # noqa: BLE001 - 汇总后统一报告，不中止整轮
                failures.append(str(exc))
                done += 1
                continue
            done += 1
            if status == 'skipped':
                skipped += 1
            else:
                uploaded_bytes += size
            if done % 20 == 0 or done == total:
                print(f'  {done}/{total}  已传 {human(uploaded_bytes)}  跳过 {skipped}')

    ok = total - len(failures)
    print(f'\n完成：成功 {ok}/{total}（新传 {human(uploaded_bytes)}，跳过 {skipped}）')
    if failures:
        print(f'\n仍有 {len(failures)} 个对象失败，可直接重跑本脚本续传：')
        for msg in failures[:20]:
            print(f'  - {msg}')
        if len(failures) > 20:
            print(f'  ... 其余 {len(failures) - 20} 条')
        sys.exit(1)

    print('下一步：把 VITE_DATA_BASE_URL 设为你的公开访问地址，例如')
    print(f'  VITE_DATA_BASE_URL=https://<你的域名>/{args.prefix}/')


if __name__ == '__main__':
    main()
