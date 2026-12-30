import originals from '@/data/classics.json'
import additions from '@/data/library.json'
export const books = [
  ...originals.map(b=>({...b,language:'en'})),
  ...additions.map(row=>{
    const [id,title,zh,author,category]=row as [number,string,string,string,string]
    return {id,title,zh:id===23950?'三国演义':zh,author,category,language:zh?'zh':'en'}
  })
]
