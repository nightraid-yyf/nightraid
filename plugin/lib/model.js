/**
 * Definition model: defaults, normalization, and validation for agent, team,
 * and workflow graphs. Validation returns plain error strings so the same
 * messages reach the canvas, the HTTP API, and an agent tool.
 */

export const PORT_TYPES = ['text', 'json', 'number', 'list', 'context', 'image', 'file', 'dir', 'any']
/** A text model produces text; media only flows in from inputs and uploads. */
export const OUTPUT_PORT_TYPES = ['text', 'json', 'number', 'list', 'any']
export const NODE_TYPES = ['input', 'agent', 'team', 'tool', 'condition', 'output']
export const TEAM_PATTERNS = ['sequential', 'parallel', 'supervisor', 'debate']
export const OUTPUT_FORMATS = ['text', 'json']
export const RUN_MODES = ['agent', 'model']
export const CONDITION_KINDS = ['always', 'contains', 'not-contains', 'equals', 'not-equals', 'regex', 'json-path', 'number']
export const JSON_OPS = ['exists', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte']
export const NUMBER_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between']

const MAX_NAME = 80
const MAX_TEXT = 200000
export const MAX_GRAPH_NODES = 120

let counter = 0

/** Short unique id with a readable prefix, safe as a file name. */
export function createId(prefix) {
  counter = (counter + 1) % 100000
  const t = Date.now().toString(36)
  const r = Math.random().toString(36).slice(2, 6)
  return `${prefix}-${t}${counter.toString(36)}${r}`
}

/** Slug used as a definition id: lowercase ascii, digits, and dashes. */
export function slugify(input, fallback = 'item') {
  const text = typeof input === 'string' ? input : ''
  const ascii = text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/[\u4e00-\u9fa5]/g, (ch) => `u${ch.codePointAt(0).toString(16)}`)
    .slice(0, 60)
  return ascii || fallback
}

export function now() {
  return Date.now()
}

// ---------------------------------------------------------------- agent

export function emptyAgent(patch = {}) {
  return {
    id: '',
    name: '',
    description: '',
    goal: '',
    systemPrompt: '',
    instructions: '',
    inputs: [{ name: 'text', type: 'text', description: '上游输入', required: false }],
    outputs: [{ name: 'text', type: 'text', description: '模型输出' }],
    outputFormat: 'text',
    mode: 'agent',
    model: { provider: null, model: null, reasoningEffort: null, temperature: null, maxTokens: null },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}

/** Folder paths are slash-separated, trimmed, and never leading/trailing. */
export function normalizeFolder(value) {
  const raw = typeof value === 'string' ? value : ''
  return raw
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('/')
    .slice(0, 120)
}

export const TOOL_KINDS = ['python', 'binary', 'node']
export const TOOL_ARG_STYLES = ['args', 'stdin']

export function normalizeTool(input, previous) {
  const errors = []
  const src = isObject(input) ? input : {}
  const base = isObject(previous) ? previous : {}
  const tool = {
    id: cleanId(src.id) || cleanId(base.id) || '',
    name: str(src.name, base.name).trim(),
    description: str(src.description, base.description).trim(),
    folder: normalizeFolder(src.folder ?? base.folder),
    kind: TOOL_KINDS.includes(src.kind) ? src.kind : (base.kind || 'python'),
    path: str(src.path, base.path).trim(),
    interpreter: str(src.interpreter, base.interpreter).trim(),
    argStyle: TOOL_ARG_STYLES.includes(src.argStyle) ? src.argStyle : (base.argStyle || 'args'),
    cwd: str(src.cwd, base.cwd).trim(),
    timeoutMs: clampInt(src.timeoutMs ?? base.timeoutMs, 1000, 900000, 120000),
    inputs: normalizePorts(src.inputs ?? base.inputs, 'inputs', errors, { allowEmpty: true }),
    outputs: normalizePorts(src.outputs ?? base.outputs, 'outputs', errors, { allowEmpty: false, types: OUTPUT_PORT_TYPES }),
    createdAt: num(base.createdAt, 0),
    updatedAt: now(),
  }
  if (!tool.name) errors.push('name 不能为空')
  if (!tool.path) errors.push('path 不能为空:需要指向脚本或可执行文件')
  return { value: tool, errors }
}

export function normalizeAgent(input, previous) {
  const errors = []
  const src = isObject(input) ? input : {}
  const base = isObject(previous) ? previous : emptyAgent()
  const agent = {
    id: cleanId(src.id) || cleanId(base.id) || '',
    name: str(src.name, base.name).trim(),
    description: str(src.description, base.description).trim(),
    folder: normalizeFolder(src.folder ?? base.folder),
    goal: str(src.goal, base.goal),
    systemPrompt: str(src.systemPrompt, base.systemPrompt),
    instructions: str(src.instructions, base.instructions),
    inputs: normalizePorts(src.inputs ?? base.inputs, 'inputs', errors, { allowEmpty: true }),
    outputs: normalizePorts(src.outputs ?? base.outputs, 'outputs', errors, { allowEmpty: false, types: OUTPUT_PORT_TYPES }),
    outputFormat: OUTPUT_FORMATS.includes(src.outputFormat) ? src.outputFormat : (base.outputFormat || 'text'),
    mode: RUN_MODES.includes(src.mode) ? src.mode : (base.mode || 'agent'),
    model: normalizeModel(src.model ?? base.model, errors),
    createdAt: num(base.createdAt, 0),
    updatedAt: now(),
  }
  if (!agent.name) errors.push('name 不能为空')
  if (agent.name.length > MAX_NAME) errors.push(`name 超过 ${MAX_NAME} 字符`)
  if (agent.goal.length > MAX_TEXT || agent.systemPrompt.length > MAX_TEXT) errors.push('goal 或 systemPrompt 过长')
  if (agent.outputs.length === 0) errors.push('agent 至少需要一个输出端口')
  return { value: agent, errors }
}

// ---------------------------------------------------------------- team

export function emptyTeam(patch = {}) {
  return {
    id: '',
    name: '',
    description: '',
    goal: '',
    pattern: 'sequential',
    members: [],
    lead: '',
    rounds: 1,
    synthesis: 'lead',
    workflowId: '',
    inputs: [{ name: 'text', type: 'text', description: '任务输入', required: false }],
    outputs: [{ name: 'text', type: 'text', description: '汇总结果' }],
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}

export function normalizeTeam(input, previous) {
  const errors = []
  const src = isObject(input) ? input : {}
  const base = isObject(previous) ? previous : emptyTeam()
  const members = Array.isArray(src.members ?? base.members)
    ? (src.members ?? base.members).map((m) => String(m || '').trim()).filter(Boolean)
    : []
  const team = {
    id: cleanId(src.id) || cleanId(base.id) || '',
    name: str(src.name, base.name).trim(),
    description: str(src.description, base.description).trim(),
    folder: normalizeFolder(src.folder ?? base.folder),
    goal: str(src.goal, base.goal),
    pattern: TEAM_PATTERNS.includes(src.pattern) ? src.pattern : (base.pattern || 'sequential'),
    members: Array.from(new Set(members)),
    lead: str(src.lead, base.lead).trim(),
    rounds: clampInt(src.rounds ?? base.rounds, 1, 6, 1),
    synthesis: ['lead', 'concat', 'merge-json'].includes(src.synthesis) ? src.synthesis : (base.synthesis || 'lead'),
    mode: RUN_MODES.includes(src.mode) ? src.mode : (base.mode || 'agent'),
    workflowId: cleanId(src.workflowId ?? base.workflowId),
    inputs: normalizePorts(src.inputs ?? base.inputs, 'inputs', errors, { allowEmpty: true }),
    outputs: normalizePorts(src.outputs ?? base.outputs, 'outputs', errors, { allowEmpty: false, types: OUTPUT_PORT_TYPES }),
    createdAt: num(base.createdAt, 0),
    updatedAt: now(),
  }
  if (!team.name) errors.push('name 不能为空')
  if (!team.workflowId && team.members.length === 0) errors.push('team 至少需要一名成员,或绑定一个工作流')
  if (team.workflowId && team.workflowId === team.id) errors.push('team 不能引用自身')
  if (team.lead && !team.members.includes(team.lead)) errors.push(`lead "${team.lead}" 不在成员列表中`)
  if ((team.pattern === 'supervisor' || team.pattern === 'debate') && !team.lead && team.members.length > 1) {
    team.lead = team.members[team.members.length - 1]
  }
  return { value: team, errors }
}

// ---------------------------------------------------------------- workflow

export function emptyWorkflow(patch = {}) {
  return {
    id: '',
    name: '',
    description: '',
    version: 1,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}

export function emptyNode(type, patch = {}) {
  const id = createId(type)
  const base = { id, type, name: '', position: { x: 40, y: 40 } }
  switch (type) {
    case 'input':
      return { ...base, name: '输入', fields: [{ name: 'text', type: 'text', required: false, description: '' }], ...patch }
    case 'output':
      return {
        ...base,
        name: '输出',
        fields: [{ name: 'text', type: 'text', description: '' }],
        targetDir: '',
        naming: 'run',
        ...patch,
      }
    case 'agent':
      return { ...base, name: '', ref: '', overrides: { goal: '', systemPrompt: '', outputFormat: '' } , ...patch }
    case 'team':
      return { ...base, name: '', ref: '', overrides: { goal: '' }, ...patch }
    case 'condition':
      return { ...base, name: '条件', test: { kind: 'contains', value: '' }, ...patch }
    default:
      return { ...base, ...patch }
  }
}

export function emptyEdge(from, to, patch = {}) {
  return {
    id: createId('edge'),
    from: { node: from.node, port: from.port || '' },
    to: { node: to.node, port: to.port || '' },
    kind: 'data',
    condition: null,
    fork: false,
    rounds: 2,
    judge: '',
    ...patch,
  }
}

/**
 * Normalize a workflow without validating references. `resolve` supplies the
 * agent/team lookups used by `validateWorkflow`.
 */
export function normalizeWorkflow(input, previous) {
  const errors = []
  const src = isObject(input) ? input : {}
  const base = isObject(previous) ? previous : emptyWorkflow()
  const nodes = Array.isArray(src.nodes ?? base.nodes) ? (src.nodes ?? base.nodes).map((node) => normalizeNode(node, errors)) : []
  const edges = Array.isArray(src.edges ?? base.edges) ? (src.edges ?? base.edges).map((edge) => normalizeEdge(edge, errors)) : []
  const workflow = {
    id: cleanId(src.id) || cleanId(base.id) || '',
    name: str(src.name, base.name).trim(),
    description: str(src.description, base.description).trim(),
    version: clampInt(src.version ?? base.version, 1, 999, 1),
    nodes,
    edges,
    viewport: normalizeViewport(src.viewport ?? base.viewport),
    createdAt: num(base.createdAt, 0),
    updatedAt: now(),
  }
  if (!workflow.name) errors.push('workflow 名称不能为空')
  if (workflow.nodes.length > MAX_GRAPH_NODES) errors.push(`节点数超过上限 ${MAX_GRAPH_NODES}`)
  const ids = new Set()
  for (const node of workflow.nodes) {
    if (ids.has(node.id)) errors.push(`节点 id 重复: ${node.id}`)
    ids.add(node.id)
  }
  const edgeIds = new Set()
  for (const edge of workflow.edges) {
    if (edgeIds.has(edge.id)) errors.push(`边 id 重复: ${edge.id}`)
    edgeIds.add(edge.id)
  }
  return { value: workflow, errors }
}

export function normalizeNode(raw, errors) {
  const list = Array.isArray(errors) ? errors : []
  const src = isObject(raw) ? raw : {}
  const type = NODE_TYPES.includes(src.type) ? src.type : 'agent'
  if (src.type !== undefined && !NODE_TYPES.includes(src.type)) list.push(`未知节点类型: ${String(src.type)}`)
  const node = {
    id: cleanId(src.id) || createId(type),
    type,
    name: str(src.name, ''),
    position: {
      x: Math.round(num(src.position && src.position.x, 40)),
      y: Math.round(num(src.position && src.position.y, 40)),
    },
  }
  if (type === 'input' || type === 'output') {
    node.fields = normalizePorts(src.fields, 'fields', list, { allowEmpty: false, fallback: [{ name: 'text', type: 'text' }] })
    if (type === 'input') node.fields = node.fields.map((f) => ({ ...f, required: Boolean(f.required) }))
    if (type === 'output') {
      node.targetDir = str(src.targetDir, '').trim()
      node.naming = src.naming === 'fixed' ? 'fixed' : 'run'
    }
  } else if (type === 'tool') {
    node.ref = str(src.ref, '').trim()
    node.permission = str(src.permission, '').trim()
  } else if (type === 'agent' || type === 'team') {
    node.ref = str(src.ref, '').trim()
    const overrides = isObject(src.overrides) ? src.overrides : {}
    node.permission = str(src.permission, '').trim()
    node.overrides = {
      goal: str(overrides.goal, ''),
      systemPrompt: str(overrides.systemPrompt, ''),
      outputFormat: OUTPUT_FORMATS.includes(overrides.outputFormat) ? overrides.outputFormat : '',
    }
    if (type === 'team') delete node.overrides.systemPrompt
    if (type === 'team') delete node.overrides.outputFormat
  } else if (type === 'condition') {
    node.test = normalizeCondition(src.test, list)
  }
  return node
}

export function normalizeEdge(raw, errors) {
  const src = isObject(raw) ? raw : {}
  const from = isObject(src.from) ? src.from : {}
  const to = isObject(src.to) ? src.to : {}
  const kind = src.kind === 'interaction' ? 'interaction' : src.kind === 'message' ? 'message' : src.kind === 'retry' ? 'retry' : 'data'
  const relayed = kind === 'interaction' || kind === 'message'
  return {
    id: cleanId(src.id) || createId('edge'),
    from: { node: str(from.node, ''), port: relayed ? '' : str(from.port, '') },
    to: { node: str(to.node, ''), port: relayed ? '' : str(to.port, '') },
    kind,
    condition: relayed ? null : (src.condition ? normalizeCondition(src.condition, errors) : null),
    fork: relayed ? false : Boolean(src.fork),
    deliver: src.deliver === 'request' ? 'request' : 'output',
    passContext: Boolean(src.passContext),
    rounds: clampInt(src.rounds ?? (kind === 'retry' ? 2 : 2), 1, 6, 2),
    judge: cleanId(src.judge),
  }
}

export function normalizeCondition(raw, errors) {
  const list = Array.isArray(errors) ? errors : []
  const src = isObject(raw) ? raw : {}
  const kind = CONDITION_KINDS.includes(src.kind) ? src.kind : 'always'
  if (src.kind !== undefined && !CONDITION_KINDS.includes(src.kind)) list.push(`未知条件类型: ${String(src.kind)}`)
  const condition = { kind, value: str(src.value, '') }
  if (kind === 'regex') condition.flags = str(src.flags, 'i')
  if (kind === 'equals' || kind === 'not-equals') condition.ignoreCase = Boolean(src.ignoreCase)
  if (kind === 'json-path') {
    condition.path = str(src.path, '')
    condition.op = JSON_OPS.includes(src.op) ? src.op : 'eq'
    condition.value = src.value ?? ''
  }
  if (kind === 'number') {
    condition.op = NUMBER_OPS.includes(src.op) ? src.op : 'gt'
    const value = Number(src.value)
    const value2 = Number(src.value2)
    if (!Number.isFinite(value)) {
      list.push('数值条件需要一个数字比较值')
      condition.value = 0
    } else {
      condition.value = value
    }
    if (condition.op === 'between') {
      if (!Number.isFinite(value2)) {
        list.push('区间条件需要第二个数字')
        condition.value2 = condition.value
      } else {
        condition.value2 = value2
      }
    }
  }
  return condition
}

// ---------------------------------------------------------------- shared

export function normalizePorts(raw, label, errors, options = {}) {
  const allowEmpty = Boolean(options.allowEmpty)
  const allowedTypes = Array.isArray(options.types) ? options.types : PORT_TYPES
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const ports = []
  for (const item of list) {
    if (!isObject(item)) continue
    const name = str(item.name, '').trim()
    if (!name) {
      errors.push(`${label}: 端口名不能为空`)
      continue
    }
    if (seen.has(name)) {
      errors.push(`${label}: 端口名重复 "${name}"`)
      continue
    }
    seen.add(name)
    let type = PORT_TYPES.includes(item.type) ? item.type : 'text'
    if (!allowedTypes.includes(type)) {
      errors.push(`${label}: 端口「${name}」的类型 ${type} 不受支持(可用 ${allowedTypes.join(' / ')})`)
      type = 'text'
    }
    ports.push({
      name,
      type,
      description: str(item.description, ''),
      ...(label === 'inputs' || label === 'fields' ? { required: Boolean(item.required) } : {}),
    })
  }
  if (ports.length === 0) {
    if (options.fallback) return options.fallback.map((p) => ({ name: p.name, type: p.type, description: '', required: Boolean(p.required) }))
    if (!allowEmpty) errors.push(`${label}: 至少需要一个端口`)
  }
  return ports
}

export function normalizeModel(raw, errors) {
  const empty = { provider: null, model: null, reasoningEffort: null, temperature: null, maxTokens: null }
  if (!isObject(raw)) return empty
  const out = { ...empty }
  if (raw.provider) out.provider = String(raw.provider)
  if (raw.model) out.model = String(raw.model)
  if (raw.reasoningEffort) out.reasoningEffort = String(raw.reasoningEffort)
  if (raw.temperature !== null && raw.temperature !== undefined && raw.temperature !== '') {
    const t = Number(raw.temperature)
    if (!Number.isFinite(t) || t < 0 || t > 2) errors.push('temperature 需在 0..2')
    else out.temperature = t
  }
  if (raw.maxTokens !== null && raw.maxTokens !== undefined && raw.maxTokens !== '') {
    const m = Number(raw.maxTokens)
    if (!Number.isFinite(m) || m < 1) errors.push('maxTokens 需为正整数')
    else out.maxTokens = Math.round(m)
  }
  return out
}

function normalizeViewport(raw) {
  const src = isObject(raw) ? raw : {}
  return {
    x: num(src.x, 0),
    y: num(src.y, 0),
    zoom: Math.min(2.5, Math.max(0.2, num(src.zoom, 1))),
  }
}

export function cleanId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim().replace(/\.\./g, '').replace(/[/\\:*?"<>|\s]+/g, '-')
  return trimmed.slice(0, 80)
}

function str(value, fallback = '') {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return fallback
  return String(value)
}

function num(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Ports a workflow node exposes, derived from the referenced definition. */
export function nodePorts(node, resolveAgent, resolveTeam, resolveTool) {
  if (!node || typeof node !== 'object') return { inputs: [], outputs: [] }
  switch (node.type) {
    case 'input':
      return { inputs: [], outputs: (node.fields || []).map((f) => ({ name: f.name, type: f.type, description: f.description || '' })) }
    case 'output':
      return { inputs: (node.fields || []).map((f) => ({ name: f.name, type: f.type, description: f.description || '' })), outputs: [] }
    case 'agent': {
      const agent = resolveAgent(node.ref)
      return {
        inputs: (agent?.inputs || []).map((p) => ({ name: p.name, type: p.type, description: p.description || '' })),
        outputs: (agent?.outputs || []).map((p) => ({ name: p.name, type: p.type, description: p.description || '' })),
      }
    }
    case 'tool': {
      const tool = resolveTool ? resolveTool(node.ref) : null
      return {
        inputs: (tool?.inputs || []).map((p) => ({ name: p.name, type: p.type, description: p.description || '' })),
        outputs: (tool?.outputs || []).map((p) => ({ name: p.name, type: p.type, description: p.description || '' })),
      }
    }
    case 'team': {
      const team = resolveTeam(node.ref)
      return {
        inputs: (team?.inputs || []).map((p) => ({ name: p.name, type: p.type, description: p.description || '' })),
        outputs: (team?.outputs || []).map((p) => ({ name: p.name, type: p.type, description: p.description || '' })),
      }
    }
    case 'condition':
      return {
        inputs: [{ name: 'in', type: 'any', description: '待判定内容' }],
        outputs: [
          { name: 'pass', type: 'any', description: '条件成立时输出' },
          { name: 'fail', type: 'any', description: '条件不成立时输出' },
        ],
      }
    default:
      return { inputs: [], outputs: [] }
  }
}