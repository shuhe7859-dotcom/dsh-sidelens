window.__ModuleLoader__.load({
  id: 'dsh-sidelens',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const kind = 'sidelens'
    const id = 'dsh-sidelens'

    function apply(ctx) {
      const threads = new Map()
      const listeners = new Set()
      const controllers = new Set()
      let version = 0
      function publish() { version++; for (const fn of listeners) fn() }
      function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }
      const active = () => ctx.sidebarRight.commandTarget(null)?.sessionId
      const actions = document.createElement('button')
      actions.className = 'sidelens-action'
      actions.hidden = true
      const style = document.createElement('style')
      style.textContent = `
        .sidelens-action,.sidelens-panel button{font:inherit;cursor:pointer;border:0;border-radius:6px;padding:6px 12px}
        .sidelens-action,.sidelens-panel button[type=submit]{background:#205d52;color:white}
        .sidelens-action{position:fixed;z-index:10000;box-shadow:0 2px 10px #0003}
        .sidelens-panel{box-sizing:border-box;height:100%;min-height:0;display:flex;flex-direction:column;color:var(--dsw-alias-label-primary);padding:16px;gap:12px;font:14px/1.55 system-ui}
        .sidelens-panel blockquote{margin:0;border-inline-start:3px solid #589887;padding:5px 10px;max-height:26vh;overflow:auto;background:#55887512;white-space:pre-wrap}
        .sidelens-panel section{flex:1;min-height:0;overflow:auto}
        .sidelens-panel article{margin:0 0 18px;overflow-wrap:anywhere;white-space:pre-wrap}
        .sidelens-panel article strong{display:block;margin:0 0 6px;color:var(--dsw-alias-label-secondary)}
        .sidelens-panel form{display:grid;gap:8px}.sidelens-panel textarea{resize:vertical;box-sizing:border-box;width:100%;min-height:64px;background:transparent;color:inherit;border:1px solid #8887;border-radius:7px;padding:8px}
        .sidelens-panel button:disabled{opacity:.5;cursor:default}
      `
      document.head.append(style)
      document.body.append(actions)
      const hide = () => { actions.hidden = true; actions.onclick = null }
      actions.onmousedown = e => e.preventDefault()
      function selectionChanged() {
        hide()
        const sel = window.getSelection()
        if (!sel?.rangeCount || sel.isCollapsed || !sel.toString().trim()) return
        const range = sel.getRangeAt(0)
        const owner = node => node.nodeType === 1 ? node : node.parentElement
        const start = owner(range.startContainer)
        const end = owner(range.endContainer)
        const text = sel.toString()
        const sessionId = active()
        if (!sessionId) return
        const answer = start.closest('[data-sidelens-answer]')
        let run
        if (answer && answer === end.closest('[data-sidelens-answer]')) {
          const thread = threads.get(sessionId)
          if (!thread || answer.dataset.sidelensAnswer !== thread.id) return
          actions.textContent = '带回主线'
          run = () => {
            if (active() !== sessionId || threads.get(sessionId) !== thread || !answer.isConnected) return
            const shell = ctx.conversation.input.shell(sessionId)
            const at = shell.projection.detectText.length
            const span = { ...shell.actions.captureInsertion(), start: at, end: at }
            const added = shell.actions.insertText((at ? '\n\n' : '') + text, span)
            thread.notice = added ? '已追加到主线草稿' : '草稿正忙，请稍后重试'
            publish()
          }
        } else {
          const node = start.closest('[data-chat-node-key]')
          if (!node || node !== end.closest('[data-chat-node-key]')) return
          const model = ctx.uiConversation.binding(sessionId).target('chat').getSnapshot()?.nodes.get(node.dataset.chatNodeKey)
          const seq = model?.kind === 'user' ? model.data.seq : model?.data.finalNode?.seq
          if (!Number.isInteger(seq)) return
          actions.textContent = '问旁研'
          run = () => {
            if (!node.isConnected || active() !== sessionId) return
            open(sessionId, seq, text)
          }
        }
        const rect = range.getBoundingClientRect()
        actions.style.left = Math.max(4, Math.min(innerWidth - 100, rect.left)) + 'px'
        actions.style.top = Math.max(4, Math.min(innerHeight - 38, rect.bottom + 4)) + 'px'
        actions.hidden = false
        actions.onclick = () => { hide(); run(); sel.removeAllRanges() }
      }

      function open(sessionId, seq, quote, questionCard = false) {
        const target = ctx.sidebarRight.commandTarget(null)
        if (target?.sessionId !== sessionId) return
        const prev = threads.get(sessionId)
        if (prev?.seq !== seq || prev.quote !== quote) {
          prev?.abort?.abort()
          threads.set(sessionId, { id: crypto.randomUUID(), sessionId, seq, quote, questionCard,
            turns: [], draft: '', background: null, busy: false, notice: '' })
        }
        ctx.sidebarRight.openTabFromTarget(kind, target)
        publish()
        requestAnimationFrame(() => document.querySelector('.sidelens-panel textarea')?.focus())
      }

      async function send(thread, project = false) {
        const question = thread.draft.trim() || (project ? '请查项目，核实这段讨论。' : '')
        if (!question || thread.busy || active() !== thread.sessionId) return
        const abort = new AbortController()
        thread.abort = abort
        controllers.add(abort)
        const turns = thread.turns.filter(t => t.complete).map(({question, answer}) => ({question, answer}))
        const turn = { question, answer: '', complete: false }
        thread.turns.push(turn)
        Object.assign(thread, { busy: true, draft: '', notice: '' })
        publish()
        try {
          const response = await fetch('/api/sidelens/chat', { method: 'POST', signal: abort.signal,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: thread.sessionId, seq: thread.seq, quote: thread.quote,
              questionCard: thread.questionCard, background: thread.background, turns, question, project }) })
          if (!response.ok) throw new Error('宿主请求失败 (' + response.status + ')')
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
          let pending = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            const lines = (pending + value).split('\n')
            pending = lines.pop()
            for (const line of lines) {
              const frame = JSON.parse(line)
              if (frame.error) throw new Error(frame.error)
              if (frame.background) thread.background = frame.background
              if (frame.text) turn.answer += frame.text
              if (frame.done) turn.complete = true
              publish()
            }
          }
          if (!turn.complete) throw new Error('连接已中断')
        } catch (error) {
          thread.notice = error.message
          thread.draft ||= question
        } finally {
          controllers.delete(abort)
          thread.busy = false
          publish()
        }
      }

      function Panel({ sessionId }) {
        React.useSyncExternalStore(subscribe, () => version)
        const thread = threads.get(sessionId)
        const input = React.useRef(null)
        React.useEffect(() => { if (thread) input.current?.focus() }, [thread])
        if (!thread) return h('div', {className:'sidelens-panel'}, '选中主对话中的一句话，点击「问旁研」。')
        return h('div', {className:'sidelens-panel'},
          h('blockquote', null, thread.quote),
          h('section', null, thread.turns.map((t,i) => h('article', {key:i},
            h('strong', null, t.question), h('div', {'data-sidelens-answer':thread.id}, t.answer)))),
          h('div', {role:'status'}, thread.notice || (thread.busy ? '正在回答…' : '')),
          h('form', {onSubmit:e => { e.preventDefault(); void send(thread) }},
            h('textarea', {ref:input, 'aria-label':'旁研问题', placeholder:'针对引用追问…', value:thread.draft,
              onChange:e => { thread.draft = e.target.value; publish() }}),
            h('div', null,
              h('button', {type:'submit', disabled:thread.busy || !thread.draft.trim()}, '发送追问'),
              h('button', {type:'button', disabled:thread.busy, onClick:()=>void send(thread,true)}, '查项目'))))
      }
      function attachQuestionButtons() {
        for (const card of document.querySelectorAll('[data-question-key]')) {
          if (card.querySelector('.sidelens-question')) continue
          const button = document.createElement('button')
          button.className = 'sidelens-question'
          button.textContent = '带入旁研讨论'
          button.type = 'button'
          button.onclick = async () => {
            const sessionId = active()
            const prefix = 'question:'+sessionId+':'
            if (!sessionId) return
            const callId = card.dataset.questionKey.startsWith(prefix) ? card.dataset.questionKey.slice(prefix.length) : null
            const title = card.querySelector('header h2')?.textContent
            try {
              const res = await fetch('/api/sidelens/question',{method:'POST',headers:{'content-type':'application/json'},
                body:JSON.stringify({sessionId,callId,title})})
              if (!res.ok) throw Error()
              const result = await res.json()
              if (active() === sessionId && card.isConnected) open(sessionId,result.seq,result.quote,result.callId)
            } catch { button.textContent = '读取题目失败，点击重试' }
          }
          card.querySelector('header')?.append(button)
        }
      }
      const observer = new MutationObserver(records=>{
        if (records.some(r=>Array.from(r.addedNodes).some(n=>n.nodeType===1 &&
          (n.matches('[data-question-key]') || n.querySelector('[data-question-key]') || n.closest('[data-question-key]'))))) attachQuestionButtons()
      })
      observer.observe(document.body,{subtree:true,childList:true})
      attachQuestionButtons()
      document.addEventListener('selectionchange', selectionChanged)
      ctx.effect(() => () => {
        document.removeEventListener('selectionchange', selectionChanged)
        observer.disconnect()
        document.querySelectorAll('.sidelens-question').forEach(b=>b.remove())
        actions.remove(); style.remove()
        for (const abort of controllers) abort.abort()
      })
      ctx.effect(() => ctx.sidebarRightTabs.register({ id, kind, priority:'plugin', title:()=>'旁研' }))
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register({name:'sidebar.right.pane.tab', key:id}, Panel)))
    }
    return { inject:['sidebarRightTabs','sidebarRight','slots','conversation','uiConversation','sessions'], apply }
  }
})
