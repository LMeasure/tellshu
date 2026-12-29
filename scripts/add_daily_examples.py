"""Supplement UN examples with short, credited conversations or original pairs."""
from pathlib import Path
from collections import Counter
from build_foundation import TOKENS,read,write,count_fields,key
import re,sys,zipfile,shutil

def build(base,dest,archive):
    freq=read(Path('data/sources/daily-counts.json'))
    picks={}
    with zipfile.ZipFile(archive) as z, z.open('cmn.txt') as lines:
        for line in lines:
            en,zh,credit=line.decode().rstrip().split('\t')
            tokens=TOKENS.findall(key(en))
            if not 2<=len(tokens)<=13 or 'tatoeba.org' not in credit or credit.count('#')<2:continue
            if not re.search('[一-龥]',zh) or len(zh)>45 or re.search(r'[0-9<>]|https?',en):continue
            score=abs(len(tokens)-6)+sum(w not in freq for w in tokens)
            for w in set(tokens):
                if len(w)<3 or w in picks and picks[w][0]<=score:continue
                picks[w]=(score,dict(en=en,zh=zh,source=credit))
    manual=set()
    for line in Path(__file__).with_name('daily_examples.tsv').read_text('utf8').splitlines():
        topic,w,en,zh=line.split('\t')
        assert w in TOKENS.findall(key(en)) and w not in manual,w
        manual.add(w)
        picks[w]=(0,dict(en=en,zh=zh,source='述树原创 · '+topic))
    shutil.copytree(base,dest,ignore=shutil.ignore_patterns('foundation','words'))
    out=dest/'foundation'
    out.mkdir()
    shutil.copyfile(base/'foundation/ATTRIBUTION.md',out/'ATTRIBUTION.md')
    meta=read(base/'words/index.json')
    fields=Counter()
    stats=Counter()
    for f in sorted((base/'foundation').glob('*.json')):
        rows=read(f)
        for w,r in rows.items():
            if w in picks:
                ex=r.get('examples',[])
                e=picks[w][1]
                prior=[x for x in ex if x.get('zh')]
                if not prior or all(x.get('source','').startswith('UN Corpus') for x in prior):
                    if not any(key(x['en'])==key(e['en']) for x in ex):
                        r['examples']=[*ex,e]
                        if not r.get('example_en'):r.update(example_en=e['en'],example_zh=e['zh'])
                        stats['new' if not prior else 'alternative']+=1
                        stats['original' if w in manual else 'tatoeba']+=1
            count_fields(r,fields)
        write(out/f.name,rows)
    meta.update(fields=fields,daily=stats,max_bytes=max(f.stat().st_size for f in out.glob('*.json')))
    write(dest/'words/index.json',meta)
    print(stats,fields)

if __name__=='__main__':
    build(*map(Path,sys.argv[1:]))
