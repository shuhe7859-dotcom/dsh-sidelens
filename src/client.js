window.__ModuleLoader__.load({
  id: 'dsh-sidelens',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { MarkdownText } = require('@deepseek-ai/dsh-client-ui-primitives')
    const labels = {
      code: { copyLabel:'复制', copiedLabel:'已复制',
        toolbarLabels:{codeLabel:'代码',wrapLabel:'自动换行',unwrapLabel:'取消换行'} },
      footnotes:'脚注'
    }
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
        .sidelens-panel,.sidelens-action,.sidelens-question {
          --sea:#0072bc;
          --foam:color-mix(in srgb,#39adff 11%,var(--dsw-alias-bg-layer-1,#fff));
          --ink:color-mix(in srgb,#138dde 25%,var(--dsw-alias-label-primary,#102e43));
          --edge:color-mix(in srgb,#1a97df 24%,transparent);
          font:14px/1.7 var(--dsw-font-family,system-ui);
        }
        .sidelens-panel {
          box-sizing:border-box;display:flex;flex-direction:column;
          min-height:0;height:100%;padding:14px 16px 16px;gap:14px;
          color:var(--ink);overflow-wrap:anywhere;
          background:linear-gradient(180deg,#47baff0b,transparent 35%,#47baff08);
        }
        .sidelens-panel > blockquote {
          margin:0;padding:12px 16px 12px 40px;position:relative;
          background:var(--foam);border:0;border-radius:16px;
          max-height:25vh;overflow:auto;white-space:pre-wrap;
        }
        .sidelens-panel > blockquote::before {
          content:'“';position:absolute;left:13px;top:9px;
          color:#2397df;font: bold 32px/1 Georgia,serif;
        }
        .sidelens-panel > section {flex:1;min-height:0;overflow:auto;scrollbar-width:thin}
        .sidelens-panel article {margin:4px 2px 24px;white-space:pre-wrap}
        .sidelens-panel article > strong {
          display:block;width:fit-content;max-width:88%;box-sizing:border-box;
          text-wrap:pretty;margin:0 0 16px auto;padding:10px 15px;font-weight:500;
          background:color-mix(in srgb,#1594ef 17%,var(--dsw-alias-bg-layer-1,#fff));
          color:var(--ink);border-radius:18px 18px 6px 18px;
        }
        .sidelens-panel [data-sidelens-answer] {white-space:normal;padding:0 6px;line-height:1.85;user-select:text}
        .sidelens-panel [role=status] {padding:0 6px;font-size:13px;color:var(--ink)}
        .sidelens-panel [role=status]:empty {display:none}
        .sidelens-panel form {
          display:grid;gap:8px;background:var(--dsw-alias-bg-layer-1,#fff);
          border:1px solid var(--edge);border-radius:21px;padding:12px;
          box-shadow:0 4px 18px #006caf0d;
          transition:border-color .16s,box-shadow .16s;
        }
        .sidelens-panel form:focus-within {
          border-color:#339fe6;box-shadow:0 0 0 3px #259ceb18,0 5px 20px #006caf0d;
        }
        .sidelens-panel textarea {
          resize:none;box-sizing:border-box;width:100%;min-height:60px;padding:2px 5px;
          background:transparent;color:inherit;caret-color:#168dd8;font:inherit;
          border:0;outline:none;box-shadow:none;
        }
        .sidelens-panel textarea::placeholder {color:color-mix(in srgb,var(--ink) 66%,transparent)}
        .sidelens-panel form>div {display:flex;gap:8px;justify-content:space-between;align-items:center}
        .sidelens-action,.sidelens-question,.sidelens-panel form button {
          cursor:pointer;border:0;border-radius:999px;padding:7px 15px;
          font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;
          background:var(--sea);color:white;transition:background .16s,box-shadow .16s;
        }
        .sidelens-action {position:fixed;z-index:10000;box-shadow:0 4px 14px #005c9333;padding-inline:12px}
        .sidelens-question,.sidelens-panel form button[type=button] {
          color:var(--ink);background:var(--foam);box-shadow:inset 0 0 0 1px var(--edge);
        }
        .sidelens-panel form button[type=submit] {order:1}
        .sidelens-panel form button[type=submit]::after {content:'↑';margin-left:7px;font-size:15px}
        .sidelens-panel form button:enabled:hover,.sidelens-action:hover,.sidelens-question:hover {
          background:#005f9e;color:white;
        }
        .sidelens-panel form button:disabled {cursor:default;opacity:.55}
        .sidelens-panel ::selection {background:#199ae947}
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
            const { detectText, clipboardText } = shell.projection
            const at = detectText.length
            const separator = !at || clipboardText.endsWith('\n') ? '' : '\n'
            const span = { ...shell.actions.captureInsertion(), start: at, end: at }
            const added = shell.actions.insertText(separator + text, span)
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
            abort.signal.throwIfAborted()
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
          thread.notice = abort.signal.aborted ? '已停止生成' : error.message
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
        const history = React.useRef(null)
        const following = React.useRef(true)
        const last = thread?.turns.at(-1)
        React.useLayoutEffect(() => {
          following.current = true
        }, [thread, last])
        React.useLayoutEffect(() => {
          const list = history.current
          if (list && following.current) list.scrollTop = list.scrollHeight
        }, [thread, last, last?.answer, thread?.busy])
        function onKeyDown(event) {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229) return
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) void send(thread)
        }
        React.useEffect(() => { if (thread) input.current?.focus() }, [thread])
        if (!thread) return h('div', {className:'sidelens-panel'}, '选中主对话中的一句话，点击「问旁研」。')
        return h('div', {className:'sidelens-panel'},
          h('blockquote', null, thread.quote),
          h('section', {ref:history, onScroll:e => {
            const list = e.currentTarget
            following.current = list.scrollHeight - list.scrollTop - list.clientHeight < 24
          }}, thread.turns.map((t,i) => h('article', {key:i},
            h('strong', null, t.question), h('div', {'data-sidelens-answer':thread.id},
              t.answer && h(MarkdownText, {text:t.answer, labels, streaming:thread.busy && t === last}))))),
          h('div', {role:'status'}, thread.notice || (thread.busy ? '正在回答…' : '')),
          h('form', {onSubmit:e => { e.preventDefault(); void send(thread) }},
            h('textarea', {ref:input, onKeyDown, 'aria-label':'旁研问题', placeholder:'针对引用追问…', value:thread.draft,
              onChange:e => { thread.draft = e.target.value; publish() }}),
            h('div', null,
              thread.busy
                ? h('button', {key:'stop', type:'button', onClick:event => {
                    event.preventDefault()
                    thread.abort.abort()
                  }}, '停止生成')
                : h('button', {type:'submit', disabled:!thread.draft.trim()}, '发送追问'),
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
