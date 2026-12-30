"""Build from pg_catalog.csv and gutenbergr::gutenberg_metadata CSV, using opencc-python-reimplemented."""
import csv, json, re, sys
from pathlib import Path
from opencc import OpenCC
cc=OpenCC('t2s')
def rows(path):
    with open(path,encoding='utf-8-sig',newline='') as f:
        yield from csv.DictReader(f)
valid={int(r['gutenberg_id']) for r in rows(sys.argv[2])
       if r['rights']=='Public domain in the USA.' and r['has_text']=='True'}
old=json.loads(Path('src/data/classics.json').read_text(encoding='utf8'))
used={b['id'] for b in old}
assert used<=valid
def key(t):
    return re.sub(r'[\W_]+','',t.casefold())
seen={key(b['title']) for b in old}
catalog=[]
priority=[23839,23962,24264,23950,23863]
books=list(rows(sys.argv[1]))
for r in sorted(books,key=lambda r:priority.index(int(r['Text#'])) if int(r['Text#']) in priority else 10):
    n=int(r['Text#'])
    lang=r['Language']
    if n in used or n not in valid or lang not in ('zh','en') or r['Type']!='Text':continue
    title=' '.join(r['Title'].split())
    if not title or len(title)>165 or key(title) in seen or re.search(r'(?i)Gutenberg|Index of |Illustrations of |Magazine,|Punch,|\.mp3|audio book',title):continue
    if lang=='en' and (n<10000 or len(catalog)>=11000 or not r['Authors']):continue
    author=re.sub(r', (?:ca\. )?\d{1,4}.*','',r['Authors'].split(';')[0]).strip()
    cat=next((c for pattern,c in [('Poetry','诗歌'),('Philosophy','哲学'),('History','历史'),('Children','儿童文学'),('Science Fiction','科幻'),('Science','科学'),('Fiction','小说'),('Drama','戏剧'),('Travel','旅行'),('Literature','文学')] if pattern in r['Bookshelves']+r['Subjects']),'综合')
    if n in priority[1:]:cat='小说'
    author={23839:'孔子',23962:'吴承恩',24264:'曹雪芹',23950:'罗贯中',23863:'施耐庵'}.get(n,author)
    catalog.append([n,title,cc.convert(title) if lang=='zh' else '',author,cat])
    seen.add(key(title))
    used.add(n)
zh=[b for b in catalog if b[2]]
en=[b for b in catalog if not b[2]]
selected=zh+en[:10000-len(zh)]
assert len(selected)==len(set(b[0] for b in selected))==10000
print(len(zh),10000-len(zh),selected[:3],selected[len(zh):len(zh)+2])
Path('src/data/library.json').write_bytes(('[\n'+',\n'.join(json.dumps(b,ensure_ascii=False,separators=(',',':')) for b in selected)+'\n]\n').encode())
Path('library-ids.json').write_bytes(json.dumps(sorted([b['id'] for b in old]+[b[0] for b in selected]),separators=(',',':')).encode())
