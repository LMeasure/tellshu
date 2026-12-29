from pathlib import Path
import json,re
src=Path('data/first100')
read=lambda p:json.loads(p.read_bytes())
def dump(p,data):
    p.write_text(json.dumps(data,ensure_ascii=False,indent=1)+'\n',encoding='utf8',newline='\n')
books=read(Path('src/data/classics.json'))
authors=read(Path('src/data/classicAuthors.json'))
meta={**read(src/'more.json'),**read(src/'old.json')}
for k,v in read(src/'stats.json').items():
    meta[k]={**read(src/(k+'.json')),**v}
assert len(meta)==99
guides={}
folder=Path('public/classics')
folder.mkdir(exist_ok=True)
first={str(b['id']):b for b in books if b['batch']==1}
for line in Path('scripts/first100.psv').read_text('utf8').splitlines():
    k,zh,level,guide=line.split('|')
    assert k not in guides and k in first
    book=first[k]
    book['zh']=zh
    name,bio=authors[book['author']]
    info=dict(level=int(level),guide=guide)
    if k in meta:
        m=meta[k]
        assert m['repo'].endswith('_'+k) and m['p'].startswith(k)
        info.update({field:m[field] for field in ['words','unique','repo','p']})
        chunks=list(src.glob(k+'-*.part'))
        if chunks:
            text=''.join(read(src/f'{k}-{i}.part') for i in range(len(chunks)))
            n=len(re.findall("[A-Za-z]+(?:['’-][A-Za-z]+)*",text))
            assert n==m['words'],(k,n,m['words'])
            (folder/(k+'.txt')).write_text(text,encoding='utf8',newline='\n')
            info['local']=True
    guides[k]=info
assert set(guides)==set(first) and len({b['id'] for b in books})==len(books)
print(len(guides),sum(bool(g.get('local')) for g in guides.values()),sum(g.get('words',0) for g in guides.values()))
dump(Path('src/data/classics.json'),books)
dump(Path('src/data/first100.json'),guides)
