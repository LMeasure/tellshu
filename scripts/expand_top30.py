from pathlib import Path
from collections import Counter
from build_foundation import read,write,count_fields,key
from merge_lexicons import load_tsv,extra_examples,pronunciations
from foundation_enrichment import inflect,candidates
import sys,re,shutil

def build(base,dest):
    src=Path('data/sources')
    uk=load_tsv(src,'uk*.tsv')
    roots={}
    for w,zh in load_tsv(src,'ec-*.tsv').items():
        if not re.match(r'^(?:n|v|vt|vi)\. ',zh) or len(zh)>105 or '复数' in zh or '分词' in zh:
            continue
        variants=pronunciations(uk.get(w))
        roots[w]=dict(word=w,definition_zh=zh,ipa=variants[0] if len(variants)==1 else None)
    for p in sorted((base/'books').glob('*.json')):
        for r in read(p):
            if r.get('definition_zh'):
                roots[key(r['word'])]=r
    forms=candidates(roots)
    pairs=extra_examples(Path('data/un_long.jsonl'))
    edits={}
    for line in Path(__file__).with_name('top30_extra.tsv').read_text('utf8').splitlines():
        w,zh,ipa,en,cn=line.split('\t')
        edits[w]=(zh,ipa,en,cn)
    shutil.copytree(base,dest,ignore=shutil.ignore_patterns('foundation','words'))
    out=dest/'foundation'
    out.mkdir()
    shutil.copyfile(base/'foundation/ATTRIBUTION.md',out/'ATTRIBUTION.md')
    meta=read(base/'words/index.json')
    stats=Counter()
    fields=Counter()
    for f in sorted((base/'foundation').glob('*.json')):
        rows=read(f)
        for w,r in rows.items():
            if w in edits:
                zh,ipa,en,cn=edits.pop(w)
                if zh and not r.get('definition_zh'):
                    r.update(definition_zh=zh,definition_zh_source='述树')
                if ipa and not r.get('ipa'):
                    r['ipa']=ipa
                if en:pairs[w]=dict(en=en,zh=cn,source='述树补充例句')
            if w in forms and (not r.get('definition_zh') or not r.get('ipa')):
                probe=dict(word=r['word'],definition_en=r.get('definition_en',''))
                inflect(w,probe,forms,roots)
                if probe.get('derived_from'):
                    root=probe['derived_from']
                    if not r.get('definition_zh') and not re.search(r'的变形|的变化形式|的异体|的另一种拼法|的过去式.+的复数',probe['definition_zh']):
                        r.update(definition_zh=probe['definition_zh'],definition_zh_source='词形推导 · '+root)
                        r.setdefault('pos',probe['pos'])
                        stats['inflected_zh']+=1
                    if not r.get('ipa') and probe.get('ipa'):
                        r.update(ipa=probe['ipa'],ipa_source='规则推导',derived_from=root)
                        stats['inflected_ipa']+=1
            if w in pairs and not any(e.get('zh') for e in r.get('examples',[])):
                e=pairs[w]
                examples=r.setdefault('examples',[])
                for i,old in enumerate(examples):
                    if old['en']==e['en']:
                        examples[i]=e
                        break
                else:examples.append(e)
                if not r.get('example_en') or r['example_en']==e['en']:
                    r.update(example_en=e['en'],example_zh=e['zh'])
                stats['pairs']+=1
            count_fields(r,fields)
        write(out/f.name,rows)
    assert not edits,edits
    meta.update(fields=fields,max_bytes=max(f.stat().st_size for f in out.glob('*.json')),supplement_stats=stats)
    write(dest/'words/index.json',meta)
    print(fields,stats)

if __name__=='__main__':
    build(*map(Path,sys.argv[1:]))
