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

    // Persist only side-chat data. Main drafts, undo coordinates and request state stay in memory.
    function serialize(book) {
      if (!book.threads.length) return null
      return {
        selected: book.selected,
        threads: book.threads.map(({ id, seq, quote, questionCard, title, turns, draft, busy, background, updatedAt }) =>
          ({ id, seq, quote, questionCard, title, turns, background, updatedAt,
            draft: draft || (busy && !turns.at(-1).complete ? turns.at(-1).question : '') }))
      }
    }
    async function historyRequest(body, keepalive = false) {
      const response = await fetch('/api/sidelens/history', {
        method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body), keepalive
      })
      if (!response.ok) {
        const error = new Error(({
          409:'另一窗口已修改历史。请先复制未保存的内容，再刷新页面。',
          413:'本会话历史超过 8 MiB，请删除不需要的旁聊后重试。',
          404:'原会话已不可用。'
        })[response.status] || '本地历史暂时不可用。')
        error.status = response.status
        throw error
      }
      return response.json()
    }

    function apply(ctx) {
      const books = new Map()
      const listeners = new Set()
      const controllers = new Set()
      let version = 0
      function publish() { version++; for (const fn of listeners) fn() }
      function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }
      const active = () => ctx.sidebarRight.commandTarget(null)?.sessionId
      const selected = book => book?.threads.find(t => t.id === book.selected)
      const current = thread => thread && active() === thread.sessionId && selected(books.get(thread.sessionId)) === thread
      function load(sessionId) {
        let book = books.get(sessionId)
        if (book) return book.ready
        book = {sessionId, threads:[], loading:true, revision:null}
        books.set(sessionId,book)
        book.ready = historyRequest({sessionId}).then(({revision, history}) => {
          book.revision = revision
          if (history) {
            book.selected = history.selected
            book.threads = history.threads
            for (const thread of book.threads) thread.sessionId = sessionId
          }
        }).catch(e => { book.loadError = e.message }).finally(() => {
          book.loading = false
          publish()
        }).then(() => book)
        return book.ready
      }
      // One writer per session. Edits during a write are coalesced into the next revision.
      async function flush(book, keepalive = false) {
        clearTimeout(book.timer)
        if (book.saving || !book.dirty || book.conflict || book.loadError) return
        book.saving = true
        book.error = ''
        try {
          while (book.dirty) {
            book.dirty = false
            const {revision} = await historyRequest({
              sessionId: book.sessionId, revision: book.revision, history:serialize(book)
            }, keepalive)
            book.revision = revision
          }
        } catch (e) {
          book.error = e.message
          book.conflict = e.status === 409
          book.dirty = true
        } finally {
          book.saving = false
          publish()
        }
      }
      function save(book, debounce = false) {
        book.dirty = true
        clearTimeout(book.timer)
        if (debounce) book.timer = setTimeout(() => flush(book), 300)
        else void flush(book)
        publish()
      }
      function persist(thread, debounce = false) {
        const book = books.get(thread.sessionId)
        if (!book?.threads.includes(thread)) return
        thread.updatedAt = Date.now()
        save(book, debounce)
      }
      function flushPending() {
        for (const book of books.values()) if (book.dirty) void flush(book, true)
      }
      window.addEventListener('pagehide', flushPending)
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
          min-height:0;height:100%;padding:8px 14px 14px;gap:10px;overflow:auto;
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
        .sidelens-panel>form button[type=submit]::after {content:'↑';margin-left:7px;font-size:15px}
        .sidelens-panel form button:enabled:hover,.sidelens-action:hover,.sidelens-question:hover {
          background:#005f9e;color:white;
        }
        .sidelens-panel form button:disabled {cursor:default;opacity:.55}
        .sidelens-panel ::selection {background:#199ae947}
        .sidelens-bar,.sidelens-panel [role=status] {
          display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;
        }
        .sidelens-btn,.sidelens-resume {
          color:inherit;background:transparent;border:0;cursor:pointer;font:inherit;
          padding:6px 10px;border-radius:12px;transition:background .15s;
        }
        .sidelens-btn {
          font-size:13px;font-weight:500;display:inline-flex;gap:6px;align-items:center;justify-content:center;
        }
        .sidelens-btn:hover,.sidelens-resume:hover {background:var(--foam)}
        .sidelens-btn.primary,.sidelens-btn.danger {background:var(--sea);color:white;padding-inline:16px}
        .sidelens-btn.danger {background:#b63040}
        .sidelens-btn:is(.primary,.danger):hover {filter:brightness(.92)}
        .sidelens-panel :is(button,input):focus-visible {outline:2px solid #269be1;outline-offset:-2px}
        .sidelens-panel small {font-size:12px;color:color-mix(in srgb,var(--ink) 76%,transparent)}
        .sidelens-panel [role=alert],.sidelens-preview {
          padding:12px;border-radius:16px;background:var(--foam);font-size:13px;
        }
        .sidelens-panel .sidelens-preview {flex:none;border:1px solid var(--edge);display:grid;gap:8px}
        .sidelens-diff {
          max-height:19vh;overflow:auto;white-space:pre-wrap;user-select:text;
          background:var(--dsw-alias-bg-layer-1,#fff);padding:10px;border-radius:10px;
        }
        .sidelens-diff mark {color:var(--ink);background:#13a8fb36}
        .sidelens-confirm>div {display:flex;justify-content:flex-end;gap:8px;margin-top:10px}
        .sidelens-history {display:flex;flex-direction:column;gap:10px;flex:1;min-height:0}
        .sidelens-history input {
          width:100%;min-width:0;border-radius:14px;box-sizing:border-box;font:inherit;
          padding:8px 12px;background:transparent;color:inherit;border:1px solid var(--edge)
        }
        .sidelens-rows {overflow:auto;flex:1;scrollbar-width:thin}
        .sidelens-rows>[data-sidelens-thread] {
          display:flex;align-items:center;gap:2px;padding:4px;border-radius:16px;margin-bottom:5px;
        }
        .sidelens-rows>[aria-current=true] {background:var(--foam)}
        .sidelens-rows form {flex:1;min-width:0}
        .sidelens-rows .sidelens-btn {padding:8px}
        .sidelens-resume {display:grid;gap:2px;min-width:0;flex:1;text-align:left}
        .sidelens-resume>*,.sidelens-title {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .sidelens-resume>b,.sidelens-title {font-weight:600}
        .sidelens-resume>span {font-size:13px}
        .sidelens-panel:has(.sidelens-preview)>blockquote {max-height:10vh}
        .sidelens-panel:has(.sidelens-preview)>form {display:none}
        .sidelens-bar .sidelens-count {
          display:inline-block;padding:0 6px;background:var(--foam);border-radius:10px;font-size:12px;
        }
        .sidelens-bar .sidelens-btn {gap:6px}
        .sidelens-panel>.sidelens-bar {min-height:34px}
        .sidelens-panel [role=status]>.sidelens-btn {margin-left:auto;background:var(--foam)}
        .sidelens-panel [role=status]>.sidelens-btn:hover {background:var(--sea);color:white}
        @media (prefers-reduced-motion:reduce) {
          .sidelens-panel button,.sidelens-panel form {transition:none}
        }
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
          const book = books.get(sessionId)
          const thread = selected(book)
          if (!thread || answer.dataset.sidelensAnswer !== thread.id) return
          actions.textContent = '带回主线'
          run = () => {
            if (!current(thread) || !answer.isConnected || book.browsing) return
            preview(book, thread, text.replace(/[\uE100-\uE11D\uFFFC]/gu,''))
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
        const action = () => {
          if (actions.onclick !== action) return
          hide(); run(); sel.removeAllRanges()
        }
        actions.onclick = action
      }

      function preview(book, thread, text, changed = false) {
        if (!text.trim()) return
        const shell = ctx.conversation.input.shell(thread.sessionId)
        const { detectText, clipboardText } = shell.projection
        const start = detectText.length
        const separator = !start || clipboardText.endsWith('\n') ? '' : '\n'
        book.preview = { shell, text, before:clipboardText, suffix:separator + text, changed,
          span:{...shell.actions.captureInsertion(), start, end:start} }
        thread.notice = ''
        publish()
      }

      function append(book, thread, plan) {
        if (!current(thread) || book.browsing || book.preview !== plan) return
        const shell = ctx.conversation.input.shell(thread.sessionId)
        if (shell !== plan.shell || shell.actions.captureInsertion().draftRev !== plan.span.draftRev ||
            shell.projection.clipboardText !== plan.before) {
          preview(book, thread, plan.text, true)
          return
        }
        if (!shell.actions.insertText(plan.suffix, plan.span)) {
          thread.notice = '草稿正忙，请稍后重试'
        } else {
          book.preview = null
          const {draftRev} = shell.actions.captureInsertion()
          book.undo = {thread, shell, draftRev, start:plan.span.start, suffix:plan.suffix}
          thread.notice = '已追加到主线草稿'
        }
        publish()
      }

      function undo(book, record) {
        const {thread, shell, draftRev, start, suffix} = record
        if (!current(thread) || book.browsing || book.undo !== record) return
        const live = ctx.conversation.input.shell(thread.sessionId)
        if (live !== shell || live.actions.captureInsertion().draftRev !== draftRev ||
            live.projection.detectText.slice(start) !== suffix) {
          thread.notice = '主线草稿已变动，无法安全撤销'
        } else if (!live.actions.insertText('',{draftRev,start,end:start+suffix.length})) {
          thread.notice = '草稿正忙，请稍后重试'
          publish()
          return
        } else thread.notice = '已撤销上次追加'
        book.undo = null
        publish()
      }

      function activate(book, thread) {
        hide()
        book.preview = null
        book.browsing = false
        if (book.selected === thread.id) return publish()
        book.selected = thread.id
        save(book)
      }
      function createThread(book, seq, quote, questionCard) {
        const thread = { id:crypto.randomUUID(), sessionId:book.sessionId, seq, quote, questionCard,
          turns:[], draft:'', title:'', updatedAt:Date.now(), background:null }
        book.threads.unshift(thread)
        return thread
      }
      async function open(sessionId, seq, quote, questionCard = false) {
        const book = await load(sessionId)
        const target = ctx.sidebarRight.commandTarget(null)
        if (target?.sessionId !== sessionId) return
        const matches = t => t.seq === seq && t.quote === quote && t.questionCard === questionCard
        const thread = book.threads.find(t => t.id === book.selected && matches(t)) || book.threads.find(matches)
        activate(book, thread || createThread(book, seq, quote, questionCard))
        ctx.sidebarRight.openTabFromTarget(kind, target)
        requestAnimationFrame(() => {
          if (active() === sessionId) document.querySelector('.sidelens-panel textarea')?.focus()
        })
      }

      async function send(thread, project = false) {
        const question = thread.draft.trim() || (project ? '请查项目，核实这段讨论。' : '')
        if (!question || thread.busy || !current(thread)) return
        const abort = new AbortController()
        thread.abort = abort
        controllers.add(abort)
        const turns = thread.turns.filter(t => t.complete).map(({question, answer}) => ({question, answer}))
        const turn = { question, answer: '', complete: false, project }
        thread.turns.push(turn)
        Object.assign(thread, { busy: true, draft: '', notice: '' })
        persist(thread)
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
              if (frame.background && !thread.background) {
                thread.background = frame.background
                persist(thread)
              }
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
          persist(thread)
        }
      }

      const button = (label, onClick, attrs = {}) =>
        h('button', {type:'button', className:'sidelens-btn', onClick, ...attrs}, label)
      const icon = path => h('svg', {width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
        strokeWidth:1.8, strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:path}))
      const tool = (name, path, fn) => button(icon(path),fn,{'aria-label':name,title:name})

      function History({ book }) {
        const [query, search] = React.useState('')
        const [edit, setEdit] = React.useState(null)
        const [remove, setRemove] = React.useState(null)
        const keyword = query.trim().toLowerCase()
        const rows = book.threads.filter(t => !keyword ||
          [t.title,t.quote,t.draft].some(s => s.toLowerCase().includes(keyword)) ||
          t.turns.some(r => r.question.toLowerCase().includes(keyword) || r.answer.toLowerCase().includes(keyword)))
          .sort((a,b) => b.updatedAt-a.updatedAt)
        function discard() {
          if (active() !== book.sessionId || !book.browsing) return
          const deleted = book.threads.filter(t => remove === 'all' || t === remove)
          for (const t of deleted) t.abort?.abort()
          book.threads = book.threads.filter(t => !deleted.includes(t))
          if (deleted.includes(book.undo?.thread)) book.undo = null
          if (!selected(book)) book.selected = book.threads[0]?.id
          if (!book.threads.length) book.browsing = false
          setRemove(null)
          save(book)
        }
        return h('div',{className:'sidelens-history'},
          h('div',{className:'sidelens-bar'},
            button([h('span',{key:'arrow','aria-hidden':true},'‹'),'返回旁聊'],() => {book.browsing=false;publish()}),
            button('清空历史',()=>setRemove('all'))),
          h('input',{type:'search','aria-label':'搜索旁聊',placeholder:'搜索引用、提问和回答',value:query,
            onChange:e => search(e.target.value)}),
          remove && h('div',{role:'alert',className:'sidelens-confirm'},
            remove === 'all' ? '删除当前主会话的全部旁聊和未发问题？' :
              '删除这条旁聊和未发问题？「' + (remove.title || remove.quote).slice(0,40) + '」',
            h('div',null,button('取消',()=>setRemove(null)),button('确认删除',discard,{className:'sidelens-btn danger'}))),
          h('div',{className:'sidelens-rows'},!rows.length && '没有匹配的旁聊',
            rows.map(t => h('div', {key:t.id, 'data-sidelens-thread':t.id, 'aria-current':t.id === book.selected},
              edit === t ? h('form',{onSubmit:e=>{
                e.preventDefault()
                t.title = e.currentTarget.elements.titleText.value.trim()
                setEdit(null)
                save(book)
              }},
                h('input',{name:'titleText',autoFocus:true,'aria-label':'旁聊名称',maxLength:60,defaultValue:t.title,
                  placeholder:'留空使用引用原文'}),
                h('div',null,button('取消',()=>setEdit(null)),h('button',{type:'submit'},'保存名称')))
              : h(React.Fragment,null,
                button(h(React.Fragment,null,
                  h('b',null,t.title || t.quote),
                  h('span',null,t.title ? t.quote : t.draft || t.turns.at(-1)?.question || '还没有提问'),
                  h('small',null,[t.id === book.selected && '当前', t.busy ? '生成中' : t.draft ? '有草稿' : '',
                    t.turns.length+' 轮', new Date(t.updatedAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})]
                    .filter(Boolean).join(' · '))),
                ()=>activate(book,t),{className:'sidelens-resume'}),
                tool('重命名旁聊','M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4',()=>setEdit(t)),
                tool('删除旁聊','M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',()=>setRemove(t)))))),
          h('small',null,'历史保存在本机 DSH 中，仅显示当前主会话的旁聊。'))
      }

      function Preview({book, thread, plan}) {
        const cancel = () => {book.preview=null;publish()}
        return h('div',{className:'sidelens-preview',role:'region','aria-label':'回填预览',
          onKeyDown:e=>{if(e.key==='Escape'){e.stopPropagation();cancel()}}},
          h('div',{className:'sidelens-bar'}, h('b',null,'回填预览'), h('small',null,'仅追加，不发送')),
          plan.changed && h('div',{role:'alert'},'主线草稿已变动，预览已更新，请重新确认。'),
          h('div',{className:'sidelens-diff'},
            plan.before && h('span',null,plan.before.length > 180 ? '…'+plan.before.slice(-180) : plan.before),
            h('mark',null,plan.suffix)),
          h('div',{className:'sidelens-bar'},button('取消',cancel),
            thread.busy && button('停止生成',()=>thread.abort.abort()),
            button('确认追加',()=>append(book,thread,plan),{className:'sidelens-btn primary'})))
      }

      function Panel({ sessionId }) {
        React.useSyncExternalStore(subscribe, () => version)
        const book = books.get(sessionId)
        const thread = selected(book)
        React.useEffect(()=>{
          if (sessionId) void load(sessionId)
          return () => {
            const old = books.get(sessionId)
            if (old) {
              old.preview = null
              if (old.dirty) void flush(old)
            }
          }
        },[sessionId])
        const error = book?.loadError || book?.error
        return h('div', {className:'sidelens-panel',
          'data-saved':Boolean(book && !book.loading && !book.dirty && !book.saving && !error)},
          error && h('div',{role:'alert'},'历史未保存。',error,
            !book.loadError && !book.conflict && button('重试',()=>flush(book))),
          book?.loading ? '正在读取旁聊…' : !thread ? '选中主对话中的一句话，点击「问旁研」。'
            : book.browsing ? h(History,{key:sessionId,book}) : h(Chat,{key:thread.id,book,thread}))
      }
      function Chat({book, thread}) {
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
        const record = book.undo
        React.useEffect(() => {
          if (current(thread) && !book.preview && !document.activeElement?.isContentEditable) input.current?.focus()
        }, [thread])
        return h(React.Fragment,null,
          h('div',{className:'sidelens-bar'},
            button(h(React.Fragment,null,icon('M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2'),'旁聊历史',
              h('span',{className:'sidelens-count'},book.threads.length)),
              ()=>{ hide();book.preview=null;book.browsing=true;publish() },{'aria-label':'旁聊历史'}),
            !book.error && !book.loadError && h('small',null,book.dirty || book.saving ? '保存中…' : '已保存到本机'),
            button(h(React.Fragment,null,icon('M12 5v14M5 12h14'),'另开旁聊'),()=>{
              if (current(thread)) activate(book,createThread(book,thread.seq,thread.quote,thread.questionCard))
            },{title:'围绕同一引用开启独立讨论'})),
          thread.title && h('b',{className:'sidelens-title'},thread.title),
          h('blockquote', null, thread.quote),
          h('section', {ref:history, onScroll:e => {
            const list = e.currentTarget
            following.current = list.scrollHeight - list.scrollTop - list.clientHeight < 24
          }}, thread.turns.map((t,i) => h('article', {key:i},
            h('strong', null, t.question), h('div', {'data-sidelens-answer':thread.id},
              t.answer && h(MarkdownText, {text:t.answer, labels, streaming:thread.busy && t === last})),
              !t.complete && !(thread.busy && t === last) && h('small',null,'未完成 · 不参与后续追问')))),
          h('div', {role:'status'}, thread.notice || (thread.busy ? '正在回答…' : ''),
            record?.thread === thread && !book.preview && button('撤销追加',()=>undo(book,record))),
          book.preview && h(Preview,{book,thread,plan:book.preview}),
          h('form', {onSubmit:e => { e.preventDefault(); void send(thread) }},
            h('textarea', {ref:input, onKeyDown, 'aria-label':'旁研问题', placeholder:'针对引用追问…', value:thread.draft,
              onChange:e => { thread.draft = e.target.value; persist(thread,true) }}),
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
        window.removeEventListener('pagehide', flushPending)
        flushPending()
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
