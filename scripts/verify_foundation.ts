// Run with tsx after building the local dictionary. Uses the same key as the web client.
import { strict as assert } from 'node:assert'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { foundationKey } from '../src/data/wordShard'
import type { ContentWord } from '../src/data/types'

const base = process.argv[2] ?? 'data/linguabase/v1'
const meta = JSON.parse(readFileSync(join(base, 'words/index.json'), 'utf8'))
assert.equal(meta.kind, 'foundation-v1')
assert.equal(meta.shards, 4096)
let total = 0, largest = 0, bytes = 0
const counts: Record<string, number> = {}
const inc = (field: string) => {counts[field] = (counts[field] ?? 0) + 1}
for (let i = 0; i < meta.shards; i++) {
  const id = i.toString(16).padStart(3, '0')
  const path = join(base, 'foundation', id + '.json')
  const size = statSync(path).size
  bytes += size
  largest = Math.max(largest, size)
  const rows: Record<string, ContentWord> = JSON.parse(readFileSync(path,'utf8'))
  for (const [key, row] of Object.entries(rows)) {
    total++
    assert(row.id && row.word && [1,2,3].includes(row.difficulty_level),key)
    assert.equal(row.word.trim().toLowerCase().replace(/’/g, "'"), key)
    assert.equal(foundationKey(row.word),id,key)
    for (const field of ['ipa','pos','definition_zh','definition_en','etymology','examples','morphemes','related','antonyms','relatives'] as const) {
      if (row[field]?.length) inc(field)
    }
    if (row.definition_en || row.definition_zh) inc('defined')
    if (row.examples?.some(e=>e.zh)) inc('bilingual')
    for (const e of row.examples ?? []) {
      assert(e.en.trim() && typeof e.zh === 'string',key)
      if (e.source?.includes('英文用例')) {
        assert(row.definition_en?.includes(e.en), key)
        assert(e.en.toLowerCase().replace(/’/g, "'").match(/[a-z]+(?:['-][a-z]+)*/g)?.includes(key),key)
      }
    }
  }
}
assert.equal(meta.total,total)
assert.equal(meta.max_bytes,largest)
assert.deepEqual(meta.fields,counts)
console.log({total,largest,bytes,counts})
