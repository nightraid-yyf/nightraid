/**
 * Verifies the example gallery: every entry can be generated (twice, without
 * duplicating) and carries the features it advertises.
 *
 * Usage: node example-test.mjs [baseUrl]
 */
const BASE = (process.argv[2] || 'http://127.0.0.1:60652') + '/nightraid/api'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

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

const EXPECTED = [
  ['basic', (wf) => wf.nodes.some((n) => n.type === 'agent')],
  ['branch-merge', (wf) => {
    const counts = new Map()
    for (const edge of wf.edges) {
      if (!edge.to.port) continue
      const key = `${edge.to.node}:${edge.to.port}`
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return [...counts.values()].some((count) => count > 1) && wf.edges.some((edge) => edge.condition)
  }],
  ['problem-analysis', (wf) => wf.nodes.some((n) => n.type === 'input' && n.fields.some((f) => f.type === 'context'))
    && wf.edges.some((e) => e.fork)
    && wf.edges.some((e) => e.kind === 'interaction')
    && wf.edges.some((e) => e.kind === 'retry')
    && wf.nodes.some((n) => n.type === 'condition')],
  ['condition', (wf) => wf.nodes.some((n) => n.type === 'condition') && wf.edges.some((e) => e.condition)],
  ['fanout', (wf) => wf.edges.some((e) => e.fork)],
  ['media', (wf) => wf.nodes.some((n) => n.type === 'input' && n.fields.some((f) => f.type === 'image'))],
  ['team', (wf) => wf.nodes.some((n) => n.type === 'team')],
  ['reuse', (wf) => wf.nodes.some((n) => n.type === 'team')],
  ['message', (wf) => wf.edges.some((e) => e.kind === 'message')],
  ['council', (wf) => wf.edges.some((e) => e.kind === 'interaction')],
  ['artifacts', (wf) => wf.nodes.some((n) => n.type === 'output' && n.targetDir)],
]

async function main() {
  const listing = await call('GET', '/examples')
  const examples = listing.examples || []
  check('example gallery is listed', examples.length >= 11, `${examples.length} examples`)

  const ids = examples.map((example) => example.id)
  for (const id of EXPECTED.map(([exampleId]) => exampleId)) {
    check(`example "${id}" exists`, ids.includes(id))
  }

  for (const [id, verify] of EXPECTED) {
    let first
    try {
      first = await call('POST', `/examples/${encodeURIComponent(id)}`, {})
    } catch (error) {
      check(`example "${id}" generates`, false, error.message)
      continue
    }
    const workflow = first.workflow
    check(`example "${id}" generates`, Boolean(workflow && workflow.id), workflow && workflow.name)
    check(`example "${id}" keeps its features`, verify ? Boolean(verify(workflow)) : true)

    const second = await call('POST', `/examples/${encodeURIComponent(id)}`, {})
    check(`example "${id}" is idempotent`, second.workflow.id === workflow.id, second.workflow.id)
  }

  const state = await call('GET', '/state')
  check('examples reuse agents instead of duplicating', state.agents.length < 40, `${state.agents.length} agents`)
  check('every example workflow is present', state.workflows.length >= 12, `${state.workflows.length} workflows`)

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  return failed.length === 0
}

let ok = false
try {
  ok = await main()
} catch (error) {
  console.error('ERROR', error.message)
}
process.exit(ok ? 0 : 1)