#!/usr/bin/env python3
"""
从现有 OpenEtymology 词本切出「单词微词分片」。
==================================================================
详情页以前为了一个词下载整本（CET4 约 5.6MB … GRE 约 10MB）。
本脚本不发明字段、不改释义，只把词条原样放进三位前缀文件：

  data/linguabase/v1/words/index.json   清单（kind / prefix_len / 计数 / 来源）
  data/linguabase/v1/words/<key>.json   该前缀下的完整词条数组

分片键（必须与 src/data/wordShard.ts 的 wordShardKey 一致）：
  NFKD → 小写 → 只留 a-z → 取前 3 位，不足补 _
  book → boo    a → a__    be → be_    father-in-law → fat    blasé → bla

同一词出现在多本里时，按 index.json 的词本顺序全部保留。
客户端取第一本（与搜索索引归并「先出现的那本」一致）。

用法
----
  python3 scripts/build_word_shards.py
  python3 scripts/build_word_shards.py --data-dir data/linguabase/v1
  python3 scripts/build_word_shards.py --keys book a be father-in-law blasé

产出在 data/ 下（已 gitignore）。上传：

  python3 scripts/upload_data.py --dry-run
  python3 scripts/upload_data.py

upload_data.py 会把 words/、search-slices/ 与 search-index.json 以 Content-Encoding: gzip 上传。
未跑本脚本时，线上没有 words/，详情页会退回「按搜索索引加载一本词书」，
不会编造未收录的词。
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import unicodedata
from datetime import datetime, timezone

PREFIX_LEN = 3
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DATA_DIR = os.path.join(ROOT, 'data', 'linguabase', 'v1')


def word_shard_key(word: str) -> str:
    norm = unicodedata.normalize('NFKD', word.strip().lower())
    letters = ''.join(ch for ch in norm if 'a' <= ch <= 'z')
    return (letters + '___')[:PREFIX_LEN]


def load_books(data_dir: str) -> tuple[dict, list]:
    index_path = os.path.join(data_dir, 'index.json')
    books_dir = os.path.join(data_dir, 'books')
    if not os.path.isfile(index_path):
        sys.exit(f'找不到词库索引：{index_path}')
    with io.open(index_path, encoding='utf-8') as f:
        meta = json.load(f)
    rows: list = []
    for book in meta.get('books') or []:
        file_name = os.path.basename(str(book.get('file') or ''))
        path = os.path.join(books_dir, file_name)
        if not file_name or not os.path.isfile(path):
            print(f'跳过缺失词本：{path}', file=sys.stderr)
            continue
        with io.open(path, encoding='utf-8') as f:
            chunk = json.load(f)
        if not isinstance(chunk, list):
            sys.exit(f'词本不是数组：{path}')
        rows.extend(chunk)
        print(f'  {book.get("id", file_name):<8} {len(chunk):5d} 词')
    return meta, rows


def build(data_dir: str, out_dir: str) -> int:
    meta, rows = load_books(data_dir)
    buckets: dict[str, list] = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get('word'), str):
            continue
        buckets.setdefault(word_shard_key(row['word']), []).append(row)

    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if old.endswith('.json'):
            os.remove(os.path.join(out_dir, old))

    for key in sorted(buckets):
        path = os.path.join(out_dir, f'{key}.json')
        with io.open(path, 'w', encoding='utf-8') as f:
            json.dump(buckets[key], f, ensure_ascii=False, separators=(',', ':'))

    manifest = {
        'kind': 'word-shards',
        'prefix_len': PREFIX_LEN,
        'total': sum(len(v) for v in buckets.values()),
        'shards': len(buckets),
        'source': meta.get('source'),
        'license': meta.get('license'),
        'generated_at': datetime.now(timezone.utc).isoformat(),
    }
    manifest_path = os.path.join(out_dir, 'index.json')
    with io.open(manifest_path, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(',', ':'))

    sizes = [os.path.getsize(os.path.join(out_dir, f'{key}.json')) for key in buckets]
    total_bytes = sum(sizes) + os.path.getsize(manifest_path)
    print()
    print(f'词条 {manifest["total"]}  →  {manifest["shards"]} 个分片')
    print(f'目录 {out_dir}')
    print(f'总体积 {total_bytes / 1024 / 1024:.2f} MB  最大分片 {max(sizes) / 1024:.1f} KB')
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description='从现有词本生成单词微词分片')
    ap.add_argument('--data-dir', default=DEFAULT_DATA_DIR, help='含 index.json 与 books/ 的目录')
    ap.add_argument('--out', default='', help='输出目录，默认 <data-dir>/words')
    ap.add_argument('--keys', nargs='*', help='只打印这些词的分片键，不读词本')
    args = ap.parse_args()
    if args.keys is not None:
        for word in args.keys:
            print(f'{word}\t{word_shard_key(word)}')
        return 0
    out = args.out or os.path.join(args.data_dir, 'words')
    return build(args.data_dir, out)


if __name__ == '__main__':
    sys.exit(main())
