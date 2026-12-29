"""Enrich existing shards into a new, independently verifiable version."""
from collections import Counter
from pathlib import Path
import json, re, shutil, argparse
from build_foundation import read, write, count_fields, TOKENS, key

def load_tsv(folder, pattern):
    data = {}
    for p in sorted(folder.glob(pattern)):
        for line in p.read_text('utf8').splitlines():
            w, value = line.split('\t', 1)
            if w in data and data[w] != value:
                raise ValueError(f'duplicate {w}')
            data[w] = value
    return data

def pronunciations(raw):
    return list(dict.fromkeys(re.findall(r'/([^/\s,]+)/', raw or '')))

def extra_examples(path):
    pairs = {}
    with path.open(encoding='utf8') as f:
        for line in f:
            en, zh, number = json.loads(line)
            if not zh.endswith('。') or not re.search('[一-龥]',zh):
                continue
            if re.findall('[0-9]+',en) != re.findall('[0-9]+',zh):
                continue
            for w in TOKENS.findall(key(en)):
                if len(w)>2 and w not in pairs and re.search(r"(?<![\w'-])"+re.escape(w)+r"(?![\w'-])",en,re.I):
                    pairs[w]=dict(en=en,zh=zh,source=f'UN Corpus v1.0 (United Nations) · en-zh #{number}')
    return pairs

def enrich(w,r,zh,uk,us,pairs,stats):
    if w in zh and not r.get('definition_zh') and r['word']==w:
        r.update(definition_zh=zh[w],definition_zh_source='ECDICT')
        stats['ECDICT']+=1
    for name,table in [('uk',uk),('us',us)]:
        variants=pronunciations(table.get(w))
        if not variants or r.get('ipa_'+name):
            continue
        stats[name]+=1
        r['ipa_'+name]=variants
        if len(variants)>1:
            stats[name+'_multi']+=1
        if not r.get('ipa'):
            r.update(ipa=variants[0],ipa_source='ipa-dict',ipa_region=name)
    if w in pairs and not any(e.get('zh') for e in r.get('examples',[])):
        e=pairs[w]
        r.update(examples=[e,*r.get('examples',[])],example_en=e['en'],example_zh=e['zh'])
        stats['UN']+=1

def complete_l1(dest):
    from build_foundation import bucket
    meta=read(dest/'words/index.json')
    for line in Path(__file__).with_name('foundation_l1.tsv').read_text('utf8').splitlines():
        w,zh,ipa,en,cn=line.split('\t')
        path=dest/'foundation'/(bucket(w)+'.json')
        shard=read(path)
        r=shard[w]
        before=Counter()
        count_fields(r,before)
        if zh and not r.get('definition_zh'):
            r.update(definition_zh=zh,definition_zh_source='述树')
        if ipa and not r.get('ipa'):
            r['ipa']=ipa
        if en and not any(e.get('zh') for e in r.get('examples',[])):
            r.update(example_en=en,example_zh=cn,examples=[dict(en=en,zh=cn,source='述树补充例句'),*r.get('examples',[])])
        after=Counter()
        count_fields(r,after)
        for field,amount in (after-before).items():
            meta['fields'][field]+=amount
        write(path,shard)
        meta['max_bytes']=max(meta['max_bytes'],path.stat().st_size)
    write(dest/'words/index.json',meta)

def build(base,dest,sources,extra):
    if dest.exists():
        raise ValueError('destination must be new')
    uk=load_tsv(sources,'uk*.tsv')
    us=load_tsv(sources,'us*.tsv')
    zh=load_tsv(sources,'ec-*.tsv')
    if len(uk)!=65119 or len(us)!=125927 or len(zh)!=318597:
        raise ValueError((len(uk),len(us),len(zh)))
    pairs=extra_examples(extra)
    print('sources',len(zh),len(uk),len(us),len(pairs),flush=True)
    meta=read(base/'words/index.json')
    shutil.copytree(base,dest,ignore=shutil.ignore_patterns('foundation','words'))
    folder=dest/'foundation'
    folder.mkdir()
    stats=Counter()
    counts=Counter()
    for i in range(meta['shards']):
        name=f'{i:03x}.json'
        rows=read(base/'foundation'/name)
        for w,r in rows.items():
            enrich(w,r,zh,uk,us,pairs,stats)
            count_fields(r,counts)
        write(folder/name,rows)
    meta.update(fields=counts,max_bytes=max(p.stat().st_size for p in folder.glob('*.json')),enrichment=stats)
    meta['source'].extend(['https://github.com/skywind3000/ECDICT','https://github.com/open-dict-data/ipa-dict'])
    meta['license']+=' + ECDICT (MIT), US (MIT), UK (GPL-3.0), see foundation/ATTRIBUTION.md'
    credits=(base/'foundation/ATTRIBUTION.md').read_text('utf8')
    credits+='\n\n## 扩充词库\n\n中文释义摘自 https://github.com/skywind3000/ECDICT (ecdict.csv 0e527e22e0e0d22f012b0ed251a8dddd5891773b)，过滤网络与人名标签，合并释义。\n英美音标来自 https://github.com/open-dict-data/ipa-dict ，保留多个读音，去除斜线。美音上游 https://github.com/lingz/cmudict-ipa ，英音上游 https://github.com/leoboiko/ipacards 。本次转换的英音数据按 GPL-3.0 提供。\n'
    for n in ['ecdict','ipa','cmu','uk']:
        credits+='\n### '+n+'\n\n'+(sources/(n+'-license.txt')).read_text('utf8')+'\n'
    (folder/'ATTRIBUTION.md').write_text(credits,encoding='utf8')
    write(dest/'words/index.json',meta)
    complete_l1(dest)
    print(read(dest/'words/index.json')['fields'])

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('base',type=Path)
    p.add_argument('dest',type=Path)
    p.add_argument('--sources',type=Path,default=Path('data/sources'))
    p.add_argument('--extra',type=Path,default=Path('data/un_extended.jsonl'))
    a=p.parse_args()
    build(a.base,a.dest,a.sources,a.extra)
