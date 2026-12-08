/**
 * End-to-end API test for the orchestrator's host half.
 * Creates temporary definitions, runs several graphs, asserts graph semantics,
 * then deletes everything it created.
 *
 * Usage: node api-test.mjs [baseUrl]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const BASE = (process.argv[2] || 'http://127.0.0.1:60652') + '/nightraid/api'
const created = { agents: [], teams: [], tools: [], workflows: [] }
const cleanupPaths = []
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

async function create(kind, doc) {
  // Model mode keeps the graph assertions fast and side-effect free; the
  // native-agent path has its own smoke test below.
  const body = kind === 'agent' ? { mode: 'model', ...doc } : doc
  const collection = kind + 's'
  const saved = await call('POST', `/${collection}`, body)
  created[collection].push(saved.id)
  return saved
}

async function cleanup() {
  for (const collection of ['workflows', 'tools', 'teams', 'agents']) {
    for (const id of created[collection] || []) {
      try {
        await call('DELETE', `/${collection}/${encodeURIComponent(id)}?force=1`)
      } catch {
        // best effort
      }
    }
  }
  for (const target of cleanupPaths) {
    try {
      fs.rmSync(target, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }
}

async function main() {
  const suffix = Date.now().toString(36).slice(-5)

  // ---- A. conditional routing
  const condFlow = await create('workflow', {
    id: `test-cond-${suffix}`,
    name: `条件路由测试 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'target', type: 'text', required: true }] },
      { id: 'c1', type: 'condition', name: '是否重点', position: { x: 300, y: 0 }, test: { kind: 'contains', value: '重点' } },
      { id: 'hi', type: 'output', name: '重点结果', position: { x: 620, y: -80 }, fields: [{ name: 'text', type: 'text' }] },
      { id: 'lo', type: 'output', name: '低危结果', position: { x: 620, y: 90 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'target' }, to: { node: 'c1', port: 'in' } },
      { id: 'e2', from: { node: 'c1', port: 'pass' }, to: { node: 'hi', port: 'text' } },
      { id: 'e3', from: { node: 'c1', port: 'fail' }, to: { node: 'lo', port: 'text' } },
    ],
  })
  const runA = await call('POST', `/workflows/${encodeURIComponent(condFlow.id)}/run`, {
    inputs: { target: '主题 example.com 值得重点关注' },
  })
  let stateA = runA
  for (let i = 0; i < 40 && stateA.status === 'running'; i += 1) {
    await delay(300)
    stateA = await call('GET', `/runs/${encodeURIComponent(runA.id)}`)
  }
  check('condition run succeeded', stateA.status === 'succeeded', stateA.status)
  check('condition pass branch ran', stateA.nodes.hi && stateA.nodes.hi.status === 'done', stateA.nodes.hi && stateA.nodes.hi.status)
  check('condition fail branch skipped', stateA.nodes.lo && stateA.nodes.lo.status === 'skipped', stateA.nodes.lo && stateA.nodes.lo.status)
  check('condition output carried data', String(stateA.outputs['重点结果'].text || '').includes('重点'))

  // ---- B. team in parallel
  const agentA = await create('agent', {
    name: `测试甲-${suffix}`,
    goal: '用一句话回答:草莓是什么颜色。只输出这句话。',
    systemPrompt: '你是简明扼要的助手。',
    inputs: [{ name: 'text', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const agentB = await create('agent', {
    name: `测试乙-${suffix}`,
    goal: '用一句话回答:天空是什么颜色。只输出这句话。',
    systemPrompt: '你是简明扼要的助手。',
    inputs: [{ name: 'text', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const team = await create('team', {
    name: `测试小组-${suffix}`,
    goal: '两名成员各自回答自己的问题。',
    pattern: 'parallel',
    members: [agentA.id, agentB.id],
    synthesis: 'concat',
    inputs: [{ name: 'text', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const teamFlow = await create('workflow', {
    id: `test-team-${suffix}`,
    name: `团队并跑测试 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'text', type: 'text', required: false }] },
      { id: 't1', type: 'team', name: '测试小组', position: { x: 300, y: 0 }, ref: team.id, overrides: { goal: '' } },
      { id: 'out', type: 'output', name: '结果', position: { x: 620, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'text' }, to: { node: 't1', port: 'text' } },
      { id: 'e2', from: { node: 't1', port: 'text' }, to: { node: 'out', port: 'text' } },
    ],
  })
  const runB = await call('POST', `/workflows/${encodeURIComponent(teamFlow.id)}/run`, { inputs: { text: '开始' } })
  let stateB = runB
  for (let i = 0; i < 60 && stateB.status === 'running'; i += 1) {
    await delay(400)
    stateB = await call('GET', `/runs/${encodeURIComponent(runB.id)}`)
  }
  check('team run succeeded', stateB.status === 'succeeded', stateB.status)
  const teamValue = stateB.nodes.t1 && stateB.nodes.t1.outputs ? stateB.nodes.t1.outputs.text : ''
  check('team produced synthesis', typeof teamValue === 'string' && teamValue.length > 0, String(teamValue).slice(0, 60))
  check('team ran both members', String(teamValue || '').includes('草莓') || String(teamValue || '').includes('天空'))

  // ---- node conversations recorded with the run
  const detailB = await call('GET', `/runs/${encodeURIComponent(runB.id)}`)
  const teamSessions = (detailB.nodes.t1 && detailB.nodes.t1.sessions) || []
  check('team node records every member conversation', teamSessions.length >= 2, `sessions=${teamSessions.length}`)
  const firstSession = teamSessions[0] || {}
  check('session keeps prompt, input and reply',
    Boolean(firstSession.system && firstSession.user && firstSession.assistant && firstSession.model),
    Object.keys(firstSession).join(','))
  const stateAfter = await call('GET', '/state')
  const listed = (stateAfter.runs || []).find((item) => item.id === runB.id)
  const leaked = listed ? Object.values(listed.nodes).some((node) => node.sessions && node.sessions.length > 0) : false
  check('run list omits transcripts (payload stays small)', !leaked)

  // ---- C. validation rejects a cyclic graph
  let rejected = false
  try {
    await create('workflow', {
      id: `test-cycle-${suffix}`,
      name: '环测试',
      nodes: [
        { id: 'a', type: 'input', name: 'a', position: { x: 0, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
        { id: 'b', type: 'condition', name: 'b', position: { x: 0, y: 0 }, test: { kind: 'always' } },
      ],
      edges: [
        { id: 'e1', from: { node: 'a', port: 'text' }, to: { node: 'b', port: 'in' } },
        { id: 'e2', from: { node: 'b', port: 'pass' }, to: { node: 'b', port: 'in' } },
      ],
    })
  } catch (error) {
    rejected = String(error.message).includes('环') || String(error.message).includes('自连')
  }
  check('cyclic graph rejected', rejected)

  // ---- D. control edges honour conditions and skip propagation (no model call)
  const controlFlow = await create('workflow', {
    id: `test-control-${suffix}`,
    name: `控制边测试 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'target', type: 'text', required: true }] },
      { id: 'c1', type: 'condition', name: '是否重点', position: { x: 300, y: 0 }, test: { kind: 'contains', value: '重点' } },
      { id: 'hi', type: 'output', name: '重点分支', position: { x: 620, y: -80 }, fields: [{ name: 'text', type: 'text' }] },
      { id: 'lo', type: 'output', name: '低危分支', position: { x: 620, y: 90 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'target' }, to: { node: 'c1', port: 'in' } },
      { id: 'e2', from: { node: 'c1', port: 'pass' }, to: { node: 'hi', port: '' } },
      { id: 'e3', from: { node: 'c1', port: 'fail' }, to: { node: 'lo', port: '' } },
    ],
  })
  const runD = await call('POST', `/workflows/${encodeURIComponent(controlFlow.id)}/run`, {
    inputs: { target: '这个主题有重点问题' },
  })
  let stateD = runD
  for (let i = 0; i < 20 && stateD.status === 'running'; i += 1) {
    await delay(250)
    stateD = await call('GET', `/runs/${encodeURIComponent(runD.id)}`)
  }
  check('control edge pass branch ran', stateD.nodes.hi && stateD.nodes.hi.status === 'done', stateD.nodes.hi && stateD.nodes.hi.status)
  check('control edge fail branch skipped', stateD.nodes.lo && stateD.nodes.lo.status === 'skipped', stateD.nodes.lo && stateD.nodes.lo.status)

  // ---- E. duplicate create is refused, referenced delete needs force
  let duplicateRefused = false
  try {
    await create('agent', { id: agentA.id, name: agentA.name, goal: 'dup' })
  } catch (error) {
    duplicateRefused = String(error.message).includes('已存在')
  }
  check('duplicate id refused', duplicateRefused)

  let deleteRefused = false
  try {
    await call('DELETE', `/agents/${encodeURIComponent(agentA.id)}`)
  } catch (error) {
    deleteRefused = String(error.message).includes('仍被引用') || String(error.message).includes('引用')
  }
  check('referenced delete refused', deleteRefused)

  // ---- F. media ports: upload, serve, and flow through the graph
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const upload = await call('POST', '/uploads', { name: 'dot.png', mediaType: 'image/png', data: png })
  check('upload stores an image', upload.kind === 'image' && upload.bytes > 0 && Boolean(upload.path), upload.path)

  const mediaResponse = await fetch(`${BASE}/media?path=${encodeURIComponent(upload.path)}`)
  check('media route serves the upload', mediaResponse.status === 200 && mediaResponse.headers.get('content-type') === 'image/png')
  const blockedResponse = await fetch(`${BASE}/media?path=${encodeURIComponent('C:\\Windows\\win.ini')}`)
  check('media route refuses paths outside the data dir', blockedResponse.status === 403)

  const mediaFlow = await create('workflow', {
    id: `test-media-${suffix}`,
    name: `媒体直通 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'image', type: 'image', required: true }] },
      { id: 'out1', type: 'output', name: '结果', position: { x: 320, y: 0 }, fields: [{ name: 'image', type: 'image' }] },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'image' }, to: { node: 'out1', port: 'image' } }],
  })
  const mediaRun = await call('POST', `/workflows/${encodeURIComponent(mediaFlow.id)}/run`, { inputs: { image: upload } })
  let mediaState = mediaRun
  for (let i = 0; i < 20 && mediaState.status === 'running'; i += 1) {
    await delay(250)
    mediaState = await call('GET', `/runs/${encodeURIComponent(mediaRun.id)}`)
  }
  check('media run succeeded', mediaState.status === 'succeeded', mediaState.status)
  const passedImage = mediaState.nodes.out1 && mediaState.nodes.out1.outputs ? mediaState.nodes.out1.outputs.image : null
  check('image value flows through the graph', Boolean(passedImage && passedImage.path === upload.path), passedImage && passedImage.kind)

  // An image input on a text-only model must degrade, not fail the run.
  const visionAgent = await create('agent', {
    name: `看图者-${suffix}`,
    goal: '用一句话描述输入内容。',
    systemPrompt: '你是简洁的助手。',
    inputs: [{ name: 'image', type: 'image', required: false }, { name: 'text', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const visionFlow = await create('workflow', {
    id: `test-vision-${suffix}`,
    name: `图片输入 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'image', type: 'image', required: false }] },
      { id: 'a1', type: 'agent', name: '看图者', position: { x: 320, y: 0 }, ref: visionAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'image' }, to: { node: 'a1', port: 'image' } }],
  })
  const visionRun = await call('POST', `/workflows/${encodeURIComponent(visionFlow.id)}/run`, { inputs: { image: upload } })
  let visionState = visionRun
  for (let i = 0; i < 60 && visionState.status === 'running'; i += 1) {
    await delay(400)
    visionState = await call('GET', `/runs/${encodeURIComponent(visionRun.id)}`)
  }
  check('image input on a text model degrades instead of failing', visionState.status === 'succeeded', visionState.status)
  const visionSession = (visionState.nodes.a1 && visionState.nodes.a1.sessions && visionState.nodes.a1.sessions[0]) || null
  check('transcript describes the attachment', Boolean(visionSession && String(visionSession.user).includes('附件')), visionSession ? 'ok' : 'missing')

  // ---- G. directory input: listing, pass-through, and inlined text
  const dirPath = path.join(process.cwd(), `.nightraid-dir-test-${suffix}`)
  fs.mkdirSync(dirPath, { recursive: true })
  fs.writeFileSync(path.join(dirPath, 'hello.py'), 'print("hello from directory")\n', 'utf8')
  fs.writeFileSync(path.join(dirPath, 'notes.md'), '# notes\n\ndir port works\n', 'utf8')
  fs.writeFileSync(path.join(dirPath, 'blob.bin'), Buffer.from([0, 1, 2, 3, 4]))
  cleanupPaths.push(dirPath)

  const listing = await call('GET', `/listing?path=${encodeURIComponent(dirPath)}`)
  check('listing confirms a readable directory', listing.ok === true && listing.count >= 3, `${listing.count} entries`)
  const missingListing = await call('GET', `/listing?path=${encodeURIComponent(path.join(dirPath, 'nope'))}`)
  check('listing reports a missing path', missingListing.ok === false, missingListing.error)

  const dirFlow = await create('workflow', {
    id: `test-dir-${suffix}`,
    name: `目录直通 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'folder', type: 'dir', required: true }] },
      { id: 'out1', type: 'output', name: '结果', position: { x: 320, y: 0 }, fields: [{ name: 'folder', type: 'dir' }] },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'folder' }, to: { node: 'out1', port: 'folder' } }],
  })
  const dirRun = await call('POST', `/workflows/${encodeURIComponent(dirFlow.id)}/run`, {
    inputs: { folder: { kind: 'dir', path: dirPath, name: path.basename(dirPath), mediaType: 'inode/directory', bytes: 0 } },
  })
  let dirState = dirRun
  for (let i = 0; i < 20 && dirState.status === 'running'; i += 1) {
    await delay(250)
    dirState = await call('GET', `/runs/${encodeURIComponent(dirRun.id)}`)
  }
  const passedDir = dirState.nodes.out1 && dirState.nodes.out1.outputs ? dirState.nodes.out1.outputs.folder : null
  check('directory value flows through the graph', Boolean(passedDir && passedDir.kind === 'dir' && passedDir.path === dirPath))

  const readerAgent = await create('agent', {
    name: `目录读者-${suffix}`,
    goal: '阅读给定目录的文件清单,用一句话概括目录里有哪些文件。',
    systemPrompt: '你是简洁的代码助手。',
    inputs: [{ name: 'folder', type: 'dir', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const readerFlow = await create('workflow', {
    id: `test-dir-agent-${suffix}`,
    name: `目录阅读 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'folder', type: 'dir', required: true }] },
      { id: 'a1', type: 'agent', name: '目录读者', position: { x: 320, y: 0 }, ref: readerAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'folder' }, to: { node: 'a1', port: 'folder' } }],
  })
  const readerRun = await call('POST', `/workflows/${encodeURIComponent(readerFlow.id)}/run`, {
    inputs: { folder: { kind: 'dir', path: dirPath, name: path.basename(dirPath), mediaType: 'inode/directory', bytes: 0 } },
  })
  let readerState = readerRun
  for (let i = 0; i < 60 && readerState.status === 'running'; i += 1) {
    await delay(400)
    readerState = await call('GET', `/runs/${encodeURIComponent(readerRun.id)}`)
  }
  check('agent can read a directory input', readerState.status === 'succeeded', readerState.status)
  const readerSession = (readerState.nodes.a1 && readerState.nodes.a1.sessions && readerState.nodes.a1.sessions[0]) || null
  check('directory manifest and text files reach the prompt',
    Boolean(readerSession && String(readerSession.user).includes('hello.py') && String(readerSession.user).includes('hello from directory')),
    readerSession ? 'ok' : 'missing')

  // A wrong path fails the input node with a readable reason.
  const badRun = await call('POST', `/workflows/${encodeURIComponent(dirFlow.id)}/run`, {
    inputs: { folder: { kind: 'dir', path: path.join(dirPath, 'does-not-exist'), name: 'x' } },
  })
  let badState = badRun
  for (let i = 0; i < 10 && badState.status === 'running'; i += 1) {
    await delay(200)
    badState = await call('GET', `/runs/${encodeURIComponent(badRun.id)}`)
  }
  check('missing directory fails the input node clearly',
    badState.status === 'failed' && String(badState.nodes.in1.error || '').includes('不存在'),
    badState.nodes.in1 && badState.nodes.in1.error)

  // ---- H. output nodes write artifacts to a chosen directory
  const outDir = path.join(process.cwd(), `.nightraid-out-test-${suffix}`)
  cleanupPaths.push(outDir)

  const writerFlow = await create('workflow', {
    id: `test-out-${suffix}`,
    name: `输出落盘 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'target', type: 'text', required: true }] },
      { id: 'out1', type: 'output', name: '报告', position: { x: 320, y: 0 }, fields: [{ name: 'report', type: 'text' }], targetDir: outDir, naming: 'fixed' },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'target' }, to: { node: 'out1', port: 'report' } }],
  })
  const writerRun = await call('POST', `/workflows/${encodeURIComponent(writerFlow.id)}/run`, { inputs: { target: 'artifact body' } })
  let writerState = writerRun
  for (let i = 0; i < 20 && writerState.status === 'running'; i += 1) {
    await delay(250)
    writerState = await call('GET', `/runs/${encodeURIComponent(writerRun.id)}`)
  }
  const fixedFile = path.join(outDir, 'report.md')
  check('fixed naming writes the artifact', writerState.status === 'succeeded' && fs.existsSync(fixedFile))
  check('artifact keeps the output text', fs.existsSync(fixedFile) && fs.readFileSync(fixedFile, 'utf8').includes('artifact body'))
  check('run records the written file', Boolean((writerState.files || []).some((file) => file.path === fixedFile)))

  const runFolderFlow = JSON.parse(JSON.stringify(writerFlow))
  delete runFolderFlow.id
  runFolderFlow.name = `输出子目录 ${suffix}`
  runFolderFlow.nodes[1].naming = 'run'
  const perRunFlow = await create('workflow', runFolderFlow)
  const perRun = await call('POST', `/workflows/${encodeURIComponent(perRunFlow.id)}/run`, { inputs: { target: 'per-run body' } })
  let perRunState = perRun
  for (let i = 0; i < 20 && perRunState.status === 'running'; i += 1) {
    await delay(250)
    perRunState = await call('GET', `/runs/${encodeURIComponent(perRun.id)}`)
  }
  const perRunFile = path.join(outDir, perRun.id, 'report.md')
  check('run naming writes into a per-run folder', fs.existsSync(perRunFile), perRunFile)

  // A relative target directory is reported, not silently ignored.
  const relativeFlow = JSON.parse(JSON.stringify(writerFlow))
  delete relativeFlow.id
  relativeFlow.name = `相对输出目录 ${suffix}`
  relativeFlow.nodes[1].targetDir = 'relative-out'
  const relativeSaved = await create('workflow', relativeFlow)
  const relativeRun = await call('POST', `/workflows/${encodeURIComponent(relativeSaved.id)}/run`, { inputs: { target: 'x' } })
  let relativeState = relativeRun
  for (let i = 0; i < 20 && relativeState.status === 'running'; i += 1) {
    await delay(250)
    relativeState = await call('GET', `/runs/${encodeURIComponent(relativeRun.id)}`)
  }
  check('relative output dir is rejected with a reason',
    (relativeState.log || []).some((entry) => entry.level === 'error' && String(entry.message).includes('绝对路径')))

  // ---- I. number ports and numeric edge conditions
  const numFlow = await create('workflow', {
    id: `test-num-${suffix}`,
    name: `数值条件 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'score', type: 'number', required: true }] },
      { id: 'out1', type: 'output', name: '通过', position: { x: 320, y: 0 }, fields: [{ name: 'value', type: 'number' }] },
    ],
    edges: [{
      id: 'e1',
      from: { node: 'in1', port: 'score' },
      to: { node: 'out1', port: 'value' },
      condition: { kind: 'number', op: 'gt', value: 10 },
    }],
  })
  const runNum = async (score) => {
    const started = await call('POST', `/workflows/${encodeURIComponent(numFlow.id)}/run`, { inputs: { score } })
    let state = started
    for (let i = 0; i < 20 && state.status === 'running'; i += 1) {
      await delay(200)
      state = await call('GET', `/runs/${encodeURIComponent(started.id)}`)
    }
    return state
  }
  const high = await runNum(42)
  check('numeric edge fires above the threshold', high.nodes.out1 && high.nodes.out1.status === 'done', high.nodes.out1 && high.nodes.out1.status)
  check('number value stays numeric', high.nodes.out1 && high.nodes.out1.outputs && high.nodes.out1.outputs.value === 42,
    typeof (high.nodes.out1 && high.nodes.out1.outputs && high.nodes.out1.outputs.value))
  const low = await runNum(3)
  check('numeric edge stays closed below the threshold', low.nodes.out1 && low.nodes.out1.status === 'skipped', low.nodes.out1 && low.nodes.out1.status)
  const bad = await runNum('not-a-number')
  check('non-numeric input fails the input node clearly',
    bad.status === 'failed' && String(bad.nodes.in1.error || '').includes('需要数字'),
    bad.nodes.in1 && bad.nodes.in1.error)

  // A model-produced number is parsed on the declared numeric port.
  const numberAgent = await create('agent', {
    name: `打分员-${suffix}`,
    goal: '只输出一个 7,不要任何解释。',
    systemPrompt: '只输出数字。',
    inputs: [],
    outputs: [{ name: 'score', type: 'number' }],
    outputFormat: 'text',
  })
  const numberFlow = await create('workflow', {
    id: `test-num-agent-${suffix}`,
    name: `数值输出 ${suffix}`,
    nodes: [
      { id: 'a1', type: 'agent', name: '打分员', position: { x: 0, y: 0 }, ref: numberAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
      { id: 'out1', type: 'output', name: '结果', position: { x: 320, y: 0 }, fields: [{ name: 'score', type: 'number' }] },
    ],
    edges: [{
      id: 'e1',
      from: { node: 'a1', port: 'score' },
      to: { node: 'out1', port: 'score' },
      condition: { kind: 'number', op: 'gte', value: 5 },
    }],
  })
  const numberRun = await call('POST', `/workflows/${encodeURIComponent(numberFlow.id)}/run`, { inputs: {} })
  let numberState = numberRun
  for (let i = 0; i < 60 && numberState.status === 'running'; i += 1) {
    await delay(400)
    numberState = await call('GET', `/runs/${encodeURIComponent(numberRun.id)}`)
  }
  const agentScore = numberState.nodes.a1 && numberState.nodes.a1.outputs ? numberState.nodes.a1.outputs.score : null
  check('agent number port parses the reply', typeof agentScore === 'number' && agentScore === 7, String(agentScore))
  check('numeric condition routes the branch', numberState.nodes.out1 && numberState.nodes.out1.status === 'done',
    numberState.nodes.out1 && numberState.nodes.out1.status)
  check('number output keeps its type', numberState.nodes.out1 && numberState.nodes.out1.outputs && numberState.nodes.out1.outputs.score === 7,
    typeof (numberState.nodes.out1 && numberState.nodes.out1.outputs && numberState.nodes.out1.outputs.score))

  // ---- J. list ports and per-element fan-out
  const listFlow = await create('workflow', {
    id: `test-list-${suffix}`,
    name: `列表拆分 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'items', type: 'list', required: true }] },
      { id: 'out1', type: 'output', name: '逐个', position: { x: 320, y: 0 }, fields: [{ name: 'item', type: 'text' }] },
    ],
    edges: [{
      id: 'e1',
      from: { node: 'in1', port: 'items' },
      to: { node: 'out1', port: 'item' },
      condition: null,
      fork: true,
    }],
  })
  const listRun = await call('POST', `/workflows/${encodeURIComponent(listFlow.id)}/run`, {
    inputs: { items: '["alpha","beta","gamma"]' },
  })
  let listState = listRun
  for (let i = 0; i < 20 && listState.status === 'running'; i += 1) {
    await delay(250)
    listState = await call('GET', `/runs/${encodeURIComponent(listRun.id)}`)
  }
  const listNode = listState.nodes.out1 || {}
  check('forked node runs once per element', listNode.batch && listNode.batch.count === 3 && listNode.batch.done === 3,
    JSON.stringify(listNode.batch && { count: listNode.batch.count, done: listNode.batch.done }))
  const forkedValues = listNode.outputs ? listNode.outputs.item : null
  check('forked outputs are aggregated into an array',
    Array.isArray(forkedValues) && forkedValues.length === 3 && forkedValues[0] === 'alpha',
    JSON.stringify(forkedValues))

  // An empty list skips the node instead of running it once with nothing.
  const emptyRun = await call('POST', `/workflows/${encodeURIComponent(listFlow.id)}/run`, { inputs: { items: '[]' } })
  let emptyState = emptyRun
  for (let i = 0; i < 10 && emptyState.status === 'running'; i += 1) {
    await delay(200)
    emptyState = await call('GET', `/runs/${encodeURIComponent(emptyRun.id)}`)
  }
  check('empty list skips the forked node', emptyState.nodes.out1 && emptyState.nodes.out1.status === 'skipped',
    emptyState.nodes.out1 && emptyState.nodes.out1.status)

  // A directory forks into one file per element.
  const dirFiles = path.join(process.cwd(), `.nightraid-fork-${suffix}`)
  cleanupPaths.push(dirFiles)
  fs.mkdirSync(dirFiles, { recursive: true })
  fs.writeFileSync(path.join(dirFiles, 'a.txt'), 'a', 'utf8')
  fs.writeFileSync(path.join(dirFiles, 'b.txt'), 'b', 'utf8')
  const dirForkFlow = await create('workflow', {
    id: `test-dir-fork-${suffix}`,
    name: `目录拆分 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'folder', type: 'dir', required: true }] },
      { id: 'out1', type: 'output', name: '每个文件', position: { x: 320, y: 0 }, fields: [{ name: 'file', type: 'file' }] },
    ],
    edges: [{
      id: 'e1',
      from: { node: 'in1', port: 'folder' },
      to: { node: 'out1', port: 'file' },
      condition: null,
      fork: true,
    }],
  })
  const dirForkRun = await call('POST', `/workflows/${encodeURIComponent(dirForkFlow.id)}/run`, {
    inputs: { folder: { kind: 'dir', path: dirFiles, name: path.basename(dirFiles), mediaType: 'inode/directory', bytes: 0 } },
  })
  let dirForkState = dirForkRun
  for (let i = 0; i < 20 && dirForkState.status === 'running'; i += 1) {
    await delay(250)
    dirForkState = await call('GET', `/runs/${encodeURIComponent(dirForkRun.id)}`)
  }
  const dirForkNode = dirForkState.nodes.out1 || {}
  check('directory forks into one item per file',
    dirForkNode.batch && dirForkNode.batch.count === 2 && dirForkNode.batch.done === 2,
    JSON.stringify(dirForkNode.batch && { count: dirForkNode.batch.count }))
  const files = dirForkNode.outputs ? dirForkNode.outputs.file : null
  check('each directory element is a file value',
    Array.isArray(files) && files.length === 2 && files.every((item) => item && item.kind === 'file'))

  // A real agent runs once per element and reports one conversation each.
  const echoAgent = await create('agent', {
    name: `回显员-${suffix}`,
    goal: '原样输出收到的内容,不要解释。',
    systemPrompt: '只回显内容。',
    inputs: [{ name: 'item', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'list' }],
    outputFormat: 'text',
  })
  const agentForkFlow = await create('workflow', {
    id: `test-agent-fork-${suffix}`,
    name: `Agent 拆分 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'items', type: 'list', required: true }] },
      { id: 'a1', type: 'agent', name: '回显员', position: { x: 320, y: 0 }, ref: echoAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
    ],
    edges: [{
      id: 'e1',
      from: { node: 'in1', port: 'items' },
      to: { node: 'a1', port: 'item' },
      condition: null,
      fork: true,
    }],
  })
  const agentForkRun = await call('POST', `/workflows/${encodeURIComponent(agentForkFlow.id)}/run`, {
    inputs: { items: '["one","two"]' },
  })
  let agentForkState = agentForkRun
  for (let i = 0; i < 60 && agentForkState.status === 'running'; i += 1) {
    await delay(400)
    agentForkState = await call('GET', `/runs/${encodeURIComponent(agentForkRun.id)}`)
  }
  const agentForkNode = agentForkState.nodes.a1 || {}
  check('agent forks once per element', agentForkNode.batch && agentForkNode.batch.count === 2 && agentForkNode.batch.done === 2,
    JSON.stringify(agentForkNode.batch && { count: agentForkNode.batch.count, done: agentForkNode.batch.done }))
  check('each fork element keeps its own conversation', Array.isArray(agentForkNode.sessions) && agentForkNode.sessions.length >= 2,
    `${(agentForkNode.sessions || []).length} sessions`)
  check('list output from a forked agent is an array', Array.isArray(agentForkNode.outputs && agentForkNode.outputs.text),
    typeof (agentForkNode.outputs && agentForkNode.outputs.text))

  // ---- K. a workflow exported as a team runs as a nested run
  const teamSource = await create('workflow', {
    id: `test-team-src-${suffix}`,
    name: `子流程 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'topic', type: 'text', required: true }] },
      { id: 'out1', type: 'output', name: '结果', position: { x: 300, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'topic' }, to: { node: 'out1', port: 'text' } }],
  })
  const exportedTeam = await call('POST', `/workflows/${encodeURIComponent(teamSource.id)}/team`, {})
  created.teams.push(exportedTeam.id)
  check('workflow exports as a team',
    exportedTeam.workflowId === teamSource.id && (exportedTeam.inputs || []).some((port) => port.name === 'topic'),
    exportedTeam.id)
  check('exported team exposes the graph outputs',
    (exportedTeam.outputs || []).some((port) => port.name === 'text'))

  const teamUseFlow = await create('workflow', {
    id: `test-team-use-${suffix}`,
    name: `使用 team ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'topic', type: 'text', required: true }] },
      { id: 't1', type: 'team', name: '子流程', position: { x: 320, y: 0 }, ref: exportedTeam.id, overrides: { goal: '' } },
      { id: 'out1', type: 'output', name: '结果', position: { x: 640, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'topic' }, to: { node: 't1', port: 'topic' } },
      { id: 'e2', from: { node: 't1', port: 'text' }, to: { node: 'out1', port: 'text' } },
    ],
  })
  const teamRun = await call('POST', `/workflows/${encodeURIComponent(teamUseFlow.id)}/run`, { inputs: { topic: 'hello team' } })
  let teamState = teamRun
  for (let i = 0; i < 30 && teamState.status === 'running'; i += 1) {
    await delay(250)
    teamState = await call('GET', `/runs/${encodeURIComponent(teamRun.id)}`)
  }
  const teamNode = teamState.nodes.t1 || {}
  check('team node runs its workflow as a sub-run', teamState.status === 'succeeded' && teamNode.status === 'done', teamState.status)
  check('team output comes from the sub-workflow',
    teamNode.outputs && teamNode.outputs.text === 'hello team',
    JSON.stringify(teamNode.outputs))
  check('team node records the sub-run id', Boolean(teamNode.subRunId), teamNode.subRunId)
  if (teamNode.subRunId) {
    const subRun = await call('GET', `/runs/${encodeURIComponent(teamNode.subRunId)}`)
    check('sub-run is queryable and points at the graph',
      subRun.workflowId === teamSource.id && subRun.parentRunId === teamRun.id)
  }

  // ---- L. interaction edges form a council with rounds and a verdict
  const councilJudge = await create('agent', {
    name: `主席-${suffix}`,
    goal: '综合其他评审意见给出最终结论。',
    systemPrompt: '你是评审团主席。给出明确结论与理由。',
    inputs: [{ name: 'topic', type: 'text', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const councilMember = await create('agent', {
    name: `评审员-${suffix}`,
    goal: '从风险角度评审议题并给出投票。',
    systemPrompt: '你是评审员。给出你的投票与理由。',
    inputs: [{ name: 'topic', type: 'text', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const councilFlow = await create('workflow', {
    id: `test-council-${suffix}`,
    name: `评审团 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '主题', position: { x: 0, y: 0 }, fields: [{ name: 'topic', type: 'text', required: true }] },
      { id: 'j1', type: 'agent', name: '主席', position: { x: 320, y: 0 }, ref: councilJudge.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
      { id: 'm1', type: 'agent', name: '评审员', position: { x: 320, y: 220 }, ref: councilMember.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
      { id: 'out1', type: 'output', name: '结论', position: { x: 660, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'topic' }, to: { node: 'j1', port: 'topic' } },
      { id: 'e2', from: { node: 'in1', port: 'topic' }, to: { node: 'm1', port: 'topic' } },
      { id: 'e3', from: { node: 'j1', port: '' }, to: { node: 'm1', port: '' }, kind: 'interaction', rounds: 2, judge: 'j1' },
      { id: 'e4', from: { node: 'j1', port: 'text' }, to: { node: 'out1', port: 'text' } },
    ],
  })
  const councilRun = await call('POST', `/workflows/${encodeURIComponent(councilFlow.id)}/run`, {
    inputs: { topic: '是否上线这个新功能' },
  })
  let councilState = councilRun
  for (let i = 0; i < 120 && councilState.status === 'running'; i += 1) {
    await delay(500)
    councilState = await call('GET', `/runs/${encodeURIComponent(councilRun.id)}`)
  }
  const judgeState = councilState.nodes.j1 || {}
  const memberState = councilState.nodes.m1 || {}
  check('council run succeeds', councilState.status === 'succeeded', councilState.status)
  check('council members each keep one session per round',
    Array.isArray(memberState.sessions) && memberState.sessions.length === 2,
    `${(memberState.sessions || []).length} sessions`)
  check('the judge adds a verdict session',
    Array.isArray(judgeState.sessions) && judgeState.sessions.length === 3,
    `${(judgeState.sessions || []).length} sessions`)
  check('council records its rounds and judge',
    judgeState.council && judgeState.council.rounds === 2 && Boolean(judgeState.council.judge),
    JSON.stringify(judgeState.council && { rounds: judgeState.council.rounds, judge: judgeState.council.judge }))
  check('verdict reaches the output node',
    councilState.nodes.out1 && councilState.nodes.out1.status === 'done'
      && Boolean(councilState.outputs && councilState.outputs.text),
    councilState.nodes.out1 && councilState.nodes.out1.status)

  // ---- O. bounded retry edges (no model calls: condition nodes only)
  const retryFlow = await create('workflow', {
    id: `test-retry-${suffix}`,
    name: `回边重试 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '文本', position: { x: 0, y: 0 }, fields: [{ name: 'text', type: 'text', required: true }] },
      { id: 'gate', type: 'condition', name: '需要重试?', position: { x: 300, y: 0 }, test: { kind: 'contains', value: 'loop' } },
      { id: 'body', type: 'condition', name: '处理', position: { x: 600, y: 0 }, test: { kind: 'always', value: '' } },
      { id: 'out1', type: 'output', name: '结果', position: { x: 900, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'text' }, to: { node: 'gate', port: 'in' } },
      { id: 'e2', from: { node: 'gate', port: 'pass' }, to: { node: 'body', port: 'in' } },
      { id: 'e3', from: { node: 'body', port: 'pass' }, to: { node: 'out1', port: 'text' } },
      {
        id: 'r1',
        from: { node: 'gate', port: 'pass' },
        to: { node: 'body', port: 'in' },
        kind: 'retry',
        rounds: 2,
        condition: { kind: 'contains', value: 'loop' },
        passContext: false,
      },
    ],
  })
  const retryRun = await call('POST', `/workflows/${encodeURIComponent(retryFlow.id)}/run`, { inputs: { text: 'loop' } })
  let retryState = retryRun
  for (let i = 0; i < 40 && retryState.status === 'running'; i += 1) {
    await delay(150)
    retryState = await call('GET', `/runs/${encodeURIComponent(retryRun.id)}`)
  }
  check('retry edge reruns its target', retryState.status === 'succeeded' && retryState.retries && retryState.retries.r1 === 2,
    JSON.stringify(retryState.retries || {}))
  check('retry rounds are logged', Array.isArray(retryState.log) && retryState.log.some((entry) => String(entry.message).includes('回边重试')))

  // ---- P. agent/team folders
  const folderTarget = await create('agent', {
    name: `归档测试-${suffix}`,
    goal: '仅用于文件夹测试',
    systemPrompt: '',
    inputs: [{ name: 'text', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const movedAgent = await call('POST', '/library/move', { kind: 'agent', id: folderTarget.id, folder: '测试/归档' })
  check('agent moves into a nested folder', movedAgent.folder === '测试/归档', movedAgent.folder)
  const catalogAfterMove = await call('GET', '/state')
  check('folder persists in the catalog',
    Boolean(catalogAfterMove.agents.find((item) => item.id === folderTarget.id && item.folder === '测试/归档')))
  const movedBack = await call('POST', '/library/move', { kind: 'agent', id: folderTarget.id, folder: '' })
  check('agent returns to the root folder', movedBack.folder === '', JSON.stringify(movedBack.folder))

  // ---- Q. tool assets and tool nodes
  const toolDir = path.join(os.tmpdir(), `nightraid-tool-${suffix}`)
  fs.mkdirSync(toolDir, { recursive: true })
  const scriptPath = path.join(toolDir, 'echo.js')
  fs.writeFileSync(scriptPath, [
    'const args = process.argv.slice(2)',
    'const out = {}',
    'for (let i = 0; i < args.length; i += 2) out[String(args[i]).replace(/^--/, "")] = args[i + 1]',
    'process.stdout.write(JSON.stringify({ text: "tool:" + (out.text || "") }))',
  ].join('\n'), 'utf8')
  const toolAsset = await create('tool', {
    name: `回显工具-${suffix}`,
    description: '把输入拼进输出',
    kind: 'node',
    path: scriptPath,
    interpreter: process.execPath,
    argStyle: 'args',
    inputs: [{ name: 'text', type: 'text', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  check('tool asset is created', Boolean(toolAsset.id), toolAsset.name)
  const toolFlow = await create('workflow', {
    id: `test-tool-${suffix}`,
    name: `工具节点 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'text', type: 'text', required: true }] },
      { id: 't1', type: 'tool', name: '回显', position: { x: 320, y: 0 }, ref: toolAsset.id },
      { id: 'out1', type: 'output', name: '结果', position: { x: 640, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'text' }, to: { node: 't1', port: 'text' } },
      { id: 'e2', from: { node: 't1', port: 'text' }, to: { node: 'out1', port: 'text' } },
    ],
  })
  const toolRun = await call('POST', `/workflows/${encodeURIComponent(toolFlow.id)}/run`, { inputs: { text: 'hello' } })
  let toolState = toolRun
  for (let i = 0; i < 60 && toolState.status === 'running'; i += 1) {
    await delay(200)
    toolState = await call('GET', `/runs/${encodeURIComponent(toolRun.id)}`)
  }
  check('tool node runs the script', toolState.status === 'succeeded' && toolState.nodes.t1.status === 'done',
    toolState.nodes.t1 && toolState.nodes.t1.error)
  check('tool stdout becomes the node output',
    String((toolState.nodes.t1.outputs || {}).text || '').includes('tool:hello'),
    JSON.stringify((toolState.nodes.t1.outputs || {}).text))
  fs.rmSync(toolDir, { recursive: true, force: true })

  // ---- R. native agent execution
  const nativeAgent = await call('POST', '/agents', {
    name: `原生节点-${suffix}`,
    mode: 'agent',
    goal: '用一句话回答:你正在以 DSH agent 的身份运行吗?',
    systemPrompt: '只输出一句话。',
    inputs: [{ name: 'text', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  created.agents.push(nativeAgent.id)
  const nativeFlow = await create('workflow', {
    id: `test-native-${suffix}`,
    name: `原生节点 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'text', type: 'text', required: false }] },
      { id: 'a1', type: 'agent', name: '原生', position: { x: 320, y: 0 }, ref: nativeAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
    ],
    edges: [{ id: 'e1', from: { node: 'in1', port: 'text' }, to: { node: 'a1', port: 'text' } }],
  })
  const nativeRun = await call('POST', `/workflows/${encodeURIComponent(nativeFlow.id)}/run`, { inputs: { text: 'ping' } })
  let nativeState = nativeRun
  for (let i = 0; i < 180 && nativeState.status === 'running'; i += 1) {
    await delay(1000)
    nativeState = await call('GET', `/runs/${encodeURIComponent(nativeRun.id)}`)
  }
  const nativeNode = nativeState.nodes.a1 || {}
  check('native node run succeeds', nativeState.status === 'succeeded', nativeState.status + ' ' + (nativeNode.error || ''))
  check('native node records a DSH session id',
    Boolean(nativeNode.sessions && nativeNode.sessions[0] && nativeNode.sessions[0].sessionId),
    JSON.stringify((nativeNode.sessions || [])[0] && (nativeNode.sessions[0].sessionId || '')))
  check('native node marks itself native', Boolean(nativeNode.sessions && nativeNode.sessions[0] && nativeNode.sessions[0].native))

  // ---- S. ephemeral sandbox runs
  const beforeSandbox = await call('GET', '/state')
  const beforeRuns = await call('GET', '/runs')
  const sandbox = await call('POST', '/sandbox/run', {
    agents: [{ key: 'probe', name: `沙盒探针-${suffix}`, mode: 'model', goal: '只输出 OK', inputs: [{ name: 'text', type: 'text' }], outputs: [{ name: 'text', type: 'text' }] }],
    workflow: {
      name: `沙盒流程-${suffix}`,
      nodes: [
        { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'text', type: 'text', required: false }] },
        { id: 'c1', type: 'condition', name: '含 OK?', position: { x: 300, y: 0 }, test: { kind: 'contains', value: 'OK' } },
        { id: 'out1', type: 'output', name: '结果', position: { x: 600, y: 0 }, fields: [{ name: 'text', type: 'text' }] },
      ],
      edges: [
        { id: 'e1', from: { node: 'in1', port: 'text' }, to: { node: 'c1', port: 'in' } },
        { id: 'e2', from: { node: 'c1', port: 'pass' }, to: { node: 'out1', port: 'text' } },
      ],
    },
    inputs: { text: 'OK-123' },
  })
  check('sandbox run succeeds', sandbox.status === 'succeeded', sandbox.status)
  check('sandbox output is produced', String((sandbox.outputs || {}).text || '').includes('OK-123'))
  const afterSandbox = await call('GET', '/state')
  const afterRuns = await call('GET', '/runs')
  check('sandbox leaves no definitions behind',
    afterSandbox.agents.length === beforeSandbox.agents.length
      && afterSandbox.workflows.length === beforeSandbox.workflows.length,
    `agents ${beforeSandbox.agents.length}->${afterSandbox.agents.length}, workflows ${beforeSandbox.workflows.length}->${afterSandbox.workflows.length}`)
  check('sandbox leaves no run record behind', afterRuns.runs.length === beforeRuns.runs.length,
    `${beforeRuns.runs.length} -> ${afterRuns.runs.length}`)

  // ---- M. message channels between nodes
  const relayer = await create('agent', {
    name: `情报员-${suffix}`,
    goal: '只输出一句话:目标已确认存在高风险接口。',
    systemPrompt: '一句话回答。',
    inputs: [{ name: 'topic', type: 'text', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const receiver = await create('agent', {
    name: `处置员-${suffix}`,
    goal: '复述你收到的消息,不要添加新内容。',
    systemPrompt: '只复述收到的消息。',
    inputs: [{ name: 'topic', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const messageFlow = await create('workflow', {
    id: `test-message-${suffix}`,
    name: `消息通道 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'topic', type: 'text', required: true }] },
      { id: 'a1', type: 'agent', name: '情报员', position: { x: 300, y: 0 }, ref: relayer.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
      { id: 'b1', type: 'agent', name: '处置员', position: { x: 620, y: 0 }, ref: receiver.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'topic' }, to: { node: 'a1', port: 'topic' } },
      { id: 'e2', from: { node: 'a1', port: '' }, to: { node: 'b1', port: '' }, kind: 'message', deliver: 'output' },
    ],
  })
  const messageRun = await call('POST', `/workflows/${encodeURIComponent(messageFlow.id)}/run`, { inputs: { topic: '目标站点' } })
  let messageState = messageRun
  for (let i = 0; i < 90 && messageState.status === 'running'; i += 1) {
    await delay(400)
    messageState = await call('GET', `/runs/${encodeURIComponent(messageRun.id)}`)
  }
  const senderState = messageState.nodes.a1 || {}
  const targetState = messageState.nodes.b1 || {}
  check('message channel run succeeds', messageState.status === 'succeeded', messageState.status)
  check('sender records what it handed over',
    Array.isArray(senderState.sent) && senderState.sent.length === 1,
    JSON.stringify(senderState.sent && senderState.sent.length))
  check('receiver records the delivered message',
    Array.isArray(targetState.received) && targetState.received.length === 1,
    JSON.stringify(targetState.received && targetState.received.length))
  const targetSession = (targetState.sessions && targetState.sessions[0]) || null
  check('message text reaches the receiver prompt',
    Boolean(targetSession && String(targetSession.user).includes('高风险接口')),
    targetSession ? 'ok' : 'missing')

  // Explicit hand-over: the sender decides what the receiver gets.
  const sender2 = await create('agent', {
    name: `转交员-${suffix}`,
    goal: '按指令输出一行转交块。',
    systemPrompt: '严格遵守指令,只输出要求的那一行。',
    inputs: [{ name: 'topic', type: 'text', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const receiver2 = await create('agent', {
    name: `接收员-${suffix}`,
    goal: '复述收到的消息。',
    systemPrompt: '只复述收到的消息。',
    inputs: [{ name: 'topic', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const requestFlow = await create('workflow', {
    id: `test-request-${suffix}`,
    name: `显式转交 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '输入', position: { x: 0, y: 0 }, fields: [{ name: 'topic', type: 'text', required: true }] },
      { id: 'a1', type: 'agent', name: '转交员', position: { x: 300, y: 0 }, ref: sender2.id, overrides: { goal: '请只输出这一行,不要任何解释:<nightraid:send to="接收员">机密线索:端口 8080</nightraid:send>', systemPrompt: '', outputFormat: '' } },
      { id: 'b1', type: 'agent', name: '接收员', position: { x: 620, y: 0 }, ref: receiver2.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'topic' }, to: { node: 'a1', port: 'topic' } },
      { id: 'e2', from: { node: 'a1', port: '' }, to: { node: 'b1', port: '' }, kind: 'message', deliver: 'request' },
    ],
  })
  const requestRun = await call('POST', `/workflows/${encodeURIComponent(requestFlow.id)}/run`, { inputs: { topic: '继续' } })
  let requestState = requestRun
  for (let i = 0; i < 90 && requestState.status === 'running'; i += 1) {
    await delay(400)
    requestState = await call('GET', `/runs/${encodeURIComponent(requestRun.id)}`)
  }
  const requestReceiver = requestState.nodes.b1 || {}
  const delivered = (requestReceiver.received && requestReceiver.received[0]) || null
  check('explicit hand-over reaches the target',
    Boolean(delivered && String(delivered.content).includes('8080')),
    delivered ? String(delivered.content).slice(0, 60) : 'missing')
  const senderText = requestState.nodes.a1 && requestState.nodes.a1.outputs ? String(requestState.nodes.a1.outputs.text || '') : ''
  check('send blocks are stripped from the sender output',
    !senderText.includes('nightraid:send'),
    senderText.slice(0, 60))

  // ---- N. several edges into one input port
  const lowAgent = await create('agent', {
    name: `低值员-${suffix}`,
    goal: '只输出 LOW 这个词。',
    systemPrompt: '只输出 LOW。',
    inputs: [{ name: 'value', type: 'number', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const highAgent = await create('agent', {
    name: `高值员-${suffix}`,
    goal: '只输出 HIGH 这个词。',
    systemPrompt: '只输出 HIGH。',
    inputs: [{ name: 'value', type: 'number', required: true }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const mergeAgent = await create('agent', {
    name: `汇总-${suffix}`,
    goal: '把收到的一行内容原样复述出来。',
    systemPrompt: '原样复述输入,不要解释。',
    inputs: [{ name: 'text', type: 'text', required: false }],
    outputs: [{ name: 'text', type: 'text' }],
  })
  const branchFlow = await create('workflow', {
    id: `test-branch-${suffix}`,
    name: `分支合并 ${suffix}`,
    nodes: [
      { id: 'in1', type: 'input', name: '数值', position: { x: 0, y: 200 }, fields: [{ name: 'value', type: 'number', required: true }] },
      { id: 'low', type: 'agent', name: '低值员', position: { x: 320, y: 60 }, ref: lowAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
      { id: 'high', type: 'agent', name: '高值员', position: { x: 320, y: 360 }, ref: highAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
      { id: 'merge', type: 'agent', name: '汇总', position: { x: 660, y: 200 }, ref: mergeAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
      { id: 'out1', type: 'output', name: '结果', position: { x: 980, y: 200 }, fields: [{ name: 'text', type: 'text' }] },
    ],
    edges: [
      { id: 'e1', from: { node: 'in1', port: 'value' }, to: { node: 'low', port: 'value' }, condition: { kind: 'number', op: 'lt', value: 50 } },
      { id: 'e2', from: { node: 'in1', port: 'value' }, to: { node: 'high', port: 'value' }, condition: { kind: 'number', op: 'gte', value: 50 } },
      { id: 'e3', from: { node: 'low', port: 'text' }, to: { node: 'merge', port: 'text' } },
      { id: 'e4', from: { node: 'high', port: 'text' }, to: { node: 'merge', port: 'text' } },
      { id: 'e5', from: { node: 'merge', port: 'text' }, to: { node: 'out1', port: 'text' } },
    ],
  })
  const runBranch = async (value) => {
    const started = await call('POST', `/workflows/${encodeURIComponent(branchFlow.id)}/run`, { inputs: { value } })
    let state = started
    for (let i = 0; i < 90 && state.status === 'running'; i += 1) {
      await delay(400)
      state = await call('GET', `/runs/${encodeURIComponent(started.id)}`)
    }
    return state
  }
  const lowRun = await runBranch(42)
  check('two edges into one port are accepted',
    lowRun.status === 'succeeded' && lowRun.nodes.merge && lowRun.nodes.merge.status === 'done',
    lowRun.status)
  check('only the matching branch runs', lowRun.nodes.low.status === 'done' && lowRun.nodes.high.status === 'skipped',
    `${lowRun.nodes.low.status}/${lowRun.nodes.high.status}`)
  const mergeSession = (lowRun.nodes.merge.sessions && lowRun.nodes.merge.sessions[0]) || null
  check('merge node receives the taken branch only',
    Boolean(mergeSession && String(mergeSession.user).includes('LOW') && !String(mergeSession.user).includes('HIGH')),
    mergeSession ? 'ok' : 'missing')
  const highRun = await runBranch(77)
  check('the other branch runs for the other value',
    highRun.nodes.high.status === 'done' && highRun.nodes.low.status === 'skipped',
    `${highRun.nodes.low.status}/${highRun.nodes.high.status}`)

  // Two unconditional sources into one port merge in order.
  const sourceA = { id: 'srcA', type: 'input', name: 'A', position: { x: 0, y: 0 }, fields: [{ name: 'first', type: 'text', required: true }] }
  const sourceB = { id: 'srcB', type: 'input', name: 'B', position: { x: 0, y: 200 }, fields: [{ name: 'second', type: 'text', required: true }] }
  const mergeTwoFlow = await create('workflow', {
    id: `test-merge2-${suffix}`,
    name: `多线合并 ${suffix}`,
    nodes: [
      sourceA,
      sourceB,
      { id: 'merge', type: 'agent', name: '汇总', position: { x: 340, y: 100 }, ref: mergeAgent.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
    ],
    edges: [
      { id: 'm1', from: { node: 'srcA', port: 'first' }, to: { node: 'merge', port: 'text' } },
      { id: 'm2', from: { node: 'srcB', port: 'second' }, to: { node: 'merge', port: 'text' } },
    ],
  })
  const mergeTwoRun = await call('POST', `/workflows/${encodeURIComponent(mergeTwoFlow.id)}/run`, {
    inputs: { first: 'FIRST-PART', second: 'SECOND-PART' },
  })
  let mergeTwoState = mergeTwoRun
  for (let i = 0; i < 90 && mergeTwoState.status === 'running'; i += 1) {
    await delay(400)
    mergeTwoState = await call('GET', `/runs/${encodeURIComponent(mergeTwoRun.id)}`)
  }
  const mergeTwoSession = (mergeTwoState.nodes.merge && mergeTwoState.nodes.merge.sessions && mergeTwoState.nodes.merge.sessions[0]) || null
  const mergeTwoUser = mergeTwoSession ? String(mergeTwoSession.user) : ''
  check('both triggered edges merge into one value',
    mergeTwoUser.includes('FIRST-PART') && mergeTwoUser.includes('SECOND-PART'),
    mergeTwoSession ? 'ok' : 'missing')

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  return failed.length === 0
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

let ok = false
try {
  ok = await main()
} catch (error) {
  console.error('ERROR', error.message)
} finally {
  await cleanup()
}
process.exit(ok ? 0 : 1)