// tsx scripts/bench_search.ts [path/to/search-index.json]
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { createSearchRanker, rankByScore } from '../src/lib/searchRank'
import { mergeSearchHits, type SearchIndexWord } from '../src/lib/search'

const path = process.argv[2] || 'data/linguabase/v1/search-index.json'
const words: SearchIndexWord[] = JSON.parse(readFileSync(path, 'utf8')).words
assert(words.length > 0)
const names = new Map(words.map(w => [w.book, w.book]))
const baseline = (q: string) => rankByScore(words, q, 60)
const rank = createSearchRanker(words)
const queries = ['a','co','con','comp','pre','pro','tran','book','reading','apple','applle','went','学习','书','xyzabc']
const prefixes = Array.from(new Set(words.map(w => w.word.toLowerCase().slice(0, 2))))
  .filter(q => /^[a-z]{2}$/.test(q) && words.filter(w => w.word.toLowerCase().startsWith(q)).length >= 60)
console.log('rows', words.length, 'distinct dense prefixes', prefixes.length)
for (const q of [...prefixes, ...queries, ' APPLE ', '','é','a-b']) {
  assert.deepEqual(rank(q, 60), baseline(q), q)
}
for (const limit of [1, 5, 30, 128, 300]) {
  for (const q of queries) assert.deepEqual(rank(q, limit), rankByScore(words, q, limit), q)
}
const result = rank('a', 5)
result.length = 0
assert.deepEqual(rank('a', 5), rankByScore(words, 'a', 5))
let sink = 0
function measure(set: string[], fn: (q: string) => SearchIndexWord[]) {
  const start = performance.now()
  for (const q of set) sink += mergeSearchHits(fn(q), names, 30).length
  return (performance.now() - start) / set.length
}
function compare(label: string, set: string[], warm: boolean) {
  if (!set.length) return
  const old: number[] = [], next: number[] = []
  for (let i = 0; i < 7; i++) {
    const search = createSearchRanker(words)
    const run = (q: string) => search(q, 60)
    if (warm) measure(set, run)
    if (i % 2) next.push(measure(set, run))
    old.push(measure(set, baseline))
    if (!(i % 2)) next.push(measure(set, run))
  }
  const median = (arr: number[]) => arr.sort((a, b) => a - b)[3]!
  console.log(label, 'ms/query', median(old).toFixed(5), median(next).toFixed(5), 'x', (median(old)/median(next)).toFixed(1))
}
compare('first query including index build', ['co'], false)
compare('distinct prefixes including index build', prefixes, false)
compare('mixed including index build', queries, false)
compare('mixed repeat', queries, true)
console.log('checksum', sink)
