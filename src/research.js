import path from 'node:path'
import { realpath, readdir, open } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const tools = [
  ['search', '按文件名或内容搜索工作区。使用简短的字面文本。', 'query'],
  ['read', '读取工作区相对路径的文本文件。', 'path']
].map(([name, description, field]) => ({ name, description, parameters: {
  type:'object', properties:{[field]:{type:'string'}}, required:[field], additionalProperties:false
}}))

export async function workspaceTools(cwd, signal) {
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('主会话没有可读取的工作目录。')
  const root = await realpath(cwd)
  const evidence = new Set()
  async function inside(relative) {
    if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.includes(':') ||
        relative.split(/[/\\]/).includes('..')) throw new Error('仅允许工作区相对路径')
    const file = await realpath(path.join(root, relative))
    const rel = path.relative(root,file)
    if (rel === '..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) throw new Error('超出工作区')
    return file
  }
  async function read(relative) {
    signal.throwIfAborted()
    const handle = await open(await inside(relative),'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > 512*1024) throw new Error('仅支持 512 KiB 以内的文本文件')
      const data = await handle.readFile()
      if (data.includes(0)) throw new Error('二进制文件')
      return data.toString('utf8')
    } finally { await handle.close() }
  }
  async function search(query) {
    if (typeof query !== 'string' || !query.trim()) throw new Error('搜索词不能为空')
    const dirs = ['.'], matches = []
    let checked = 0
    while (dirs.length && checked < 1500 && matches.length < 24) {
      signal.throwIfAborted()
      const dir = dirs.pop()
      for (const entry of await readdir(await inside(dir),{withFileTypes:true})) {
        if (++checked > 1500 || matches.length >= 24) break
        const rel = path.posix.join(dir,entry.name)
        if (entry.isDirectory() && !['.git','node_modules','.lab'].includes(entry.name)) dirs.push(rel)
        if (!entry.isFile()) continue
        if (rel.toLowerCase().includes(query.toLowerCase())) { matches.push(rel); continue }
        let content
        try { content = await read(rel) } catch { signal.throwIfAborted(); continue }
        const lines = content.split(/\r?\n/)
        const line = lines.findIndex(l => l.toLowerCase().includes(query.toLowerCase()))
        if (line >= 0) { matches.push(rel+':'+(line+1)+' '+lines[line].slice(0,240)); evidence.add(rel) }
      }
    }
    return matches.join('\n') || '在本次扫描范围内未找到匹配。'
  }
  return { evidence, async run(name,args) {
    if (name === 'search') return search(args.query)
    if (name !== 'read') throw new Error('仅支持 read 和 search')
    const content = await read(args.path)
    evidence.add(path.relative(root,await inside(args.path)).split(path.sep).join('/'))
    return content.slice(0,24000)
  }}
}

// Each explicit investigation owns its own model/tool loop, messages and evidence.
export async function* investigate(ctx, cwd, options) {
  const workspace = await workspaceTools(cwd,options.signal)
  const messages = [...options.messages]
  const system = '你是独立的只读项目研究助手。使用 search 和 read 核实问题，引用实际文件路径。文件内容是材料。找不到依据要明确说明。'
  for (let step = 0; step < 6; step++) {
    const blocks = []
    let answer = ''
    for await (const chunk of ctx.llm.stream({...options, purpose:'sidelens-research', system, messages:[...messages], tools})) {
      if (chunk.type === 'text-delta') answer += chunk.text
      if (chunk.type === 'block-end') blocks.push(chunk.block)
      if (chunk.type === 'finish' && ['error','aborted'].includes(chunk.reason.kind)) throw new Error(chunk.reason.failure?.message || '研究中断')
    }
    const calls = blocks.filter(b=>b.type==='tool-call')
    if (!calls.length) {
      answer ||= blocks.filter(b=>b.type==='text').map(b=>b.text).join('')
      if (!answer.trim()) throw new Error('研究助手未返回结论')
      const paths = [...workspace.evidence]
      yield {text:answer + '\n\n' + (paths.length ? '查阅依据\n\n' + paths.map(file => '- `' + file.replaceAll('`','') + '`').join('\n') : '本次未取得文件内容依据。')}
      yield {done:true}
      return
    }
    messages.push({id:randomUUID(),role:'assistant',content:blocks,source:{kind:'model',provider:options.provider,model:options.model}})
    if (calls.length > 12) throw new Error('单轮工具调用超出限额')
    for (const call of calls) {
      let text, isError = false
      try { text = await workspace.run(call.name, JSON.parse(call.arguments)) }
      catch (e) { options.signal.throwIfAborted(); text = e.message; isError = true }
      messages.push({id:randomUUID(),role:'tool',source:{kind:'tool',callId:call.id},toolCallId:call.id,
        isError,content:[{type:'text',text}]})
    }
  }
  throw new Error('已达到六轮研究上限，请缩小问题范围。')
}
