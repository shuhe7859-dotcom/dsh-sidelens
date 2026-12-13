import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { registerHistory } from '../src/history.js'

function example() {
  return { selected: 'first', threads: [
    { id: 'first', seq: 0, quote: '原文', questionCard: false, title: '标题', updatedAt: 1,
      turns: [{ question: '问题', answer: '回答', complete: true, project: false }],
      draft: '尚未发送', background: [{ role: 'user', text: '文本' }] },
    { id: 'second', seq: 1, quote: '选择题', questionCard: 'call-id', title: '', updatedAt: 2,
      turns: [], draft: '', background: null }
  ] }
}

async function fixture(records = new Map(), failOpen = false) {
  let route, dispose
  const headers = new Map(['A', 'B'].map(id => [id, { id, createdAt: 1, cwd: '/workspace', isSeeded: false }]))
  const state = { leases: 0, closed: false, failWrite: false }
  await registerHistory({
    storageDomain: { async open(spec) {
      if (failOpen) throw new Error('unavailable')
      for (const value of records.values()) spec.tables.sessions.valueSchema.parse(value)
      return {
        close() { state.closed = true },
        table: () => ({
          get: id => records.get(id),
          delete: id => records.delete(id),
          async put(id, record) {
            await setImmediate() // Force concurrent requests to overlap.
            if (state.failWrite) throw new Error('unavailable')
            records.set(id, record)
          }
        })
      }
    } },
    sessionQuery: { async observeSession(id, { projectionMode }) {
      assert.equal(projectionMode, 'none')
      if (!headers.has(id)) throw Object.assign(new Error('missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      state.leases++
      return { header: headers.get(id), [Symbol.dispose]() { state.leases-- } }
    } },
    effect: setup => { dispose = setup() },
    connection: { fetch: { register: value => { route = value } } }
  })
  const post = body => route.fetch(new Request('http://localhost/api/sidelens/history', {
    method: 'POST', body: JSON.stringify(body)
  }))
  return { post, headers, records, state, dispose }
}

const read = { sessionId: 'A' }
const write = { ...read, revision: null, history: example() }
const empty = { revision: null, history: null }

test('按主会话、创建时间和工作区隔离多条讨论，关闭后可恢复，清空真正删除记录', async () => {
  const first = await fixture()
  assert.deepEqual(await (await first.post(read)).json(), empty)
  const { revision } = await (await first.post(write)).json()
  assert.ok(revision)
  await first.dispose()
  assert.equal(first.state.closed, true)
  const { post, headers, state, records } = await fixture(first.records)
  const original = headers.get('A')
  assert.deepEqual(await (await post({ sessionId: 'B' })).json(), empty)
  for (const change of [{ createdAt: 3 }, { cwd: '/new' }]) {
    headers.set('A', { ...original, ...change })
    assert.deepEqual(await (await post(read)).json(), empty)
    assert.equal((await post({ ...write, revision })).status, 409)
  }
  headers.set('A', original)
  assert.deepEqual(await (await post(read)).json(), { revision, history: example() })
  assert.deepEqual(await (await post({ ...read, revision, history: null })).json(), { revision: null })
  assert.equal(records.size, 0)
  assert.equal((await post({ ...write, revision })).status, 409)
  assert.equal(state.leases, 0)
})

test('兼容 v0.2.0 旁聊，重启后保留回答版本和当前选择', async () => {
  const store = await fixture()
  const history = example()
  const turns = history.threads[0].turns
  turns.push({ question: '已停止', answer: '', complete: false, project: false })
  const { revision } = await (await store.post({ ...write, history })).json()
  assert.ok(revision)
  await store.dispose()
  const upgraded = await fixture(store.records)
  assert.deepEqual(await (await upgraded.post(read)).json(), { revision, history })
  for (const index of [0, 1, 2]) {
    turns.push({ question: '问题 ' + index, answer: '当前版本', complete: true, project: index === 2,
      alternatives: ['其余版本一', '其余版本二'], index })
  }
  const next = await (await upgraded.post({ ...write, revision, history })).json()
  assert.ok(next.revision)
  await upgraded.dispose()
  const reopened = await fixture(store.records)
  assert.deepEqual(await (await reopened.post(read)).json(), { revision: next.revision, history })
})

test('拒绝不完整的版本信息、非法下标、空回答及额外字段，不覆盖旧记录', async () => {
  const { post } = await fixture()
  const { revision } = await (await post(write)).json()
  for (const invalid of [
    { index: undefined }, { alternatives: undefined }, { alternatives: [] },
    { alternatives: ['  '] }, { alternatives: [1] }, { alternatives: '版本' },
    { index: -1 }, { index: 0.5 }, { index: 2 }, { index: '1' },
    { complete: false }, { answer: '' }, { mainDraft: '草稿' }
  ]) {
    const history = example()
    Object.assign(history.threads[0].turns[0], { alternatives: ['旧版本'], index: 1 }, invalid)
    assert.equal((await post({ ...write, revision, history })).status, 400)
  }
  assert.deepEqual(await (await post(read)).json(), { revision, history: example() })
})

test('并发保存仅接受一次，过期请求不能覆盖或清空，写失败保留旧版本', async () => {
  const { post, state } = await fixture()
  const requests = await Promise.all([post(write), post(write)])
  assert.deepEqual(requests.map(r => r.status).sort(), [200, 409])
  const { revision } = await (await post(read)).json()
  state.failWrite = true
  assert.equal((await post({ ...write, revision })).status, 503)
  assert.deepEqual(await (await post(read)).json(), { revision, history: example() })
  state.failWrite = false
  const next = await (await post({ ...write, revision })).json()
  assert.notEqual(next.revision, revision)
  assert.equal((await post({ ...read, revision, history: null })).status, 409)
  assert.equal((await post({ ...write, revision })).status, 409)
})

test('拒绝非法结构、未知字段、重复讨论和超过 8 MiB 的请求', async () => {
  const { post, records } = await fixture()
  for (const edit of [
    h => { h.selected = 'missing' },
    h => { h.threads[1].id = 'first' },
    h => { h.threads[1].mainDraft = '主线草稿' },
    h => { h.threads[0].turns[0].project = 1 },
    h => { h.threads[0].background[0].role = 'system' }
  ]) {
    const history = example()
    edit(history)
    assert.equal((await post({ ...write, history })).status, 400)
  }
  const large = example()
  large.threads[0].draft = '大'.repeat(3 * 1024 * 1024)
  assert.equal((await post({ ...write, history: large })).status, 413)
  assert.equal(records.size, 0)
})

test('来源错误、会话缺失、存储未打开时不把故障当成空历史', async () => {
  const { post, headers, state } = await fixture()
  headers.set('A', headers.get('B'))
  assert.equal((await post(read)).status, 404)
  assert.equal(state.leases, 0)
  assert.equal((await post({ sessionId: 'missing' })).status, 404)
  const failed = await fixture(new Map(), true)
  assert.equal((await failed.post(read)).status, 503)
})
