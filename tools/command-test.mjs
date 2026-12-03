/**
 * Integration test for the /编排 command handler.
 *
 * The real handler is imported and given a fake Cordis command registry plus an
 * HTTP-backed `ops`, so this exercises argument parsing, workflow resolution,
 * run waiting, and the summary without a browser.
 *
 * Usage: node command-test.mjs [baseUrl]
 */
const BASE = (process.argv[2] || 'http://127.0.0.1:60652') + '/nightriad/api'

const results = []
const created = { workflows: [] }
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function call(method, path, body) {
  const response = await fetch(BASE + path, {
    method,
    headers: body ? { 'content-type': 'application/json; charset=utf-8' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text}`)
  return data
}

// HTTP-backed ops, the same shape the command layer expects.
const ops = {
  state: () => call('GET', '/state'),
  run: (workflowId, inputs) => call('POST', `/workflows/${encodeURIComponent(workflowId)}/run`, { inputs }),
  runStatus: (runId) => call('GET', `/runs/${encodeURIComponent(runId)}`),
  cancel: (runId) => call('POST', `/runs/${encodeURIComponent(runId)}/cancel`),
}

async function main() {
  const { registerCommands } = await import('../plugin/lib/commands.js')
  const handlers = new Map()
  const ctx = {
    commands: {
      register(definition) {
        handlers.set(definition.name, definition.handler)
        return () => handlers.delete(definition.name)
      },
    },
  }
  const cleanup = registerCommands(ctx, { ops, settings: { commandTimeoutMs: 60000 } })
  check('registers every command alias', handlers.has('orchestrator') && handlers.has('nightriad') && handlers.has('nightraid') && handlers.has('nr'))

  const handler = handlers.get('orchestrator')
  const signal = new AbortController().signal
  const invoke = (rawInput) => handler({ agent: { id: 'test' }, rawInput, attachments: [], commandId: 'c1', signal })

  const suffix = Date.now().toString(36).slice(-5)
  const workflow = await call('POST', '/workflows', {
    id: `cmd-test-${suffix}`,
    name: `命令测试${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'topic', type: 'text', required: true }] },
      { id: 'out1', type: 'output', name: '结果', position: { x: 320, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'topic' }, to: { node: 'out1', port: 'text' } }],
  })
  created.workflows.push(workflow.id)

  const listing = await invoke('list')
  check('list mode shows the workflow', listing.kind === 'success' && listing.text.includes(workflow.name))
  const menu = await invoke('')
  check('no arguments shows a numbered workflow menu', menu.kind === 'success' && menu.text.includes('请选择一个工作流') && /^1\. /m.test(menu.text), String(menu.text).slice(0, 60))
  const menuLine = String(menu.text).split('\n').find((entry) => entry.includes(workflow.name))
  const pickedIndex = menuLine ? Number((menuLine.match(/^(\d+)\./) || [])[1]) : 0
  const picked = pickedIndex ? await invoke(`${pickedIndex} 数字选择输入`) : { kind: 'error', text: 'no index' }
  check('a number picks the workflow from the menu', picked.kind === 'success' && String(picked.text).includes('数字选择输入'), String(picked.text).slice(0, 60))

  const unknown = await invoke('no-such-workflow hello')
  check('unknown workflow is reported', unknown.kind === 'error' && unknown.text.includes('找不到工作流'))

  const noInput = await invoke(workflow.id)
  check('missing input is explained', noInput.kind === 'error' && noInput.text.includes('请提供'))

  const run = await invoke(`${workflow.name} 输入框里的内容`)
  check('command runs the workflow', run.kind === 'success', String(run.text || '').slice(0, 60))
  check('composer text becomes the workflow input', String(run.text || '').includes('输入框里的内容'))
  check('summary reports success', String(run.text || '').includes('成功'))
  check('output is echoed as markdown, not a code fence',
    !String(run.text || '').includes('```text') && !String(run.text || '').includes('```markdown'))
  check('the echoed output comes before the attribution',
    String(run.text || '').indexOf('输入框里的内容') < String(run.text || '').indexOf('_命令测试'))

  const byId = await invoke(`${workflow.id} 第二个输入`)
  check('workflow id works too', byId.kind === 'success' && String(byId.text).includes('第二个输入'))

  const jsonInput = await invoke(`${workflow.id} {"topic":"json 内容"}`)
  check('JSON input form is accepted', jsonInput.kind === 'success' && String(jsonInput.text).includes('json 内容'))

  cleanup()
  check('unregisters on dispose', handlers.size === 0)

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  return failed.length === 0
}

let ok = false
try {
  ok = await main()
} catch (error) {
  console.error('ERROR', error.message)
} finally {
  for (const id of created.workflows) {
    try {
      await call('DELETE', `/workflows/${encodeURIComponent(id)}?force=1`)
    } catch {
      // ignore
    }
  }
}
process.exit(ok ? 0 : 1)