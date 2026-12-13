import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const inject = ['llm']
export function apply(ctx) {
  const model = { provider:'sidelens-test', id:'fixture', name:'SideLens Fixture', contextWindow:65536 }
  ctx.llm.registerAdapter([model.provider], {
    providerInfo: id => ({id, name:'SideLens Test'}),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    listModels: async () => [model], resolveModel: async () => model,
    prepareCall: async () => ({model, stream})
  })
}
let comparison = 0
async function* stream(options) {
  const side = options.purpose === 'sidelens'
  await appendFile(join(process.env.DSH_HOME,'calls.jsonl'), JSON.stringify({
    purpose: options.purpose, messages:options.messages.map(m => m.content), tools:options.tools?.map(t => t.name)
  }) + '\n')
  const research = options.purpose === 'sidelens-research'
  const last = options.messages.at(-1)
  const question = !options.purpose && !options.messages.some(m => m.role === 'tool') &&
    options.messages.some(m => m.role === 'user' && m.content.some(b => b.text === 'QUESTION_CARD'))
  if (question || (research && last.role !== 'tool')) {
    const name = question ? 'ask_user_question' : 'read'
    const args = question ? {questions:[{id:'theme',question:'选哪种色彩？',options:[{label:'榆木色',description:'温暖'},{label:'青色',description:'清冷'}]}]} : {path:'notes.txt'}
    const id = 'call-'+crypto.randomUUID()
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:JSON.stringify(args)}
    yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:JSON.stringify(args)}}
    yield {type:'finish',reason:{kind:'tool-calls'}}
    return
  }
  const parts = research ? [last.content[0].text] : side ? ['先看选区。','这条结论可以带回主线。','随后继续讨论。'] : ['主线原文：','普通追问使用固定背景。']
  if (side && last.content[0].text === '比较两个选项') {
    parts.splice(0,parts.length,'**配色方案 '+(++comparison)+'**','\n\n榆木色温暖，青色清冷。随后继续讨论。')
  }
  if (side && last.content[0].text.startsWith('排版测试')) {
    parts.splice(0, parts.length, '**要点**\n\n' + '滚动示例\n\n'.repeat(45), '```js\nlet example = 1\n```', '\n\n结束')
  }
  yield {type:'block-start', index:0, blockType:'text'}
  for (const text of parts) {
    yield {type:'text-delta', index:0, text}
    await delay(side ? 800 : 50, undefined, {signal:options.signal})
  }
  yield {type:'block-end', index:0, block:{type:'text', text:parts.join('')}}
  yield {type:'finish', reason:{kind:'stop'}}
}
