import { createHash, randomUUID } from 'node:crypto'

const maxBytes = 8 * 1024 * 1024
const string = value => typeof value === 'string'
const nonempty = value => string(value) && value.trim().length > 0
const integer = value => Number.isSafeInteger(value) && value >= 0
const arrayOf = check => value => Array.isArray(value) && value.every(check)

// Reject unknown keys too. Only the explicitly serialized discussion can be saved.
function shape(fields) {
  const names = Object.keys(fields)
  return value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every(key => Object.hasOwn(value, key) && fields[key](value[key]))
}
const turnFields = { question: nonempty, answer: string,
  complete: value => typeof value === 'boolean', project: value => typeof value === 'boolean' }
const isSingleAnswer = shape(turnFields)
const isVersioned = shape({ ...turnFields, complete: value => value === true, answer: nonempty,
  alternatives: arrayOf(nonempty), index: integer })
// The selected answer fits before, between or after the other chronological versions.
const isTurn = turn => isSingleAnswer(turn) || (isVersioned(turn) &&
  turn.alternatives.length > 0 && turn.index <= turn.alternatives.length)
const isContext = arrayOf(shape({ role: role => role === 'user' || role === 'assistant', text: string }))
const isThread = shape({
  id: nonempty, seq: integer, quote: nonempty, questionCard: value => value === false || nonempty(value),
  turns: arrayOf(isTurn), draft: string, background: value => value === null || isContext(value),
  updatedAt: integer, title: string
})
const isList = shape({ selected: nonempty, threads: arrayOf(isThread) })
function isHistory(value) {
  if (!isList(value)) return false
  const ids = new Set(value.threads.map(thread => thread.id))
  return ids.size === value.threads.length && ids.has(value.selected)
}
const isRead = shape({ sessionId: nonempty })
const isWrite = shape({ sessionId: nonempty, revision: value => value === null || nonempty(value),
  history: value => value === null || isHistory(value) })
const isRecord = shape({ owner: nonempty, revision: nonempty, history: isHistory })
const schema = {
  parse(raw) {
    if (!isRecord(raw)) throw new Error('旁研历史记录格式错误')
    return raw
  }
}

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

async function readRequest(request) {
  const tooLarge = () => json({ error: '单个主会话的旁研历史请求不能超过 8 MiB。' }, 413)
  if (Number(request.headers.get('content-length')) > maxBytes) return tooLarge()
  const chunks = []
  let bytes = 0
  try {
    for await (const chunk of request.body) {
      bytes += chunk.byteLength
      if (bytes > maxBytes) return tooLarge()
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (isRead(body) || isWrite(body)) return body
  } catch { /* Unreadable or invalid JSON */ }
  return json({ error: '旁研历史请求格式错误。' }, 400)
}

// The host may reuse an ID after recreating a session. Bind records to its lifecycle.
async function ownerKey(ctx, sessionId, signal) {
  const lease = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
  try {
    const { id, createdAt, cwd, isSeeded } = lease.header
    if (id !== sessionId || !integer(createdAt)) return null
    return createHash('sha256').update(JSON.stringify([id, createdAt, cwd, isSeeded])).digest('hex')
  } finally { lease[Symbol.dispose]() }
}

export async function registerHistory(ctx) {
  let table
  try {
    const domain = await ctx.storageDomain.open({
      name: 'dsh_sidelens', version: 1, layout: 'per-record', invalidRecords: 'backup-and-skip',
      tables: { sessions: { valueSchema: schema } }
    })
    ctx.effect(() => () => domain.close())
    table = domain.table('sessions')
  } catch {
    // Keep chat available and report the failure instead of returning empty history.
    ctx.logger?.warn('无法打开旁研历史存储。')
  }

  async function access(body, signal) {
    const owner = await ownerKey(ctx, body.sessionId, signal)
    if (!owner) return json({ error: '原会话不可用。' }, 404)
    const record = table.get(owner)
    if (record && record.owner !== owner) throw new Error('历史记录来源不匹配')
    const current = record?.revision ?? null
    if (!Object.hasOwn(body, 'history')) return json({ revision: current, history: record?.history ?? null })
    if (body.revision !== current) return json({ error: '历史已更新，请重新加载。' }, 409)
    if (body.history === null) {
      await table.delete(owner)
      return json({ revision: null })
    }
    const revision = randomUUID()
    await table.put(owner, { owner, revision, history: body.history })
    return json({ revision })
  }

  // DSH serializes writes, but the version check must be in the same queue as the write.
  const pending = new Map()
  const unavailable = () => json({ error: '旁研历史存储暂时不可用。' }, 503)
  ctx.connection.fetch.register({
    path: '/api/sidelens/history', methods: ['POST'], requestBody: 'streaming',
    async fetch(request) {
      if (!table) return unavailable()
      const body = await readRequest(request)
      if (body instanceof Response) return body
      const key = body.sessionId
      const previous = pending.get(key) ?? Promise.resolve()
      const next = previous.then(() => access(body, request.signal)).catch(error =>
        error.code === 'SESSION_QUERY_SESSION_NOT_FOUND' ? json({ error: '原会话不可用。' }, 404) : unavailable())
      pending.set(key, next)
      try { return await next }
      finally { if (pending.get(key) === next) pending.delete(key) }
    }
  })
}
