import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { addBookmark, getReading, removeBookmark, saveReading, updateReadingPage } from '../src/domain/learning'

// 只在隔离的内存数据库中交错进行翻页、下拉书签、重排和取消书签。
async function run() {
  const { id } = await saveReading({ title: '双端阅读测试', type: 'book', content: 'a\nb\nc' })
  const turn = (page: number) => updateReadingPage(id, page, { para: 1, start: page })
  const [a, b] = await Promise.all([
    addBookmark(id, 2, 1, 3), addBookmark(id, 2, 1, 3),
    ...Array.from({ length: 32 }, (_, i) => turn(i)),
  ])
  const saved = await getReading(id)
  assert.equal(saved?.bookmarks?.length, 1, '进度写入覆盖了书签')
  assert.equal(a.id, b.id, '同一位置的书签重复')
  assert.deepEqual(saved?.last_position, { para: 1, start: 31 })
  const [other] = await Promise.all([addBookmark(id, 2, 1, 5), removeBookmark(id, a.id), turn(42)])
  const end = await getReading(id)
  assert.deepEqual(end?.bookmarks?.map(b => b.id), [other.id])
  assert.deepEqual(end?.last_position, { para: 1, start: 42 })
  assert.equal(end?.last_page, 42)
  assert.equal(end?.content, 'a\nb\nc')
  console.log('PASS concurrent reading positions, bookmark add, dedupe and remove')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
