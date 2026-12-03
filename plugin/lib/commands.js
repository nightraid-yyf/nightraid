/**
 * Human command: run an orchestration workflow from the conversation.
 *
 * `/orchestrator <工作流> <内容>` treats the rest of the composer line as the
 * workflow's first required input (or a JSON object for multi-input graphs),
 * waits for the run, and reports the result in the chat.
 */
const NAMES = ['orchestrator', 'nightraid', 'nr']
const MENU_TTL_MS = 15 * 60 * 1000
/** sessionId -> the numbering most recently shown, so a numeric pick resolves. */
const menus = new Map()
const MAX_TEXT = 200000

export function registerCommands(ctx, { ops, settings }) {
  const disposers = NAMES.map((name) => ctx.commands.register({
    name,
    description: '运行编排器里的工作流,把输入框的内容当作该工作流的输入。',
    input: { hint: '<工作流 ID 或名称> <输入内容>,或 list' },
    recordInput: true,
    handler: (invocation) => handle(invocation, { ops, settings, ctx }),
  }))
  return () => {
    for (const dispose of disposers) dispose()
  }
}

async function handle(invocation, { ops, settings, ctx }) {
  const line = String(invocation.rawInput || '').trim()
  const state = await ops.state()
  const workflows = state.workflows || []
  const sessionId = invocation.agent && invocation.agent.id ? invocation.agent.id : 'unknown'

  if (workflows.length === 0) {
    return { kind: 'error', text: '还没有工作流。先打开编排器创建一张图,再回来运行。' }
  }
  if (!line || line === 'list' || line === 'ls') {
    return { kind: 'success', text: showMenu(sessionId, workflows) }
  }

  // A number picks one of the workflows we just listed.
  const firstToken = line.split(/\s+/)[0]
  const pickedId = resolveByNumber(sessionId, firstToken)
  const parsed = parseLine(line, workflows, pickedId)
  if (parsed.error) {
    rememberMenu(sessionId, workflows)
    return { kind: 'error', text: parsed.error }
  }
  if (parsed.text) return { kind: 'success', text: parsed.text }

  const { workflow, inputs } = parsed
  if (workflow) rememberMenu(sessionId, workflows)
  const outcome = await executeWorkflowInChat({
    ops,
    ctx,
    agent: invocation.agent,
    workflow,
    inputs,
    defaults: state.defaults,
    timeoutMs: settings.commandTimeoutMs,
    signal: invocation.signal,
  })
  if (outcome.error) return { kind: 'error', text: outcome.error }
  if (outcome.appended) {
    // The transcript already carries the reply; the command only leaves a
    // small receipt so the run is attributable.
    return { kind: 'success', text: `已运行「${outcome.name}」`, sourceEventSeq: outcome.appended }
  }
  return { kind: 'success', text: outcome.reply }
}

function parseLine(line, workflows, forcedId) {
  const match = line.match(/^(\S+)\s*(.*)$/)
  const token = match ? match[1] : line
  const payload = match ? match[2].trim() : ''
  // A workflow name may contain spaces, so the longest known name or id that
  // prefixes the line wins before single-token matching: `/nr 我的工作流 内容`
  // and `/nr wf_123 内容` both resolve.
  const prefixed = matchWorkflowPrefix(line, workflows)
  if (prefixed !== null) {
    const rest = line.slice(prefixed.length).trim()
    const built = buildInputs(prefixed.workflow, rest)
    if (built.error) return built
    return { workflow: prefixed.workflow, inputs: built.inputs }
  }
  let workflow = forcedId ? workflows.find((item) => item.id === forcedId) : findWorkflow(workflows, token)
  let inputText = payload
  if (!workflow && !forcedId && workflows.length === 1) {
    // Only one workflow exists: the whole line is its input.
    workflow = workflows[0]
    inputText = line
  }
  if (!workflow) {
    return { error: `找不到工作流「${token}」。请从下面的编号里选一个:\n\n${showMenu(null, workflows)}` }
  }
  const built = buildInputs(workflow, inputText)
  if (built.error) return built
  return { workflow, inputs: built.inputs }
}

/** Longest workflow name or id that prefixes one line; null when none does. */
function matchWorkflowPrefix(line, workflows) {
  const lower = line.toLowerCase()
  let best = null
  for (const workflow of workflows) {
    for (const candidate of [String(workflow.name || ''), String(workflow.id || '')]) {
      if (candidate === '') continue
      const needle = candidate.toLowerCase()
      if (lower !== needle && !lower.startsWith(needle + ' ') && !lower.startsWith(needle + '\t')) continue
      if (best === null || candidate.length > best.length) best = { workflow, length: candidate.length, label: candidate }
    }
  }
  if (best === null) return null
  return { workflow: best.workflow, length: best.length, label: best.label }
}

function findWorkflow(workflows, token) {
  const needle = token.toLowerCase()
  return workflows.find((workflow) => workflow.id.toLowerCase() === needle)
    || workflows.find((workflow) => String(workflow.name || '').toLowerCase() === needle)
    || workflows.find((workflow) => String(workflow.id).toLowerCase().startsWith(needle))
    || null
}

function buildInputs(workflow, payload) {
  const fields = []
  for (const node of workflow.nodes || []) {
    if (node.type !== 'input') continue
    for (const field of node.fields || []) fields.push(field)
  }
  if (payload.startsWith('{')) {
    try {
      const parsed = JSON.parse(payload)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { inputs: parsed }
    } catch {
      return { error: '输入看起来是 JSON,但解析失败。' }
    }
  }
  if (fields.length === 0) return { inputs: {} }
  const required = fields.filter((field) => field.required)
  if (required.length > 1) {
    const keys = required.map((field) => `"${field.name}"`).join(', ')
    return { error: `这张图需要多个必填输入(${keys}),请用 JSON 传入,例如:{"${required[0].name}":"..."}` }
  }
  const target = required[0] || fields[0]
  if (!payload) {
    return { error: `请提供「${target.name}」的内容,例如:/orchestrator ${workflow.name} 要处理的内容` }
  }
  const value = coerce(target, payload)
  if (value === null) {
    return { error: `输入「${target.name}」需要数字,收到: ${payload.slice(0, 40)}` }
  }
  return { inputs: { [target.name]: value } }
}

function coerce(field, payload) {
  if (field.type === 'number') {
    const value = Number(payload)
    return Number.isFinite(value) ? value : null
  }
  if (field.type === 'list') {
    const trimmed = payload.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) return parsed
      } catch {
        // fall through to line splitting
      }
    }
    return trimmed.split('\n').map((line) => line.trim()).filter(Boolean)
  }
  if (field.type === 'file' || field.type === 'image') {
    return { kind: field.type, path: payload, name: payload.split(/[\\/]/).pop() || payload, mediaType: '', bytes: 0 }
  }
  if (field.type === 'dir') {
    return { kind: 'dir', path: payload, name: payload.split(/[\\/]/).filter(Boolean).pop() || payload, mediaType: 'inode/directory', bytes: 0 }
  }
  return payload
}

function waitForRun(ops, runId, signal, timeoutMs) {
  const limit = Math.max(5000, Number(timeoutMs) || 300000)
  const deadline = Date.now() + limit
  return new Promise((resolve) => {
    const tick = async () => {
      let run = null
      try {
        run = await ops.runStatus(runId)
      } catch {
        resolve(null)
        return
      }
      if (run.status !== 'running') {
        resolve(run)
        return
      }
      if (signal && signal.aborted) {
        resolve(run)
        return
      }
      if (Date.now() > deadline) {
        resolve(null)
        return
      }
      setTimeout(tick, 700)
    }
    tick()
  })
}

/**
 * Run one workflow and put its reply in the session, shared by the slash
 * command and the composer control.
 */
export async function executeWorkflowInChat({ ops, ctx, agent, workflow, inputs, defaults, timeoutMs, signal }) {
  let run
  try {
    run = await ops.run(workflow.id, inputs || {})
  } catch (error) {
    return { error: `启动失败: ${error.message}` }
  }
  const settled = await waitForRun(ops, run.id, signal, timeoutMs)
  if (!settled) {
    try {
      await ops.cancel(run.id)
    } catch {
      // ignore
    }
    return { error: '运行超时,已在编排器里取消。', runId: run.id }
  }
  if (settled.status === 'cancelled') {
    return { error: '运行已取消。', runId: run.id }
  }
  const reply = summarize(settled)
  const appended = appendChatReply(ctx, agent, reply, defaults)
  return {
    runId: run.id,
    status: settled.status,
    name: settled.workflowName || settled.workflowId,
    reply,
    appended,
  }
}

/** Map free text onto a workflow's input fields (JSON for multi-input graphs). */
export function workflowInputs(workflow, payload) {
  const built = buildInputs(workflow, String(payload || '').trim())
  return built
}

function attribution(run) {
  const elapsed = run.endedAt && run.startedAt ? ((run.endedAt - run.startedAt) / 1000).toFixed(1) : '—'
  const failed = Object.values(run.nodes || {}).filter((node) => node.status === 'failed').length
  return `_${run.workflowName || run.workflowId} · ${statusLabel(run.status)} · ${elapsed}s`
    + `${failed ? ` · ${failed} 个节点失败` : ''}_`
}

/**
 * Append the result as a real assistant message in a synthetic turn, so it
 * reads — and is remembered — like a normal reply. Returns the new event's seq,
 * or null when the session is unavailable or a turn is still open.
 */
function appendChatReply(ctx, agent, text, defaults) {
  if (!ctx || !agent || !text || typeof ctx.get !== 'function') return null
  const sessions = ctx.get('sessions')
  if (!sessions || typeof sessions.get !== 'function') return null
  let session
  try {
    session = sessions.get(agent.id)
  } catch {
    return null
  }
  if (!session || typeof session.append !== 'function' || typeof session.ownEvents !== 'function') return null

  try {
    const events = session.ownEvents()
    let lastTurn = 0
    let insideTurn = false
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event.type === 'turn/start') {
        insideTurn = true
        lastTurn = Math.max(lastTurn, Number(event.data && event.data.turn) || 0)
        break
      }
      if (event.type === 'turn/end') {
        lastTurn = Math.max(lastTurn, Number(event.data && event.data.turn) || 0)
        break
      }
    }
    if (insideTurn) return null

    const turn = lastTurn + 1
    const provider = (defaults && defaults.provider) || 'nightraid'
    const model = (defaults && defaults.model) || 'orchestrator'
    session.append('turn/start', { turn })
    session.append('step/start', { turn, step: 1 })
    const message = session.append('assistant/message', {
      turn,
      step: 1,
      message: {
        role: 'assistant',
        id: `msg-nightraid-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        content: [{ type: 'text', text }],
        source: { kind: 'model', provider, model },
      },
      stream: [],
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
    return message.seq
  } catch {
    return null
  }
}

/**
 * Render a finished run the way a normal reply reads: the workflow's output
 * first and unmodified, with only a small attribution line underneath.
 */
function summarize(run) {
  const blocks = []
  const failedNodes = Object.values(run.nodes || {}).filter((node) => node.status === 'failed')

  if (run.status === 'failed') {
    blocks.push(`**${run.workflowName || run.workflowId} 运行失败**`)
    for (const node of failedNodes.slice(0, 3)) {
      blocks.push(`- ${node.name || node.id}:${String(node.error || '').slice(0, 300)}`)
    }
  }

  const body = outputBody(run.outputs)
  if (body) blocks.push(body)

  if (Array.isArray(run.files) && run.files.length > 0) {
    blocks.push(['**已写出文件**', ...run.files.slice(0, 10).map((file) => `- ${file.path}`)].join('\n'))
  }

  blocks.push(attribution(run))
  return blocks.filter(Boolean).join('\n\n')
}

/** Output text goes out verbatim; other ports are rendered next to it. */
function outputBody(outputs) {
  if (!outputs || typeof outputs !== 'object') return ''
  const blocks = []
  const seen = new Set()
  const hasPlainText = typeof outputs.text === 'string' && outputs.text.trim()
  if (hasPlainText) {
    const text = outputs.text.trim()
    seen.add(text)
    blocks.push(clip(text, 8000))
  }
  for (const [name, value] of Object.entries(outputs)) {
    if (name === 'text' && hasPlainText) continue
    if (value === undefined || value === null || value === '') continue
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const fields = Object.entries(value)
      if (fields.length === 1 && typeof fields[0][1] === 'string') {
        // A single text field mirrors the top-level text when the workflow has
        // one output node; echo it once.
        const text = fields[0][1].trim()
        if (!text || seen.has(text)) continue
        seen.add(text)
        blocks.push(clip(text, 8000))
        continue
      }
      if (fields.length === 0) continue
      blocks.push(`**${name}**\n\n${fields.map(([field, fieldValue]) => renderField(field, fieldValue)).filter(Boolean).join('\n\n')}`)
      continue
    }
    blocks.push(`**${name}**\n\n${renderValue(value)}`)
  }
  return blocks.filter(Boolean).join('\n\n')
}

function renderField(name, value) {
  const rendered = renderValue(value)
  return rendered ? `**${name}**:${rendered}` : ''
}

function renderValue(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return clip(value.trim(), 4000)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object') {
    if (value.kind === 'image' || value.kind === 'file') return `📎 ${value.name || value.path || ''}`
    if (value.kind === 'dir') return `📁 ${value.name || value.path || ''}`
    try {
      return `\`\`\`json\n${clip(JSON.stringify(value, null, 2), 3000)}\n\`\`\``
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function rememberMenu(sessionId, workflows) {
  if (!sessionId) return
  menus.set(sessionId, { ids: workflows.slice(0, 20).map((workflow) => workflow.id), at: Date.now() })
}

/** Numbered picker, so a run does not require typing a workflow name. */
function showMenu(sessionId, workflows) {
  const visible = workflows.slice(0, 20)
  rememberMenu(sessionId, visible)
  const lines = visible.map((workflow, index) => {
    const inputs = []
    for (const node of workflow.nodes || []) {
      if (node.type !== 'input') continue
      for (const field of node.fields || []) inputs.push(field.name + (field.required ? '*' : ''))
    }
    return (index + 1) + '. ' + workflow.name + (inputs.length ? ' · 输入:' + inputs.join(', ') : '')
  })
  return [
    '请选择一个工作流,然后回复 `/orchestrator <编号> <输入内容>`:',
    '',
    ...lines,
  ].join('\n')
}

function resolveByNumber(sessionId, token) {
  if (!/^[0-9]+$/.test(token)) return null
  const menu = menus.get(sessionId)
  if (!menu || Date.now() - menu.at > MENU_TTL_MS) return null
  return menu.ids[Number(token) - 1] || null
}
function statusLabel(status) {
  return { succeeded: '成功', failed: '失败', cancelled: '已取消', running: '运行中' }[status] || status
}

function clip(text, limit) {
  const value = String(text || '')
  return value.length > limit ? `${value.slice(0, limit)}\n…(已截断)` : value
}