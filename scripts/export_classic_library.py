"""Export the bookshop's bilingual reading catalog as one offline HTML file."""
import json
from pathlib import Path
from html import escape as esc

root = Path('src/data')
read = lambda p: json.loads(p.read_bytes())
books = read(root / 'classics.json')
authors = read(root / 'classicAuthors.json')
samples = read(root / 'classicSamples.json')
guides = read(root / 'first100.json')
for p in (root / 'classicBatches').glob('*.json'):
    d = read(p)
    assert not (d.keys() & guides.keys())
    guides.update(d)
assert len(books) == len(guides) == 1000
levels = ['暂未分级', '入门挑战', '进阶阅读', '文学挑战']
local = sum(bool(g.get('local')) for g in guides.values())
online = sum('words' in g and not g.get('local') for g in guides.values())
parts = ['''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>述树 · 千本经典分级导读</title><style>
*{box-sizing:border-box}body{margin:auto;background:#f6f4ea;color:#183d33;font:16px/1.7 system-ui;max-width:1140px;padding:2vw 4vw 5rem}
header{background:#103f33;color:#f7f6e9;border-radius:22px;padding:clamp(20px,4vw,55px);margin-top:15px}
header span{font-size:13px;letter-spacing:.25em;color:#eed096}h1,h2,h3{font-family:Georgia,"Songti SC",SimSun,serif;margin:0}h1{font-size:clamp(28px,5vw,48px);font-weight:500}
header p{margin:7px 0;color:#e8f4df}nav{position:sticky;top:0;z-index:1;background:#f6f4ea;padding:13px 0;display:flex;flex-wrap:wrap;gap:7px;border-bottom:1px solid #c9cebf}
input,button,select{font:inherit;font-size:14px;padding:9px 12px;color:#15382e;border:1px solid #c9cebf;border-radius:9px;background:white;min-width:0;max-width:100%}
input{flex:1;min-width:180px}button{cursor:pointer}button#save{color:white;background:#185648}a{color:inherit}
#count{font-size:14px;margin:12px 0 0}section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}h2{grid-column:1/-1;margin:1.4rem 0 .4rem}
article{background:#fffefa;border:1px solid #e3dfd2;border-radius:15px;padding:21px;break-inside:avoid;overflow-wrap:anywhere}
small,address{font-size:13px;color:#586858;font-style:normal}h3{font-size:22px;margin-top:.45em}h3 a{text-decoration:none}h3 a:hover{text-decoration:underline}strong{font:16px/1.4 Georgia,serif}article p{margin:12px 0}summary{cursor:pointer;color:#1d6750;font-size:14px}
blockquote{border-left:3px solid #d59a45;padding:0 12px;margin:14px 0;font:17px/1.55 Georgia,serif}blockquote span{color:#087353;font:14px/1.6 system-ui;display:block}
footer,aside{color:#53665e;font-size:13px;margin:20px 0}[hidden]{display:none}
@media(max-width:720px){section{display:block}article{margin-bottom:10px}nav{position:static}input{flex-basis:100%}select{flex-grow:1}}
@media print{nav,button{display:none}section{display:block}article{margin-bottom:12px}h2{break-after:avoid}}
</style></head><body><header><span>述树　/　经典书城</span><h1>千本经典分级导读</h1>''',
f'<p>10 批 · {len(books)} 条书目 · {len(authors)} 条作者资料 · {len(samples)} 组双语选句</p>',
f'<p>述树项目中已内置 {local} 条，{online} 条首次需联网，{len(books)-local-online} 条仅提供原书页。</p></header>',
'''<aside>初读可以先筛选「入门挑战」或「有双语选句」。每次读一个片段，用原文回答卡片中的问题。点击中文书名可访问 Project Gutenberg 原书页。此书单可离线检索，正文需在述树或原书页打开。</aside>
<nav><input type="search" id="q" aria-label="搜索" placeholder="中英文书名、作者、书号"><select id="group" aria-label="批次"><option value="">全部批次</option></select>
<select id="level" aria-label="难度"><option value="">全部难度</option><option>入门挑战</option><option>进阶阅读</option><option>文学挑战</option><option>暂未分级</option></select>
<select id="kind" aria-label="来源"><option value="">全部来源</option><option>述树内置</option><option>首次联网</option><option>仅原书页</option></select>
<button id="sample" aria-pressed="false">有双语选句</button><button id="reset">重置</button><button id="save">导出 CSV</button></nav>
<p id="count" aria-live="polite">共 1000 条</p>''']
for batch in sorted({b['batch'] for b in books}):
    group = [b for b in books if b['batch'] == batch]
    assert len(group) == 100
    parts.append(f'<section data-batch="{batch}"><h2>{batch:02d}　{esc(group[0]["category"])}</h2>')
    for b in group:
        k = str(b['id'])
        g = guides[k]
        author, bio = authors[b['author']]
        level = levels[g['level']]
        kind = '述树内置' if g.get('local') else '首次联网' if g.get('words') else '仅原书页'
        size = f"{g['words']:,} 词 · {g['unique']:,} 种词形" if g.get('words') else {
            'boundary':'正文范围待核', 'short':'数值资料', 'missing':'未找到可用镜像',
            'error':'镜像暂不可用', 'notice':'镜像标有版权限制', 'id':'书号待核'
        }[g.get('reason', 'notice')]
        if g.get('multilingual'):
            size = '多语种版本'
        parts.append(f'''<article data-id="{k}" data-level="{level}" data-kind="{kind}"><small>#{k}　{level} · {kind} · {size}</small>
<h3><a target="_blank" rel="noopener noreferrer" href="https://www.gutenberg.org/ebooks/{k}">{esc(b["zh"])}</a></h3>
<strong>{esc(b["title"])}</strong><address>{esc(author)}　{esc(b["author"])}</address><p>{esc(g["guide"])}</p>''')
        if k in samples:
            s = samples[k]
            parts.append(f'<blockquote>{esc(s["en"])}<span>{esc(s["zh"])}</span><small>重点词　{esc(s["word"])}</small></blockquote>')
        parts.append(f'<details><summary>认识作者</summary>{esc(bio)}</details></article>')
    parts.append('</section>')
parts.append(r'''<footer>书号来自 Project Gutenberg，含同作异译、分卷、选篇及多语种作品。中文名含检索用参考译名。难度为编辑估计，未对应考试等级。词数来自 GITenberg 镜像正文范围，可能含目录、专名和不同词形。原著选句附述树中文译文。来源状态以本次整理为准，镜像可能变更。</footer>
<script>
const get=id=>document.getElementById(id), q=get('q'), group=get('group'), level=get('level'), kind=get('kind'), sample=get('sample')
const sections=[...document.querySelectorAll('section')], articles=[...document.querySelectorAll('article')]
const norm=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\da-z一-龥]/g,'')
const val=(a,k)=>a.querySelector(k)?.textContent||''
sections.forEach(s=>group.add(new Option(val(s,'h2'),s.dataset.batch)))
const catalog=articles.map(a=>[a,norm([a.dataset.id,val(a,'h3'),val(a,'strong'),val(a,'address')].join(' ')),!!a.querySelector('blockquote')])
let only=false
function filter(){
 let count=0
 const query=norm(q.value)
 for(const [a,key,has] of catalog){
  a.hidden=!!((group.value&&a.parentNode.dataset.batch!==group.value)||(level.value&&level.value!==a.dataset.level)||(kind.value&&kind.value!==a.dataset.kind)||(only&&!has)||!key.includes(query))
  if(!a.hidden)count++
 }
 for(const s of sections)s.hidden=!s.querySelector('article:not([hidden])')
 get('count').textContent=count?'共 '+count+' 条':'没有匹配的书目，请重置筛选。'
 sample.textContent=only?'✓ 有双语选句':'有双语选句'
 sample.setAttribute('aria-pressed',String(only))
}
q.oninput=group.onchange=level.onchange=kind.onchange=filter
sample.onclick=()=>{only=!only;filter()}
get('reset').onclick=()=>{q.value=level.value=kind.value=group.value='';only=false;filter()}
function csvText(){
 const data=[['书号','批次与主题','中文参考名','英文名','作者','难度','来源','导读','原书页'],...articles.filter(a=>!a.hidden).map(a=>[a.dataset.id,val(a.parentNode,'h2'),val(a,'h3'),val(a,'strong'),val(a,'address'),a.dataset.level,a.dataset.kind,val(a,'p'),a.querySelector('a').href])]
 return data.map(row=>row.map(v=>'"'+v.replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n')
}
get('save').onclick=()=>{
 const a=document.createElement('a')
 a.download='述树经典分级导读.csv'
 a.href=URL.createObjectURL(new Blob(['\ufeff',csvText()],{type:'text/csv;charset=utf-8'}))
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
</script></body></html>''')
Path('data/述树经典读物1000本分级导读.html').write_text('\n'.join(parts), encoding='utf8', newline='\n')
