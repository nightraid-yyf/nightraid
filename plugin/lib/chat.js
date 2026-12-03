/**
 * Armed chat mode.
 *
 * When a session picks a workflow in the composer, that session's model calls
 * are answered by the workflow instead: the `llm/stream` waterfall runs the
 * graph with the user's message and yields its output as the assistant stream.
 * The reply therefore belongs to the real turn — it is recorded like any other
 * answer and is not replaced by the next turn.
 */
const CHUNK = 160

export function createArmedStore() {
  return new Map()
}

export function registerArmedChat(ctx, { ops, armed, settings }) {
  // Guards against our own workflow calls re-entering the hook.
  const guard = { depth: 0 }

  const handler = (options, next) => {
    if (guard.depth > 0) return next()
    const agents = ctx.get ? ctx.get('agents') : null
    let agent = null
    try {
      agent = agents && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : null
    } catch {
      agent = null
    }
    const workflowId = agent ? armed.get(String(agent.id)) : ''
    if (!workflowId) return next()
    // Only the agent loop sends tool schemas; title/compaction one-shots do not.
    if (!options || !Array.isArray(options.tools) || options.tools.length === 0) return next()
    const input = lastUserText(options.messages)
    if (!input) return next()
    return runAsStream({ ctx, ops, settings, workflowId, input, guard, messages: options.messages })
  }

  return ctx.on('llm/stream', handler)
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return ''
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'user') continue
    const blocks = Array.isArray(message.content) ? message.content : []
    const text = blocks
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text) return text
  }
  return ''
}

/** The first context-typed input field of a workflow, if any. */
function contextFieldOf(workflow) {
  for (const node of workflow.nodes || []) {
    if (node.type !== 'input') continue
    for (const field of node.fields || []) {
      if (field.type === 'context') return field
    }
  }
  return null
}

/** Render the conversation before the current message as plain context. */
function conversationContext(messages) {
  if (!Array.isArray(messages)) return ''
  const lines = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (!message || message.role === 'system') continue
    if (message.role === 'user' && index === lastUserIndex(messages)) continue
    const text = (Array.isArray(message.content) ? message.content : [])
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (!text) continue
    const who = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : String(message.role)
    lines.push(`${who}:${text}`)
  }
  return lines.slice(-12).join('\n\n').slice(-6000)
}

function lastUserIndex(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index] && messages[index].role === 'user') return index
  }
  return -1
}

async function* runAsStream({ ops, settings, workflowId, input, guard, messages }) {
  let reply
  guard.depth += 1
  try {
    const workflow = ops.get('workflow', workflowId)
    const inputs = workflowInputs(workflow, input)
    if (inputs.error) throw new Error(inputs.error)
    // A context port receives the conversation so far, so solver nodes know
    // what the question is really about.
    const contextField = contextFieldOf(workflow)
    if (contextField && !inputs.inputs[contextField.name]) {
      const history = conversationContext(messages)
      if (history) inputs.inputs[contextField.name] = history
    }
    const run = await ops.run(workflow.id, inputs.inputs)
    const settled = await waitFor(ops, run.id, settings && settings.commandTimeoutMs)
    if (!settled) {
      await ops.cancel(run.id).catch(() => {})
      reply = `运行超时,已在编排器里取消。(${workflow.name})`
    } else if (settled.status === 'cancelled') {
      reply = `运行已取消。(${workflow.name})`
    } else {
      reply = summary(settled)
    }
  } catch (error) {
    reply = `编排运行失败:${error && error.message ? error.message : String(error)}`
  } finally {
    guard.depth -= 1
  }

  const text = String(reply || '').trim() || '(没有输出)'
  yield { type: 'block-start', index: 0, blockType: 'text' }
  for (let at = 0; at < text.length; at += CHUNK) {
    yield { type: 'text-delta', index: 0, text: text.slice(at, at + CHUNK) }
  }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function summary(run) {
  const nodes = Object.values(run.nodes || {})
  const failed = nodes.filter((node) => node.status === 'failed')
  const parts = []
  if (run.status === 'failed') {
    parts.push(`**${run.workflowName || run.workflowId} 运行失败**`)
    for (const node of failed.slice(0, 3)) {
      parts.push(`- ${node.name || node.id}:${String(node.error || '').slice(0, 300)}`)
    }
    parts.push('')
  }
  const body = renderOutputs(run.outputs)
  if (body) parts.push(body)
  if (Array.isArray(run.files) && run.files.length > 0) {
    parts.push(['**已写出文件**', ...run.files.slice(0, 10).map((file) => `- ${file.path}`)].join('\n'))
  }
  const elapsed = run.endedAt && run.startedAt ? ((run.endedAt - run.startedAt) / 1000).toFixed(1) : '—'
  parts.push(`_${run.workflowName || run.workflowId} · ${run.status === 'succeeded' ? '成功' : run.status} · ${elapsed}s_`)
  return parts.filter(Boolean).join('\n\n')
}

function renderOutputs(outputs) {
  if (!outputs || typeof outputs !== 'object') return ''
  const blocks = []
  const seen = new Set()
  if (typeof outputs.text === 'string' && outputs.text.trim()) {
    const text = outputs.text.trim()
    seen.add(text)
    blocks.push(text)
  }
  for (const [name, value] of Object.entries(outputs)) {
    if (name === 'text') continue
    if (value === undefined || value === null || value === '') continue
    if (typeof value === 'string') {
      if (!seen.has(value.trim())) blocks.push(value.trim())
      continue
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      blocks.push(`**${name}**:${value}`)
      continue
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
      const fields = Object.entries(value)
      if (fields.length === 1 && typeof fields[0][1] === 'string') {
        const text = fields[0][1].trim()
        if (!seen.has(text)) blocks.push(text)
        continue
      }
      blocks.push(`**${name}**\n\n${fields.map(([key, field]) => `**${key}**:${typeof field === 'string' ? field : JSON.stringify(field)}`).join('\n\n')}`)
      continue
    }
    blocks.push('```json\n' + JSON.stringify(value, null, 2) + '\n```')
  }
  return blocks.filter(Boolean).join('\n\n')
}

function waitFor(ops, runId, timeoutMs) {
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
      if (!run || run.status !== 'running') {
        resolve(run)
        return
      }
      if (Date.now() > deadline) {
        resolve(null)
        return
      }
      setTimeout(tick, 500)
    }
    tick()
  })
}

/** Text mapped onto a workflow's input fields (mirrors the slash command). */
function workflowInputs(workflow, payload) {
  const fields = []
  for (const node of workflow.nodes || []) {
    if (node.type !== 'input') continue
    for (const field of node.fields || []) fields.push(field)
  }
  const text = String(payload || '').trim()
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { inputs: parsed }
    } catch {
      return { error: '输入看起来是 JSON,但解析失败。' }
    }
  }
  if (fields.length === 0) return { inputs: {} }
  const required = fields.filter((field) => field.required)
  if (required.length > 1) {
    return { error: `这张图需要多个必填输入(${required.map((field) => field.name).join(', ')}),请改用 JSON 传入。` }
  }
  const target = required[0] || fields[0]
  if (!text) return { error: `请提供「${target.name}」的内容。` }
  if (target.type === 'number') {
    const value = Number(text)
    return Number.isFinite(value) ? { inputs: { [target.name]: value } } : { error: `输入「${target.name}」需要数字。` }
  }
  if (target.type === 'list') {
    return { inputs: { [target.name]: text.split('\n').map((line) => line.trim()).filter(Boolean) } }
  }
  return { inputs: { [target.name]: text } }
}