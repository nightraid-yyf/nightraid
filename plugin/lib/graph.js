/**
 * Graph algorithms and declarative condition evaluation.
 *
 * Conditions are intentionally data, not code: an edge is taken when the
 * source port produced a value AND the edge's condition accepts that value.
 * No user-supplied expression is ever evaluated as JavaScript.
 */
import { nodePorts } from './model.js'

/** Resolve the inputs/outputs of every node in a workflow. */
export function resolvePorts(workflow, resolveAgent, resolveTeam) {
  const map = new Map()
  for (const node of workflow.nodes) {
    map.set(node.id, nodePorts(node, resolveAgent, resolveTeam))
  }
  return map
}

/**
 * Validate structure, references, and edge bindings.
 * Returns string errors; an empty array means the graph can run.
 *
 * `options.strict` (default true) is the run-time contract: an unbound agent
 * or team node is an error. Saving a graph in progress uses `strict: false`,
 * so a half-wired canvas can still be stored without losing work.
 */
export function validateWorkflow(workflow, resolveAgent, resolveTeam, options = {}) {
  const strict = options.strict !== false
  const errors = []
  const nodes = new Map(workflow.nodes.map((n) => [n.id, n]))
  const ports = resolvePorts(workflow, resolveAgent, resolveTeam)

  for (const node of workflow.nodes) {
    if (!strict) continue
    if ((node.type === 'agent' || node.type === 'team') && !node.ref) {
      errors.push(`节点「${node.name || node.id}」未绑定 ${node.type === 'agent' ? 'agent' : 'team'} 定义`)
    }
    if (node.type === 'agent' && node.ref && !resolveAgent(node.ref)) {
      errors.push(`节点「${node.name || node.id}」引用了不存在的 agent "${node.ref}"`)
    }
    if (node.type === 'team' && node.ref && !resolveTeam(node.ref)) {
      errors.push(`节点「${node.name || node.id}」引用了不存在的 team "${node.ref}"`)
    }
  }

  const bound = new Map()
  for (const edge of workflow.edges) {
    const fromNode = nodes.get(edge.from.node)
    const toNode = nodes.get(edge.to.node)
    if (!fromNode) {
      errors.push(`边 ${edge.id}: 起点节点不存在 (${edge.from.node})`)
      continue
    }
    if (!toNode) {
      errors.push(`边 ${edge.id}: 终点节点不存在 (${edge.to.node})`)
      continue
    }
    if (edge.kind === 'interaction') {
      // Interaction edges form a council, not a data path: they carry no ports
      // and never create a dependency cycle.
      const agentLike = (node) => node.type === 'agent' || node.type === 'team'
      if (!agentLike(fromNode) || !agentLike(toNode)) {
        errors.push(`交互边 ${edge.id}: 只能连接 agent 或 team 节点`)
      }
      if (edge.from.node === edge.to.node) errors.push(`交互边 ${edge.id}: 不允许自连`)
      continue
    }
    if (edge.kind === 'retry') {
      // A retry edge is a bounded back edge: the scheduler re-runs its target
      // when the source finishes and the condition holds.
      if (edge.from.node === edge.to.node) errors.push(`重试回边 ${edge.id}: 不允许自连`)
      continue
    }
    if (edge.kind === 'message') {
      const agentLike = (node) => node.type === 'agent' || node.type === 'team'
      if (!agentLike(fromNode) || !agentLike(toNode)) {
        errors.push(`消息边 ${edge.id}: 只能连接 agent 或 team 节点`)
      }
      if (edge.from.node === edge.to.node) errors.push(`消息边 ${edge.id}: 不允许自连`)
      continue
    }
    const fromPorts = ports.get(fromNode.id).outputs.map((p) => p.name)
    const toPorts = ports.get(toNode.id).inputs.map((p) => p.name)
    if (edge.from.port && fromPorts.length > 0 && !fromPorts.includes(edge.from.port)) {
      errors.push(`边 ${edge.id}: 「${fromNode.name || fromNode.id}」没有输出端口 "${edge.from.port}"`)
    }
    if (edge.to.port && toPorts.length > 0 && !toPorts.includes(edge.to.port)) {
      errors.push(`边 ${edge.id}: 「${toNode.name || toNode.id}」没有输入端口 "${edge.to.port}"`)
    }
    if (edge.to.port) {
      const key = `${edge.to.node}:${edge.to.port}`
      const existing = bound.get(key) || []
      existing.push(edge.id)
      bound.set(key, existing)
    }
    if (edge.from.node === edge.to.node) errors.push(`边 ${edge.id}: 不允许自连`)
  }

  const order = topoOrder(workflow)
  if (!order) errors.push('图中存在环,无法确定执行顺序')
  return errors
}

/**
 * Kahn topological order. Returns null when the graph has a cycle.
 * Nodes with no incoming edges come first, in definition order.
 */
export function topoOrder(workflow) {
  const indegree = new Map()
  const adjacency = new Map()
  for (const node of workflow.nodes) {
    indegree.set(node.id, 0)
    adjacency.set(node.id, [])
  }
  for (const edge of workflow.edges) {
    if (edge.kind === 'interaction' || edge.kind === 'retry') continue
    if (!indegree.has(edge.from.node) || !indegree.has(edge.to.node)) continue
    if (edge.from.node === edge.to.node) continue
    adjacency.get(edge.from.node).push(edge.to.node)
    indegree.set(edge.to.node, (indegree.get(edge.to.node) || 0) + 1)
  }
  const ready = workflow.nodes.filter((n) => (indegree.get(n.id) || 0) === 0).map((n) => n.id)
  const order = []
  while (ready.length) {
    const id = ready.shift()
    order.push(id)
    for (const next of adjacency.get(id) || []) {
      const left = (indegree.get(next) || 0) - 1
      indegree.set(next, left)
      if (left === 0) ready.push(next)
    }
  }
  if (order.length !== workflow.nodes.length) return null
  return order
}

/** True when `to` is downstream of `from`; used to refuse cycle-creating edges. */
export function wouldCycle(workflow, fromNodeId, toNodeId) {
  if (fromNodeId === toNodeId) return true
  const adjacency = new Map()
  for (const edge of workflow.edges) {
    if (edge.kind === 'interaction' || edge.kind === 'retry') continue
    if (!adjacency.has(edge.from.node)) adjacency.set(edge.from.node, [])
    adjacency.get(edge.from.node).push(edge.to.node)
  }
  const seen = new Set()
  const stack = [toNodeId]
  while (stack.length) {
    const id = stack.pop()
    if (id === fromNodeId) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const next of adjacency.get(id) || []) stack.push(next)
  }
  return false
}

/**
 * Evaluate one declarative condition against a source value.
 * `value` is whatever the source port produced (string, object, number…).
 */
export function evaluateCondition(condition, value) {
  if (!condition || condition.kind === 'always' || !condition.kind) return true
  const text = typeof value === 'string' ? value : stringifyValue(value)
  switch (condition.kind) {
    case 'contains':
      return typeof condition.value === 'string' && condition.value.length > 0
        ? text.toLowerCase().includes(condition.value.toLowerCase())
        : true
    case 'not-contains':
      return typeof condition.value === 'string' && condition.value.length > 0
        ? !text.toLowerCase().includes(condition.value.toLowerCase())
        : true
    case 'equals':
      return condition.ignoreCase
        ? text.trim().toLowerCase() === String(condition.value ?? '').trim().toLowerCase()
        : text.trim() === String(condition.value ?? '').trim()
    case 'not-equals':
      return condition.ignoreCase
        ? text.trim().toLowerCase() !== String(condition.value ?? '').trim().toLowerCase()
        : text.trim() !== String(condition.value ?? '').trim()
    case 'regex': {
      if (!condition.value) return true
      // User-supplied patterns run against model output: bound both sides and
      // refuse the classic catastrophic-backtracking shapes.
      const pattern = String(condition.value)
      if (pattern.length > 200 || text.length > 20000) return false
      if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false
      try {
        const re = new RegExp(pattern, condition.flags || 'i')
        return re.test(text)
      } catch {
        return false
      }
    }
    case 'json-path': {
      const target = condition.op === 'exists'
        ? getJsonPath(value, condition.path) !== undefined
        : getJsonPath(value, condition.path)
      if (condition.op === 'exists') return target
      if (target === undefined || target === null) return false
      if (['gt', 'gte', 'lt', 'lte'].includes(condition.op)) {
        const a = Number(target)
        const b = Number(condition.value)
        if (!Number.isFinite(a) || !Number.isFinite(b)) return false
        if (condition.op === 'gt') return a > b
        if (condition.op === 'gte') return a >= b
        if (condition.op === 'lt') return a < b
        return a <= b
      }
      const a = stringifyValue(target).trim()
      const b = String(condition.value ?? '').trim()
      return condition.op === 'neq' ? a !== b : a === b
    }
    case 'number': {
      const actual = toNumber(value)
      if (actual === null) return false
      const expected = Number(condition.value)
      if (!Number.isFinite(expected)) return false
      switch (condition.op || 'gt') {
        case 'gt': return actual > expected
        case 'gte': return actual >= expected
        case 'lt': return actual < expected
        case 'lte': return actual <= expected
        case 'neq': return actual !== expected
        case 'between': {
          const upper = Number(condition.value2)
          if (!Number.isFinite(upper)) return false
          return actual >= Math.min(expected, upper) && actual <= Math.max(expected, upper)
        }
        default: return actual === expected
      }
    }
    default:
      return true
  }
}

/** Coerce a port value to a finite number, or null when it is not numeric. */
export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed)) return parsed
    const match = trimmed.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/)
    return match ? Number(match[0]) : null
  }
  return null
}

export function stringifyValue(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object' && (value.kind === 'image' || value.kind === 'file' || value.kind === 'dir')) {
    const label = value.kind === 'image' ? '图片' : value.kind === 'dir' ? '目录' : '文件'
    return `[${label}] ${value.name || ''} (${value.path || ''})`.trim()
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** `a.b[0].c` style lookup; returns undefined for any missing step. */
export function getJsonPath(value, path) {
  if (!path) return value
  let node = value
  if (typeof node === 'string') {
    try {
      node = JSON.parse(node)
    } catch {
      return undefined
    }
  }
  const tokens = String(path)
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
  for (const token of tokens) {
    if (node === null || node === undefined) return undefined
    if (typeof node !== 'object') return undefined
    node = node[token]
  }
  return node
}

/** Human readable edge condition, used by the canvas and the run log. */
export function describeCondition(condition) {
  if (!condition || condition.kind === 'always') return '总是'
  switch (condition.kind) {
    case 'contains': return `包含「${condition.value}」`
    case 'not-contains': return `不包含「${condition.value}」`
    case 'equals': return `等于「${condition.value}」`
    case 'not-equals': return `不等于「${condition.value}」`
    case 'regex': return `匹配 /${condition.value}/`
    case 'json-path': return `${condition.path} ${condition.op} ${condition.value}`
    case 'number': {
      const upper = condition.op === 'between' ? ` ~ ${condition.value2}` : ''
      return `数值 ${condition.op} ${condition.value}${upper}`
    }
    default: return condition.kind
  }
}