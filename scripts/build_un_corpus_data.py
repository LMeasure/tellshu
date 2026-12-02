"""把 UN Corpus v1.0 英中平行语料并入本地翻译查找表。

来源：data/UN CORPUS/UNv1.0.en-zh.tar.gz.00 + .01（用户本地分卷）
条款：自由使用，须致谢 United Nations 为来源并引用
      Ziemski, Junczys-Dowmunt & Pouliquen (2016), LREC'16。
      详见语料包内 DISCLAIMER / README。

用法：python scripts/build_un_corpus_data.py [最大新增对数]
默认上限 200000，避免前端分片总体积失控。
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'data' / 'UN CORPUS'
OUT = ROOT / 'data' / 'translation' / 'v1'
LIMIT = int(sys.argv[1]) if len(sys.argv) > 1 else 200000
UN_TAG = 'UN Corpus v1.0 (United Nations)'

PUNCT = re.compile(r'[\s"\'“”‘’«».,!?;:…、，。！？；：]+')
MOJIBAKE = re.compile(r'Ã|â€|ã€|Â')


def normalize(text: str) -> str:
    return PUNCT.sub(' ', text.lower()).strip()


def shard_of(key: str) -> str:
    return key[0] if 'a' <= key[:1] <= 'z' else 'other'


def stream(lang: str):
    """流式读分卷，不把 1.3GB 压缩包或解压文本整体落盘/进内存。"""
    paths = [SRC / f'UNv1.0.en-zh.tar.gz.{i:02d}' for i in (0, 1)]
    quoted = ' '.join(f'"{p}"' for p in paths)
    cmd = f'cat {quoted} | tar -xzO en-zh/UNv1.0.en-zh.{lang}'
    return subprocess.Popen(
        cmd,
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding='utf-8',
        errors='replace',
        cwd=SRC,
    )


# 先读回已有 Tatoeba 数据，避免 UN 语料把有效短句覆盖掉
buckets: dict[str, dict[str, list[str]]] = {}
for path in sorted(OUT.glob('*.json')):
    if path.name == 'manifest.json':
        continue
    try:
        rows = json.loads(path.read_text(encoding='utf-8'))
    except (json.JSONDecodeError, UnicodeDecodeError):
        continue
    for row in rows:
        if isinstance(row, list) and len(row) >= 2:
            key = row[0]
            buckets.setdefault(shard_of(key), {})[key] = [row[1], row[2] if len(row) > 2 else '']
existing_total = sum(len(b) for b in buckets.values())

en_proc = stream('en')
zh_proc = stream('zh')
added = 0
seen_lines = 0
try:
    for en_line, zh_line in zip(en_proc.stdout, zh_proc.stdout):
        seen_lines += 1
        en, zh = en_line.strip(), zh_line.strip()
        if not (15 <= len(en) <= 180) or not (4 <= len(zh) <= 200):
            continue
        if MOJIBAKE.search(en) or MOJIBAKE.search(zh):
            continue
        # 单行英文至少 3 个词；排除纯标题 / 编号 / 全大写机构名
        if len(en.split()) < 3 or en.upper() == en:
            continue
        key = normalize(en)
        if not key:
            continue
        bucket = buckets.setdefault(shard_of(key), {})
        if key in bucket:
            continue
        bucket[key] = [zh, UN_TAG]
        added += 1
        if added >= LIMIT:
            break
finally:
    en_proc.stdout.close()
    zh_proc.stdout.close()
    en_proc.terminate()
    zh_proc.terminate()

for name, bucket in sorted(buckets.items()):
    pairs = [[k, bucket[k][0], bucket[k][1]] for k in sorted(bucket)]
    (OUT / f'{name}.json').write_text(
        json.dumps(pairs, ensure_ascii=False, separators=(',', ':')),
        encoding='utf-8',
    )

total = existing_total + added
(OUT / 'manifest.json').write_text(
    json.dumps(
        {
            'version': 2,
            'source': 'Tatoeba (manythings.org/anki) + United Nations Parallel Corpus v1.0',
            'license': 'CC BY 2.0 FR (Tatoeba) + UN Corpus terms of use',
            'citation': 'Ziemski, Junczys-Dowmunt & Pouliquen (2016), The United Nations Parallel Corpus, LREC 2016.',
            'pairs': total,
            'un_pairs': added,
            'shards': sorted(buckets),
        },
        ensure_ascii=False,
        indent=2,
    ),
    encoding='utf-8',
)
print(f'existing={existing_total} scanned={seen_lines} added UN={added} total={total}')
