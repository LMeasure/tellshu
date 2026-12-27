"""Read-only catalog inspection. Run from the application root."""
import argparse, json, re
from collections import Counter
from pathlib import Path

def read(p):
    return json.loads(Path(p).read_text(encoding='utf-8-sig'))

def audit(root, batch=None):
    data=root/'src/data'
    books=read(data/'classics.json')
    guides=read(data/'first100.json')
    authors=read(data/'classicAuthors.json')
    examples=read(data/'classicSamples.json')
    for path in sorted(data.glob('classicBatches/*.json')):
        for k,v in read(path).items():
            if k in guides: raise ValueError(f'Duplicate guide {k}')
            guides[k]=v
    ids={str(b['id']) for b in books}
    if len(ids)!=len(books) or set(guides)-ids or set(examples)-ids:
        raise ValueError('Duplicate book or orphaned record')
    counts={}
    for b in books:
        n=b['batch']
        if batch and n!=batch:continue
        c=counts.setdefault(n,Counter())
        k=str(b['id'])
        g=guides.get(k,{})
        c['books']+=1
        if b.get('zh'): c['zh']+=1
        if g.get('guide'): c['guide']+=1
        if b['author'] in authors: c['author']+=1
        if g.get('local'):
            text=(root/'public/classics'/(k+'.txt')).read_text('utf8')
            if len(re.findall("[A-Za-z]+(?:['’-][A-Za-z]+)*",text))!=g.get('words') or '�' in text:raise ValueError(k)
            if k in examples and examples[k]['en'] not in re.sub(r'\s+',' ',text):raise ValueError('sample '+k)
            c['local']+=1
        elif g.get('words') and g.get('repo') and g.get('p'):c['remote']+=1
        else:c['link']+=1
        if k in examples:c['sample']+=1
        if g.get('words') and not (0<g.get('unique',0)<=g['words']):raise ValueError('counts '+k)
    if not counts:raise ValueError('Unknown batch')
    return counts

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--root',type=Path,default=Path.cwd())
    p.add_argument('--batch',type=int)
    a=p.parse_args()
    for n,c in sorted(audit(a.root,a.batch).items()): print(n,dict(c))
