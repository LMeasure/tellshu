import localBooks from '@/data/classicLocalIds.json'

export function OriginalEdition({id}:{id:number}) {
  if(!Number.isSafeInteger(id)||id<1)return null
  const illustrated=id===201 || id===135
  const local=localBooks.includes(id)
  const url=local ? (import.meta.env?.BASE_URL ?? '/')+'classics/'+(illustrated?'original/'+id+'.html':'source.html?id='+id) :
    'https://www.gutenberg.org/ebooks/'+id
  return <a href={url} target="_blank" rel="noopener noreferrer" className="inline-block py-2 text-sm font-medium underline underline-offset-4">
    {illustrated?'原版图文':local?'原始文本':'原书版本'} ↗
  </a>
}
