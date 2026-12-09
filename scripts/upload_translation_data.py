#!/usr/bin/env python3
r"""
把本地翻译语料上传到对象存储（Cloudflare R2 / 任意 S3 兼容服务）
==================================================================
为什么需要它：47MB 的 Tatoeba 句对（30,150 对）不进前端包，生产环境按需拉取。
与 scripts/upload_data.py 的分工：那个只管 data/linguabase/<版本>/，本脚本管
data/translation/<版本>/。

对象键默认 `translation/<版本>/...`，与线上
https://data.tallshu.com/translation/v1/ 一致。本地文件仍在
data/translation/<版本>/。PWA 的 CacheFirst 匹配 `/translation/vN/`，
同源 `/data/translation/v1/` 和对象存储前缀都能命中。

前置条件
--------
  1. R2 桶已开启公开访问（r2.dev 公共 URL 或自定义域名）
  2. 已创建 R2 API 令牌（Access Key / Secret Key）
  3. 本地有 data/translation/v1/（由 scripts/build_translation_data.py 生成）
  4. pip install boto3   （--dry-run 不需要）

环境变量（**不要把密钥写进代码或提交到仓库**）
----------------------------------------------
  S3_ENDPOINT            R2 的 S3 端点，如 https://<account_id>.r2.cloudflarestorage.com
  S3_BUCKET              桶名
  S3_PREFIX              对象前缀，默认 translation/v1（不要带 data/）
  AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_DEFAULT_REGION(auto)

用法
----
  python scripts/upload_translation_data.py --dry-run
  python scripts/upload_translation_data.py --jobs 8

缓存策略
--------
  * 分片（a.json … z.json / other.json）→ public, max-age=31536000, immutable
    路径带版本号，内容永不变；发新版 = 发 v2 目录，老客户端不受影响
  * 清单与署名（manifest.json / ATTRIBUTION.md）→ public, max-age=300
    允许短缓存，改语料时不让用户长时间读到旧清单
"""

from __future__ import annotations

import argparse
import concurrent.futures as futures
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_VERSION = os.environ.get('VITE_TRANSLATION_VERSION', 'v1')
DATA_DIR = ROOT / 'data' / 'translation' / DATA_VERSION

# 短缓存：清单与署名（内容可能随语料更新）
SHORT_CACHE = 'public, max-age=300'
# 不可变：版本化分片
IMMUTABLE = 'public, max-age=31536000, immutable'
SHORT_CACHE_NAMES = {'manifest.json', 'ATTRIBUTION.md'}

CONTENT_TYPES = {
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
}


def human(size: int) -> str:
    for unit in ('B', 'KB', 'MB', 'GB'):
        if size < 1024:
            return f'{size:.1f} {unit}'
        size /= 1024
    return f'{size:.1f} TB'


def build_plan(prefix: str) -> list[dict]:
    if not DATA_DIR.is_dir():
        sys.exit(f'数据目录不存在：{DATA_DIR}')
    plan: list[dict] = []
    for path in sorted(DATA_DIR.rglob('*')):
        if not path.is_file():
            continue
        rel = path.relative_to(DATA_DIR).as_posix()
        plan.append(
            {
                'path': path,
                'key': f'{prefix.rstrip("/")}/{rel}',
                'size': path.stat().st_size,
                'content_type': CONTENT_TYPES.get(path.suffix.lower(), 'application/octet-stream'),
                'cache_control': SHORT_CACHE if path.name in SHORT_CACHE_NAMES else IMMUTABLE,
            }
        )
    return plan


def print_plan(plan: list[dict], prefix: str) -> None:
    total = sum(item['size'] for item in plan)
    print(f'数据目录 : {DATA_DIR}')
    print(f'对象前缀 : {prefix}/')
    print(f'文件数   : {len(plan)}')
    print(f'总体积   : {human(total)}')
    print('\n缓存头分布：')
    short = sum(1 for item in plan if item['cache_control'] == SHORT_CACHE)
    print(f'  {short:>4} 个  {SHORT_CACHE}')
    print(f'  {len(plan) - short:>4} 个  {IMMUTABLE}')
    print('\n前 5 个对象：')
    for item in plan[:5]:
        print(f"  {item['key']:<52} {human(item['size']):>10}  {item['content_type']}")


def already_uploaded(client, bucket: str, item: dict) -> bool:
    """远端已有同名且大小一致的对象 → 视为同一内容（版本化路径 + immutable）。"""
    try:
        head = client.head_object(Bucket=bucket, Key=item['key'])
    except Exception:  # noqa: BLE001 - 不存在 / 无权限 / 网络抖动都按「未上传」处理
        return False
    try:
        return int(head.get('ContentLength', -1)) == int(item['size'])
    except (TypeError, ValueError):
        return False


def upload_one(client, bucket: str, item: dict, retries: int = 3, resume: bool = True) -> tuple[str, int, str]:
    if resume and already_uploaded(client, bucket, item):
        return item['key'], item['size'], 'skipped'
    last: Exception | None = None
    for attempt in range(max(1, retries)):
        try:
            client.upload_file(
                str(item['path']),
                bucket,
                item['key'],
                ExtraArgs={
                    'ContentType': item['content_type'],
                    'CacheControl': item['cache_control'],
                },
            )
            return item['key'], item['size'], 'uploaded'
        except Exception as exc:  # noqa: BLE001 - 交给上层汇总，不静默吞掉
            last = exc
            if attempt + 1 < max(1, retries):
                time.sleep(2 ** attempt)
    raise RuntimeError(f"{item['key']} 上传失败（重试 {max(1, retries)} 次）：{last}")


def main() -> None:
    ap = argparse.ArgumentParser(description='上传本地翻译语料到 S3 兼容对象存储')
    ap.add_argument('--dry-run', action='store_true', help='只打印计划，不实际上传')
    ap.add_argument('--prefix', default=os.environ.get('S3_PREFIX', f'translation/{DATA_VERSION}'))
    ap.add_argument('--jobs', type=int, default=8, help='并发上传数，默认 8')
    ap.add_argument('--retries', type=int, default=3, help='单对象重试次数，默认 3')
    ap.add_argument('--no-resume', action='store_true', help='不跳过已存在对象，强制重传')
    args = ap.parse_args()

    plan = build_plan(args.prefix)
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
            if done % 10 == 0 or done == total:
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

    print('下一步：把 VITE_TRANSLATION_BASE_URL 设为公开访问地址，例如')
    print(f'  VITE_TRANSLATION_BASE_URL=https://<你的公开域名>/{args.prefix}/')


if __name__ == '__main__':
    main()
