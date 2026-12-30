import fs from 'node:fs'
import type { Plugin } from 'vite'

const escape = (s:string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')

/** Independent chapter documents keep working without JavaScript, storage or a full-book download. */
export function chapterPages():Plugin {
  return {
    name:'sanguo-chapters',
    apply:'build',
    generateBundle() {
      const text=fs.readFileSync('public/classics/23950.txt','utf8').replace(/\r/g,'')
      const body=text.split('*** END OF THE PROJECT GUTENBERG')[0].split("End of Project Gutenberg's Romance")[0]
      const parts=body.split(/^(?=第[一二三四五六七八九十百○〇零]+回[：:])/m).slice(1)
      if(parts.length!==120)throw Error('Expected 120 chapters of #23950')
      const html=(name:string,title:string,content:string)=>{
        this.emitFile({type:'asset',fileName:'classics/sg/'+name+'.html',source:`<!doctype html>
<html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(title)} · 述树</title>
<style>
:root{color-scheme:light dark;--paper:#faf7ee;--ink:#302c25;--accent:#246448}
@media(prefers-color-scheme:dark){:root{--paper:#1e211e;--ink:#e7e2d5;--accent:#a5d9b4}}
body{background:var(--paper);color:var(--ink);margin:auto;max-width:36em;padding:max(14px,env(safe-area-inset-top)) 6vw max(32px,env(safe-area-inset-bottom));font:clamp(18px,2.2vw,21px)/1.95 "Songti SC",serif}
nav,footer{display:flex;justify-content:space-between;align-items:center;font:15px/1.4 system-ui;gap:8px;flex-wrap:wrap}
a{color:var(--accent);text-decoration:none;padding:12px 0;display:inline-block}a:hover{text-decoration:underline}
h1{font-size:1.28em;line-height:1.6;margin:1em 0;text-wrap:balance}p{margin:.65em 0;text-indent:2em;text-align:justify}
main>a{display:block;border-bottom:1px solid #8884;line-height:1.6}footer{border-top:1px solid #8885;margin-top:2em}
</style>
<nav><a href="/discover/classics/23950">述树 · 三国演义</a><a href="contents.html">目录</a></nav>
<main><h1>${escape(title)}</h1>${content}</main>
<footer><span>罗贯中 · Project Gutenberg #23950</span><a href="/classics/23950.txt">原文与许可</a></footer></html>`})
      }
      const toc=parts.map((part,i)=>{
        const [title,...lines]=part.trim().split('\n')
        const paragraphs=lines.join('\n').split(/\n\s*\n/).map(block=>block.replace(/\s*\n\s*/g,'').trim()).filter(Boolean)
        if(!paragraphs.length)throw Error('Empty chapter '+title)
        const prev=i ? `<a rel="prev" href="${i}.html">上一回</a>` : ''
        const next=i<119 ? `<a rel="next" href="${i+2}.html">下一回</a>` : '<a href="/discover">回书城</a>'
        html(String(i+1),title,paragraphs.map(s=>'<p>'+escape(s)+'</p>').join('')+
          `<nav>${prev}<a href="contents.html#c${i+1}">目录</a>${next}</nav>`)
        return `<a id="c${i+1}" href="${i+1}.html">${escape(title)}</a>`
      })
      html('contents','三国演义 · 全一百二十回',toc.join(''))
      // Retain the original bytes and edition markers for the full reader's validation.
      const chunkSize=Math.ceil(text.length/12)
      for(let i=0;i<12;i++){
        this.emitFile({type:'asset',fileName:'classics/sg/part-'+i+'.json',
          source:JSON.stringify(text.slice(i*chunkSize,(i+1)*chunkSize))})
      }
    }
  }
}
