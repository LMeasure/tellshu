from pathlib import Path
from html import escape
import json,sys
books=json.loads(Path('src/data/classics.json').read_bytes())
assert len(books)==len({b['id'] for b in books})==len({b['title'].lower() for b in books})==1000
parts=['''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>述树 · 经典读物 1000 本</title>
<style>
body{margin:auto;padding:0 5vw 4em;max-width:1050px;background:#faf9f3;color:#163c36;font:16px/1.6 system-ui}header{padding:42px 0 18px}h1{font:700 clamp(28px,5vw,46px) Georgia,serif;margin:6px 0}small,em{color:#6c746f;font:14px system-ui}nav{position:sticky;top:0;background:#faf9f3;padding:14px 0;display:flex;gap:8px;flex-wrap:wrap;border-bottom:2px solid #145743}input,select,button{border-radius:8px;background:white;border:1px solid #bdcec1;padding:12px;color:inherit;font-size:15px;max-width:100%;box-sizing:border-box}input{flex:1;min-width:180px}button{background:#145743;color:white;cursor:pointer}h2{margin:28px 0 6px;font:600 22px system-ui}a{color:inherit}article{padding:14px 0;border-bottom:1px solid #ddd;display:grid;grid-template-columns:54px 1fr 25%;align-items:start;gap:10px}article a{font:600 18px/1.45 Georgia,serif;text-decoration:none}article a:hover{text-decoration:underline}article small{display:block;margin-top:4px}article span{font:14px monospace;color:#997238;margin-top:6px}[hidden]{display:none}footer{margin-top:40px} @media(max-width:600px){article{grid-template-columns:36px 1fr}article em{grid-column:2}} @media print{nav{display:none}article{break-inside:avoid}section{break-before:page}}
</style><header><b>述树 &nbsp; / &nbsp; 英文阅读书城</b><h1>经典读物 1000 本</h1>每批 100 本，含英语原著和英译本。点击书名进入 Project Gutenberg 原书页。部分作品附中文参考译名，未标注的可用英文检索。</header>
<nav><input id="q" type="search" placeholder="书名、作者或原书编号" aria-label="搜索书目"><select id="group" aria-label="选择批次"><option value="">全部批次</option></select><button id="export">导出筛选书单 CSV</button></nav><p id="count" aria-live="polite">共 1000 本</p>''']
for i in range(1,11):
    g=[b for b in books if b['batch']==i]
    assert len(g)==100
    parts.append(f'<section><h2>第 {i:02d} 批 · {escape(g[0]["category"])}</h2>')
    for j,b in enumerate(g):
        n=(i-1)*100+j+1
        title,alias,author=[escape(b[k]) for k in ['title','zh','author']]
        parts.append(f"""<article data-id="{b['id']}"><span>{n:04d}</span><a href="https://www.gutenberg.org/ebooks/{b['id']}" target="_blank" rel="noopener noreferrer">{title}<small>{alias}</small></a><em>{author}</em></article>""")
    parts.append('</section>')
parts.append(r"""<footer>书目来源 <a href="https://github.com/hugovk/gutenberg-metadata">Project Gutenberg 元数据快照</a>。主题为述树编选，含小说、短篇、诗剧及非虚构作品。书目可离线检索，原书页需联网。</footer>
<script>
const q=document.querySelector('#q'),sel=document.querySelector('#group'),rows=[...document.querySelectorAll('article')],groups=[...document.querySelectorAll('section')];
groups.forEach((s,i)=>sel.add(new Option(s.firstChild.textContent,String(i+1))))
const norm=t=>t.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
function filter(){
 let n=0;groups.forEach((s,i)=>{let k=0;for(const a of s.querySelectorAll('article')){a.hidden=!!(sel.value&&+sel.value!==i+1)||!norm(a.textContent+' '+a.dataset.id).includes(norm(q.value.trim()));if(!a.hidden)k++}s.hidden=!k;n+=k})
 document.querySelector('#count').textContent=n?'共 '+n+' 本':'没有匹配项，请修改关键词或批次。'
}
q.oninput=sel.onchange=filter
document.querySelector('#export').onclick=()=>{
const lines=[['编号','批次及主题','英文书名','中文参考译名','作者','原书链接'],...rows.filter(r=>!r.hidden).map(r=>[r.firstChild.textContent,r.parentNode.firstChild.textContent,r.children[1].firstChild.textContent,r.querySelector('small').textContent,r.lastChild.textContent,r.children[1].href])]
const csv=lines.map(row=>row.map(v=>'"'+v.replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n')
const a=document.createElement('a');a.download='述树经典读物.csv';a.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500)}
</script></html>""")
Path(sys.argv[1]).write_text('\n'.join(parts),'utf8')
