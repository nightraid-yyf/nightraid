/**
 * Shared operations.
 *
 * The canvas (HTTP) and the agent tool are two callers of these methods. Any
 * behavior change here reaches both, and a failure is one message, not two
 * implementations that disagree.
 */
import { createId, normalizeAgent, normalizeTeam, normalizeTool, normalizeWorkflow, normalizeFolder, slugify } from './model.js'
import { validateWorkflow } from './graph.js'
import { createExample, listExamples } from './examples.js'

const KIND_TO_COLLECTION = { agent: 'agents', team: 'teams', tool: 'tools', workflow: 'workflows' }

export function createOperations({ store, engine }) {
  function collectionOf(kind) {
    const collection = KIND_TO_COLLECTION[kind]
    if (!collection) throw fail(`未知的类型: ${kind}(可用 agent / team / tool / workflow)`)
    return collection
  }

  /** Explicit folder records so an empty folder can exist before anything moves in. */
  function listFolders(kind) {
    const all = store.list('folders')
    return kind ? all.filter((folder) => folder.kind === kind) : all
  }

  function folderId(kind, path) {
    return `${kind}-${String(path).replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, '-')}`.slice(0, 100)
  }

  function createFolder(kind, path) {
    const name = normalizeFolder(path)
    if (!name) throw fail('文件夹名不能为空', 400)
    const record = { id: folderId(kind, name), kind, path: name, createdAt: Date.now() }
    return store.save('folders', record)
  }

  function removeFolder(kind, path) {
    const name = normalizeFolder(path)
    const id = folderId(kind, name)
    store.remove('folders', id)
    return { ok: true }
  }

  function state() {
    return {
      agents: store.list('agents').filter((item) => !item.transient),
      teams: store.list('teams').filter((item) => !item.transient),
      tools: store.list('tools').filter((item) => !item.transient),
      folders: store.list('folders'),
      workflows: store.list('workflows').filter((item) => !item.transient),
      runs: engine.listRuns(20),
      defaults: engine.defaultSelection(),
      presets: engine.permissionCatalog(),
      dataDir: store.root,
      warnings: store.warnings.slice(-20),
    }
  }

  function list(kind) {
    return store.list(collectionOf(kind)).filter((item) => !item.transient)
  }

  function get(kind, id) {
    const item = store.get(collectionOf(kind), id)
    if (!item) throw fail(`不存在: ${kind}/${id}`, 404)
    return item
  }

  /** Move one agent or team into a folder ('' = root). */
  function moveItem(kind, id, folder) {
    const collection = collectionOf(kind)
    const item = store.get(collection, id)
    if (!item) throw fail(`不存在: ${kind}/${id}`, 404)
    return save(kind, { ...item, folder: folder || '' }, { mode: 'update' })
  }

  function save(kind, body, options) {
    const collection = collectionOf(kind)
    const mode = options && options.mode ? options.mode : 'upsert'
    const input = Object.assign({}, body || {})
    if (!input.id) input.id = slugify(input.name || '', kind)
    if (!input.id) input.id = createId(kind)
    const previous = store.get(collection, input.id)
    const existing = Boolean(previous)
    if (mode === 'create' && existing) {
      throw fail(`已存在同名定义: ${input.id}。请换一个名称,或在原定义上编辑。`, 409)
    }
    if (mode === 'update' && !existing) {
      throw fail(`定义不存在: ${kind}/${input.id}`, 404)
    }

    let normalized
    if (collection === 'agents') {
      normalized = normalizeAgent(input, previous)
    } else if (collection === 'tools') {
      normalized = normalizeTool(input, previous)
    } else if (collection === 'teams') {
      normalized = normalizeTeam(input, previous)
      for (const member of normalized.value.members) {
        if (!store.get('agents', member)) normalized.errors.push(`成员 agent 不存在: ${member}`)
      }
      if (normalized.value.workflowId) {
        if (!store.get('workflows', normalized.value.workflowId)) {
          normalized.errors.push(`绑定的工作流不存在: ${normalized.value.workflowId}`)
        }
      }
    } else {
      normalized = normalizeWorkflow(input, previous)
      normalized.errors.push(...validateWorkflow(normalized.value, engine.resolveAgent, engine.resolveTeam, { strict: false }))
    }
    if (normalized.errors.length > 0) {
      throw fail(normalized.errors.join('; '), 400, normalized.errors)
    }
    const value = normalized.value
    value.createdAt = existing && previous.createdAt ? previous.createdAt : Date.now()
    return store.save(collection, value)
  }

  function referencesOf(kind, id) {
    const refs = []
    if (kind === 'agent') {
      for (const team of store.list('teams')) {
        if (team.members.includes(id)) refs.push(`team:${team.id}`)
      }
    }
    const nodeType = kind === 'team' ? 'team' : 'agent'
    for (const workflow of store.list('workflows')) {
      if (workflow.nodes.some((node) => node.type === nodeType && node.ref === id)) refs.push(`workflow:${workflow.id}`)
    }
    return refs
  }

  function remove(kind, id, options) {
    const collection = collectionOf(kind)
    const refs = referencesOf(kind, id)
    if (refs.length > 0 && !(options && options.force)) {
      throw fail(`仍被引用: ${refs.join(', ')}。先解除引用,或带上 force=1 强制删除。`, 409)
    }
    const removed = store.remove(collection, id)
    if (!removed) throw fail(`不存在: ${kind}/${id}`, 404)
    return { removed: true, id, ...(refs.length > 0 ? { warnings: [`强制删除,以下引用已失效: ${refs.join(', ')}`] } : {}) }
  }

  function duplicateWorkflow(id) {
    const source = get('workflow', id)
    const copy = JSON.parse(JSON.stringify(source))
    copy.id = `${source.id}-copy-${Date.now().toString(36).slice(-4)}`
    copy.name = `${source.name} 副本`
    copy.createdAt = 0
    copy.updatedAt = 0
    return save('workflow', copy)
  }

  /**
   * Package a workflow as a team: the team keeps a reference to the graph and
   * exposes that graph's input/output fields as its own ports.
   */
  function teamFromWorkflow(workflowId, options = {}) {
    const workflow = get('workflow', workflowId)
    const inputs = []
    const outputs = []
    const seenInput = new Set()
    const seenOutput = new Set()
    for (const node of workflow.nodes || []) {
      if (node.type === 'input') {
        for (const field of node.fields || []) {
          if (seenInput.has(field.name)) continue
          seenInput.add(field.name)
          inputs.push({
            name: field.name,
            type: field.type || 'text',
            required: Boolean(field.required),
            description: node.name ? `来自输入节点「${node.name}」` : '',
          })
        }
      } else if (node.type === 'output') {
        for (const field of node.fields || []) {
          if (seenOutput.has(field.name)) continue
          seenOutput.add(field.name)
          outputs.push({
            name: field.name,
            type: field.type || 'text',
            description: node.name ? `来自输出节点「${node.name}」` : '',
          })
        }
      }
    }
    if (outputs.length === 0) outputs.push({ name: 'text', type: 'text', description: '子工作流结果' })

    const name = options.name || `${workflow.name} · Team`
    const base = slugify(name, 'team')
    let candidate = base
    let counter = 2
    while (store.get('teams', candidate)) candidate = `${base}-${counter++}`
    const team = {
      id: candidate,
      name,
      description: options.description || workflow.description || `由工作流「${workflow.name}」生成的 team`,
      goal: workflow.description || workflow.name,
      workflowId: workflow.id,
      pattern: 'sequential',
      members: [],
      lead: '',
      rounds: 1,
      synthesis: 'lead',
      inputs,
      outputs,
    }
    return save('team', team, { mode: 'create' })
  }

  function validate(workflowId) {
    const workflow = get('workflow', workflowId)
    const errors = validateWorkflow(workflow, engine.resolveAgent, engine.resolveTeam)
    return { ok: errors.length === 0, errors }
  }

  function run(workflowId, inputs, title) {
    return engine.startRun({ workflowId, inputs: inputs || {}, title })
  }

  function runStatus(runId) {
    const run = engine.getRun(runId)
    if (!run) throw fail(`运行记录不存在: ${runId}`, 404)
    return run
  }

  function waitForSettle(runId, timeoutMs) {
    const limit = Math.min(900000, Math.max(1000, Number(timeoutMs) || 180000))
    const deadline = Date.now() + limit
    return new Promise((resolve) => {
      const tick = () => {
        let run = null
        try {
          run = engine.getRun(runId)
        } catch {
          resolve(null)
          return
        }
        if (!run || run.status !== 'running') {
          resolve(run)
          return
        }
        if (Date.now() > deadline) {
          resolve(run)
          return
        }
        setTimeout(tick, 500)
      }
      tick()
    })
  }

  /**
   * Ephemeral run for agents: inline definitions are stored under a temporary
   * marker, the graph runs, then every definition and the run record are
   * deleted so a human's library and canvas stay untouched.
   */
  async function sandboxRun(input) {
    const source = input && typeof input === 'object' ? input : {}
    const token = `tmp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const created = { agents: [], teams: [], workflows: [] }
    const agentIds = new Map()
    const teamIds = new Map()
    const resolveRef = (value, map) => {
      if (value === undefined || value === null || value === '') return ''
      const key = String(value)
      return map.get(key) || key
    }
    let runId = ''
    let settled = null
    try {
      for (const [index, doc] of (source.agents || []).entries()) {
        const id = `${token}-a${index}`
        agentIds.set(String(doc.key || doc.id || doc.name || `a${index}`), id)
        created.agents.push(save('agent', { ...doc, id, transient: token }, { mode: 'create' }))
      }
      for (const [index, doc] of (source.teams || []).entries()) {
        const id = `${token}-t${index}`
        teamIds.set(String(doc.key || doc.id || doc.name || `t${index}`), id)
        const members = (doc.members || []).map((member) => resolveRef(member, agentIds)).filter(Boolean)
        const lead = doc.lead ? resolveRef(doc.lead, agentIds) : ''
        created.teams.push(save('team', { ...doc, id, members, lead, transient: token }, { mode: 'create' }))
      }
      const workflowDoc = { ...(source.workflow || {}) }
      if (!Array.isArray(workflowDoc.nodes) || workflowDoc.nodes.length === 0) {
        throw fail('sandbox 需要一个 workflow,并包含 nodes', 400)
      }
      workflowDoc.id = `${token}-w`
      workflowDoc.name = workflowDoc.name || `临时流程 ${token}`
      workflowDoc.nodes = workflowDoc.nodes.map((node) => {
        if (!node || !node.ref) return node
        if (node.type === 'agent') return { ...node, ref: resolveRef(node.ref, agentIds) }
        if (node.type === 'team') return { ...node, ref: resolveRef(node.ref, teamIds) }
        return node
      })
      const workflow = save('workflow', { ...workflowDoc, transient: token }, { mode: 'create' })
      created.workflows.push(workflow)
      const run = engine.startRun({ workflowId: workflow.id, inputs: source.inputs || {}, title: workflowDoc.name })
      runId = run.id
      settled = await waitForSettle(runId, source.timeoutMs)
      return { token, runId, run: settled, keepRun: Boolean(source.keepRun) }
    } finally {
      for (const agent of created.agents) store.remove('agents', agent.id)
      for (const team of created.teams) store.remove('teams', team.id)
      for (const workflow of created.workflows) store.remove('workflows', workflow.id)
      if (runId && !(source.keepRun)) {
        try {
          engine.dropRun(runId)
        } catch {
          // best effort
        }
      }
    }
  }

  /** Drop leftovers from a crashed sandbox run (called at startup). */
  function sweepTransient() {
    let removed = 0
    for (const collection of ['agents', 'teams', 'workflows', 'tools']) {
      for (const item of store.list(collection)) {
        if (!item.transient) continue
        store.remove(collection, item.id)
        removed += 1
      }
    }
    return removed
  }

  async function catalog(provider) {
    const providers = await engine.providers()
    const models = provider ? await engine.models(provider) : []
    return { providers, models, defaults: engine.defaultSelection() }
  }

  const api = {
    state,
    list,
    get,
    save,
    remove,
    duplicateWorkflow,
    teamFromWorkflow,
    validate,
    run,
    runStatus,
    catalog,
    sandboxRun,
    sweepTransient,
    waitForSettle,
    moveItem,
    listFolders,
    createFolder,
    removeFolder,
    examples: listExamples,
    createExample: (id) => createExample(api, { dataDir: store.root }, id),
    listRuns: engine.listRuns,
    cancel: engine.cancelRun,
    dataDir: store.root,
  }
  return api
}

function fail(message, status, errors) {
  const error = new Error(message)
  error.status = status || 400
  if (errors) error.errors = errors
  return error
}