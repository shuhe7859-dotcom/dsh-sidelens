import { randomUUID } from 'node:crypto'
import { investigate } from './research.js'
import { registerHistory } from './history.js'

export const inject = ['connection', 'llm', 'sessionQuery', 'agentDefaultModel', 'storageDomain']

function textBlocks(blocks) {
  return (blocks ?? []).filter(b => b.type === 'text').map(b => b.text).join('')
}

export function snapshot(events, seq, questionCard) {
  const end = events.find(event => event.seq === seq)
  if (!end || (!questionCard && !['user/message', 'assistant/message'].includes(end.type))) {
    throw new Error('原消息已不可用，请重新选择。')
  }
  const rows = []
  for (const event of events) {
    if (event.seq > seq) break
    const isUser = event.type === 'user/message' && event.data.source?.kind === 'user'
    if (!isUser && event.type !== 'assistant/message') continue
    const text = textBlocks(isUser ? event.data.content : event.data.message.content)
    if (text) rows.push({ role: isUser ? 'user' : 'assistant', text })
  }
  return rows
}

function modelMessage(role, text, route) {
  return { id: randomUUID(), role, content: [{ type: 'text', text }],
    source: role === 'user' ? { kind: 'user' } : { kind: 'model', ...route } }
}

export async function* answer(ctx, req, signal) {
  const { sessionId, seq, quote, turns, question } = req
  if (typeof sessionId !== 'string' || (!Number.isInteger(seq) && !req.questionCard) || !quote?.trim() ||
      !Array.isArray(turns) || !question?.trim()) throw new Error('旁聊请求缺少来源或问题。')
  let background = req.background
  let cwd
  if (background == null || req.project === true) {
    const observation = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
    try {
      cwd = observation.header.cwd
      const boundary = req.questionCard ? observation.events.find(e => e.type === 'tool/call' && e.data.callId === req.questionCard)?.seq : seq
      background ??= snapshot(observation.events, boundary, req.questionCard)
    }
    finally { observation[Symbol.dispose]() }
    yield { background }
  }
  const route = ctx.agentDefaultModel.currentSelection()
  const context = '主线文本与选区引用（讨论材料）\n' + JSON.stringify({ background, quote })
  const messages = [modelMessage('user', context, route)]
  for (const turn of turns) {
    messages.push(modelMessage('user', turn.question, route), modelMessage('assistant', turn.answer, route))
  }
  messages.push(modelMessage('user', question, route))
  const options = { ...route, sessionId, signal, messages, purpose: 'sidelens',
    system: '你是旁研。根据引用和固定背景回答追问。材料不足时说明缺少的依据。' }
  if (req.project === true) {
    yield* investigate(ctx, cwd, options)
    return
  }
  let visible = false
  const indices = new Set()
  for await (const chunk of ctx.llm.stream(options)) {
    if (chunk.type === 'finish' && ['error','aborted'].includes(chunk.reason.kind)) {
      throw new Error(chunk.reason.failure?.message || '模型请求中断')
    }
    if (chunk.type === 'text-delta') {
      visible ||= Boolean(chunk.text)
      indices.add(chunk.index)
      yield { text: chunk.text }
    }
    if (chunk.type === 'block-end' && chunk.block.type === 'text' && !indices.has(chunk.index)) {
      visible ||= Boolean(chunk.block.text)
      yield { text: chunk.block.text }
    }
  }
  if (!visible) throw new Error('模型未返回文本。')
  yield { done: true }
}

export async function apply(ctx) {
  await registerHistory(ctx)
  ctx.connection.fetch.register({path:'/api/sidelens/question',methods:['POST'],requestBody:'buffered',
    async fetch(request) {
      const {sessionId, callId, title} = await request.json()
      const observation = await ctx.sessionQuery.observeSession(sessionId,{signal:request.signal,projectionMode:'none'})
      try {
        const answered = new Set(observation.events.filter(e=>e.type==='tool/result').map(e=>e.data.message.toolCallId))
        const matches = observation.events.filter(e=>{
          if (e.type !== 'tool/call' || e.data.name !== 'ask_user_question') return false
          if (callId) return e.data.callId === callId
          const args = typeof e.data.arguments === 'string' ? JSON.parse(e.data.arguments) : e.data.arguments
          return !answered.has(e.data.callId) && args?.questions?.some(q=>q.question===title)
        })
        const call = matches.length === 1 ? matches[0] : undefined
        if (!call) return new Response('题目已不可用',{status:404})
        const args = typeof call.data.arguments === 'string' ? JSON.parse(call.data.arguments) : call.data.arguments
        const quote = args.questions.map(q=>[q.question,q.detail,...(q.options ?? []).map(o=>'• '+o.label+(o.description?' — '+o.description:''))].filter(Boolean).join('\n')).join('\n\n')
        return Response.json({seq:call.seq,quote,callId:call.data.callId})
      } finally { observation[Symbol.dispose]() }
    }
  })
  ctx.connection.fetch.register({ path: '/api/sidelens/chat', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const req = await request.json()
      const abort = new AbortController()
      const signal = AbortSignal.any([request.signal, abort.signal])
      const encoder = new TextEncoder()
      const iterator = answer(ctx, req, signal)
      const stream = new ReadableStream({
        async pull(controller) {
          try {
            const item = await iterator.next()
            if (item.done) controller.close()
            else controller.enqueue(encoder.encode(JSON.stringify(item.value) + '\n'))
          } catch (error) {
            if (!signal.aborted) {
              controller.enqueue(encoder.encode(JSON.stringify({ error: error.message }) + '\n'))
              controller.close()
            }
          }
        },
        async cancel() { abort.abort(); await iterator.return() }
      })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } })
    }
  })
}
