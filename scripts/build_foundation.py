"""Build local, versioned English lookup shards from the project's original datasets."""
import argparse
import csv
import json
import re
import shutil
from collections import Counter
from pathlib import Path

def read(p):
    return json.loads(p.read_text('utf-8'))

def write(p, obj):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':')), 'utf-8')

def key(word):
    return word.strip().lower().replace('’', "'")

def bucket(word):
    h = 2166136261
    for b in key(word).encode():
        h = ((h ^ b) * 16777619) & 0xffffffff
    return f'{h >> 20:03x}'

def supplement(rows):
    with Path(__file__).with_name('foundation_extra.tsv').open(encoding='utf-8') as f:
        for word, ipa, zh, en, translation in csv.reader(f, delimiter='\t'):
            row = rows.setdefault(word, dict(word=word, id='shu-'+word, difficulty_level=2, topic_id='supplement'))
            if row.get('definition_zh'):
                continue
            example = dict(en=en, zh=translation, source='述树补充例句')
            row.update(ipa=ipa, pos=zh.split(' ')[0], definition_zh=zh, supplement=True,
                       examples=[example, *row.get('examples',[])], example_en=en, example_zh=translation)

# Linguabase marks usage quotations with braces. Never attach a translation
# from an unrelated sentence, and never treat a bare term as an example.
QUOTES = re.compile(r'\{([^{}\n]{12,180})\}')
TOKENS = re.compile(r"[a-z]+(?:['-][a-z]+)*")

def usage(word,row):
    if row.get('examples') or not TOKENS.fullmatch(word):
        return
    for quote in QUOTES.findall(row.get('definition_en','')):
        en = quote.strip()
        if not en or not en[0].isupper() or not 4 <= len(en.split()) <= 25:
            continue
        if word not in TOKENS.findall(key(en)) or 'http' in en or '<' in en:
            continue
        row['examples'] = [dict(en=en,zh='',source='Linguabase · CC0 · 英文用例')]
        row['example_en'] = en
        return

def count_fields(row,counts):
    for field in ['ipa','pos','definition_en','definition_zh','examples','etymology','morphemes','related','antonyms','relatives']:
        if row.get(field):
            counts[field]+=1
    if row.get('definition_en') or row.get('definition_zh'):
        counts['defined']+=1
    if any(ex.get('zh') for ex in row.get('examples',[])):
        counts['bilingual']+=1

def build(src, dest, un=None):
    from foundation_enrichment import candidates, inflect, original_examples
    if src.resolve() == dest.resolve() or dest.exists():
        raise SystemExit('Use a separate empty destination (must not exist)')
    base = src / 'linguabase/v1'
    tr = src / 'translation/v1'
    out = dest / 'linguabase/v1'
    folder = out / 'foundation'
    folder.mkdir(parents=True)
    for name in ['bank','defs','themes','books']:
        shutil.copytree(base/name, out/name)
    for name in ['index','manifest','catalog','search-index']:
        shutil.copyfile(base/(name+'.json'),out/(name+'.json'))
    core = {}
    examples = {}
    token = re.compile(r"[a-z]+(?:['-][a-z]+)*")
    def offer(en, zh, source):
        if not en or not zh or len(en)>145 or len(zh)>110 or not re.search('[一-龥]',zh):
            return
        tokens = token.findall(key(en))
        if not 4 <= len(tokens) <= 20:
            return
        for word in set(tokens):
            if word not in examples:
                examples[word] = dict(en=en,zh=zh,source=source)
    for book in read(base/'index.json')['books']:
        for row in read(base/book['file']):
            w = key(row['word'])
            if w not in core:
                core[w] = {k:v for k,v in row.items() if v is not None}
            target = core[w]
            for ex in row.get('examples') or []:
                offer(ex['en'],ex['zh'],'OpenEtymology · CC BY-SA 4.0')
                if ex not in target.setdefault('examples',[]):
                    target['examples'].append(ex)
    originals = original_examples(src, un)
    for w, example in originals.items():
        if 'tatoeba.org' in example['source']:
            examples.setdefault(w, example)
    # Translation keys are normalized, so retain their exact source text and credits.
    for path in sorted(tr.glob('*.json')):
        if path.name == 'manifest.json':
            continue
        for en,zh,credit in read(path):
            if 'tatoeba.org' in credit:
                offer(en,zh,credit)
    for w, example in originals.items():
        examples.setdefault(w, example)
    shutil.copyfile(tr/'ATTRIBUTION.md',folder/'ATTRIBUTION.md')
    for path in sorted(tr.glob('*.json')):
        if path.name == 'manifest.json':
            continue
        for en,zh,credit in read(path):
            if credit.startswith('UN Corpus') and not re.search(r'[\d()|/]', en) and zh.endswith('。'):
                offer(en,zh,credit)
    rows = {}
    for path in sorted((base/'bank').glob('L*.json')):
        defs = read(base/'defs'/('bank_'+path.name))
        for word,level,rank in read(path):
            w = key(word)
            if not w:
                continue
            row = rows.setdefault(w,core.get(w) or dict(word=word,id='lb-'+w,difficulty_level=level,topic_id='bank/'+path.name))
            if rank is not None:
                row.setdefault('frequency_rank',rank)
            d = (defs.get(word) or defs.get(w) or '').strip()
            if d.startswith('"') and d.endswith('"'):
                d = next(csv.reader([d]))[0]
            if d:
                row.setdefault('definition_en',d)
    rows.update(core)
    supplement(rows)
    forms = candidates(core)
    shards = {}
    counts = Counter()
    for w,row in rows.items():
        inflect(w, row, forms, core)
        if w in examples and not any(e.get('zh') for e in row.get('examples', [])):
            row['examples'] = [examples[w], *row.get('examples', [])]
            row['example_en'] = examples[w]['en']
            row['example_zh'] = examples[w]['zh']
        usage(w,row)
        count_fields(row,counts)
        shards.setdefault(bucket(w),{})[w] = row
    for k,data in shards.items():
        write(folder/(k+'.json'),data)
    meta = dict(kind='foundation-v1', total=len(rows),core=len(core),shards=len(shards),fields=counts,
                max_bytes=max(p.stat().st_size for p in folder.glob('*.json')),
                source=['述树补充词条',read(base/'index.json')['source'],'Linguabase CC0','Tatoeba / UN Corpus, see foundation/ATTRIBUTION.md'],
                attribution=read(base/'index.json')['attribution'],license=read(base/'index.json')['license'])
    print(json.dumps(meta,ensure_ascii=False))
    import subprocess,sys
    subprocess.run([sys.executable,str(Path(__file__).with_name('build_search_slices.py')),'--data-dir',str(out)],check=True)
    write(out/'words/index.json',meta)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source',type=Path)
    parser.add_argument('--dest',type=Path,default=Path('data'))
    parser.add_argument('--un', type=Path, help='Aligned JSONL from extract_un_examples.py')
    args = parser.parse_args()
    build(args.source,args.dest,args.un)
