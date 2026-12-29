#!/usr/bin/env python3
"""
把现有 OpenEtymology 搜索索引按两位前缀切开。
==================================================================
冷查询以前要下载整份 search-index.json（约 4.1MB，gzip 后约 738KB）。
本脚本不新增词条、不改释义，只把已有索引记录按稳定前缀原样分组：

  data/linguabase/v1/search-slices/index.json   清单（kind / prefix_len / keys）
  data/linguabase/v1/search-slices/<key>.json   该前缀下的 words 数组

分片键（必须与 src/data/searchSlice.ts 的 searchSliceKey 一致）：
  NFKD → 小写 → 只留 a-z → 取前 2 位，不足补 _
  book → bo    a → a_    be → be    father-in-law → fa    blasé → bl

输入（按顺序，只读已有管线产物，不编造 gloss）：
  1. --search-index 指向的 search-index.json
  2. 否则 <data-dir>/search-index.json（scripts/build_search_index.py 的产出）
  3. 否则 <data-dir>/books/*.json，字段投影与 build_search_index.py 相同

用法
----
  python3 scripts/build_search_index.py
  python3 scripts/build_search_slices.py
  python3 scripts/build_search_slices.py --data-dir data/linguabase/v1
  python3 scripts/build_search_slices.py --keys book a be father-in-law blasé

产出在 data/ 下（已 gitignore）。上传：

  python3 scripts/upload_data.py --dry-run
  python3 scripts/upload_data.py

upload_data.py 会把 search-slices/ 与 search-index.json、words/ 以
Content-Encoding: gzip 上传。切片还没上传时，客户端退回整份 search-index.json。
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import unicodedata
from datetime import datetime, timezone

PREFIX_LEN = 2
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DATA_DIR = os.path.join(ROOT, 'data', 'linguabase', 'v1')
KEY_ALPHABET = 'abcdefghijklmnopqrstuvwxyz_'


def search_slice_key(word: str) -> str:
    norm = unicodedata.normalize('NFKD', word.strip().lower())
    letters = ''.join(ch for ch in norm if 'a' <= ch <= 'z')
    return (letters + '__')[:PREFIX_LEN]


def _read_json(path: str):
    with io.open(path, encoding='utf-8') as f:
        return json.load(f)


def load_from_search_index(path: str) -> tuple[dict, list]:
    doc = _read_json(path)
    if not isinstance(doc, dict):
        sys.exit(f'搜索索引不是对象：{path}')
    words = doc.get('words')
    if not isinstance(words, list):
        sys.exit(f'搜索索引缺少 words 数组：{path}')
    rows = []
    for row in words:
        if isinstance(row, dict) and isinstance(row.get('word'), str):
            rows.append(row)
    print(f'读取搜索索引 {path}  （{len(rows)} 条，跳过 {len(words) - len(rows)} 条无词形记录）')
    return doc, rows


def load_from_books(data_dir: str) -> tuple[dict, list]:
    """字段与 scripts/build_search_index.py 一致，只复制词本里已有的值。"""
    index_path = os.path.join(data_dir, 'index.json')
    books_dir = os.path.join(data_dir, 'books')
    if not os.path.isfile(index_path):
        sys.exit(f'找不到词库索引：{index_path}')
    meta = _read_json(index_path)
    books = meta.get('books') or []
    rows = []
    for book in books:
        file_name = os.path.basename(str(book.get('file') or ''))
        path = os.path.join(books_dir, file_name)
        if not file_name or not os.path.isfile(path):
            print(f'跳过缺失词本：{path}', file=sys.stderr)
            continue
        chunk = _read_json(path)
        if not isinstance(chunk, list):
            sys.exit(f'词本不是数组：{path}')
        kept = 0
        for w in chunk:
            if not isinstance(w, dict) or not isinstance(w.get('word'), str):
                continue
            rows.append({
                'id': w.get('id'),
                'word': w['word'],
                'ipa': w.get('ipa'),
                'pos': w.get('pos'),
                'zh': w.get('definition_zh'),
                'book': w.get('book') or book.get('id'),
                'dl': w.get('difficulty_level', book.get('difficulty_level', 2)),
                'tid': w.get('topic_id') or '',
            })
            kept += 1
        print(f'  {book.get("id", file_name):<8} {kept:5d} 词')
    return meta, rows


def resolve_input(data_dir: str, search_index: str) -> tuple[dict, list, str]:
    if search_index:
        meta, rows = load_from_search_index(search_index)
        return meta, rows, search_index
    default_index = os.path.join(data_dir, 'search-index.json')
    if os.path.isfile(default_index):
        meta, rows = load_from_search_index(default_index)
        return meta, rows, default_index
    books_dir = os.path.join(data_dir, 'books')
    if os.path.isdir(books_dir):
        meta, rows = load_from_books(data_dir)
        return meta, rows, books_dir
    sys.exit(
        '找不到搜索索引或词本。请先运行 scripts/build_search_index.py，'
        f'或把 search-index.json 放在 {data_dir}'
    )


def _slice_filename(name: str) -> bool:
    if not name.endswith('.json'):
        return False
    stem = name[:-5]
    if stem == 'index':
        return True
    return len(stem) == PREFIX_LEN and all(ch in KEY_ALPHABET for ch in stem)


def build(data_dir: str, out_dir: str, search_index: str) -> int:
    if os.path.abspath(out_dir) == os.path.abspath(data_dir):
        sys.exit('拒绝把切片写进数据根目录。输出目录应是 <data-dir>/search-slices')
    meta, rows, source_label = resolve_input(data_dir, search_index)
    buckets: dict[str, list] = {}
    order: dict[str, list] = {}
    for index, row in enumerate(rows):
        key = search_slice_key(row['word'])
        buckets.setdefault(key, []).append(row)
        order.setdefault(key, []).append(index)

    for key, items in buckets.items():
        indexes = order[key]
        paired = sorted(zip(indexes, items), key=lambda pair: (pair[1]['word'].lower(), pair[0]))
        buckets[key] = [row for _, row in paired]

    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if _slice_filename(old):
            os.remove(os.path.join(out_dir, old))

    for key in sorted(buckets):
        path = os.path.join(out_dir, f'{key}.json')
        with io.open(path, 'w', encoding='utf-8') as f:
            json.dump({'words': buckets[key]}, f, ensure_ascii=False, separators=(',', ':'))

    manifest = {
        'kind': 'search-prefix-slices',
        'prefix_len': PREFIX_LEN,
        'total': sum(len(v) for v in buckets.values()),
        'shards': len(buckets),
        'keys': sorted(buckets),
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
    print(f'来源 {source_label}')
    print(f'词条 {manifest["total"]}  →  {manifest["shards"]} 个前缀切片')
    print(f'目录 {out_dir}')
    if sizes:
        print(f'总体积 {total_bytes / 1024:.1f} KB  最大切片 {max(sizes) / 1024:.1f} KB')
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description='从现有搜索索引生成两位前缀切片')
    ap.add_argument('--data-dir', default=DEFAULT_DATA_DIR, help='含 search-index.json 或 books/ 的目录')
    ap.add_argument('--search-index', default='', help='直接切这个 search-index.json，不读词本')
    ap.add_argument('--out', default='', help='输出目录，默认 <data-dir>/search-slices')
    ap.add_argument('--keys', nargs='*', help='只打印这些词的前缀键，不读索引')
    args = ap.parse_args()
    if args.keys is not None:
        for word in args.keys:
            print(f'{word}\t{search_slice_key(word)}')
        return 0
    out = args.out or os.path.join(args.data_dir, 'search-slices')
    return build(args.data_dir, out, args.search_index)


if __name__ == '__main__':
    sys.exit(main())
