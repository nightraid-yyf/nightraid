/**
 * Agent-facing tool over the same operations the canvas uses.
 *
 * One tool with an `action` parameter keeps the surface small: the model
 * manages definitions and runs workflows without learning a dozen names.
 */
const TOOL_NAME = 'nightraid_orchestrator'

export function registerTools(ctx, { ops }) {
  const dispose = ctx.tools.register({
    name: TOOL_NAME,
    description:
      'Author and run Nightraid orchestration graphs. An agent definition has goal, systemPrompt, ports and an optional model; ' +
      'a team groups agents with a collaboration pattern (sequential/parallel/supervisor/debate); ' +
      'a workflow is a graph of input, agent, team, condition and output nodes connected by edges. ' +
      'Edges may carry a declarative condition (contains/equals/regex/json-path), so a branch only runs when its data matches. ' +
      'Use action=list or get to inspect, create/update to save, run to execute a saved workflow, and status to read a run. ' +
      'action=export_team packages a workflow as a reusable team node. ' +
      'Workflow edges may be data edges (with conditions) or interaction edges that gather agents into a voting council. ' +
  'For experiments use action=sandbox: pass agents/teams/workflow inline, it runs once and deletes everything afterwards, ' +
  'so it never leaves nodes or flows in the human library.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['state', 'list', 'get', 'create', 'update', 'delete', 'duplicate', 'validate', 'run', 'status', 'cancel', 'models', 'export_team', 'examples', 'create_example', 'sandbox'],
          description: 'Operation to perform.',
        },
        kind: {
          type: 'string',
          enum: ['agent', 'team', 'workflow'],
          description: 'Definition kind for list/get/create/update/delete.',
        },
        id: {
          type: 'string',
          description: 'Definition id. create may omit it to derive one from the name.',
        },
        document: {
          type: 'object',
          description: 'Full definition JSON for create/update.',
          additionalProperties: true,
        },
        inputs: {
          type: 'object',
          description: 'Run inputs for action=run, keyed by input-node field name.',
          additionalProperties: true,
        },
        runId: {
          type: 'string',
          description: 'Run id for action=status or action=cancel.',
        },
        provider: {
          type: 'string',
          description: 'Provider id for action=models.',
        },
        wait: {
          type: 'boolean',
          description: 'For action=run: wait for the run to finish before answering (default true).',
        },
        timeoutMs: {
          type: 'number',
          description: 'For action=run with wait: maximum wait in milliseconds (default 180000).',
        },
        force: {
          type: 'boolean',
          description: 'For action=delete: delete even when a team or workflow still references the definition.',
        },
        name: {
          type: 'string',
          description: 'For action=export_team: display name of the created team.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      return runAction(args || {}, exec)
    },
  })
  return () => dispose()

  async function runAction(args, exec) {
    const action = String(args.action || '').toLowerCase()
    switch (action) {
      case 'state':
        return ops.state()
      case 'list':
        return { kind: args.kind, items: ops.list(requireKind(args)) }
      case 'get':
        return ops.get(requireKind(args), requireId(args))
      case 'create':
      case 'update':
        if (!args.document || typeof args.document !== 'object') throw new Error('document 不能为空')
        return ops.save(requireKind(args), { ...args.document, ...(args.id ? { id: args.id } : {}) }, { mode: action === 'create' ? 'create' : 'update' })
      case 'delete':
        return ops.remove(requireKind(args), requireId(args), { force: Boolean(args.force) })
      case 'duplicate':
        return ops.duplicateWorkflow(requireId(args))
      case 'export_team':
        return ops.teamFromWorkflow(requireId(args), { name: typeof args.name === 'string' ? args.name : undefined })
      case 'examples':
        return { examples: ops.examples() }
      case 'create_example':
        return await ops.createExample(requireId(args))
      case 'validate':
        return ops.validate(requireId(args))
      case 'run': {
        const run = ops.run(requireId(args), args.inputs || {})
        if (args.wait === false) return summarizeRun(run)
        return summarizeRun(await waitForRun(run.id, args.timeoutMs, exec && exec.signal))
      }
      case 'sandbox': {
        const result = await ops.sandboxRun({
          agents: Array.isArray(args.agents) ? args.agents : [],
          teams: Array.isArray(args.teams) ? args.teams : [],
          workflow: args.workflow || {},
          inputs: args.inputs || {},
          keepRun: args.keepRun === true,
          timeoutMs: args.timeoutMs,
        })
        const summary = result.run ? summarizeRun(result.run) : { status: 'unknown' }
        return { ephemeral: true, deleted: !result.keepRun, ...summary }
      }
      case 'status':
        return summarizeRun(ops.runStatus(requireId(args)))
      case 'cancel':
        return summarizeRun(ops.cancel(requireId(args)))
      case 'models': {
        const catalog = await ops.catalog(args.provider || '')
        return catalog
      }
      default:
        throw new Error(`未知的 action: ${action}`)
    }
  }

  async function waitForRun(runId, timeoutMs, signal) {
    const limit = Math.min(600000, Math.max(1000, Number(timeoutMs) || 180000))
    const deadline = Date.now() + limit
    for (;;) {
      let run
      try {
        run = ops.runStatus(runId)
      } catch (error) {
        return { id: runId, status: 'unknown', error: error.message }
      }
      if (run.status !== 'running') return run
      if (signal && signal.aborted) {
        try {
          return ops.cancel(runId)
        } catch {
          return run
        }
      }
      if (Date.now() > deadline) return { ...run, timedOut: true }
      await delay(700)
    }
  }
}

function requireKind(args) {
  const kind = String(args.kind || '').toLowerCase()
  if (!['agent', 'team', 'workflow'].includes(kind)) throw new Error('kind 必须是 agent / team / workflow')
  return kind
}

function requireId(args) {
  const id = typeof args.id === 'string' ? args.id : typeof args.runId === 'string' ? args.runId : ''
  if (!id) throw new Error('缺少 id')
  return id
}

/** Compact run view: node statuses, outputs, and the tail of the log. */
/** Small, media-aware view of one node's outputs for the tool result. */
function compactOutputs(outputs) {
  if (!outputs) return {}
  const compact = {}
  for (const [key, value] of Object.entries(outputs)) {
    if (value === undefined || value === null || value === '') continue
    if (value && typeof value === 'object') {
      compact[key] = value.kind ? `[${value.kind}] ${value.name || value.path || ''}`.trim() : value
    } else {
      compact[key] = typeof value === 'string' ? value.slice(0, 1200) : value
    }
  }
  return Object.keys(compact).length ? { outputs: compact } : {}
}

function summarizeRun(run) {
  if (!run) return { error: '运行记录不存在' }
  const nodes = {}
  for (const [id, node] of Object.entries(run.nodes || {})) {
    nodes[id] = {
      name: node.name,
      type: node.type,
      status: node.status,
      ...(node.error ? { error: node.error } : {}),
      ...compactOutputs(node.outputs),
    }
  }
  return {
    id: run.id,
    workflowId: run.workflowId,
    workflowName: run.workflowName,
    status: run.status,
    timedOut: Boolean(run.timedOut),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    usage: run.usage,
    outputs: run.outputs,
    nodes,
    log: (run.log || []).slice(-20),
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}