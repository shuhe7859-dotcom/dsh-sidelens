import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdir, mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { snapshot } from '../src/host.js'
import { workspaceTools } from '../src/research.js'

test('固定边界只包含主线用户和助手文本', () => {
  const message = (seq,text) => ({seq,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text}]}})
  const events = [message(1,'原话'), {seq:2,type:'assistant/message',data:{message:{content:[
    {type:'reasoning',text:'内部块'},{type:'text',text:'回答'}
  ]}}},message(3,'新消息')]
  assert.deepEqual(snapshot(events,2,false),[{role:'user',text:'原话'},{role:'assistant',text:'回答'}])
  assert.throws(()=>snapshot(events,4,false),/原消息/)
})

test('搜索返回匹配行；读取仅限当前工作区，含目录链接', async t => {
  await mkdir('.lab',{recursive:true})
  const temp = await mkdtemp(path.resolve('.lab','scope-'))
  t.after(()=>rm(temp,{recursive:true,force:true}))
  const root = path.join(temp,'workspace')
  const outside = path.join(temp,'external')
  await mkdir(root)
  await mkdir(outside)
  await writeFile(path.join(root,'notes.txt'),'第一行\n榆木色')
  await writeFile(path.join(outside,'private.txt'),'outside')
  await symlink(outside,path.join(root,'external'),process.platform==='win32'?'junction':'dir')
  const tools = await workspaceTools(root,new AbortController().signal)
  assert.match(await tools.run('search',{query:'榆木'}),/notes.txt:2/)
  assert.equal(await tools.run('read',{path:'notes.txt'}),'第一行\n榆木色')
  assert.deepEqual([...tools.evidence],['notes.txt'])
  await assert.rejects(tools.run('read',{path:'../external/private.txt'}),/相对路径/)
  await assert.rejects(tools.run('read',{path:'external/private.txt'}),/超出工作区/)
  await assert.rejects(tools.run('read',{path:path.join(outside,'private.txt')}),/相对路径/)
  await assert.rejects(tools.run('write',{}),/仅支持/)
})
