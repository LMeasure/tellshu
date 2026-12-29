from pathlib import Path
from build_foundation import read,key
from collections import Counter
import sys,json
def top(base):
    ranks={}
    for p in sorted((base/'bank').glob('L*.json')):
        for w,_,r in read(p):
            if r and key(w):
                ranks[key(w)]=min(r,ranks.get(key(w),r))
    return sorted(ranks,key=lambda w:(ranks[w],w))[:30000]

if __name__=='__main__':
    b=Path(sys.argv[1])
    words=top(b)
    wanted=set(words)
    rows={}
    for p in (b/'foundation').glob('*.json'):
        data=read(p)
        for w in wanted.intersection(data):
            rows[w]=data[w]
    assert len(rows)==len(words)==30000
    missing={k:[] for k in ('zh','ipa','pair','all')}
    for w in words:
        r=rows[w]
        ok=[bool(r.get('definition_zh')),bool(r.get('ipa')),any(e.get('zh') for e in r.get('examples',[]))]
        for k,v in zip(missing,ok+[all(ok)]):
            if not v:missing[k].append(w)
    for k,v in missing.items():print(k,len(v),v[:35])
    if len(sys.argv)>2:Path(sys.argv[2]).write_text(json.dumps(missing),'utf8')
