"""把公开英中句子对整理成本地查找分片（不编造译文，只做真实数据搬运）。

来源：manythings.org/anki 的 cmn-eng.zip（取自 Tatoeba 项目筛选）
许可：CC BY 2.0 FR，署名见 data/translation/v1/ATTRIBUTION.md

用法：python scripts/build_translation_data.py <cmn.txt 路径> [输出目录]
默认输出：data/translation/v1/
"""
import json
import re
import sys
from pathlib import Path

src = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('/tmp/cmn.txt')
out_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else Path('data/translation/v1')
out_dir.mkdir(parents=True, exist_ok=True)

PUNCT = re.compile(r'[\s"\'“”‘’«».,!?;:…、，。！？；：]+')


def normalize(text: str) -> str:
    # 与 domain/localTranslation.ts 保持一致：句内标点统一成空格再合并
    return PUNCT.sub(' ', text.lower()).strip()


buckets: dict[str, dict[str, list[str]]] = {}
total = 0
for line in src.read_text(encoding='utf-8').splitlines():
    parts = line.split('\t')
    if len(parts) < 2:
        continue
    en, zh = parts[0].strip(), parts[1].strip()
    if not en or not zh:
        continue
    # 源语料里少量条目本身是 mojibake，过滤掉而不是把乱码当译文展示
    if re.search(r'Ã|â€|ã€|Â', zh):
        continue
    key = normalize(en)
    if not key:
        continue
    first = key[0] if 'a' <= key[0] <= 'z' else 'other'
    bucket = buckets.setdefault(first, {})
    if key not in bucket:
        # 第三列是 CC BY 要求的逐句署名，必须随数据一起保留
        bucket[key] = [zh, parts[2].strip() if len(parts) > 2 else '']
        total += 1

for name, bucket in sorted(buckets.items()):
    # 按 key 排序，稳定可复现：[归一化英文, 中文译文, 逐句署名]
    pairs = [[k, bucket[k][0], bucket[k][1]] for k in sorted(bucket)]
    (out_dir / f'{name}.json').write_text(
        json.dumps(pairs, ensure_ascii=False, separators=(',', ':')),
        encoding='utf-8',
    )

(out_dir / 'manifest.json').write_text(
    json.dumps(
        {
            'version': 1,
            'source': 'Tatoeba project (via manythings.org/anki cmn-eng.zip)',
            'license': 'CC BY 2.0 FR',
            'pairs': total,
            'shards': sorted(buckets),
        },
        ensure_ascii=False,
        indent=2,
    ),
    encoding='utf-8',
)
print(f'{total} pairs -> {out_dir} ({len(buckets)} shards)')
