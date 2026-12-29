from pathlib import Path
from html import escape
import json
def load(n):return json.loads(Path('src/data/'+n+'.json').read_bytes())
books=[b for b in load('classics') if b['batch']==1]
guides=load('first100')
bios=load('classicAuthors')
samples=load('classicSamples')
parts=['''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>述树 · 童话与成长</title>
<style>body{background:#f8f6ed;color:#183c32;font:16px/1.75 system-ui;max-width:980px;margin:auto;padding:4vw}h1{font:700 clamp(28px,6vw,46px) Georgia,serif;margin:10px 0}header{padding:32px;background:#143e35;color:#fff;border-radius:20px}header p{margin:5px 0;color:#d6e9da}nav{position:sticky;top:0;display:flex;gap:8px;flex-wrap:wrap;background:#f8f6ed;padding:16px 0}input,select{padding:12px;border:1px solid #bbb;background:white;border-radius:10px;color:inherit;font-size:15px}input{min-width:180px;flex:1}article{background:#fff;border-radius:16px;margin:14px 0;padding:20px 26px;break-inside:avoid}small{color:#73603f}h2{font-size:22px;margin:5px 0}a,summary{color:#146650;cursor:pointer}blockquote{border-left:3px solid #e0c47e;margin:12px 0;padding-left:16px;font-family:Georgia,serif}details{padding:10px 0}em{font-style:normal;color:#15785e}footer{font-size:14px} @media print{nav{display:none}}</style>
<header>述树书城　/　第一批 · 英文读物<h1>童话与成长</h1><p>100 本导读　·　34 组作者介绍　·　12 组原著选句</p><p>从《伊索寓言》读一篇短故事，再跟随多萝茜穿过《绿野仙踪》。想练习对话，可以从《小公主》开始。</p></header>
<nav><input id="q" type="search" placeholder="搜索书名、作者、导读"><select id="level"><option value="">全部难度</option><option>入门挑战</option><option>进阶阅读</option><option>文学挑战</option></select><select id="kind"><option value="">所有来源</option><option>述树内置</option><option>联网载入</option><option>仅外链</option></select></nav><div id="count">共 100 本</div>''']
for i,b in enumerate(books,1):
 k=str(b['id'])
 g=guides[k]
 author,bio=bios[b['author']]
 level=['','入门挑战','进阶阅读','文学挑战'][g['level']]
 kind='述树内置' if g.get('local') else '联网载入' if g.get('words') else '仅外链'
 size=f" · {g['words']:,} 词 · {g['unique']:,} 种词形" if g.get('words') else ' · 本次镜像带有版权限制标记'
 parts.append(f"""<article data-level="{level}" data-kind="{kind}"><small>{i:03d}　{level} · {kind}{size}</small><h2>{b['zh']}</h2><b>{escape(b['title'])}</b><br>{author}　{escape(b['author'])}<p>{g['guide']}</p>""")
 if k in samples:
  s=samples[k]
  parts.append(f"""<blockquote>{escape(s['en'])}<br><em>{s['zh']}</em><br><small>重点词　{s['word']}</small></blockquote>""")
 parts.append(f"""<details><summary>认识作者</summary>{bio}</details><a href="https://www.gutenberg.org/ebooks/{k}" target="_blank" rel="noopener noreferrer">打开原书页 ↗</a></article>""")
parts.append('''<footer>阅读难度为编辑估计。词数来自 GITenberg 镜像标记内文本，含目录、专名等，词形不等于阅读所需词汇量。内置和联网状态指述树应用，本导读单仅提供书页链接。中文书名为参考译名。</footer>
<script>
const q=document.querySelector('#q'),l=document.querySelector('#level'),k=document.querySelector('#kind')
function update(){let n=0;document.querySelectorAll('article').forEach(a=>{a.hidden=!!((l.value&&l.value!==a.dataset.level)||(k.value&&k.value!==a.dataset.kind)||!a.textContent.toLowerCase().includes(q.value.trim().toLowerCase()));if(!a.hidden)n++});document.querySelector('#count').textContent='共 '+n+' 本'}
q.oninput=l.onchange=k.onchange=update
</script></html>''')
Path('data/述树第一批100本经典读物导读.html').write_text('\n'.join(parts),'utf8')
