/**
 * Smoke test for the client half of @local/nightraid-orchestrator.
 *
 * It mounts the exact bundle the Web page loads into a real React tree inside
 * jsdom, stubs `fetch`, and asserts:
 *   1. the bundle registers both slots through the plugin's apply(),
 *   2. the launcher renders and opens the editor,
 *   3. the editor renders a workflow graph (nodes, ports, edges) from the API,
 *   4. opening the agent editor renders its fields.
 *
 * This is a local harness, not shipped with the plugin.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundlePath = path.resolve(here, '../../plugin/client.js')
const code = fs.readFileSync(bundlePath, 'utf8')

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:60652/',
  pretendToBeVisual: true,
})
global.window = dom.window
global.document = dom.window.document
for (const name of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  global[name] = dom.window[name]
}
try {
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true })
} catch {
  // newer Node exposes a read-only navigator; jsdom's is reachable from window
}
global.confirm = () => true

const state = {
  agents: [
    {
      id: 'research',
      name: '调研员',
      folder: '调研',
      goal: '产出要点清单',
      systemPrompt: '你是调研专家',
      instructions: '',
      inputs: [{ name: 'target', type: 'text', required: true, description: '' }],
      outputs: [{ name: 'text', type: 'text', description: '' }],
      outputFormat: 'text',
      model: { provider: null, model: null, reasoningEffort: null, temperature: null, maxTokens: null },
    },
  ],
  teams: [],
  workflows: [
    {
      id: 'flow-1',
      name: '示例流程',
      description: '输入 → 调研 → 输出',
      version: 1,
      nodes: [
        { id: 'n1', type: 'input', name: '范围', position: { x: 20, y: 40 }, fields: [{ name: 'target', type: 'text', required: true }, { name: 'shot', type: 'image', required: false }, { name: 'folder', type: 'dir', required: false }] },
        { id: 'n2', type: 'agent', name: '调研员', position: { x: 320, y: 40 }, ref: 'research', overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
        { id: 'n3', type: 'output', name: '报告', position: { x: 640, y: 40 }, fields: [{ name: 'text', type: 'text' }], targetDir: 'C:/tmp/out', naming: 'run' },
      ],
      edges: [
        { id: 'e1', from: { node: 'n1', port: 'target' }, to: { node: 'n2', port: 'target' }, condition: null },
        { id: 'e2', from: { node: 'n2', port: 'text' }, to: { node: 'n3', port: 'text' }, condition: null },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    },
  ],
  runs: [
    {
      id: 'run-1',
      workflowId: 'flow-1',
      workflowName: '示例流程',
      status: 'running',
      startedAt: Date.now() - 4000,
      endedAt: 0,
      inputs: { target: 'example.com' },
      outputs: {},
      edges: {},
      log: [{ time: Date.now(), node: null, level: 'info', message: '开始运行' }],
      usage: { inputTokens: 12, outputTokens: 34 },
      nodes: {
        n1: { id: 'n1', type: 'input', name: '范围', status: 'done', outputs: { target: 'example.com' }, sessions: [], startedAt: Date.now() - 4000, endedAt: Date.now() - 3990, error: null, usage: null },
        n2: {
          id: 'n2',
          type: 'agent',
          name: '调研员',
          status: 'done',
          outputs: { text: '发现 3 个子域', score: 42 },
          error: null,
          startedAt: Date.now() - 3900,
          endedAt: Date.now() - 2000,
          usage: { inputTokens: 10, outputTokens: 20 },
          sessions: [
            {
              label: '调研员',
              role: 'agent',
              provider: 'bailian',
              model: 'deepseek-v4.1-flash-1017',
              system: '你是一名调研专家',
              user: '<<<DATA run name="target">>>example.com<<<END>>>',
              assistant: '发现 3 个子域',
              reasoning: '',
              usage: { inputTokens: 10, outputTokens: 20 },
              startedAt: Date.now() - 3900,
              endedAt: Date.now() - 2000,
            },
          ],
        },
        n3: { id: 'n3', type: 'output', name: '报告', status: 'pending', outputs: {}, sessions: [], startedAt: 0, endedAt: 0, error: null, usage: null },
      },
    },
  ],
  defaults: { provider: 'bailian', model: 'deepseek-v4.1-flash-1017', reasoningEffort: '' },
  dataDir: 'C:/tmp/nightraid',
  warnings: [],
}

const calls = []
global.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), method: options.method || 'GET' })
  const target = String(url)
  let body = { ok: true }
  if (target.includes('/state')) body = state
  else if (target.includes('/models')) body = { providers: [{ id: 'bailian', name: 'Bailian' }], models: [{ id: 'm1', name: 'M1' }], defaults: state.defaults }
  else if (target.includes('/examples')) body = { examples: [{ id: 'basic', name: '基础链路', description: '最小链路', features: ['Agent'] }] }
  else if (target.includes('/listing')) body = { ok: true, path: 'C:/tmp', name: 'tmp', count: 2, truncated: false, entries: [{ name: 'a.txt', dir: false }] }
  else if (target.includes('/runs/run-1')) body = state.runs[0]
  else if (target.includes('/runs')) body = { runs: state.runs }
  else if (target.includes('/workflows/')) body = state.workflows[0]
  return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify(body) }
}
global.window.fetch = global.fetch

let factory = null
global.window.__ModuleLoader__ = {
  load: (entry) => {
    factory = entry.factory
  },
}

new Function('window', 'document', 'fetch', code)(global.window, global.document, global.fetch)
if (!factory) throw new Error('bundle did not register a factory')

const requireFromHere = createRequire(import.meta.url)
const React = requireFromHere('react')
const { createRoot } = requireFromHere('react-dom/client')
const { act } = requireFromHere('react-dom/test-utils')

const primitives = {
  Menu: (props) => React.createElement(
    'div',
    { className: 'nr-stub-menu', 'data-open': props.open ? '1' : '0' },
    props.anchor,
    props.open
      ? React.createElement('div', { className: 'nr-stub-menu-list' },
        props.items.map((item) => React.createElement(
          'button',
          { key: item.id, type: 'button', 'data-item': item.id, onClick: () => props.onSelect(item.id) },
          item.label)))
      : null,
  ),
  IconChevronDownOutlineRegular: () => React.createElement('span', { 'aria-hidden': 'true' }, 'v'),
}

const plugin = factory((name) => {
  if (name === 'react') return React
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`unexpected require: ${name}`)
})

const registrations = new Map()
const ctx = {
  slots: {
    inject(key, callback) {
      callback()
      return () => {}
    },
    register(spec, component) {
      const key = `${spec.name}:${spec.id || spec.key || ''}`
      registrations.set(key, { spec, component })
      return () => registrations.delete(key)
    },
  },
}
plugin.apply(ctx)

const results = []
const check = (name, condition, detail = '') => {
  results.push({ name, ok: Boolean(condition) })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

check('registers the panel, the launcher and the composer control', registrations.size === 3, [...registrations.keys()].join(', '))
check('main panel registered', registrations.has('main:nightraid'))
check('sidebar panel icon registered', registrations.has('sidebar.panellist:nightraid'))
check('no footer/overlay registrations remain',
  !registrations.has('sidebar.footer.action:nightraid.launcher') && !registrations.has('shell.overlay:nightraid.editor'))

// Capture the components per slot.
const bySlot = new Map()
const ctx2 = {
  slots: {
    inject(key, callback) {
      callback()
      return () => {}
    },
    register(spec, component) {
      bySlot.set(spec.name, { spec, component })
      return () => {}
    },
  },
}
plugin.apply(ctx2)
check('panellist label is localized text', typeof bySlot.get('sidebar.panellist').spec.label() === 'string')

const PanelComponent = bySlot.get('main').component
const IconComponent = bySlot.get('sidebar.panellist').component

const container = document.getElementById('root')
const root = createRoot(container)
await act(async () => {
  root.render(React.createElement(IconComponent, { size: 18, active: true }))
})
check('icon renders an svg', Boolean(container.querySelector('svg')))

const host = document.createElement('div')
host.style.height = '800px'
document.body.appendChild(host)
const panelRoot = createRoot(host)
await act(async () => {
  panelRoot.render(React.createElement(PanelComponent, {}))
})
await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 80))
})

const html = host.innerHTML
check('panel root rendered', html.includes('Nightraid 编排器'), html.slice(0, 120))
check('workflow loaded from API', html.includes('示例流程'))
check('canvas nodes rendered', html.includes('nr-node') && html.includes('调研员'))
check('edges rendered', (html.match(/nr-edge/g) || []).length >= 2)
check('palette lists agent definition', html.includes('定义库'))
check('palette offers a tool node', html.includes('工具 节点'))
check('library groups agents by folder', html.includes('调研') && html.includes('调研员') && !html.includes('根目录'))
check('workflow inspector offers team export', html.includes('另存为 Team'))
check('palette offers the example gallery', html.includes('打开示例库'))
check('agent node exposes an interaction handle', Boolean(host.querySelector('[data-interaction-handle]')))
check('agent node exposes a message handle', Boolean(host.querySelector('[data-message-handle]')))

const editButtons = Array.from(host.querySelectorAll('button')).filter((button) => button.textContent === '✎')
if (editButtons.length > 0) {
  await act(async () => {
    editButtons[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const modalHtml = host.innerHTML
  check('agent editor modal opens', modalHtml.includes('编辑 Agent') || modalHtml.includes('新建 Agent'))
  check('agent editor shows prompt field', modalHtml.includes('systemPrompt'))
  check('agent outputs offer the number type', modalHtml.includes('数值'))
} else {
  check('agent editor modal opens', false, 'no edit button found')
}

// ---- node conversations: a completed node exposes its transcript
await act(async () => {
  const dialog = host.querySelector('.nr-modal-back')
  if (dialog) {
    const cancel = Array.from(dialog.querySelectorAll('button')).find((button) => button.textContent === '取消')
    if (cancel) cancel.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  }
  await new Promise((resolve) => setTimeout(resolve, 30))
})

const badge = host.querySelector('.nr-node-msg')
check('node shows a session badge after running', Boolean(badge), badge && badge.textContent)
if (badge) {
  await act(async () => {
    badge.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const transcript = host.innerHTML
  check('session modal opens from the badge', transcript.includes('会话 · 调研员'))
  check('transcript shows the model output', transcript.includes('模型输出') && transcript.includes('发现 3 个子域'))
  check('transcript shows the system prompt block', transcript.includes('系统提示词'))
  check('transcript shows the data envelope input', transcript.includes('输入(含数据信封)') && transcript.includes('DATA run'))
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  check('session modal closes with Escape', !host.innerHTML.includes('会话 · 调研员'))
}

// ---- media: the run dialog offers a file picker for image fields
const runButton = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === '运行工作流')
  || Array.from(host.querySelectorAll('button')).find((button) => button.textContent === '运行')
if (runButton) {
  await act(async () => {
    runButton.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const dialog = host.querySelector('.nr-modal')
  const fileInput = host.querySelector('.nr-modal input[type="file"]')
  check('run dialog opens for the workflow', Boolean(dialog && dialog.textContent.includes('运行工作流')))
  check('image input renders a file picker', Boolean(fileInput))
  check('directory input renders a path field with a check action',
    Boolean(dialog && dialog.textContent.includes('检查目录') && dialog.querySelector('input[placeholder*="workspace"]')))
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
} else {
  check('run dialog opens for the workflow', false, 'no run button')
  check('image input renders a file picker', false, 'no run button')
}

// ---- double click opens the definition editor
const agentNodeEl = host.querySelector('[data-node-id="n2"]')
if (agentNodeEl) {
  await act(async () => {
    agentNodeEl.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  check('double click opens the agent editor', host.innerHTML.includes('编辑 Agent · 调研员'))
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
} else {
  check('double click opens the agent editor', false, 'agent node not found')
}
// ---- composer run control
const runRegistration = registrations.get('conversation.input.left:nightraid-run')
check('composer offers a workflow control', Boolean(runRegistration))
if (runRegistration) {
  const holder = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(holder)
  const controlRoot = createRoot(holder)
  await act(async () => {
    controlRoot.render(React.createElement(runRegistration.component, { sessionId: 'session-test' }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  check('workflow control defaults to off', holder.innerHTML.includes('编排器:关'))
  const trigger = holder.querySelector('.nr-pick-trigger')
  if (trigger) {
    await act(async () => {
      trigger.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }
  check('workflow control lists the workflows', holder.innerHTML.includes('示例流程'))
  await act(async () => { controlRoot.unmount() })
  holder.remove()
}
// ---- example gallery
const galleryButton = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === '打开示例库')
if (galleryButton) {
  await act(async () => {
    galleryButton.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const gallery = host.innerHTML
  check('example gallery opens with entries', gallery.includes('示例库') && gallery.includes('基础链路'))
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
} else {
  check('example gallery opens with entries', false, 'no gallery button')
}
// ---- output node exposes its artifact directory
const outputNode = host.querySelector('[data-node-id="n3"]')
if (outputNode) {
  await act(async () => {
    outputNode.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const inspector = host.innerHTML
  check('output node inspector offers a target directory', inspector.includes('输出目录'))
  check('output node inspector offers a naming mode', inspector.includes('命名方式'))
} else {
  check('output node inspector offers a target directory', false, 'output node not found')
  check('output node inspector offers a naming mode', false, 'output node not found')
}

// ---- numeric outputs are visible in the inspector
const agentNode = host.querySelector('[data-node-id="n2"]')
if (agentNode) {
  await act(async () => {
    agentNode.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  check('numeric output is shown in the inspector', host.innerHTML.includes('score: 42'))
} else {
  check('numeric output is shown in the inspector', false, 'agent node not found')
}
// ---- edges expose the per-element fork switch
const edgeEl = host.querySelector('[data-edge-id]')
if (edgeEl) {
  await act(async () => {
    edgeEl.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const edgeHtml = host.innerHTML
  check('edge inspector offers per-element fork', edgeHtml.includes('按元素拆分执行'))
  check('edge inspector explains the fork behaviour', edgeHtml.includes('每个元素各执行一次') || edgeHtml.includes('勾选也不会拆分'))
} else {
  check('edge inspector offers per-element fork', false, 'no edge element')
  check('edge inspector explains the fork behaviour', false, 'no edge element')
}

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
console.log(`fetch calls: ${calls.length}`)
process.exit(failed.length === 0 ? 0 : 1)