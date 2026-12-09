/**
 * 游客 / 注册账号数据隔离回归（零 schema 变更）
 * ------------------------------------------------------------------
 * 真库：fake-indexeddb + 真实 Dexie 驱动；通过 authService 真实切换身份。
 * 覆盖：
 *   1. 游客态 owner='guest'；复合键口径对游客是原键（存量兼容）
 *   2. 注册账号 owner=稳定 user_id；同一邮箱重登 owner 不变
 *   3. 生词本复合键：游客与账号各自加同一个词，互不可见、互不覆盖
 *   4. 阅读时长复合键：同日时长按账号隔离，统计不串
 *   5. 书籍 / 批注 / 诊断 / 背诵 / 默写会话：按 owner 过滤，跨账号单条读不可见
 *   6. 升级不迁移：登录账号后看不到游客数据；退出回游客，游客数据仍在
 *   7. 跨账号越权：直接拿对方 id 改 / 删，不得生效
 *   8. 字幕 / 学习稿：账号态不得覆盖他人转写（抛 TranscriptOwnershipError），
 *      也不得改写 / 删除他人学习稿；游客态仍沿用 PR #20 口径（可覆盖、保留原 owner）
 *
 * 运行：npx tsx scripts/test_identity_isolation.ts
 */

import 'fake-indexeddb/auto'
import { authService } from '../src/services/auth'
import { storage } from '../src/services/storage'
import {
  GUEST_OWNER,
  getCurrentOwner,
  scopeKey,
  scopeKeyOnce,
  stableUserId,
  unscopeKey,
} from '../src/domain/owner'
import {
  addToVocab,
  isInVocab,
  getVocabByLayer,
  getLayerCounts,
  addReadingTime,
  getTotalReadingSeconds,
  saveReading,
  getReadings,
  getReading,
  deleteReading,
  addAnnotation,
  getAnnotationsByDoc,
  saveDiagnoseResult,
  getLatestDiagnose,
  addRecitation,
  getRecitations,
  getTotalRecitationMs,
  type ReadingDoc,
} from '../src/domain/learning'
import { createSession, getAllSessions } from '../src/domain/spellingSession'
import {
  saveTranscriptRecord,
  upsertStudyNote,
  patchStudyNote,
  deleteStudyNote,
  getStudyNoteByTranscriptId,
  TranscriptOwnershipError,
} from '../src/domain/transcript/store'
import type { Transcript } from '../src/domain/transcript/types'

let checks = 0
function eq(actual: unknown, expected: unknown, msg: string) {
  checks += 1
  if (actual !== expected) {
    throw new Error(`${msg}（期望 ${String(expected)}，实际 ${String(actual)}）`)
  }
}
function ok(cond: boolean, msg: string) {
  checks += 1
  if (!cond) throw new Error(msg)
}

const GUEST_WORD = { id: 'cet4:apple', word: 'apple', book: 'CET4' }

async function reset() {
  await storage.clearAll()
}

async function run() {
  await reset()

  // ---------- 1. 纯函数口径 ----------
  eq(GUEST_OWNER, 'guest', '游客常量')
  eq(scopeKey('guest', 'x:apple'), 'x:apple', '游客复合键 = 原键')
  eq(scopeKey('u_abc', 'x:apple'), 'u_abc::x:apple', '账号复合键带前缀')
  eq(scopeKeyOnce('u_abc', 'u_abc::x:apple'), 'u_abc::x:apple', 'scopeKeyOnce 幂等')
  eq(unscopeKey('u_abc', 'u_abc::x:apple'), 'x:apple', '复合键可还原')
  eq(stableUserId('A@Example.com'), stableUserId('a@example.com'), '邮箱大小写归一后 id 稳定')
  ok(stableUserId('a@example.com') !== stableUserId('b@example.com'), '不同邮箱不同 owner')

  // ---------- 2. 游客态 ----------
  eq(await getCurrentOwner(), 'guest', '无会话 → 游客 owner')
  const guestVocab = await addToVocab(GUEST_WORD)
  eq(guestVocab.owner, 'guest', '游客生词 owner=guest')
  eq(guestVocab.word_id, 'cet4:apple', '游客生词主键保持原键')
  ok(await isInVocab('cet4:apple'), '游客可在生词本命中自己的词')

  const guestBook = await saveReading({ title: '游客之书', type: 'book', content: 'hello world' })
  const guestDocId = guestBook.id
  eq((await getReadings()).length, 1, '游客看到 1 篇素材')
  const guestAnn = await addAnnotation({
    doc_id: guestDocId,
    page: 1,
    para: 0,
    start: 0,
    end: 5,
    text: 'hello',
    kind: 'underline',
  })
  eq(guestAnn.owner, 'guest', '游客批注 owner=guest')
  eq((await getAnnotationsByDoc(guestDocId)).length, 1, '游客看到自己的批注')

  await addReadingTime(60)
  eq(await getTotalReadingSeconds(), 60, '游客阅读时长 60s')

  const guestDiag = await saveDiagnoseResult({
    correct: 1,
    total: 5,
    level: 1,
    start_book: 'book1',
  })
  eq(guestDiag.owner, 'guest', '游客诊断 owner=guest')

  await addRecitation({
    blob: new Blob(['x']),
    duration_ms: 1000,
    media_type: 'audio/webm',
    title: '游客背诵',
  })
  eq(await getTotalRecitationMs(), 1000, '游客背诵时长 1000ms')

  // 游客登录（写 is_guest 会话）：owner 仍为 guest，存量数据可见
  await authService.loginGuest()
  eq(await getCurrentOwner(), 'guest', '游客登录后 owner 仍 guest')
  eq((await authService.getCurrentSession())?.is_guest, true, '游客会话有 is_guest 标记')
  eq(await authService.isLoggedIn(), false, '游客不算已登录账号')
  eq((await getReadings()).length, 1, '游客登录后仍看得到自己的素材')

  // 字幕 / 学习稿（游客资产，供后面账号态越权断言使用）
  const guestTranscript: Transcript = {
    id: 'job-guest',
    language: 'en',
    duration: 1,
    segments: [{ start: 0, end: 1, text: 'Hello' }],
  }
  const guestSaved = await saveTranscriptRecord(guestTranscript)
  eq(guestSaved.owner, 'guest', '游客转写 owner=guest')
  const guestNote = await upsertStudyNote({
    transcript_id: guestTranscript.id,
    summary: '游客的稿',
    bilingual_notes: [],
    key_points: [],
    vocabulary: [],
  })
  eq(guestNote.owner, 'guest', '游客学习稿 owner=guest')

  // ---------- 3. 注册账号：不迁移、各自独立 ----------
  await authService.register({ email: 'alice@example.com', password: 'x' })
  const aliceOwner = await getCurrentOwner()
  eq(aliceOwner, stableUserId('alice@example.com'), '账号 owner = 稳定 user_id')
  ok(aliceOwner !== 'guest', '账号 owner 不是 guest')
  eq(await authService.isLoggedIn(), true, '账号 isLoggedIn=true')

  eq((await getReadings()).length, 0, '账号看不到游客素材（升级不迁移）')
  eq(await getReading(guestDocId), undefined, '账号单条读看不到游客素材')
  eq((await getAnnotationsByDoc(guestDocId)).length, 0, '账号看不到游客批注')
  eq(await getLatestDiagnose(), null, '账号看不到游客诊断')
  eq(await getRecitations().then((r) => r.length), 0, '账号看不到游客背诵')
  eq(await getTotalRecitationMs(), 0, '账号背诵统计为 0')
  eq(await getTotalReadingSeconds(), 0, '账号阅读时长为 0')

  ok(!(await isInVocab('cet4:apple')), '账号生词本看不到游客词')
  const aliceVocab = await addToVocab(GUEST_WORD)
  eq(aliceVocab.word_id, `${aliceOwner}::cet4:apple`, '账号生词主键是复合键')
  eq(aliceVocab.owner, aliceOwner, '账号生词 owner=user_id')
  ok(await isInVocab('cet4:apple'), '账号能命中自己的词（原始 id 入参）')
  ok(await isInVocab(aliceVocab.word_id), '账号能命中自己的词（复合 id 入参）')
  eq((await getVocabByLayer('new')).length, 1, '账号分层只看到自己的词')
  eq((await getLayerCounts()).total, 1, '账号分层统计只算自己的词')

  await addReadingTime(30)
  eq(await getTotalReadingSeconds(), 30, '账号阅读时长独立累计 30s')

  const aliceBook = await saveReading({ title: '账号之书', type: 'book', content: 'hi there' })
  ok(aliceBook.id !== guestDocId, '账号素材 id 不与游客冲突')
  eq((await getReadings()).length, 1, '账号只看到自己的 1 篇素材')

  // 跨账号越权：用账号身份拿游客 id 改 / 删，不得生效
  await deleteReading(guestDocId)
  eq((await getReadings()).length, 1, '账号删不掉游客素材')

  // 字幕 / 学习稿：账号态越权写必须被拒（2026-12-09 补齐）
  let ownershipErr: unknown
  try {
    await saveTranscriptRecord({ ...guestTranscript, duration: 99 })
  } catch (e) {
    ownershipErr = e
  }
  ok(ownershipErr instanceof TranscriptOwnershipError, '账号覆盖游客转写应抛 TranscriptOwnershipError')
  eq(
    (await storage.table('transcripts').get(guestTranscript.id))?.duration,
    1,
    '游客转写内容未被账号改写',
  )
  eq(
    await patchStudyNote(guestNote.id, { summary: '账号改写' }),
    undefined,
    '账号改写不了游客学习稿',
  )
  eq(
    (await storage.table('studyNotes').get(guestNote.id))?.summary,
    '游客的稿',
    '游客学习稿内容未被改写',
  )
  await deleteStudyNote(guestNote.id)
  ok(
    (await storage.table('studyNotes').get(guestNote.id)) !== undefined,
    '账号删不掉游客学习稿',
  )
  eq(
    await getStudyNoteByTranscriptId(guestTranscript.id),
    undefined,
    '账号读不到游客学习稿',
  )

  // 默写会话按 owner 隔离（补一条有释义的词，否则选词池为空）
  await addToVocab({ id: 'cet4:banana', word: 'banana', book: 'CET4', definition_zh: '香蕉' })
  await createSession({ mode: 'random', count: 1 })
  eq((await getAllSessions()).length, 1, '账号创建 1 个默写会话')

  // ---------- 4. 同一邮箱用注册密码重登：owner 稳定 ----------
  await authService.logout()
  await authService.login({ email: 'alice@example.com', password: 'x' })
  eq(await getCurrentOwner(), aliceOwner, '同邮箱用正确密码重登 owner 不变')
  eq((await getReadings()).length, 1, '重登后账号数据仍在')
  eq((await getVocabByLayer('new')).length, 2, '重登后账号生词仍在')
  eq(await getTotalReadingSeconds(), 30, '重登后账号时长仍在')

  // ---------- 5. 切回游客：游客数据原封不动 ----------
  await authService.loginGuest()
  eq(await getCurrentOwner(), 'guest', '切回游客')
  eq((await getReadings()).length, 1, '游客数据仍在（升级不迁移）')
  eq((await getReadings())[0].id, guestDocId, '游客素材 id 未变')
  eq(await getTotalReadingSeconds(), 60, '游客时长仍是 60s')
  eq((await getVocabByLayer('new')).length, 1, '游客生词仍在')
  eq((await getAnnotationsByDoc(guestDocId)).length, 1, '游客批注仍在')
  eq((await getLayerCounts()).total, 1, '游客分层统计只算自己')
  eq((await getLatestDiagnose())?.correct, 1, '游客诊断仍在')
  eq((await getRecitations()).length, 1, '游客背诵仍在')
  eq((await getAllSessions()).length, 0, '游客看不到账号的默写会话')
  // 游客态仍沿用 PR #20 口径：可覆盖，但原行 owner 不得被改写
  const guestOverwrite = await saveTranscriptRecord({ ...guestTranscript, duration: 7 })
  eq(guestOverwrite.owner, 'guest', '游客覆盖后 owner 仍是 guest')
  eq(guestOverwrite.duration, 7, '游客覆盖生效')

  // ---------- 6. 第三个账号也独立 ----------
  await authService.register({ email: 'bob@example.com', password: 'x' })
  ok((await getCurrentOwner()) !== aliceOwner, '不同账号 owner 不同')
  eq((await getReadings()).length, 0, 'bob 看不到任何已有素材')
  eq((await getVocabByLayer('new')).length, 0, 'bob 生词本为空')
  eq(await getTotalReadingSeconds(), 0, 'bob 时长为 0')

  await reset()
  console.log(`\n🎉 游客/账号数据隔离测试全部通过：${checks} 项断言`)
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
